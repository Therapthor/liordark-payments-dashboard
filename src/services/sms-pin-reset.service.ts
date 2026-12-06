import crypto from "crypto";
import fs from "fs";
import { db } from "../db/db";
import { env } from "../config/env";
import { sendSms } from "./sms.service";
import { alertSmsFailure } from "./system-alerts.service";
import { getAdminSetting } from "../db/security.repository";

// ─────────────────────────────────────────────────────────────
// «¿OLVIDASTE TU PIN?» POR SMS (tienda liordark.com) — solo clientes antiguos
// que aún entran con celular + PIN.
//
//  · Código de 4 dígitos (crypto.randomInt); en la base solo queda su HMAC con
//    sal, nunca en claro ni en logs. Vale 10 min y tiene 5 intentos.
//  · Los SMS cuestan: 60 s entre envíos por número, 3 al día por número,
//    5 al día por conexión y un tope global diario (ajuste del panel
//    «sms_pin_daily_cap», por defecto 150).
//  · Los límites guardan solo hashes (celular e IP nunca en claro).
//  · Al acertar el código se entrega un «resetToken» de un solo uso (15 min)
//    que sirve una vez para fijar el PIN nuevo. Solo se guarda su hash.
//  · Pruebas locales: fuera de producción, SMS_OUTBOX_FILE guarda cada SMS
//    (JSON por línea) en vez de enviarlo.
// ─────────────────────────────────────────────────────────────

