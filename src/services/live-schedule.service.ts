import crypto from "crypto";
import { db } from "../db/db";
import { env } from "../config/env";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { liveMode } from "./directos.service";

// ─────────────────────────────────────────────────────────────
// PROGRAMAR DIRECTO — un solo directo programado a la vez (el próximo).
//  · Se guarda en admin_settings.live_sched (JSON). La hora va en milisegundos
//    UTC; el panel la escribe en hora de Lima (UTC-5, sin horario de verano).
//  · Quien pide «Recordarme» queda en live_reminders (por directo programado).
//  · Los avisos (1 h antes y «Empezó») solo van a esos suscritos: ver
//    promo-mail.service.ts (cola persistente, de a 1 cada 2 s).
//  · El enlace «quitar recordatorio» va firmado (HMAC) y lleva solo ids internos.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS live_reminders (
    sched_id    INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (sched_id, customer_id)
  );
`);

const K = "live_sched";
export const LIMA_OFFSET_MS = -5 * 3600_000;
export const SCHED_GRACE_MS = 6 * 3600_000;   // pasadas 6 h sin empezar, la lámina deja de mostrarse

export type Schedule = { id: number; title: string; description: string; bannerUrl: string; startsAt: number; startedAt?: number };

export function getSchedule(): Schedule | null {
  const raw = getAdminSetting(K);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (!s || !(s.id > 0) || !(s.startsAt > 0)) return null;
    return { id: Number(s.id), title: String(s.title || ""), description: String(s.description || ""), bannerUrl: String(s.bannerUrl || ""), startsAt: Number(s.startsAt), ...(s.startedAt ? { startedAt: Number(s.startedAt) } : {}) };
  } catch { return null; }
}
function put(s: Schedule | null): void { setAdminSetting(K, s ? JSON.stringify(s) : ""); }

const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** «Sáb 20 dic · 8:00 pm» en hora de Lima. */
export function limaLabel(ms: number): string {
  const d = new Date(ms + LIMA_OFFSET_MS);
  const h = d.getUTCHours();
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} · ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}
/** «2026-12-20T20:00» (lo que usa el campo de fecha y hora del panel). */
export function limaLocalInput(ms: number): string {
  return new Date(ms + LIMA_OFFSET_MS).toISOString().slice(0, 16);
}

/** El que ve la tienda: solo si no empezó, no se transmite ya y no pasaron 6 h de la hora. */
export function publicSchedule(now = Date.now()): (Schedule & { label: string }) | null {
  const s = getSchedule();
  if (!s || s.startedAt || liveMode() === "all" || now > s.startsAt + SCHED_GRACE_MS) return null;
  return { ...s, label: limaLabel(s.startsAt) };
}

const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

export function saveSchedule(body: any, now = Date.now()): { ok: true } | { ok: false; message: string } {
  const title = clip(body?.title, 80);
  if (!title) return { ok: false, message: "Escribe un título." };
  const banner = clip(body?.bannerUrl, 300);
  if (banner && !/^(\/media\/[A-Za-z0-9_\-./]+|https:\/\/[^\s"'<>]+)$/.test(banner)) return { ok: false, message: "La imagen no es válida." };
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(body?.startsAtLocal ?? "").trim());
  if (!m) return { ok: false, message: "Elige la fecha y la hora." };
  const startsAt = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - LIMA_OFFSET_MS;
  if (!Number.isFinite(startsAt)) return { ok: false, message: "La fecha no es válida." };
  if (startsAt < now + 60_000) return { ok: false, message: "La fecha y hora deben ser futuras (hora de Lima)." };
  if (startsAt > now + 366 * 86400_000) return { ok: false, message: "Máximo un año hacia adelante." };
  const cur = getSchedule();
  // Editar el programado (aún no empezó) conserva su id y a sus suscritos; uno nuevo empieza de cero.
  const id = cur && !cur.startedAt ? cur.id : now;
  put({ id, title, description: clip(body?.description, 300), bannerUrl: banner, startsAt });
  return { ok: true };
}

export function cancelSchedule(): void {
  const s = getSchedule();
  if (s) db.prepare(`DELETE FROM live_reminders WHERE sched_id = ?`).run(s.id);
  put(null);
}
export function markScheduleStarted(): Schedule | null {
  const s = getSchedule();
  if (!s || s.startedAt) return null;
  const st = { ...s, startedAt: Date.now() };
  put(st);
  return st;
}

// ── Suscritos ──
export function addReminder(customerId: number): boolean {
  const s = publicSchedule();
  if (!s) return false;
  db.prepare(`INSERT OR IGNORE INTO live_reminders (sched_id, customer_id) VALUES (?, ?)`).run(s.id, customerId);
  return true;
}
export function removeReminder(customerId: number, schedId?: number): void {
  const id = schedId ?? getSchedule()?.id ?? 0;
  db.prepare(`DELETE FROM live_reminders WHERE sched_id = ? AND customer_id = ?`).run(id, customerId);
}
export function hasReminder(customerId: number, schedId?: number): boolean {
  const id = schedId ?? getSchedule()?.id ?? 0;
  return !!db.prepare(`SELECT 1 FROM live_reminders WHERE sched_id = ? AND customer_id = ?`).get(id, customerId);
}
export function reminderIds(schedId: number): number[] {
  return (db.prepare(`SELECT customer_id AS id FROM live_reminders WHERE sched_id = ? ORDER BY customer_id`).all(schedId) as { id: number }[]).map(r => r.id);
}
export const reminderCount = (schedId: number) => reminderIds(schedId).length;

// ── Enlace firmado para quitar el recordatorio ──
function sig(cid: number, sid: number): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(`live-rem.${cid}.${sid}`).digest("base64url").slice(0, 24);
}
export const reminderToken = (cid: number, sid: number) => `${cid}.${sid}.${sig(cid, sid)}`;
export function parseReminderToken(t: string): { customerId: number; schedId: number } | null {
  const m = /^(\d{1,9})\.(\d{1,15})\.([A-Za-z0-9_-]{24})$/.exec(String(t || ""));
  if (!m) return null;
  const cid = Number(m[1]), sid = Number(m[2]);
  const want = Buffer.from(sig(cid, sid)), got = Buffer.from(m[3]!);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? { customerId: cid, schedId: sid } : null;
}
export const reminderUnsubUrl = (cid: number, sid: number) => `https://liordark.com/directo/recordatorio/baja/${reminderToken(cid, sid)}`;
