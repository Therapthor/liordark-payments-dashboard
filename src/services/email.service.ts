import fs from "fs";
import crypto from "crypto";
import { Resend } from "resend";
import { env } from "../config/env";
import { db, ensureColumn } from "../db/db";
import { alertEmailFailure } from "./system-alerts.service";

// ─────────────────────────────────────────────────────────────
// CORREOS (Resend) — todos los correos al cliente salen por sendEmail().
//   · Sin RESEND_API_KEY no manda nada (no rompe los jobs) y queda anotado
//     como fallo «sin clave».
//   · Resend permite 2 envíos por segundo: todos los correos pasan por una
//     sola fila con ~0,6 s entre uno y otro, y los errores pasajeros
//     (límite, 5xx, red) se reintentan 2 veces.
//   · Cada resultado final queda en email_log (tipo + si salió o falló, SIN
//     direcciones) para el diagnóstico de Configuración › Correos. En los
//     logs tampoco se escriben direcciones. Solo cuando Resend RECHAZA la
//     dirección se guarda una huella con llave (to_hash, HMAC): no se puede
//     leer, pero permite reconocer a qué cliente pertenece comparándola con su
//     correo actual (Soportes › «Ver correos mal escritos»).
//   · Los logs nunca llevan direcciones ni asuntos (el correo de acceso lleva el
//     código en el asunto). Pruebas locales: fuera de producción y sin clave,
//     EMAIL_OUTBOX_FILE guarda cada correo (JSON por línea) en vez de enviarlo.
// ─────────────────────────────────────────────────────────────

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

