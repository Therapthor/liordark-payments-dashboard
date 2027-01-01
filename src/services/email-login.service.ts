import crypto from "crypto";
import { db } from "../db/db";
import { env } from "../config/env";
import { sendEmail, maskEmail } from "./email.service";
import { loginCodeEmail } from "./customer-update-email.service";

// ─────────────────────────────────────────────────────────────
// ENTRAR CON CORREO + CÓDIGO DE 4 DÍGITOS (tienda liordark.com)
//
//  · El código es aleatorio (crypto.randomInt), de 4 dígitos, y en la base
//    solo queda su HMAC con sal: nunca el código en claro. No se escribe en
//    ningún log.
//  · Vale 10 min, tiene 5 intentos; al 5.º fallo se anula y hay que pedir otro.
//  · Un código nuevo anula los anteriores del mismo correo y motivo.
//  · Límites al ENVIAR (por correo y por conexión) y al VERIFICAR; se cuentan
//    igual exista o no la cuenta, así la respuesta no delata quién es cliente.
//  · Los límites guardan solo un hash del correo/IP (tabla auth_throttle).
// ─────────────────────────────────────────────────────────────

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SEC = 60;
export const MAX_SENDS_PER_EMAIL_HOUR = 5;
export const MAX_SENDS_PER_IP_HOUR = 20;
export const MAX_VERIFY_PER_EMAIL_HOUR = 20;
export const MAX_VERIFY_PER_IP_HOUR = 60;
const HOUR = 3600_000;

export type CodePurpose = "register" | "login" | "verify" | "merge";

function digest(value: string): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update("throttle|" + value).digest("hex").slice(0, 32);
}

