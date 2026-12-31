import { db } from "../db/db";
import { deleteAccount, duplicateAccount, getAccountById, listWholeFreeAccountIds, setAccountSalePaused } from "../db/access.repository";
import { sameEmailGroupIds } from "../db/codes.repository";
import { getUndoRow } from "../db/account-undo.repository";
import { listManualOverridesForAccount } from "../db/manual-overrides.repository";
import { findCustomerByPhone } from "../db/customer.repository";
import { isBrainPlatform } from "../db/brain-platforms";
import { isInternalPhone } from "../utils/phone.util";
import { limaTodayISO } from "./access.service";
import { replaceClientTo, undoReplacement, type ReplaceSubject } from "./support-reports.service";
import { BulkError, accountBusyReason } from "./account-bulk.service";

// ─────────────────────────────────────────────────────────────
// 🚚 TRASPASAR CUENTA (Accesos) — la cuenta se cayó: TODOS sus clientes pasan
// juntos a otra cuenta de la misma plataforma que esté entera libre. Cada uno
// conserva su fecha y su plan, cae en el mismo número de perfil si existe, y
// recibe sus datos nuevos (campanita y correo; el mayorista, su aviso). Usa el
// mismo reemplazo de siempre, uno por cliente, en una sola transacción: o
// pasan todos o no se mueve nadie. «↩️ Reversa» regresa a todos.
// En plataformas sin perfiles (Apple TV, Claude…) una cuenta compartida son
// varias filas con el mismo correo, una por cliente: se traspasa el grupo
// entero, y la cuenta nueva se duplica las veces que haga falta.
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

/** Filas que son la MISMA cuenta (mismo correo), la tocada primero. Solo en plataformas sin perfiles. */
function rowsOf(account: { id: number; platform: string; hasProfiles: boolean }): number[] {
  if (account.hasProfiles) return [account.id];
  const cat = db.prepare(`SELECT MAX(has_profiles) AS hp FROM catalog_products WHERE UPPER(TRIM(platform)) = UPPER(TRIM(?))`).get(account.platform) as { hp: number | null };
  if (cat.hp === 1) return [account.id];
  return [account.id, ...sameEmailGroupIds(account.id).filter(id => id !== account.id && getAccountById(id)?.hasProfiles === false)];
}

const freeSeats = (accountId: number) => db.prepare(`
  SELECT id, slot_number AS slot, profile_name AS name FROM access_profiles
  WHERE account_id = ? AND client_phone = '' AND wholesaler_id IS NULL AND pin_reset_pending = 0 ORDER BY slot_number, id
`).all(accountId) as { id: number; slot: number; name: string }[];

function plan(accountId: number, withExpired = false) {
  const account = getAccountById(accountId);
  if (!account) throw new BulkError("Cuenta no encontrada.", 404);
  const today = limaTodayISO();
  const rowIds = rowsOf(account), group = rowIds.length > 1;
  // En grupo, los que ya vencieron se quedan salvo que se pida: no reciben una cuenta nueva sin pagar.
  const isExpired = (d: string | null) => group && !!d && d < today;
  const goes = (d: string | null) => withExpired || !isExpired(d);
  const all = rowIds.flatMap(seatsOf), seats = all.filter(s => goes(s.date));
  const own = seats.filter(s => !s.extra), extras = seats.filter(s => s.extra);
  // Los reemplazos «en uso» se guardan por correo: si otra fila comparte ese
  // correo no se sabe de cuál son, y no se tocan.
  const twins = db.prepare(`SELECT COUNT(*) AS n FROM access_accounts WHERE platform = ? AND lower(trim(email)) = lower(trim(?))`)
    .get(account.platform, account.email) as { n: number };
  const allGuests = twins.n === rowIds.length ? listManualOverridesForAccount(account.platform, account.email).filter(o => o.clientPhone) : [];
  const guests = allGuests.filter(g => goes(g.expiresAt));
  const expired = [...all.map(s => s.date), ...allGuests.map(g => g.expiresAt)].filter(isExpired).length;
  const whole = listWholeFreeAccountIds(account.platform, today);
  const rows = db.prepare(`
    SELECT id, email, expires_at AS expiresAt, has_profiles AS hasProfiles FROM access_accounts a
    WHERE platform = ? AND id != ? AND lower(trim(email)) != lower(trim(?)) AND sale_paused = 0 AND (expires_at IS NULL OR expires_at >= ?)
      AND NOT EXISTS (SELECT 1 FROM access_profiles p WHERE p.account_id = a.id AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM manual_account_overrides o WHERE o.platform = a.platform AND lower(trim(o.email)) = lower(trim(a.email))
                        AND (o.expires_at IS NULL OR o.expires_at >= ?))
  `).all(account.platform, account.id, account.email, today, today) as Target[];
  const free = rows.filter(r => account.hasProfiles ? r.hasProfiles === 1 : whole.has(r.id) && (!group || r.hasProfiles === 0));
  // En grupo cada cliente va en su propia fila (se duplica la cuenta nueva): basta una libre.
  const need = group ? 1 : Math.max(1, own.length);
  const fits = free.filter(r => freeSeats(r.id).length >= need);
  const dates = [...seats.map(s => s.date), ...guests.map(g => g.expiresAt)].filter((d): d is string => !!d).sort();
  // Primero las que alcanzan para todos (la que menos sobra); si no hay, la que más dura.
  const last = dates.at(-1) ?? "", end = (t: Target) => t.expiresAt ?? "9999-12-31";
  const covers = (t: Target) => end(t) >= last;
  const targets = [...fits].sort((x, y) => Number(covers(y)) - Number(covers(x))
    || (covers(x) ? end(x).localeCompare(end(y)) : end(y).localeCompare(end(x))) || x.id - y.id);
  return { account, rowIds, group, expired, own, extras, guests, targets, dates, need, tooSmall: free.length > 0 && fits.length === 0 };
}

