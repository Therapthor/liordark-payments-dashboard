import { db } from "../db/db";
import { getProfileById, getAccountById } from "../db/access.repository";
import { addDays, daysBetweenISO, isBrainPlatform, limaToday } from "../db/brain-platforms";
import { plansFor } from "./plans.service";

// ─────────────────────────────────────────────────────────────
// 📅 CORREGIR TIEMPO de un cliente (Accesos): se le puso de más o de menos.
// · Plataformas con fecha por cliente: cambia solo la fecha de ese cliente.
// · Las demás (Canva, Gemini, YouTube…): la fecha es la de la cuenta, así que
//   solo se corrige aquí si la cuenta tiene un único cliente.
// Es una corrección: no avisa al cliente. Cada cambio queda anotado (120 días)
// y el último se puede deshacer mientras nadie haya vuelto a mover la fecha.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS client_time_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id   INTEGER NOT NULL,
    account_id   INTEGER NOT NULL,
    client_phone TEXT    NOT NULL,
    from_date    TEXT, to_date TEXT NOT NULL,
    from_months  INTEGER, to_months INTEGER,
    undone       INTEGER NOT NULL DEFAULT 0,
    at           TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_client_time_log_profile ON client_time_log(profile_id);
`);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = [1, 2, 3, 6, 12];
const MAX_DAYS = 800;
type Fail = { ok: false; status: number; message: string };
type Spot = { ok: true; profileId: number; accountId: number; platform: string; phone: string; own: boolean; date: string | null; months: number | null };

function spotOf(profileId: number): Spot | Fail {
  const p = getProfileById(profileId);
  if (!p || !p.clientPhone) return { ok: false, status: 404, message: "Ese perfil no tiene cliente." };
  const a = getAccountById(p.accountId);
  if (!a) return { ok: false, status: 404, message: "Cuenta no encontrada." };
  const own = isBrainPlatform(a.platform);
  if (!own) {
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM access_profiles WHERE account_id = ? AND client_phone != ''`).get(a.id) as { n: number }).n;
    if (n > 1) return { ok: false, status: 409, message: "Esta cuenta la usan varios clientes con la misma fecha. Cámbiala con «✏️ Editar cuenta»." };
  }
  const r = db.prepare(`SELECT p.expires_override AS o, p.plan_months AS pm, a.expires_at AS e, a.plan_months AS am
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?`).get(p.id) as { o: string | null; pm: number | null; e: string | null; am: number | null };
  return { ok: true, profileId: p.id, accountId: a.id, platform: a.platform, phone: p.clientPhone, own, date: own ? r.o ?? r.e : r.e, months: own ? r.pm : r.am };
}

function write(s: Spot, date: string | null, months: number | null): void {
  if (s.own) db.prepare(`UPDATE access_profiles SET expires_override = ?, plan_months = ? WHERE id = ?`).run(date, months, s.profileId);
  else db.prepare(`UPDATE access_accounts SET expires_at = ?, plan_months = ?, updated_at = datetime('now') WHERE id = ?`).run(date, months, s.accountId);
  // Fecha nueva = avisos de vencimiento desde cero.
  db.prepare(`UPDATE access_profiles SET reminder_sent_at = NULL, sms_reminder_sent_at = NULL, expiry_notified_at = NULL,
    email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL, updated_at = datetime('now') WHERE id = ?`).run(s.profileId);
}

/** Se anota también lo que suma ➕30, para poder deshacerlo. */
export function logClientTime(profileId: number, before: { date: string | null; months: number | null }): void {
  const s = spotOf(profileId);
  if (!s.ok || !s.date || (s.date === before.date && s.months === before.months)) return;
  db.prepare(`INSERT INTO client_time_log (profile_id, account_id, client_phone, from_date, to_date, from_months, to_months) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(s.profileId, s.accountId, s.phone, before.date, s.date, before.months, s.months);
  db.prepare(`DELETE FROM client_time_log WHERE at < datetime('now', '-120 days')`).run();
}

type LogRow = { id: number; from_date: string | null; to_date: string; from_months: number | null; to_months: number | null; at: string };
/** Último cambio que todavía se puede deshacer: mismo cliente y la fecha sigue siendo la que dejó ese cambio. */
function lastLog(s: Spot): LogRow | null {
  const r = db.prepare(`SELECT * FROM client_time_log WHERE profile_id = ? AND account_id = ? AND client_phone = ? AND undone = 0 ORDER BY id DESC LIMIT 1`)
    .get(s.profileId, s.accountId, s.phone) as LogRow | undefined;
  return r && r.from_date && r.to_date === s.date ? r : null;
}

export function clientTimeView(profileId: number): { ok: true; view: object } | Fail {
  const s = spotOf(profileId);
  if (!s.ok) return s;
  const plans = plansFor(s.platform)?.map(p => ({ months: p.months, days: p.days, label: p.label })) ??
    MONTHS.map(m => ({ months: m, days: m === 12 ? 365 : m * 30, label: m === 1 ? "1 mes" : m === 12 ? "1 año" : `${m} meses` }));
  const u = lastLog(s);
  return { ok: true, view: {
    platform: s.platform, phoneTail: s.phone.replace(/\D/g, "").slice(-3), date: s.date, months: s.months, today: limaToday(), plans,
    undo: u ? { from: u.from_date, to: u.to_date, fromMonths: u.from_months, toMonths: u.to_months, at: u.at } : null,
  } };
}

/** `expected` = la fecha que veía el panel: si alguien la movió mientras tanto, no se pisa. */
export function correctClientTime(profileId: number, body: any): { ok: true; date: string } | Fail {
  const s = spotOf(profileId);
  if (!s.ok) return s;
  const date = String(body?.date ?? "").trim(), today = limaToday();
  if (!DATE_RE.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z")) || addDays(date, 0) !== date) return { ok: false, status: 400, message: "Elige una fecha válida." };
  if (date < today) return { ok: false, status: 400, message: "Esa fecha ya pasó. Si el cliente ya no sigue, usa 🗑 para liberarlo." };
  if (daysBetweenISO(today, date) > MAX_DAYS) return { ok: false, status: 400, message: "Esa fecha está demasiado lejos (máximo unos 2 años)." };
  const m = body?.months;
  if (m !== undefined && m !== null && !MONTHS.includes(Number(m))) return { ok: false, status: 400, message: "Plan no válido." };
  if (body?.expected !== undefined && (body.expected || null) !== s.date) return { ok: false, status: 409, message: "La fecha de este cliente cambió mientras tanto. Cierra y vuelve a abrir." };
  db.transaction(() => { write(s, date, m ? Number(m) : s.months); logClientTime(profileId, { date: s.date, months: s.months }); })();
  return { ok: true, date };
}

export function undoClientTime(profileId: number): { ok: true; date: string } | Fail {
  const s = spotOf(profileId);
  if (!s.ok) return s;
  const u = lastLog(s);
  if (!u || !u.from_date) return { ok: false, status: 409, message: "Ya no hay un cambio para deshacer." };
  db.transaction(() => { write(s, u.from_date, u.from_months); db.prepare(`UPDATE client_time_log SET undone = 1 WHERE id = ?`).run(u.id); })();
  return { ok: true, date: u.from_date };
}
