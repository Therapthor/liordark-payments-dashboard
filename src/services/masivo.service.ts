import { db } from "../db/db";
import { getAdminSetting, setAdminSetting, isPhoneBlocked } from "../db/security.repository";
import { isSafeEmail } from "../utils/email.util";
import { sendEmail, isEmailConfigured } from "./email.service";
import { mangoEmail, para, esc, STORE_URL } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// 📣 PRIMER MASIVO (Pagos › Renovaciones) — aviso de UNA sola vez: el número
// de WhatsApp ya no existe, compras y soporte solo en liordark.com y que
// registren su correo. Por regla del dueño, solo campanita y correo.
//   · Campanita: a todos los clientes de la tienda (y mayoristas si se marca).
//   · Correo: a quien tenga uno guardado, sin repetir direcciones, en
//     segundo plano, de a uno (≤ 2 por segundo, ver email.service.ts), con
//     reintento de los fallos y pausa automática si fallan 5 seguidos.
//   · El avance vive en SQLite: sobrevive a recargar la página y a reiniciar
//     el servidor. Al terminar queda bloqueado para siempre.
//   · En los logs solo totales, nunca direcciones.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS masivo_recipients (
    email     TEXT PRIMARY KEY,           -- en minúsculas: una dirección no se repite
    status    TEXT NOT NULL DEFAULT 'pending', -- pending | sending | sent | failed
    attempts  INTEGER NOT NULL DEFAULT 0
  );
`);

const STATE_KEY = "masivo_state";
const NOTICE_PLATFORM = "LIORDARK"; // la campanita pide una «plataforma»; esta no abre ninguna tarjeta
const CONSECUTIVE_FAILS_TO_PAUSE = 5;
const MAX_ATTEMPTS = 2; // 1 vuelta + 1 reintento al final de la cola (cada envío ya reintenta pasajeros por dentro)

export type MasivoState = {
  status: "idle" | "running" | "paused" | "done";
  subject: string; message: string; includeWholesalers: boolean;
  startedAt: string | null; finishedAt: string | null;
  notified: number; wholesalersNotified: number; emailTotal: number;
  pauseReason: string;
};

const EMPTY: MasivoState = {
  status: "idle", subject: "", message: "", includeWholesalers: false, startedAt: null, finishedAt: null,
  notified: 0, wholesalersNotified: 0, emailTotal: 0, pauseReason: "",
};

export function getMasivoState(): MasivoState {
  try { return { ...EMPTY, ...JSON.parse(getAdminSetting(STATE_KEY) || "{}") }; } catch { return { ...EMPTY }; }
}
function saveState(patch: Partial<MasivoState>): MasivoState {
  const s = { ...getMasivoState(), ...patch };
  setAdminSetting(STATE_KEY, JSON.stringify(s));
  return s;
}

export const DEFAULT_SUBJECT = "Importante: ya no atendemos por WhatsApp, ahora en liordark.com";
export const DEFAULT_MESSAGE =
`Hola 👋 Te escribimos para contarte algo importante: nuestro número de WhatsApp ya no está disponible.

Desde ahora las compras y el soporte se hacen únicamente en liordark.com: ahí compras, renuevas y, si algo falla, nos escribes por Soporte (el chat de la web) y te ayudamos.

Para que no te pierdas ningún aviso (renovaciones, cambios de cuenta, respuestas de soporte), entra a «Mis cuentas» y registra o confirma tu correo.