/** «ana.perez@gmail.com» → «a***@gmail.com». */
export function maskEmail(email: string): string {
  const [user, domain] = String(email || "").trim().split("@");
  if (!user || !domain) return "***";
  return `${user[0]}***@${domain}`;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS email_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT    NOT NULL,
    ok         INTEGER NOT NULL,
    reason     TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_email_log_created ON email_log(created_at);
`);
ensureColumn("email_log", "to_hash", "to_hash TEXT NOT NULL DEFAULT ''");

/** Huella con llave de una dirección (no se puede revertir sin la llave del servidor). */
export function emailHash(email: string): string {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return "";
  return crypto.createHmac("sha256", "email-log:" + env.SESSION_SECRET).update(e).digest("hex").slice(0, 32);
}

/** Correos que Resend rechazó por dirección inválida (últimos `days` días), por huella: cuántos, de qué tipo y cuándo. */
export function rejectedAddressLog(days: number): Map<string, { lastAt: string; total: number; kinds: Map<string, number> }> {
  const out = new Map<string, { lastAt: string; total: number; kinds: Map<string, number> }>();
  const rows = db.prepare(`
    SELECT to_hash, kind, COUNT(*) AS n, MAX(created_at) AS last FROM email_log
    WHERE ok = 0 AND to_hash != '' AND reason LIKE 'rejected:validation%' AND created_at >= datetime('now', ?)
    GROUP BY to_hash, kind
  `).all(`-${Math.floor(days)} days`) as { to_hash: string; kind: string; n: number; last: string }[];
  for (const r of rows) {
    const cur = out.get(r.to_hash) ?? { lastAt: "", total: 0, kinds: new Map<string, number>() };
    cur.total += r.n;
    if (r.last > cur.lastAt) cur.lastAt = r.last;
    cur.kinds.set(r.kind, (cur.kinds.get(r.kind) ?? 0) + r.n);
    out.set(r.to_hash, cur);
  }
  return out;
}

export type EmailKind =
  | "purchase" | "welcome" | "pin_reset" | "reminder_3d" | "reminder_1d"
  | "account_replaced" | "password_changed" | "pin_changed" | "support_update" | "support_resolved"
  | "renewed" | "manguito" | "masivo" | "access_code" | "support_chat" | "other";

export const EMAIL_KIND_LABELS: Record<EmailKind, string> = {
  purchase: "Compra (datos de acceso)", welcome: "Bienvenida", pin_reset: "Restablecer PIN",
  reminder_3d: "Vencimiento · 3 días", reminder_1d: "Vencimiento · 1 día",
  account_replaced: "Cuenta nueva / cambio", password_changed: "Contraseña nueva", pin_changed: "PIN nuevo",
  support_update: "Soporte · avance", support_resolved: "Soporte · resuelto",
  renewed: "Renovación activa", manguito: "Manguito Pro", masivo: "Aviso masivo",
  access_code: "Código de acceso", support_chat: "Soporte · respuesta en el chat", other: "Otros",
};

export type SendEmailOptions = { kind?: EmailKind; text?: string };

function logResult(kind: EmailKind, ok: boolean, reason = "", to = ""): void {
  // La huella solo se guarda cuando Resend rechazó la dirección (para avisarle al cliente).
  const hash = !ok && /^rejected:/.test(reason) ? emailHash(to) : "";
  try { db.prepare(`INSERT INTO email_log (kind, ok, reason, to_hash) VALUES (?, ?, ?, ?)`).run(kind, ok ? 1 : 0, reason, hash); }
  catch { /* el registro nunca debe romper un envío */ }
}

export const isEmailConfigured = (): boolean => !!resend;

/** Correos de los últimos 7 días por tipo — solo totales. */
export function emailStatsLast7Days(): { configured: boolean; rows: { kind: string; label: string; sent: number; failed: number }[]; sent: number; failed: number } {
  try { db.prepare(`DELETE FROM email_log WHERE created_at < datetime('now', '-60 days')`).run(); } catch { /* no crítico */ }
  const rows = db.prepare(`
    SELECT kind, SUM(ok) AS sent, SUM(1 - ok) AS failed FROM email_log
    WHERE created_at >= datetime('now', '-7 days') GROUP BY kind ORDER BY (SUM(ok) + SUM(1 - ok)) DESC
  `).all() as { kind: string; sent: number; failed: number }[];
  return {
    configured: !!resend,
    rows: rows.map(r => ({ kind: r.kind, label: EMAIL_KIND_LABELS[r.kind as EmailKind] || r.kind, sent: r.sent, failed: r.failed })),
    sent: rows.reduce((s, r) => s + r.sent, 0),
    failed: rows.reduce((s, r) => s + r.failed, 0),
  };
}

// Quien no declara su tipo: se deduce del asunto (solo el de restablecer PIN, que sale de otro archivo).
function guessKind(subject: string): EmailKind {
  if (/Crea tu PIN nuevo/i.test(subject)) return "pin_reset";
  if (/Tu código de Liordark/i.test(subject)) return "access_code";
  return "other";
}

const MIN_GAP_MS = 600;
let chain: Promise<unknown> = Promise.resolve();
let lastSentAt = 0;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Cupo del plan de Resend agotado (diario o mensual): no sirve reintentar hasta que se renueve.
const QUOTA_RE = /quota/i;
function isTransient(err: any): boolean {
  if (QUOTA_RE.test(String(err?.name || ""))) return false;
  const code = Number(err?.statusCode);
  return code === 429 || code >= 500 || /rate_limit|application_error|internal_server_error|network|timeout/i.test(String(err?.name || ""));
}

// Último «cupo agotado» visto (día de Lima). Lo usa el masivo para no gastar el cupo
// que necesitan los códigos de acceso y las compras.
let quotaHit: { day: string; kind: string } | null = null;
const limaDay = (ms = Date.now()) => new Date(ms - 5 * 3600e3).toISOString().slice(0, 10);
export function emailQuotaHitToday(): { hit: boolean; kind: string } {
  return quotaHit && quotaHit.day === limaDay() ? { hit: true, kind: quotaHit.kind } : { hit: false, kind: "" };
}
/** Correos que salieron hoy (día de Lima), opcionalmente de un tipo. */
export function emailsSentToday(kind?: EmailKind): number {
  const since = new Date(Date.parse(limaDay() + "T05:00:00Z")).toISOString().replace("T", " ").slice(0, 19);
  const r = kind
    ? db.prepare(`SELECT COUNT(*) AS n FROM email_log WHERE ok = 1 AND kind = ? AND created_at >= ?`).get(kind, since)
    : db.prepare(`SELECT COUNT(*) AS n FROM email_log WHERE ok = 1 AND created_at >= ?`).get(since);
  return Number((r as { n: number } | undefined)?.n ?? 0);
}

async function attemptSend(to: string, subject: string, html: string, text?: string): Promise<{ ok: boolean; transient: boolean; reason: string }> {
  try {
    const { error } = await resend!.emails.send({ from: env.RESEND_FROM_EMAIL, to, subject, html, ...(text ? { text } : {}) });
    if (error) {
      // Solo el nombre del error de Resend (ej. daily_quota_exceeded): nunca direcciones ni textos.
      const name = String((error as any)?.name || (error as any)?.statusCode || "error").replace(/[^a-z0-9_]/gi, "").slice(0, 40);
      if (QUOTA_RE.test(name)) quotaHit = { day: limaDay(), kind: name };
      return { ok: false, transient: isTransient(error), reason: "rejected:" + name };
    }
    return { ok: true, transient: false, reason: "" };
  } catch {
    return { ok: false, transient: true, reason: "error" };
  }
}

async function deliver(to: string, subject: string, html: string, kind: EmailKind, text?: string): Promise<boolean> {
  if (!resend) {
    const outbox = env.NODE_ENV !== "production" ? process.env.EMAIL_OUTBOX_FILE : "";
    if (outbox) {
      try { fs.appendFileSync(outbox, JSON.stringify({ to, subject, html, kind }) + "\n"); logResult(kind, true); return true; }
      catch { /* se avisa abajo */ }
    }
    console.warn(`⚠️ RESEND_API_KEY no configurado — correo «${kind}» no enviado`);
    logResult(kind, false, "no_key");
    if (env.NODE_ENV === "production") alertEmailFailure(EMAIL_KIND_LABELS[kind] || kind, "no_key");
    return false;
  }
  let last = { ok: false, transient: false, reason: "error" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = lastSentAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSentAt = Date.now();
    last = await attemptSend(to, subject, html, text);
    if (last.ok) { logResult(kind, true); return true; }
    if (!last.transient || attempt === 2) break;
    await sleep(attempt === 0 ? 2000 : 5000);
  }
  console.error(`⚠️ Correo «${kind}» no salió (${last.reason})`);
  logResult(kind, false, last.reason, to);
  alertEmailFailure(EMAIL_KIND_LABELS[kind] || kind, last.reason);
  return false;
}

/** Nunca lanza error: devuelve false si no salió. */
export function sendEmail(to: string, subject: string, html: string, opts: SendEmailOptions = {}): Promise<boolean> {
  const kind = opts.kind || guessKind(subject);
  const run = chain.then(() => deliver(to, subject, html, kind, opts.text));
  chain = run.catch(() => {});
  return run.catch(() => false);
}