// ── Límites ──
function countHits(bucket: string, windowMs: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM auth_throttle WHERE bucket = ? AND ts > ?`).get(bucket, Date.now() - windowMs) as { n: number }).n;
}
function lastHit(bucket: string): number {
  return (db.prepare(`SELECT MAX(ts) AS t FROM auth_throttle WHERE bucket = ?`).get(bucket) as { t: number | null }).t ?? 0;
}
function addHit(bucket: string): void {
  db.prepare(`INSERT INTO auth_throttle (bucket, ts) VALUES (?, ?)`).run(bucket, Date.now());
}

export type Gate = { ok: true } | { ok: false; reason: "cooldown" | "limit"; retryAfterSec: number };

/** ¿Se puede mandar otro código a este correo desde esta conexión (`ip` vacío = sin límite por conexión)? Si sí, lo anota. */
export function allowSend(email: string, ip: string): Gate {
  const eKey = "send-email:" + digest(email.toLowerCase());
  const iKey = "send-ip:" + digest(ip);
  const since = Math.floor((Date.now() - lastHit(eKey)) / 1000);
  if (lastHit(eKey) && since < RESEND_COOLDOWN_SEC) return { ok: false, reason: "cooldown", retryAfterSec: RESEND_COOLDOWN_SEC - since };
  if (countHits(eKey, HOUR) >= MAX_SENDS_PER_EMAIL_HOUR || (ip && countHits(iKey, HOUR) >= MAX_SENDS_PER_IP_HOUR)) {
    return { ok: false, reason: "limit", retryAfterSec: 3600 };
  }
  addHit(eKey);
  if (ip) addHit(iKey);
  return { ok: true };
}

/** Límite de intentos de verificar (por correo/registro y por conexión). */
export function allowVerify(subject: string, ip: string): boolean {
  const sKey = "verify-subject:" + digest(subject.toLowerCase());
  const iKey = "verify-ip:" + digest(ip || "?");
  if (countHits(sKey, HOUR) >= MAX_VERIFY_PER_EMAIL_HOUR || countHits(iKey, HOUR) >= MAX_VERIFY_PER_IP_HOUR) return false;
  addHit(sKey); addHit(iKey);
  return true;
}

/** Límite genérico por hora (por conexión, por celular…). Si cabe, anota el intento. */
export function allowHits(bucket: string, key: string, max: number): boolean {
  const b = bucket + ":" + digest(key.toLowerCase());
  if (countHits(b, HOUR) >= max) return false;
  addHit(b);
  return true;
}

/** Correo tapado que se muestra al cliente: «ju•••@gmail.com». */
export function maskEmailDots(email: string): string {
  const [user = "", domain = ""] = String(email || "").trim().split("@");
  if (!user || !domain) return "•••";
  return `${user.slice(0, user.length > 3 ? 2 : 1)}•••@${domain}`;
}

export function cleanThrottleAndCodes(): void {
  db.prepare(`DELETE FROM auth_throttle WHERE ts < ?`).run(Date.now() - 2 * HOUR);
  db.prepare(`DELETE FROM email_codes WHERE created_at < ?`).run(Date.now() - 24 * HOUR);
}

// ── Códigos ──
function hashCode(salt: string, code: string): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(`code|${salt}|${code}`).digest("hex");
}

function sameHash(stored: string, salt: string, code: string): boolean {
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(hashCode(salt, code), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type CodeScope =
  | { purpose: "login"; email: string }
  | { purpose: "verify"; customerId: number }
  | { purpose: "register"; ticket: string }
  | { purpose: "merge"; ticket: string };

type CodeRow = {
  id: number; purpose: CodePurpose; email: string; customer_id: number | null; phone: string; ticket: string;
  code_hash: string; attempts: number; expires_at: number; created_at: number; used_at: number | null;
};

function newestRow(scope: CodeScope): CodeRow | undefined {
  const where =
    scope.purpose === "login" ? [`purpose = 'login' AND email = ?`, scope.email.toLowerCase()]
    : scope.purpose === "verify" ? [`purpose = 'verify' AND customer_id = ?`, scope.customerId]
    : scope.purpose === "merge" ? [`purpose = 'merge' AND ticket = ?`, scope.ticket]
    : [`purpose = 'register' AND ticket = ?`, scope.ticket];
  return db.prepare(`SELECT * FROM email_codes WHERE ${where[0]} ORDER BY id DESC LIMIT 1`).get(where[1]) as CodeRow | undefined;
}

/** El último registro pendiente de un ticket (con o sin código vigente): sirve para reenviar o corregir el correo. */
export function pendingRegistration(ticket: string): { email: string; phone: string } | null {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(ticket)) return null;
  const row = newestRow({ purpose: "register", ticket });
  if (!row || row.created_at < Date.now() - 24 * HOUR) return null;
  return { email: row.email, phone: row.phone };
}

export function newTicket(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/** Pedido pendiente de «unir con mi celular» (ticket + registro que lo pidió): para reenviar. */
export function pendingMerge(ticket: string, customerId: number): { email: string; phone: string } | null {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(ticket)) return null;
  const row = newestRow({ purpose: "merge", ticket });
  if (!row || row.customer_id !== customerId || row.created_at < Date.now() - 24 * HOUR) return null;
  return { email: row.email, phone: row.phone };
}

/** Crea el código (anula los anteriores del mismo motivo) y manda el correo. Devuelve si el correo salió. */
export async function issueCode(p: {
  purpose: CodePurpose; email: string; customerId?: number | undefined; phone?: string; ticket?: string;
}): Promise<boolean> {
  const email = p.email.trim().toLowerCase();
  const code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  const salt = crypto.randomBytes(8).toString("hex");
  const now = Date.now();
  db.transaction(() => {
    if (p.purpose === "register" || p.purpose === "merge") db.prepare(`UPDATE email_codes SET used_at = ? WHERE purpose = ? AND ticket = ? AND used_at IS NULL`).run(now, p.purpose, p.ticket ?? "");
    else if (p.purpose === "verify") db.prepare(`UPDATE email_codes SET used_at = ? WHERE purpose = 'verify' AND customer_id = ? AND used_at IS NULL`).run(now, p.customerId ?? 0);
    else db.prepare(`UPDATE email_codes SET used_at = ? WHERE purpose = 'login' AND email = ? AND used_at IS NULL`).run(now, email);
    db.prepare(`
      INSERT INTO email_codes (purpose, email, customer_id, phone, ticket, code_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(p.purpose, email, p.customerId ?? null, p.phone ?? "", p.ticket ?? "", salt + ":" + hashCode(salt, code), now + CODE_TTL_MS, now);
  })();
  const { subject, html, text } = loginCodeEmail(code, p.purpose);
  const sent = await sendEmail(email, subject, html, { kind: "access_code", text, ref: p.ticket });
  if (!sent) console.warn("⚠️ código de acceso no enviado a", maskEmail(email));
  return sent;
}