¡Gracias por tu confianza! 🥭`;

// ── Público ──

function last9(p: string): string { return String(p || "").replace(/\D/g, "").slice(-9); }

type Audience = { customers: { phone: string; email: string }[]; wholesalers: { id: number; phone: string }[]; emails: string[] };

function audience(includeWholesalers: boolean): Audience {
  const customers = (db.prepare(`SELECT phone, email FROM customers`).all() as { phone: string; email: string }[])
    .filter(c => !isPhoneBlocked(c.phone));
  const wholesalers = includeWholesalers
    ? (db.prepare(`SELECT id, phone FROM wholesalers WHERE status != 'disabled'`).all() as { id: number; phone: string }[])
    : [];
  const set = new Set<string>();
  const add = (e: string) => { const k = String(e || "").trim().toLowerCase(); if (k && isSafeEmail(k)) set.add(k); };
  for (const c of customers) add(c.email);
  // Los mayoristas no tienen correo propio: si también son clientes de la tienda, se usa el de su cuenta.
  if (wholesalers.length) {
    const byPhone = new Map(customers.map(c => [last9(c.phone), c.email]));
    for (const w of wholesalers) add(byPhone.get(last9(w.phone)) || "");
  }
  return { customers, wholesalers, emails: [...set] };
}

export function audienceCounts() {
  const base = audience(false), withW = audience(true);
  return {
    customers: base.customers.length,
    customersWithEmail: base.emails.length,
    wholesalers: withW.wholesalers.length,
    emailsWithWholesalers: withW.emails.length,
  };
}

export function renderMasivoEmail(subject: string, message: string): { html: string; text: string } {
  const body = message.split(/\n{2,}/).map(t => t.trim()).filter(Boolean)
    .map(t => para(esc(t).replace(/\n/g, "<br>"))).join("");
  const html = mangoEmail({
    preheader: "Ahora todo se hace en liordark.com",
    kicker: "Aviso importante",
    title: subject,
    body,
    cta: { label: "Ir a liordark.com", url: STORE_URL },
  });
  const text = `${subject}\n\n${message.trim()}\n\nEntra aquí: ${STORE_URL}\n\nManguitope · liordark.com`;
  return { html, text };
}

export function masivoProgress() {
  const rows = db.prepare(`SELECT status, COUNT(*) AS n FROM masivo_recipients GROUP BY status`).all() as { status: string; n: number }[];
  const n = (s: string) => rows.find(r => r.status === s)?.n ?? 0;
  return { sent: n("sent"), failed: n("failed"), pending: n("pending") + n("sending"), total: rows.reduce((a, r) => a + r.n, 0) };
}

export function masivoOverview() {
  const state = getMasivoState();
  return {
    state, progress: masivoProgress(),
    counts: state.status === "idle" ? audienceCounts() : null,
    emailConfigured: isEmailConfigured(),
    defaults: { subject: DEFAULT_SUBJECT, message: DEFAULT_MESSAGE },
  };
}

export function validateDraft(subjectRaw: unknown, messageRaw: unknown): { subject: string; message: string } | { error: string } {
  const subject = String(subjectRaw ?? "").replace(/\s+/g, " ").trim();
  const message = String(messageRaw ?? "").replace(/\r/g, "").trim();
  if (subject.length < 5 || subject.length > 150) return { error: "El asunto debe tener entre 5 y 150 caracteres." };
  if (message.length < 20 || message.length > 2000) return { error: "El mensaje debe tener entre 20 y 2000 caracteres." };
  return { subject, message };
}

/** Arranca el envío. Solo una vez en la vida: si ya se usó, devuelve error. */
export function startMasivo(subject: string, message: string, includeWholesalers: boolean): { error: string } | { ok: true } {
  if (getMasivoState().status !== "idle") return { error: "El primer masivo ya se usó: no se puede enviar de nuevo." };
  if (!isEmailConfigured()) return { error: "Falta configurar el servicio de correo (Resend): sin eso no saldrían los correos y el masivo es de una sola vez." };
  const a = audience(includeWholesalers);
  const insNotif = db.prepare(`INSERT INTO customer_notifications (client_phone, type, platform, account_email, message) VALUES (?, 'aviso', ?, '', ?)`);
  const insWNotif = db.prepare(`INSERT INTO wholesaler_notifications (wholesaler_id, type, platform, account_email, message) VALUES (?, 'aviso', ?, '', ?)`);
  const insRec = db.prepare(`INSERT OR IGNORE INTO masivo_recipients (email) VALUES (?)`);
  db.transaction(() => {
    // Revisión dentro de la transacción: dos clics seguidos no pueden arrancar dos veces.
    if (getMasivoState().status !== "idle") throw new Error("ya usado");
    for (const c of a.customers) insNotif.run(last9(c.phone), NOTICE_PLATFORM, message);
    for (const w of a.wholesalers) insWNotif.run(w.id, NOTICE_PLATFORM, message);
    for (const e of a.emails) insRec.run(e);
    saveState({
      status: "running", subject, message, includeWholesalers,
      startedAt: new Date().toISOString(), finishedAt: null,
      notified: a.customers.length, wholesalersNotified: a.wholesalers.length, emailTotal: a.emails.length, pauseReason: "",
    });
  })();
  console.log(`📣 Primer masivo: campanita a ${a.customers.length} clientes y ${a.wholesalers.length} mayoristas; ${a.emails.length} correos en cola`);
  startWorker();
  return { ok: true };
}

export function pauseMasivo(): { error: string } | { ok: true } {
  if (getMasivoState().status !== "running") return { error: "No hay un envío en marcha." };
  saveState({ status: "paused", pauseReason: "Pausado por ti." });
  return { ok: true };
}

export function resumeMasivo(): { error: string } | { ok: true } {
  if (getMasivoState().status !== "paused") return { error: "El envío no está en pausa." };
  saveState({ status: "running", pauseReason: "" });
  startWorker();
  return { ok: true };
}

// ── Envío en segundo plano (de a uno; email.service ya espacia ≥ 0,6 s) ──

let working = false;
let consecutiveFails = 0;

export function resumeMasivoOnBoot(): void {
  // Lo que quedó «enviando» al reiniciar no se sabe si salió: no se reintenta (evita duplicar).
  db.prepare(`UPDATE masivo_recipients SET status = 'failed', attempts = 99 WHERE status = 'sending'`).run();
  if (getMasivoState().status === "running") startWorker();
}

function finish(): void {
  const p = masivoProgress();
  saveState({ status: "done", finishedAt: new Date().toISOString(), pauseReason: "" });
  console.log(`📣 Primer masivo terminado: ${p.sent} correos enviados, ${p.failed} fallidos`);
}

function startWorker(): void {
  if (working) return;
  working = true;
  consecutiveFails = 0;
  void loop();
}

async function loop(): Promise<void> {
  try {
    while (getMasivoState().status === "running") {
      const next = db.prepare(`SELECT email FROM masivo_recipients WHERE status = 'pending' ORDER BY attempts, rowid LIMIT 1`).get() as { email: string } | undefined;
      if (!next) { finish(); return; }
      const state = getMasivoState();
      db.prepare(`UPDATE masivo_recipients SET status = 'sending' WHERE email = ?`).run(next.email);
      const { html, text } = renderMasivoEmail(state.subject, state.message);
      const ok = await sendEmail(next.email, state.subject, html, { kind: "masivo", text });
      if (ok) {
        db.prepare(`UPDATE masivo_recipients SET status = 'sent', attempts = attempts + 1 WHERE email = ?`).run(next.email);
        consecutiveFails = 0;
      } else {
        db.prepare(`UPDATE masivo_recipients SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'pending' END WHERE email = ?`).run(MAX_ATTEMPTS, next.email);
        if (++consecutiveFails >= CONSECUTIVE_FAILS_TO_PAUSE) {
          saveState({ status: "paused", pauseReason: `Se pausó solo: fallaron ${CONSECUTIVE_FAILS_TO_PAUSE} correos seguidos. Revisa Configuración › Correos y reanuda.` });
          console.warn("📣 Primer masivo pausado: fallos seguidos");
          return;
        }
      }
    }
  } catch (err: any) {
    console.error("⚠️ Primer masivo:", err?.message);
    try { saveState({ status: "paused", pauseReason: "Se pausó por un error inesperado. Reanuda cuando quieras." }); } catch { /* sin más */ }
  } finally {
    working = false;
  }
}
