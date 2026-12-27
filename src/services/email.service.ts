import fs from "fs";
import crypto from "crypto";
import { Resend } from "resend";
import { env } from "../config/env";
import { db, ensureColumn } from "../db/db";
import { alertEmailFailure } from "./system-alerts.service";
import { htmlToText } from "./email-text";

// ─────────────────────────────────────────────────────────────
// CORREOS (Resend) — todos los correos al cliente salen por sendEmail().
//   · Sin RESEND_API_KEY no manda nada (no rompe los jobs) y queda anotado
//     como fallo «sin clave».
//   · Resend permite 2 envíos por segundo: todos los correos pasan por una
//     sola fila con ~0,6 s entre uno y otro, y los errores pasajeros
//     (límite, 5xx, red) se reintentan 2 veces (el reintento espera su turno
//     sin frenar a los demás).
//   · La fila tiene PRIORIDAD: código de acceso, restablecer PIN, compra y
//     bienvenida salen siempre antes que el masivo, los recordatorios y los
//     avisos (un código vale 10 min: no puede esperar detrás de cientos).
//   · Todo correo lleva también versión de texto plano (se genera del HTML
//     si quien lo manda no la da): mejora la bandeja de Gmail.
//   · Se guarda el id que devuelve Resend (resend_id) y, para los códigos de
//     la tienda, una huella del ticket (ref): permiten mostrarle al cliente si
//     su correo llegó o rebotó (webhook, ver resend-webhook.service.ts).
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
ensureColumn("email_log", "resend_id", "resend_id TEXT NOT NULL DEFAULT ''");
ensureColumn("email_log", "ref", "ref TEXT NOT NULL DEFAULT ''");
// Eventos de entrega que avisa Resend (webhook): solo id del correo y tipo, sin direcciones ni asuntos.
db.exec(`
  CREATE TABLE IF NOT EXISTS email_events (
    resend_id  TEXT NOT NULL,
    type       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (resend_id, type)
  );
  CREATE INDEX IF NOT EXISTS idx_email_events_created ON email_events(created_at);
  CREATE INDEX IF NOT EXISTS idx_email_log_resend ON email_log(resend_id) WHERE resend_id != '';
  CREATE INDEX IF NOT EXISTS idx_email_log_ref ON email_log(ref) WHERE ref != '';
`);

/** Huella con llave de un ticket de la tienda (el ticket nunca se guarda en claro aquí). */
export function ticketRef(ticket: string): string {
  const t = String(ticket || "");
  if (!t) return "";
  return crypto.createHmac("sha256", "email-ref:" + env.SESSION_SECRET).update(t).digest("hex").slice(0, 32);
}

/** Huella con llave de una dirección (no se puede revertir sin la llave del servidor). */
export function emailHash(email: string): string {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return "";
  return crypto.createHmac("sha256", "email-log:" + env.SESSION_SECRET).update(e).digest("hex").slice(0, 32);
}