// Quien pidió el código y perdió la pantalla (el celular cerró la página mientras veía su correo):
// si vuelve a poner el mismo correo desde la misma red, sigue con el código que ya le llegó.
const startedKey = (email: string, network: string): string => "enter-from:" + digest(email.toLowerCase() + "|" + network);

export function noteEnter(email: string, network: string): void { addHit(startedKey(email, network)); }

/** Pedido vigente (sin usar, sin vencer, con intentos) de ESE correo, pedido desde ESA red. */
export function liveEnterTicket(email: string, network: string, customerId: number | null, phone: string): string | null {
  if (countHits(startedKey(email, network), CODE_TTL_MS) < 1) return null;
  const row = db.prepare(`SELECT * FROM email_codes WHERE purpose = 'register' AND email = ? ORDER BY id DESC LIMIT 1`).get(email.toLowerCase()) as CodeRow | undefined;
  const live = !!row && !!row.ticket && !row.used_at && row.expires_at > Date.now() + 30_000 && row.attempts < MAX_CODE_ATTEMPTS
    && (row.customer_id ?? null) === customerId && row.phone === phone;
  return live ? row!.ticket : null;
}

export type VerifyResult =
  | { ok: true; row: { email: string; phone: string; customerId: number | null } }
  | { ok: false; reason: "invalid" | "locked" };

const DUMMY_SALT = "0000000000000000";

/** Revisa el código contra el último pedido del alcance. Compara en tiempo constante y cuenta el intento. */
export function verifyCode(scope: CodeScope, input: string): VerifyResult {
  const code = String(input ?? "").trim();
  const row = newestRow(scope);
  const live = !!row && !row.used_at && row.expires_at > Date.now();
  if (!row || !live) {
    sameHash(hashCode(DUMMY_SALT, "0000"), DUMMY_SALT, code); // mismo trabajo que un intento real
    return { ok: false, reason: "invalid" };
  }
  if (row.attempts >= MAX_CODE_ATTEMPTS) {
    db.prepare(`UPDATE email_codes SET used_at = ? WHERE id = ?`).run(Date.now(), row.id);
    return { ok: false, reason: "locked" };
  }
  const attempts = row.attempts + 1;
  db.prepare(`UPDATE email_codes SET attempts = ? WHERE id = ?`).run(attempts, row.id);
  const [salt = "", stored = ""] = row.code_hash.split(":");
  const match = /^\d{4}$/.test(code) && sameHash(stored, salt, code);
  if (match) {
    // Un solo uso, también si llegan dos pedidos a la vez.
    if (db.prepare(`UPDATE email_codes SET used_at = @now, ok_at = @now WHERE id = @id AND used_at IS NULL`).run({ now: Date.now(), id: row.id }).changes !== 1) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, row: { email: row.email, phone: row.phone, customerId: row.customer_id } };
  }
  if (attempts >= MAX_CODE_ATTEMPTS) {
    db.prepare(`UPDATE email_codes SET used_at = ? WHERE id = ?`).run(Date.now(), row.id);
    return { ok: false, reason: "locked" };
  }
  return { ok: false, reason: "invalid" };
}

// ── Panel › Clientes › Bloqueados: quién pidió código y todavía no pudo entrar ──

/** Hasta cuándo sigue topado un límite por hora (null = no está topado). */
function limitedUntil(bucket: string, max: number): number | null {
  const r = db.prepare(`SELECT ts FROM auth_throttle WHERE bucket = ? AND ts > ? ORDER BY ts DESC LIMIT 1 OFFSET ?`)
    .get(bucket, Date.now() - HOUR, max - 1) as { ts: number } | undefined;
  return r ? r.ts + HOUR : null;
}

