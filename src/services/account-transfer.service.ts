import { db } from "../db/db";
import { getAccountById, listWholeFreeAccountIds, setAccountSalePaused } from "../db/access.repository";
import { getUndoRow } from "../db/account-undo.repository";
import { listManualOverridesForAccount } from "../db/manual-overrides.repository";
import { findCustomerByPhone } from "../db/customer.repository";
import { isBrainPlatform } from "../db/brain-platforms";
import { isInternalPhone } from "../utils/phone.util";
import { limaTodayISO } from "./access.service";
import { replaceClientTo, undoReplacement, type ReplaceSubject } from "./support-reports.service";
import { BulkError } from "./account-bulk.service";

// ─────────────────────────────────────────────────────────────
// 🚚 TRASPASAR CUENTA (Accesos) — la cuenta se cayó: TODOS sus clientes pasan
// juntos a otra cuenta de la misma plataforma que esté entera libre. Cada uno
// conserva su fecha y su plan, cae en el mismo número de perfil si existe, y
// recibe sus datos nuevos (campanita y correo; el mayorista, su aviso). Usa el
// mismo reemplazo de siempre, uno por cliente, en una sola transacción: o
// pasan todos o no se mueve nadie. «↩️ Reversa» regresa a todos.
// ─────────────────────────────────────────────────────────────

type Seat = { id: number; slot: number; name: string; phone: string; wid: number | null; date: string | null; extra: boolean };
type Target = { id: number; email: string; expiresAt: string | null; hasProfiles: number };

function seatsOf(accountId: number): Seat[] {
  return (db.prepare(`
    SELECT p.id, p.slot_number AS slot, p.profile_name AS name, p.client_phone AS phone, p.wholesaler_id AS wid,
           COALESCE(p.expires_override, a.expires_at) AS date, p.shared_of IS NOT NULL AS extra
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.account_id = ? AND p.client_phone != '' ORDER BY p.slot_number, p.id
  `).all(accountId) as any[]).map(r => ({ ...r, extra: r.extra === 1 }));
}

const freeSeats = (accountId: number) => db.prepare(`
  SELECT id, slot_number AS slot, profile_name AS name FROM access_profiles
  WHERE account_id = ? AND client_phone = '' AND wholesaler_id IS NULL AND pin_reset_pending = 0 ORDER BY slot_number, id
`).all(accountId) as { id: number; slot: number; name: string }[];

function plan(accountId: number) {
  const account = getAccountById(accountId);
  if (!account) throw new BulkError("Cuenta no encontrada.", 404);
  const seats = seatsOf(accountId);
  const own = seats.filter(s => !s.extra), extras = seats.filter(s => s.extra);
  // Los reemplazos «en uso» se guardan por correo: si otra fila comparte ese
  // correo no se sabe de cuál son, y no se tocan.
  const twins = db.prepare(`SELECT COUNT(*) AS n FROM access_accounts WHERE platform = ? AND lower(trim(email)) = lower(trim(?))`)
    .get(account.platform, account.email) as { n: number };
  const guests = twins.n === 1 ? listManualOverridesForAccount(account.platform, account.email).filter(o => o.clientPhone) : [];
  const today = limaTodayISO();
  const whole = listWholeFreeAccountIds(account.platform, today);
  const rows = db.prepare(`
    SELECT id, email, expires_at AS expiresAt, has_profiles AS hasProfiles FROM access_accounts a
    WHERE platform = ? AND id != ? AND lower(trim(email)) != lower(trim(?)) AND sale_paused = 0 AND (expires_at IS NULL OR expires_at >= ?)
      AND NOT EXISTS (SELECT 1 FROM access_profiles p WHERE p.account_id = a.id AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM manual_account_overrides o WHERE o.platform = a.platform AND lower(trim(o.email)) = lower(trim(a.email))
                        AND (o.expires_at IS NULL OR o.expires_at >= ?))
  `).all(account.platform, account.id, account.email, today, today) as Target[];
  const free = rows.filter(r => account.hasProfiles ? r.hasProfiles === 1 : whole.has(r.id));
  const need = Math.max(1, own.length);
  const fits = free.filter(r => freeSeats(r.id).length >= need);
  const dates = [...seats.map(s => s.date), ...guests.map(g => g.expiresAt)].filter((d): d is string => !!d).sort();
  // Primero las que alcanzan para todos (la que menos sobra); si no hay, la que más dura.
  const last = dates.at(-1) ?? "", end = (t: Target) => t.expiresAt ?? "9999-12-31";
  const covers = (t: Target) => end(t) >= last;
  const targets = [...fits].sort((x, y) => Number(covers(y)) - Number(covers(x))
    || (covers(x) ? end(x).localeCompare(end(y)) : end(y).localeCompare(end(x))) || x.id - y.id);
  return { account, own, extras, guests, targets, dates, need, tooSmall: free.length > 0 && fits.length === 0 };
}

