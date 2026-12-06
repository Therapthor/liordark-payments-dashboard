import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { listExpiringClientsForDate, markSmsReminderSent, limaTodayISOLocal, addDaysISOLocal } from "../db/access.repository";
import {
  startSmsReminderRun, recordSmsReminderCounts, finishSmsReminderRun, logSmsReminderResult,
} from "../db/sms-reminder-runs.repository";
import { createSystemIncident } from "../db/support-tickets.repository";
import { sendSmsQuiet } from "./sms.service";
import { isInternalPhone } from "../utils/phone.util";
import { alertSmsFailure } from "./system-alerts.service";
import { emitDashboardEvent } from "../utils/live-events.util";

// ─────────────────────────────────────────────────────────────
// SMS AUTOMÁTICOS DE VENCIMIENTO (pedido del dueño, dic-2026):
//   - Todos los días a las 6:00 am (Lima), solos.
//   - A quien le quedan 3 días y a quien le queda 1 día (vence mañana).
//   - Un SMS por celular y etapa (si tiene 2 cuentas que vencen el mismo
//     día, recibe uno solo). Nunca a clientes de mayoristas ni combos
//     (mismo filtro que la lista de «Avisos a clientes»).
//   - Texto corto y editable en el panel (Renovaciones › Avisos a clientes);
//     {cuando} = «en 3 días» o «mañana».
//   - Al terminar avisa en Soportes › ⚙️ Sistema (y Telegram): cuántos
//     salieron, cuántos fallaron y por qué (sin números de clientes).
// ─────────────────────────────────────────────────────────────

const K = { enabled: "sms_auto_enabled", template: "sms_auto_template", lastRun: "sms_auto_last_run", announced: "sms_auto_announced_v1" };
export const SMS_AUTO_STAGES = [3, 1] as const;
export const SMS_AUTO_HOUR_LIMA = 6;

/** Las 5 propuestas (todas caben en 1 SMS con «en 3 días» y con «mañana»). */
export const SMS_AUTO_PROPOSALS = [
  "¡Manguito! ⏰🥭 Tu suscripción vence {cuando}. Renueva en liordark.com",
  "¡Soy Manguito! 🥭 Tu cuenta vence {cuando}. liordark.com/renovar",
  "Manguito 🥭 te avisa: tu cuenta vence {cuando}. Renueva: liordark.com",
  "🥭 ¡Hola! Manguito aquí: tu cuenta vence {cuando} ⏰ liordark.com",
  "¡Hola, soy Manguito! Tu cuenta vence {cuando}. Renueva en liordark.com/renovar y sigue viendo sin cortes.",
];
const DEFAULT_TEMPLATE = SMS_AUTO_PROPOSALS[0]!;

export function smsAutoEnabled(): boolean { return getAdminSetting(K.enabled) !== "0"; }
export function smsAutoTemplate(): string { return (getAdminSetting(K.template) || "").trim() || DEFAULT_TEMPLATE; }

export function saveSmsAutoConfig(input: { enabled?: unknown; template?: unknown }): { ok: true } | { ok: false; message: string } {
  if (input.template !== undefined) {
    const t = String(input.template ?? "").replace(/\s+/g, " ").trim();
    if (t.length < 10) return { ok: false, message: "Escribe el mensaje (mínimo 10 letras)." };
    if (t.length > 300) return { ok: false, message: "Es muy largo: máximo 300 letras." };
    if (/\d{8,}/.test(t)) return { ok: false, message: "No pongas números de celular en el mensaje." };
    setAdminSetting(K.template, t);
  }
  if (input.enabled !== undefined) setAdminSetting(K.enabled, input.enabled ? "1" : "0");
  return { ok: true };
}

// ── Codificación: GSM-7 (160 por SMS) o Unicode (70) ──
const GSM_CHARS = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";
const isGsm = (t: string) => [...t].every(c => GSM_CHARS.includes(c) || GSM_EXT.includes(c));

/** Tildes que no existen en GSM-7 → sin tilde (si el texto no lleva emojis,
 *  así entra en 160 y no en 70; con emojis ya es Unicode y se dejan). */
function gsmFriendly(t: string): string {
  const stripped = t.replace(/[áíóúÁÍÓÚ]/g, c => c.normalize("NFD")[0]!);
  return isGsm(stripped) ? stripped : t;
}

export function smsSegments(text: string): { encoding: "GSM" | "Unicode"; length: number; sms: number } {
  if (isGsm(text)) {
    const n = [...text].reduce((s, c) => s + (GSM_EXT.includes(c) ? 2 : 1), 0);
    return { encoding: "GSM", length: n, sms: n <= 160 ? 1 : Math.ceil(n / 153) };
  }
  const n = text.length; // unidades UTF-16 (un emoji cuenta 2)
  return { encoding: "Unicode", length: n, sms: n <= 70 ? 1 : Math.ceil(n / 67) };
}