export function transferInfo(accountId: number, withExpired = false) {
  const p = plan(accountId, withExpired);
  // Cuenta de un solo cliente: su fecha pasa a ser la de la cuenta nueva, no hay nada que avisar.
  const ownDate = !p.group && !p.account.hasProfiles && !isBrainPlatform(p.account.platform);
  // Varias filas libres del mismo correo son una sola cuenta: se ofrece una vez.
  const seen = new Set<string>();
  const targets = p.group ? p.targets.filter(t => { const e = t.email.trim().toLowerCase(); return !seen.has(e) && !!seen.add(e); }) : p.targets;
  return {
    platform: p.account.platform, email: p.account.email, hasProfiles: p.account.hasProfiles, paused: p.account.salePaused,
    need: p.need, tooSmall: p.tooSmall, group: p.group, expired: p.expired,
    clients: [
      ...[...p.own, ...p.extras].map(s => ({ phone: s.phone, profile: p.account.hasProfiles ? s.name : "", expiresAt: s.date, wholesaler: s.wid !== null })),
      ...p.guests.map(g => ({ phone: g.clientPhone, profile: g.profileName, expiresAt: g.expiresAt, wholesaler: g.wholesalerId != null })),
    ].map(c => ({ ...c, email: c.wholesaler ? "" : findCustomerByPhone(c.phone)?.email ?? "" })),
    targets: targets.map(t => ({
      id: t.id, email: t.email, expiresAt: t.expiresAt, seats: t.hasProfiles ? freeSeats(t.id).length : 0,
      short: ownDate || !t.expiresAt ? 0 : p.dates.filter(d => d > t.expiresAt!).length,
    })),
  };
}

export type TransferClient = { phone: string; profile: string; message: string; wholesaler: boolean; whatsapp: boolean; undoId: number | null };

export function transferAccount(accountId: number, targetId: number, pauseSource: boolean, withExpired = false) {
  let paused = false, codesWarning = "";
  const created: number[] = [], pausedIds: number[] = [];
  const clients: TransferClient[] = [];
  const run = db.transaction(() => {
    // Se revisa de nuevo aquí: pudo venderse o pausarse con la ventana abierta.
    const p = plan(accountId, withExpired);
    if (!p.own.length && !p.extras.length && !p.guests.length) throw new BulkError("Esta cuenta ya no tiene clientes que traspasar.", 409);
    const chosen = p.targets.find(t => t.id === targetId);
    if (!chosen) throw new BulkError("Esa cuenta ya no está libre. Elige otra.", 409);
    // Mismo número de perfil si está libre; los demás, en orden.
    const dest = new Map<number, { account: number; profile: number }>();
    if (p.group) {
      // Una fila de la cuenta nueva por cliente: primero las que ya están libres con ese correo, luego copias.
      const email = chosen.email.trim().toLowerCase();
      const seats = [targetId, ...p.targets.filter(t => t.id !== targetId && t.email.trim().toLowerCase() === email).map(t => t.id)];
      while (seats.length < p.own.length) { const id = duplicateAccount(targetId, false)!.id; created.push(id); seats.push(id); }
      p.own.forEach((s, i) => dest.set(s.id, { account: seats[i]!, profile: freeSeats(seats[i]!)[0]!.id }));
    }
    const free = p.group ? [] : freeSeats(targetId);
    const put = (s: Seat, profile: number) => dest.set(s.id, { account: targetId, profile });
    if (!p.group) for (const s of p.own) { const i = free.findIndex(f => f.slot === s.slot); if (i >= 0) put(s, free.splice(i, 1)[0]!.id); }
    for (const s of p.own) if (!dest.has(s.id)) put(s, free.shift()!.id);
    const move = (phone: string, wid: number | null, seat?: Seat) => {
      const who: ReplaceSubject = { clientPhone: phone, platform: p.account.platform, accountEmail: p.account.email, wholesalerId: wid };
      const r = seat ? replaceClientTo(who, "fresh", dest.get(seat.id)!.account, "", null, { sourceProfileId: seat.id, targetProfileId: dest.get(seat.id)!.profile })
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
    if (pauseSource) for (const id of p.rowIds) if (!getAccountById(id)!.salePaused && setAccountSalePaused(id, true)) pausedIds.push(id);
    paused = pausedIds.length > 0;
  });
  run();
  return { clients, paused, pausedIds, created, codesWarning, email: getAccountById(targetId)!.email };
}

/** Regresa a todos a la cuenta de antes (los que ya cambiaron otra vez se quedan donde están). */
export function undoTransfer(accountId: number, undoIds: number[], resumeIds: number[], createdIds: number[] = []) {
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
    if (r.ok) {
      back++;
      // El lugar nuevo era stock libre (así se eligió): que no quede apartado para el mayorista.
      if (u.toKind === "profile") db.prepare(`UPDATE access_profiles SET wholesaler_id = NULL WHERE id = ? AND client_phone = ''`).run(u.toProfileId);
    } else failed.push(`…${u.clientPhone.slice(-3)}: ${r.message}`);
  }
  if (back) {
    const rows = new Set(sameEmailGroupIds(accountId));
    for (const id of resumeIds) if (rows.has(id)) setAccountSalePaused(id, false);
    // Las copias que se hicieron para el traspaso se quitan si quedaron vacías.
    const used = new Set(mine.map(u => u.toAccountId));
    for (const id of createdIds) if (used.has(id) && !accountBusyReason(id)) deleteAccount(id);
  }
  return { back, failed };
}