export function transferInfo(accountId: number) {
  const p = plan(accountId);
  // Cuenta de un solo cliente: su fecha pasa a ser la de la cuenta nueva, no hay nada que avisar.
  const ownDate = !p.account.hasProfiles && !isBrainPlatform(p.account.platform);
  return {
    platform: p.account.platform, email: p.account.email, hasProfiles: p.account.hasProfiles, paused: p.account.salePaused,
    need: p.need, tooSmall: p.tooSmall,
    clients: [
      ...[...p.own, ...p.extras].map(s => ({ phone: s.phone, profile: p.account.hasProfiles ? s.name : "", expiresAt: s.date, wholesaler: s.wid !== null })),
      ...p.guests.map(g => ({ phone: g.clientPhone, profile: g.profileName, expiresAt: g.expiresAt, wholesaler: g.wholesalerId != null })),
    ].map(c => ({ ...c, email: c.wholesaler ? "" : findCustomerByPhone(c.phone)?.email ?? "" })),
    targets: p.targets.map(t => ({
      id: t.id, email: t.email, expiresAt: t.expiresAt, seats: t.hasProfiles ? freeSeats(t.id).length : 0,
      short: ownDate || !t.expiresAt ? 0 : p.dates.filter(d => d > t.expiresAt!).length,
    })),
  };
}

export type TransferClient = { phone: string; profile: string; message: string; wholesaler: boolean; whatsapp: boolean; undoId: number | null };

export function transferAccount(accountId: number, targetId: number, pauseSource: boolean) {
  let paused = false, codesWarning = "";
  const clients: TransferClient[] = [];
  const run = db.transaction(() => {
    // Se revisa de nuevo aquí: pudo venderse o pausarse con la ventana abierta.
    const p = plan(accountId);
    if (!p.own.length && !p.extras.length && !p.guests.length) throw new BulkError("Esta cuenta ya no tiene clientes que traspasar.", 409);
    if (!p.targets.some(t => t.id === targetId)) throw new BulkError("Esa cuenta ya no está libre. Elige otra.", 409);
    // Mismo número de perfil si está libre; los demás, en orden.
    const free = freeSeats(targetId), dest = new Map<number, number>();
    for (const s of p.own) { const i = free.findIndex(f => f.slot === s.slot); if (i >= 0) dest.set(s.id, free.splice(i, 1)[0]!.id); }
    for (const s of p.own) if (!dest.has(s.id)) dest.set(s.id, free.shift()!.id);
    const move = (phone: string, wid: number | null, seat?: Seat) => {
      const who: ReplaceSubject = { clientPhone: phone, platform: p.account.platform, accountEmail: p.account.email, wholesalerId: wid };
      const r = seat ? replaceClientTo(who, "fresh", targetId, "", null, { sourceProfileId: seat.id, targetProfileId: dest.get(seat.id)! })
        : replaceClientTo(who, "shared", targetId, "");
      if (!r.ok) throw new BulkError(`No se movió a nadie. El cliente …${phone.slice(-3)} no se pudo pasar: ${r.message}`);
      codesWarning = r.codesWarning;
      const to = r.undoId ? getUndoRow(r.undoId)?.toProfileName ?? "" : "";
      clients.push({ phone, profile: to, message: r.message, wholesaler: wid !== null, whatsapp: wid === null && !isInternalPhone(phone), undoId: r.undoId });
    };
    for (const s of p.own) move(s.phone, s.wid, s);
    // Los que compartían un perfil: a uno libre si sobra; si no, comparten otra vez.
    for (const s of p.extras) move(s.phone, s.wid);
    for (const g of p.guests) move(g.clientPhone, g.wholesalerId ?? null);
    if (pauseSource && !p.account.salePaused) paused = setAccountSalePaused(accountId, true);
  });
  run();
  return { clients, paused, codesWarning, email: getAccountById(targetId)!.email };
}

/** Regresa a todos a la cuenta de antes (los que ya cambiaron otra vez se quedan donde están). */
export function undoTransfer(accountId: number, undoIds: number[], resumeSale: boolean) {
  const rows = undoIds.map(getUndoRow).filter(u => !!u);
  const email = getAccountById(accountId)?.email.toLowerCase();
  if (!email) throw new BulkError("La cuenta de antes ya no existe en Accesos.", 404);
  const mine = rows.filter(u => u!.fromAccountEmail.toLowerCase() === email).map(u => u!)
    // Primero los que tenían su propio perfil; de cada cliente, el último cambio primero.
    .sort((a, b) => Number(!!a.fromSnapshot.shared_of) - Number(!!b.fromSnapshot.shared_of) || b.id - a.id);
  let back = 0;
  const failed: string[] = [];
  for (const u of mine) {
    const r = undoReplacement(u.id);
    if (r.ok) back++; else failed.push(`…${u.clientPhone.slice(-3)}: ${r.message}`);
  }
  if (back && resumeSale) setAccountSalePaused(accountId, false);
  return { back, failed };
}