export function renderSmsAuto(template: string, daysLeft: number): string {
  const cuando = daysLeft <= 1 ? "mañana" : `en ${daysLeft} días`;
  return gsmFriendly(template.replace(/\{cuando\}/g, cuando).replace(/\{dias\}/g, String(daysLeft)).replace(/\s+/g, " ").trim());
}

// ── Quién ya recibió cada etapa (una vez por vencimiento) ──
function alreadySent(profileId: number, expiresOn: string, stage: number): boolean {
  return !!db.prepare(`SELECT 1 FROM sms_auto_sent WHERE profile_id = ? AND expires_on = ? AND stage = ?`).get(profileId, expiresOn, stage);
}
function markSent(profileId: number, expiresOn: string, stage: number): void {
  db.prepare(`INSERT OR IGNORE INTO sms_auto_sent (profile_id, expires_on, stage) VALUES (?, ?, ?)`).run(profileId, expiresOn, stage);
}

// Solo celulares de Perú (mismo criterio que el envío a mano).
const validPhone = (p: string) => { const d = p.replace(/\D/g, ""); return !isInternalPhone(d) && (d.length === 9 || (d.length === 11 && d.startsWith("51"))); };
const normPhone = (p: string) => { const d = p.replace(/\D/g, ""); return d.length === 9 ? "51" + d : d; };
const scrub = (s: string) => String(s || "").replace(/\d{6,}/g, "(número)").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "(correo)").slice(0, 160);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export type SmsAutoStageResult = { stage: number; date: string; sent: number; failed: number; skipped: number; invalid: number };
export type SmsAutoRunResult = {
  ran: boolean; reason?: string; today: string; stages: SmsAutoStageResult[];
  sent: number; failed: number; smsUnits: number; errors: { error: string; n: number }[];
};

let running = false;

/** Corre las dos etapas (3 días y 1 día). `send` se inyecta en pruebas. */
export async function runSmsAutoReminders(opts: { force?: boolean; send?: typeof sendSmsQuiet; gapMs?: number } = {}): Promise<SmsAutoRunResult> {
  const today = limaTodayISOLocal();
  const base: SmsAutoRunResult = { ran: false, today, stages: [], sent: 0, failed: 0, smsUnits: 0, errors: [] };
  if (!smsAutoEnabled() && !opts.force) return { ...base, reason: "apagado" };
  if (running) return { ...base, reason: "ya está corriendo" };
  running = true;
  const send = opts.send ?? sendSmsQuiet;
  const gap = opts.gapMs ?? 300;
  const template = smsAutoTemplate();
  const errors = new Map<string, number>();
  const res: SmsAutoRunResult = { ...base, ran: true };
  try {
    startSmsReminderRun(today);
    for (const stage of SMS_AUTO_STAGES) {
      const date = addDaysISOLocal(today, stage);
      const st: SmsAutoStageResult = { stage, date, sent: 0, failed: 0, skipped: 0, invalid: 0 };
      const groups = new Map<string, { profileId: number; platform: string }[]>();
      for (const c of listExpiringClientsForDate(date)) {
        if (!validPhone(c.clientPhone)) { st.invalid++; continue; }
        if (alreadySent(c.profileId, date, stage)) { st.skipped++; continue; }
        const k = normPhone(c.clientPhone);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push({ profileId: c.profileId, platform: c.platform });
      }
      const text = renderSmsAuto(template, stage);
      const units = smsSegments(text).sms;
      for (const [phone, accounts] of groups) {
        const r = await send(phone, text);
        const platforms = [...new Set(accounts.map(a => a.platform))].join(", ");
        if (r.ok) {
          st.sent++; res.smsUnits += units;
          for (const a of accounts) { markSent(a.profileId, date, stage); markSmsReminderSent(a.profileId); }
          logSmsReminderResult({ runDate: today, clientPhone: phone, platforms: `${platforms} · ${stage === 1 ? "1 día" : `${stage} días`}`, status: "sent", messageId: r.messageId });
        } else {
          st.failed++;
          const e = scrub(r.error);
          errors.set(e, (errors.get(e) ?? 0) + 1);
          logSmsReminderResult({ runDate: today, clientPhone: phone, platforms: `${platforms} · ${stage === 1 ? "1 día" : `${stage} días`}`, status: "failed", error: r.error });
        }
        recordSmsReminderCounts(today, r.ok ? 1 : 0, r.ok ? 0 : 1);
        if (gap) await sleep(gap);
      }
      res.stages.push(st);
    }
    res.sent = res.stages.reduce((s, x) => s + x.sent, 0);
    res.failed = res.stages.reduce((s, x) => s + x.failed, 0);
    res.errors = [...errors.entries()].map(([error, n]) => ({ error, n })).sort((a, b) => b.n - a.n);
    finishSmsReminderRun(today, res.failed > 0 ? "incomplete" : "complete");
    setAdminSetting(K.lastRun, JSON.stringify({ at: new Date().toISOString(), today, sent: res.sent, failed: res.failed, smsUnits: res.smsUnits, stages: res.stages }));
    // Un motivo conocido (sin saldo, sin clave) también deja su alerta propia.
    if (res.errors[0]) alertSmsFailure(res.errors[0].error);
    reportRun(res);
    return res;
  } catch (err: any) {
    const msg = scrub(err?.message || String(err));
    try { finishSmsReminderRun(today, "incomplete"); } catch { /* sin corrida */ }
    notice("SMS", `📱 SMS de las 6 am NO se pudieron enviar (${dmy(today)})`, `Falló el envío automático: ${msg}.\nRevisa Renovaciones › Avisos a clientes y avísame si se repite.`, false);
    return { ...res, reason: msg };
  } finally {
    running = false;
  }
}

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function notice(area: string, title: string, details: string, resolved: boolean): void {
  try {
    const t = createSystemIncident(title, details, area);
    if (!t) return;
    // Informativo (todo salió bien): queda en el historial de ⚙️ Sistema ya resuelto.
    if (resolved) db.prepare(`UPDATE support_tickets SET status = 'attended', attended_at = datetime('now'), resolution = 'solved' WHERE id = ?`).run(t.id);
    emitDashboardEvent({ type: "support_report", id: t.id, platform: t.platform });
  } catch (err: any) {
    console.error("⚠️ No se pudo dejar el aviso de SMS:", err?.message);
  }
}