export const SMS_CODE_TTL_MS = 10 * 60_000;
export const SMS_MAX_ATTEMPTS = 5;
export const SMS_RESEND_SEC = 60;
export const SMS_MAX_PER_PHONE_DAY = 3;
export const SMS_MAX_PER_IP_DAY = 5;
export const SMS_DEFAULT_DAILY_CAP = 150;
export const RESET_TOKEN_TTL_MS = 15 * 60_000;
const DAY = 24 * 3600_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS sms_pin_codes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    phone9        TEXT    NOT NULL,
    code_hash     TEXT    NOT NULL,            -- sal:HMAC — nunca el código en claro
    attempts      INTEGER NOT NULL DEFAULT 0,
    expires_at    INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    used_at       INTEGER,
    token_hash    TEXT,                         -- hash del resetToken (tras acertar el código)
    token_expires INTEGER,
    token_used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_sms_pin_codes_phone ON sms_pin_codes(phone9);
  CREATE TABLE IF NOT EXISTS sms_pin_sends (
    phone_hash TEXT    NOT NULL,
    ip_hash    TEXT    NOT NULL,
    ts         INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sms_pin_sends_ts ON sms_pin_sends(ts);
`);

const last9 = (phone: string) => String(phone ?? "").replace(/\D/g, "").slice(-9);

function mac(label: string, value: string): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(`${label}|${value}`).digest("hex");
}
const phoneHash = (phone9: string) => mac("smsphone", phone9).slice(0, 32);
const ipHash = (ip: string) => mac("smsip", ip || "?").slice(0, 32);
const codeHash = (salt: string, code: string) => mac("smscode|" + salt, code);

export function dailyCap(): number {
  const n = Number(getAdminSetting("sms_pin_daily_cap"));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : SMS_DEFAULT_DAILY_CAP;
}

export type SmsGate =
  | { ok: true }
  | { ok: false; reason: "cooldown" | "phone_day" | "ip_day" | "global"; retryAfterSec: number };

/** ¿Se puede mandar un SMS a este número desde esta conexión? Si sí, lo anota (cuenta igual exista o no el cliente). */
export function allowSmsSend(phone: string, ip: string): SmsGate {
  const ph = phoneHash(last9(phone));
  const ih = ipHash(ip);
  const now = Date.now();
  const since = now - DAY;
  const one = (sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as { n: number; t: number | null };
  const byPhone = one(`SELECT COUNT(*) AS n, MAX(ts) AS t FROM sms_pin_sends WHERE phone_hash = ? AND ts > ?`, ph, since);
  if (byPhone.t && now - byPhone.t < SMS_RESEND_SEC * 1000) {
    return { ok: false, reason: "cooldown", retryAfterSec: SMS_RESEND_SEC - Math.floor((now - byPhone.t) / 1000) };
  }
  if (byPhone.n >= SMS_MAX_PER_PHONE_DAY) return { ok: false, reason: "phone_day", retryAfterSec: 3600 };
  if (one(`SELECT COUNT(*) AS n FROM sms_pin_sends WHERE ip_hash = ? AND ts > ?`, ih, since).n >= SMS_MAX_PER_IP_DAY) {
    return { ok: false, reason: "ip_day", retryAfterSec: 3600 };
  }
  if (one(`SELECT COUNT(*) AS n FROM sms_pin_sends WHERE ts > ?`, since).n >= dailyCap()) {
    return { ok: false, reason: "global", retryAfterSec: 3600 };
  }
  db.prepare(`INSERT INTO sms_pin_sends (phone_hash, ip_hash, ts) VALUES (?, ?, ?)`).run(ph, ih, now);
  return { ok: true };
}

export function cleanSmsPinData(): void {
  db.prepare(`DELETE FROM sms_pin_sends WHERE ts < ?`).run(Date.now() - 2 * DAY);
  db.prepare(`DELETE FROM sms_pin_codes WHERE created_at < ?`).run(Date.now() - DAY);
}

export type SmsDelivery = "sent" | "no_provider" | "failed";

async function deliverSms(to: string, text: string): Promise<SmsDelivery> {
  if (env.NODE_ENV !== "production" && process.env.SMS_OUTBOX_FILE) {
    try { fs.appendFileSync(process.env.SMS_OUTBOX_FILE, JSON.stringify({ to, text }) + "\n"); return "sent"; }
    catch { return "failed"; }
  }
  if (!env.SMS_API_KEY) { alertSmsFailure("SMS_API_KEY no configurada."); return "no_provider"; }
  const r = await sendSms(to, text);
  if (!r.ok) console.warn("⚠️ SMS de código de PIN no enviado");
  return r.ok ? "sent" : "failed";
}

/** ¿Hay forma de mandar SMS? (en producción, solo con la clave del proveedor) */
export function smsAvailable(): boolean {
  if (env.NODE_ENV !== "production" && process.env.SMS_OUTBOX_FILE) return true;
  return !!env.SMS_API_KEY;
}

/** Crea el código (anula los anteriores del número) y manda el SMS. */
export async function issueSmsCode(phone: string): Promise<SmsDelivery> {
  const p9 = last9(phone);
  const code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  const salt = crypto.randomBytes(8).toString("hex");
  const now = Date.now();
  db.transaction(() => {
    db.prepare(`UPDATE sms_pin_codes SET used_at = ? WHERE phone9 = ? AND used_at IS NULL`).run(now, p9);
    db.prepare(`INSERT INTO sms_pin_codes (phone9, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)`)
      .run(p9, salt + ":" + codeHash(salt, code), now + SMS_CODE_TTL_MS, now);
  })();
  return deliverSms("51" + p9, `Liordark: tu codigo es ${code}. Vence en 10 min. No lo compartas con nadie.`);
}

type Row = { id: number; code_hash: string; attempts: number; expires_at: number; used_at: number | null };
const DUMMY_SALT = "0000000000000000";

function sameHash(stored: string, salt: string, code: string): boolean {
  const a = Buffer.from(stored, "hex");
  const b = Buffer.from(codeHash(salt, code), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type SmsVerify = { ok: true; resetToken: string } | { ok: false; reason: "invalid" | "locked" };

/** Revisa el código (tiempo constante, cuenta el intento). Si acierta, entrega el resetToken de un solo uso. */
export function verifySmsCode(phone: string, input: string): SmsVerify {
  const p9 = last9(phone);
  const code = String(input ?? "").trim();
  const row = db.prepare(`SELECT id, code_hash, attempts, expires_at, used_at FROM sms_pin_codes WHERE phone9 = ? ORDER BY id DESC LIMIT 1`).get(p9) as Row | undefined;
  if (!row || row.used_at || row.expires_at <= Date.now()) {
    sameHash(codeHash(DUMMY_SALT, "0000"), DUMMY_SALT, code);
    return { ok: false, reason: "invalid" };
  }
  if (row.attempts >= SMS_MAX_ATTEMPTS) {
    db.prepare(`UPDATE sms_pin_codes SET used_at = ? WHERE id = ?`).run(Date.now(), row.id);
    return { ok: false, reason: "locked" };
  }
  const attempts = row.attempts + 1;
  db.prepare(`UPDATE sms_pin_codes SET attempts = ? WHERE id = ?`).run(attempts, row.id);
  const [salt = "", stored = ""] = row.code_hash.split(":");
  if (/^\d{4}$/.test(code) && sameHash(stored, salt, code)) {
    const token = crypto.randomBytes(24).toString("base64url");
    const now = Date.now();
    // Un solo uso aunque lleguen dos pedidos a la vez.
    const changed = db.prepare(`UPDATE sms_pin_codes SET used_at = ?, token_hash = ?, token_expires = ? WHERE id = ? AND used_at IS NULL`)
      .run(now, mac("smstoken", token), now + RESET_TOKEN_TTL_MS, row.id).changes;
    return changed === 1 ? { ok: true, resetToken: token } : { ok: false, reason: "invalid" };
  }
  if (attempts >= SMS_MAX_ATTEMPTS) {
    db.prepare(`UPDATE sms_pin_codes SET used_at = ? WHERE id = ?`).run(Date.now(), row.id);
    return { ok: false, reason: "locked" };
  }
  return { ok: false, reason: "invalid" };
}

/** Gasta el resetToken (un solo uso). Devuelve el celular (9 dígitos) o null si no sirve. */
export function consumeResetToken(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const h = mac("smstoken", token);
  const row = db.prepare(`SELECT id, phone9 FROM sms_pin_codes WHERE token_hash = ? AND token_used_at IS NULL AND token_expires > ?`).get(h, Date.now()) as { id: number; phone9: string } | undefined;
  if (!row) return null;
  const changed = db.prepare(`UPDATE sms_pin_codes SET token_used_at = ? WHERE id = ? AND token_used_at IS NULL`).run(Date.now(), row.id).changes;
  return changed === 1 ? row.phone9 : null;
}

/** Mira si el resetToken sirve (SIN gastarlo) y devuelve el celular (9 dígitos). Lo usa «Ingresar» para
 *  probar que quien pone un correo nuevo es dueño del celular; vale 15 min y no abre ninguna sesión por sí solo. */
export function peekResetToken(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = db.prepare(`SELECT phone9 FROM sms_pin_codes WHERE token_hash = ? AND token_expires > ?`).get(mac("smstoken", token), Date.now()) as { phone9: string } | undefined;
  return row?.phone9 ?? null;
}