/** Correos que Resend rechazó por dirección inválida (últimos `days` días), por huella: cuántos, de qué tipo y cuándo. */
export function rejectedAddressLog(days: number): Map<string, { lastAt: string; total: number; kinds: Map<string, number> }> {
  const out = new Map<string, { lastAt: string; total: number; kinds: Map<string, number> }>();
  // Rechazados al enviar (dirección inválida) + los que Resend bloqueó o rebotaron después (aviso del webhook).
  const rows = db.prepare(`
    SELECT to_hash, kind, COUNT(*) AS n, MAX(created_at) AS last FROM (
      SELECT to_hash, kind, created_at FROM email_log
      WHERE ok = 0 AND to_hash != '' AND reason LIKE 'rejected:validation%' AND created_at >= datetime('now', ?)
      UNION ALL
      SELECT l.to_hash, l.kind, e.created_at FROM email_log l JOIN email_events e ON e.resend_id = l.resend_id
      WHERE l.to_hash != '' AND e.type IN ('email.suppressed', 'email.bounced', 'email.failed') AND e.created_at >= datetime('now', ?)
    ) GROUP BY to_hash, kind
  `).all(`-${Math.floor(days)} days`, `-${Math.floor(days)} days`) as { to_hash: string; kind: string; n: number; last: string }[];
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
  | "renewed" | "manguito" | "masivo" | "promo" | "access_code" | "support_chat" | "stock_alert" | "live_reminder" | "claim" | "notice" | "other";

export const EMAIL_KIND_LABELS: Record<EmailKind, string> = {
  purchase: "Compra (datos de acceso)", welcome: "Bienvenida", pin_reset: "Restablecer PIN",
  reminder_3d: "Vencimiento · 3 días", reminder_1d: "Vencimiento · 1 día",
  account_replaced: "Cuenta nueva / cambio", password_changed: "Contraseña nueva", pin_changed: "PIN nuevo",
  support_update: "Soporte · avance", support_resolved: "Soporte · resuelto",
  renewed: "Renovación activa", manguito: "Manguito Pro", masivo: "Aviso masivo", promo: "Promociones",
  access_code: "Código de acceso", support_chat: "Soporte · respuesta en el chat", stock_alert: "Aviso de stock", live_reminder: "Recordatorio de directo", claim: "Libro de Reclamaciones", notice: "Mensaje del panel", other: "Otros",
};

/** `ref`: ticket de la tienda al que pertenece el correo (solo se guarda su huella). */
export type SendEmailOptions = { kind?: EmailKind; text?: string; ref?: string | undefined; headers?: Record<string, string> };

function logResult(kind: EmailKind, ok: boolean, reason = "", to = "", resendId = "", ref = ""): void {
  // La huella (HMAC, no reversible) permite reconocer al cliente sin guardar su dirección.
  const hash = (!ok && /^rejected:/.test(reason)) || (ok && resendId) ? emailHash(to) : "";
  try {
    db.prepare(`INSERT INTO email_log (kind, ok, reason, to_hash, resend_id, ref) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(kind, ok ? 1 : 0, reason, hash, resendId, ref ? ticketRef(ref) : "");
  } catch { /* el registro nunca debe romper un envío */ }
}

export const isEmailConfigured = (): boolean => !!resend;

/** Correos de los últimos 7 días por tipo — solo totales. */
export function emailStatsLast7Days(): { configured: boolean; rows: { kind: string; label: string; sent: number; failed: number }[]; sent: number; failed: number } {
  try {
    db.prepare(`DELETE FROM email_log WHERE created_at < datetime('now', '-60 days')`).run();
    db.prepare(`DELETE FROM email_events WHERE created_at < datetime('now', '-60 days')`).run();
  } catch { /* no crítico (email_events nace en resend-webhook.service) */ }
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

const MIN_GAP_MS = Number(process.env.EMAIL_MIN_GAP_MS) > 0 && env.NODE_ENV !== "production" ? Number(process.env.EMAIL_MIN_GAP_MS) : 600;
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

async function attemptSend(to: string, subject: string, html: string, text: string, headers?: Record<string, string>): Promise<{ ok: boolean; transient: boolean; reason: string; id: string }> {
  try {
    const { data, error } = await resend!.emails.send({ from: env.RESEND_FROM_EMAIL, to, subject, html, text, ...(headers ? { headers } : {}) });
    if (error) {
      // Solo el nombre del error de Resend (ej. daily_quota_exceeded): nunca direcciones ni textos.
      const name = String((error as any)?.name || (error as any)?.statusCode || "error").replace(/[^a-z0-9_]/gi, "").slice(0, 40);
      if (QUOTA_RE.test(name)) quotaHit = { day: limaDay(), kind: name };
      return { ok: false, transient: isTransient(error), reason: "rejected:" + name, id: "" };
    }
    return { ok: true, transient: false, reason: "", id: String((data as any)?.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) };
  } catch {
    return { ok: false, transient: true, reason: "error", id: "" };
  }
}

// ── Fila con prioridad ──
// Los correos que el cliente espera con el celular en la mano pasan delante de
// todo lo demás. Dentro de cada grupo, orden de llegada.
const HIGH_PRIORITY: ReadonlySet<EmailKind> = new Set<EmailKind>(["access_code", "pin_reset", "purchase", "welcome"]);

type Job = {
  to: string; subject: string; html: string; text: string; kind: EmailKind; ref: string; headers?: Record<string, string> | undefined;
  high: boolean; seq: number; attempt: number; notBefore: number; resolve: (ok: boolean) => void;
};
const queue: Job[] = [];
let seqCounter = 0;
let pumping = false;

function pickNext(now: number): Job | undefined {
  let best: Job | undefined;
  for (const j of queue) {
    if (j.notBefore > now) continue;
    if (!best || (j.high && !best.high) || (j.high === best.high && j.seq < best.seq)) best = j;
  }
  return best;
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      // El ritmo de Resend manda: se espera ANTES de elegir, así lo urgente que llegue
      // durante la espera se adelanta a todo lo demás.
      const gap = lastSentAt + MIN_GAP_MS - Date.now();
      if (gap > 0) await sleep(gap);
      const now = Date.now();
      const job = pickNext(now);
      if (!job) { // todos esperando su reintento
        await sleep(Math.max(20, Math.min(...queue.map(j => j.notBefore)) - now));
        continue;
      }
      queue.splice(queue.indexOf(job), 1);
      lastSentAt = Date.now();
      const r = await attemptSend(job.to, job.subject, job.html, job.text, job.headers);
      if (r.ok) { logResult(job.kind, true, "", job.to, r.id, job.ref); job.resolve(true); continue; }
      if (r.transient && job.attempt < 2) {
        // Reintento a los 2 s y luego a los 5 s, sin frenar a los demás.
        job.attempt++;
        job.notBefore = Date.now() + (job.attempt === 1 ? 2000 : 5000);
        queue.push(job);
        continue;
      }
      console.error(`⚠️ Correo «${job.kind}» no salió (${r.reason})`);
      logResult(job.kind, false, r.reason, job.to, "", job.ref);
      alertEmailFailure(EMAIL_KIND_LABELS[job.kind] || job.kind, r.reason);
      job.resolve(false);
    }
  } finally {
    pumping = false;
    if (queue.length) void pump();
  }
}

/** Para pruebas: cuántos correos esperan turno. */
export const emailQueueLength = (): number => queue.length;

function deliver(to: string, subject: string, html: string, kind: EmailKind, text: string, ref: string, headers?: Record<string, string>): Promise<boolean> {
  if (!resend) {
    const outbox = env.NODE_ENV !== "production" ? process.env.EMAIL_OUTBOX_FILE : "";
    if (outbox) {
      try {
        fs.appendFileSync(outbox, JSON.stringify({ to, subject, html, text, kind, headers }) + "\n");
        logResult(kind, true, "", to, "local_" + crypto.randomBytes(6).toString("hex"), ref);
        return Promise.resolve(true);
      } catch { /* se avisa abajo */ }
    }
    console.warn(`⚠️ RESEND_API_KEY no configurado — correo «${kind}» no enviado`);
    logResult(kind, false, "no_key");
    if (env.NODE_ENV === "production") alertEmailFailure(EMAIL_KIND_LABELS[kind] || kind, "no_key");
    return Promise.resolve(false);
  }
  return new Promise<boolean>(resolve => {
    queue.push({ to, subject, html, text, kind, ref, headers, high: HIGH_PRIORITY.has(kind), seq: ++seqCounter, attempt: 0, notBefore: 0, resolve });
    void pump();
  });
}

/** Nunca lanza error: devuelve false si no salió. */
export function sendEmail(to: string, subject: string, html: string, opts: SendEmailOptions = {}): Promise<boolean> {
  const kind = opts.kind || guessKind(subject);
  let text = opts.text;
  if (!text) { try { text = htmlToText(html); } catch { text = ""; } }
  return deliver(to, subject, html, kind, text || subject, opts.ref || "", opts.headers).catch(() => false);
}