function reportRun(r: SmsAutoRunResult): void {
  const line = (s: SmsAutoStageResult) =>
    `• Vencen ${s.stage === 1 ? "mañana" : `en ${s.stage} días`} (${dmy(s.date)}): ${s.sent} enviados · ${s.failed} fallidos` +
    (s.skipped ? ` · ${s.skipped} ya avisados` : "") + (s.invalid ? ` · ${s.invalid} sin celular válido` : "");
  const details = [
    ...r.stages.map(line),
    `\nSMS cobrados: ${r.smsUnits}.`,
    ...(r.errors.length ? ["\nMotivos de los fallos:", ...r.errors.slice(0, 5).map(e => `• ${e.n} × ${e.error}`)] : []),
    "\nDetalle por cliente: Renovaciones › Avisos a clientes › Historial.",
  ].join("\n");
  const total = r.sent + r.failed;
  const title = total === 0
    ? `📱 SMS 6 am (${dmy(r.today)}): corrió bien, hoy no había a quién avisar`
    : `📱 SMS 6 am (${dmy(r.today)}): ${r.sent} enviados · ${r.failed} fallidos`;
  notice("SMS", title, details, r.failed === 0);
  console.log(`📱 SMS automáticos: ${r.sent} enviados, ${r.failed} fallidos`);
}

export function smsAutoLastRun(): unknown {
  try { return JSON.parse(getAdminSetting(K.lastRun) || "null"); } catch { return null; }
}

/** Al arrancar: un aviso único de que quedó activo, y si el servidor se
 *  reinició después de las 6 am sin haber corrido hoy, corre ahora. */
export function smsAutoOnBoot(): void {
  if (!getAdminSetting(K.announced)) {
    setAdminSetting(K.announced, new Date().toISOString());
    notice("SMS", "✅ SMS automáticos activos",
      `Todos los días a las 6:00 am se avisa por SMS a quien le quedan 3 días y a quien vence mañana.\nMensaje: «${renderSmsAuto(smsAutoTemplate(), 3)}»\nCada mañana te dejo aquí cuántos salieron y cuántos fallaron. Puedes cambiar el mensaje o pausarlo en Renovaciones › Avisos a clientes.`, true);
  }
  const limaHour = new Date(Date.now() - 5 * 3600e3).getUTCHours();
  let last: { today?: string } | null = null;
  try { last = JSON.parse(getAdminSetting(K.lastRun) || "null"); } catch { last = null; }
  if (smsAutoEnabled() && limaHour >= SMS_AUTO_HOUR_LIMA && limaHour < 12 && last?.today !== limaTodayISOLocal()) {
    setTimeout(() => { runSmsAutoReminders().catch(() => undefined); }, 90_000);
  }
}
