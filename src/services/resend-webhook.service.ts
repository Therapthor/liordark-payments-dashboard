import crypto from "crypto";
import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { ticketRef } from "./email.service";

// ─────────────────────────────────────────────────────────────
// ESTADO DE ENTREGA DE LOS CORREOS (webhook de Resend, opcional)
//
//  · Resend avisa a POST /api/resend/webhook cuando un correo llegó, rebotó,
//    se demoró o lo marcaron como spam. La firma es la de Svix: se verifica
//    aquí mismo (HMAC-SHA256, tiempo constante, máx. 5 min de antigüedad).
//  · Solo se guarda el id del correo y el tipo de evento: nunca direcciones
//    ni asuntos (tabla email_events, ver email.service.ts).
//  · El secreto «whsec_…» se ingresa solo en el panel (Configuración ›
//    Correos), vive en admin_settings y nunca vuelve al navegador: solo
//    «configurado · …últimos 4».
//  · Sin secreto configurado el webhook responde 404 y la tienda solo
//    muestra «enviado».
// ─────────────────────────────────────────────────────────────

const K_SECRET = "resend_webhook_secret";
export const WEBHOOK_TOLERANCE_SEC = 5 * 60;

export const WEBHOOK_URL = "https://panel.liordark.com/api/resend/webhook";
const SECRET_RE = /^whsec_[A-Za-z0-9+/_-]{16,200}={0,2}$/;

export const getWebhookSecret = (): string => getAdminSetting(K_SECRET) || "";
export const isWebhookConfigured = (): boolean => !!getWebhookSecret();

export function webhookStatus(): { configured: boolean; tail: string; url: string } {
  const s = getWebhookSecret();
  return { configured: !!s, tail: s ? s.replace(/=+$/, "").slice(-4) : "", url: WEBHOOK_URL };
}

export function saveWebhookSecret(raw: string): void {
  const v = String(raw ?? "").trim();
  if (!v) { setAdminSetting(K_SECRET, ""); return; }
  if (!SECRET_RE.test(v)) throw new Error("Ese no es un secreto de Resend. Debe empezar con «whsec_».");
  setAdminSetting(K_SECRET, v);
}

/** Decodifica la parte base64 del secreto «whsec_…» (acepta también base64url). */
function secretKey(secret: string): Buffer {
  return Buffer.from(secret.replace(/^whsec_/, "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/** Firma Svix de un mensaje: base64(HMAC-SHA256(clave, `${id}.${timestamp}.${cuerpo}`)). Se exporta para las pruebas. */
export function svixSign(secret: string, id: string, timestamp: string, body: string): string {
  return crypto.createHmac("sha256", secretKey(secret)).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/** ¿La petición viene de Resend? Cuerpo CRUDO, cabeceras svix-*, firma válida y reciente. */
export function verifySvix(secret: string, headers: { id?: unknown; timestamp?: unknown; signature?: unknown }, body: string, nowMs = Date.now()): boolean {
  const id = String(headers.id ?? ""), ts = String(headers.timestamp ?? ""), sigHeader = String(headers.signature ?? "");
  if (!secret || !id || !/^\d{9,12}$/.test(ts) || !sigHeader) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > WEBHOOK_TOLERANCE_SEC) return false;
  const expected = Buffer.from(svixSign(secret, id, ts, body));
  let ok = false;
  for (const part of sigHeader.split(" ")) {
    const [ver, sig] = part.split(",");
    if (ver !== "v1" || !sig) continue;
    const got = Buffer.from(sig);
    if (got.length === expected.length && crypto.timingSafeEqual(got, expected)) ok = true; // sin cortar: tiempo constante
  }
  return ok;
}

// «suppressed»: Resend no lo envía porque esa dirección rebotó antes o marcó spam.
const EVENT_TYPES = new Set(["email.delivered", "email.bounced", "email.delivery_delayed", "email.complained", "email.suppressed", "email.failed"]);

/** Guarda el evento (solo id + tipo). Devuelve false si no interesa. */
export function recordResendEvent(payload: unknown): boolean {
  const p = payload as { type?: unknown; data?: { email_id?: unknown } } | null;
  const type = String(p?.type ?? "");
  const id = String(p?.data?.email_id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (!EVENT_TYPES.has(type) || !id) return false;
  db.prepare(`INSERT OR IGNORE INTO email_events (resend_id, type) VALUES (?, ?)`).run(id, type);
  return true;
}

export type DeliveryState = "sending" | "sent" | "delivered" | "bounced" | "delayed" | "blocked";

/**
 * Estado del ÚLTIMO correo de ese ticket de la tienda. Sin datos personales.
 * Sin webhook configurado nunca pasa de «sent».
 */
export function deliveryStateForTicket(ticket: string): DeliveryState {
  const ref = ticketRef(ticket);
  if (!ref) return "sending";
  const row = db.prepare(`SELECT ok, resend_id, to_hash FROM email_log WHERE ref = ? ORDER BY id DESC LIMIT 1`).get(ref) as { ok: number; resend_id: string; to_hash: string } | undefined;
  if (!row) return "sending";
  if (!row.ok) return "sending";
  if (!isWebhookConfigured() || !row.resend_id) return "sent";
  const types = new Set((db.prepare(`SELECT type FROM email_events WHERE resend_id = ?`).all(row.resend_id) as { type: string }[]).map(r => r.type));
  if (types.has("email.suppressed") || types.has("email.failed")) return "blocked";
  if (types.has("email.bounced")) return "bounced";
  if (types.has("email.delivered") || types.has("email.complained")) return "delivered";
  // Sin aviso todavía, pero esa dirección ya fue bloqueada por Resend hace poco: se avisa al toque.
  if (row.to_hash && addressRecentlySuppressed(row.to_hash)) return "blocked";
  if (types.has("email.delivery_delayed")) return "delayed";
  return "sent";
}

/** ¿Resend bloqueó (suppressed) esa dirección en los últimos 30 días? Por huella, sin direcciones. */
export function addressRecentlySuppressed(toHash: string): boolean {
  return !!db.prepare(`
    SELECT 1 FROM email_log l JOIN email_events e ON e.resend_id = l.resend_id
    WHERE l.to_hash = ? AND e.type IN ('email.suppressed', 'email.bounced') AND e.created_at >= datetime('now', '-30 days') LIMIT 1
  `).get(toHash);
}

/** Totales de 7 días por estado (por correo, no por evento repetido). */
export function deliveryTotals7d(): { delivered: number; bounced: number; delayed: number; complained: number; suppressed: number } {
  const rows = db.prepare(`SELECT type, COUNT(*) AS n FROM email_events WHERE created_at >= datetime('now', '-7 days') GROUP BY type`).all() as { type: string; n: number }[];
  const n = (t: string) => rows.find(r => r.type === t)?.n ?? 0;
  return { delivered: n("email.delivered"), bounced: n("email.bounced"), delayed: n("email.delivery_delayed"), complained: n("email.complained"), suppressed: n("email.suppressed") + n("email.failed") };
}
