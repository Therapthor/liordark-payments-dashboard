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
    if (db.prepare(`UPDATE email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL`).run(Date.now(), row.id).changes !== 1) {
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