export type StuckLogin = {
  id: number; email: string; customerId: number | null; ticket: string; purpose: CodePurpose; phone: string;
  /** limit = no puede pedir otro; failed = lo falló 5 veces; expired = se le venció; waiting = aún vigente. */
  state: "limit" | "failed" | "expired" | "waiting";
  until: number | null; requestedAt: number; codes: number;
};

/** Un renglón por correo: los de las últimas 24 h que pidieron código para entrar y no entraron después. */
export function listStuckLogins(): StuckLogin[] {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT * FROM email_codes WHERE purpose IN ('register', 'login') AND created_at > ? ORDER BY id ASC
  `).all(now - 24 * HOUR) as (CodeRow & { ok_at: number | null })[];
  const lastOfTicket = new Map<string, number>();
  for (const r of rows) if (r.ticket) lastOfTicket.set(r.ticket, r.id);
  const current = (r: CodeRow) => !r.ticket || lastOfTicket.get(r.ticket) === r.id; // si no, lo anuló uno más nuevo
  const entered = (r: CodeRow & { ok_at: number | null }) =>
    r.ok_at !== null || (r.used_at !== null && r.attempts > 0 && r.attempts < MAX_CODE_ATTEMPTS && current(r));
  const byEmail = new Map<string, (typeof rows)>();
  for (const r of rows) byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r]);
  const out: StuckLogin[] = [];
  for (const [email, list] of byEmail) {
    const last = list[list.length - 1]!;
    if (list.some(r => entered(r) && (r.used_at ?? 0) >= last.created_at)) continue; // ya entró
    const failed = last.used_at !== null && last.attempts >= MAX_CODE_ATTEMPTS;
    if (last.used_at !== null && (!failed || !current(last))) continue; // lo corrigió por otro correo
    const until = Math.max(
      limitedUntil("send-email:" + digest(email), MAX_SENDS_PER_EMAIL_HOUR) ?? 0,
      last.ticket ? limitedUntil("verify-subject:" + digest(("ticket:" + last.ticket).toLowerCase()), MAX_VERIFY_PER_EMAIL_HOUR) ?? 0 : 0,
    );
    const alive = last.used_at === null && last.expires_at > now;
    out.push({
      id: last.id, email, customerId: last.customer_id, ticket: last.ticket, purpose: last.purpose, phone: last.phone,
      state: alive ? "waiting" : until > now ? "limit" : failed ? "failed" : "expired",
      until: alive ? last.expires_at : until > now ? until : null, requestedAt: last.created_at, codes: list.length,
    });
  }
  const order = { limit: 0, failed: 1, expired: 2, waiting: 3 };
  return out.sort((a, b) => order[a.state] - order[b.state] || b.requestedAt - a.requestedAt);
}

/** Pone en cero los límites de pedir y de escribir códigos de un correo. */
export function clearCodeLimits(email: string): void {
  const mail = email.trim().toLowerCase();
  if (!mail) return;
  const del = db.prepare(`DELETE FROM auth_throttle WHERE bucket = ?`);
  del.run("send-email:" + digest(mail));
  const tickets = db.prepare(`SELECT DISTINCT ticket FROM email_codes WHERE email = ? AND ticket != ''`).all(mail) as { ticket: string }[];
  for (const t of tickets) del.run("verify-subject:" + digest(("ticket:" + t.ticket).toLowerCase()));
}

/** «Desbloquear a todos»: límites de códigos de todos, también los de la conexión. Devuelve cuántos correos estaban topados. */
export function clearAllCodeLimits(): number {
  const n = listStuckLogins().filter(s => s.state === "limit").length;
  db.prepare(`DELETE FROM auth_throttle WHERE bucket LIKE 'send-%' OR bucket LIKE 'verify-%' OR bucket LIKE 'phone-lookup-%'`).run();
  return n;
}
