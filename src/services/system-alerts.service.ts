import axios from "axios";
import { env } from "../config/env";
import { createSystemIncident } from "../db/support-tickets.repository";
import { getAdminSetting } from "../db/security.repository";
import { emitDashboardEvent } from "../utils/live-events.util";

// ─────────────────────────────────────────────────────────────
// 🚨 ALERTAS DEL SISTEMA → panel › Soportes (incidencia «Sistema»).
// Regla del dueño: todo lo que falle se avisa en Soportes con el motivo
// exacto (correos, SMS, saldo) y los pagos fijos (VPS) llegan como
// recordatorio. Una incidencia abierta con el mismo título no se repite:
// solo suma «Se repitió N veces». Nunca llevan claves, direcciones,
// celulares ni textos de clientes.
// ─────────────────────────────────────────────────────────────

const limaNow = () => new Date(Date.now() - 5 * 3600e3);
const stamp = () => limaNow().toISOString().slice(0, 16).replace("T", " ");
/** Quita cualquier cosa que parezca un correo o un número largo. */
export const scrub = (s: string) => String(s || "")
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "(correo)")
  .replace(/\d{6,}/g, "(número)")
  .slice(0, 300);

export function systemAlert(area: string, title: string, details: string): void {
  try {
    const t = createSystemIncident(title, `${details}\n\n🕒 ${stamp()} (hora Lima)`, area);
    if (t) {
      emitDashboardEvent({ type: "support_report", id: t.id, platform: t.platform });
      console.warn(`🚨 Alerta en Soportes: ${title}`);
    }
  } catch (err: any) {
    console.error("⚠️ No se pudo crear la alerta del sistema:", err?.message);
  }
}

// ── Correos (Resend) ──
const RESEND_BILLING = "https://resend.com/settings/billing";
export function alertEmailFailure(kindLabel: string, reason: string): void {
  const name = reason.replace(/^rejected:/, "");
  if (reason === "no_key") {
    return systemAlert("CORREOS", "Correos: falta la clave de Resend", "No sale ningún correo (códigos de acceso, compras, avisos): falta RESEND_API_KEY en el servidor.");
  }
  if (/daily_quota/i.test(name)) {
    return systemAlert("CORREOS", "Correos: se acabó el cupo DIARIO de Resend",
      `Motivo exacto: ${name}. Los correos (códigos de acceso, compras, avisos, masivo) no están saliendo hasta que se renueve el cupo.\nÚltimo que falló: ${kindLabel}.\nSolución: sube el plan de Resend en ${RESEND_BILLING} (el plan pagado no tiene límite diario). El masivo se reanuda solo cuando vuelva a haber cupo.`);
  }
  if (/monthly_quota|quota/i.test(name)) {
    return systemAlert("CORREOS", "Correos: se acabó el cupo MENSUAL de Resend",
      `Motivo exacto: ${name}. No sale ningún correo hasta el próximo mes o hasta subir el plan.\nÚltimo que falló: ${kindLabel}.\nSolución: ${RESEND_BILLING}.`);
  }
  if (reason === "error") {
    return systemAlert("CORREOS", "Correos: no se pudo conectar con Resend",
      `Resend no respondió después de 3 intentos (puede ser una caída de Resend o de la red del servidor).\nÚltimo que falló: ${kindLabel}. Si se repite mucho, revisa https://resend-status.com.`);
  }
  if (/validation_error/i.test(name)) {
    return systemAlert("CORREOS", "Correos: direcciones mal escritas",
      `Motivo exacto: ${name}. Resend no acepta la dirección (el cliente la escribió mal, ej. «gmail.con»). No es una falla del sistema: toca «📋 Ver correos mal escritos» aquí abajo para avisarle al cliente o reiniciar su correo (la lista sale en vivo del panel, aquí no se guardan direcciones).\nÚltimo que falló: ${kindLabel}.`);
  }
  systemAlert("CORREOS", `Correos: Resend rechazó correos (${scrub(name)})`,
    `Motivo exacto: ${scrub(name)}.\nÚltimo que falló: ${kindLabel}.\nRevisa tu cuenta de Resend (dominio verificado, plan y clave): ${RESEND_BILLING}.`);
}

// ── SMS (Infobip / ClickLab) ──
export function alertSmsFailure(error: string): void {
  const e = scrub(error);
  if (/credit|balance|saldo|fund|insufficient/i.test(e)) {
    return systemAlert("SMS", "SMS: se acabó el saldo", `Motivo exacto: ${e}.\nLos SMS (cambio de PIN, recordatorios) no salen hasta recargar saldo en ClickLab.`);
  }
  if (/SMS_API_KEY no configurada/i.test(e)) {
    return systemAlert("SMS", "SMS: falta la clave del proveedor", "No sale ningún SMS: falta SMS_API_KEY en el servidor.");
  }
  systemAlert("SMS", `SMS: falló el envío (${e.slice(0, 60)})`, `Motivo exacto: ${e}.\nSi se repite, revisa la cuenta de ClickLab (saldo y remitente).`);
}

/** Saldo de SMS (una consulta al día). Avisa cuando baja del mínimo (ajuste «sms_low_balance», por defecto 3). */
export async function checkSmsBalance(): Promise<void> {
  if (!env.SMS_API_KEY) return;
  try {
    const r = await axios.get("https://api.infobip.com/account/1/balance", {
      headers: { Authorization: "App " + env.SMS_API_KEY, Accept: "application/json" }, timeout: 15_000,
    });
    const balance = Number(r.data?.balance);
    const currency = String(r.data?.currency || "").slice(0, 5);
    const min = Number(getAdminSetting("sms_low_balance") ?? 3);
    if (Number.isFinite(balance) && balance <= (Number.isFinite(min) ? min : 3)) {
      systemAlert("SMS", balance <= 0 ? "SMS: se acabó el saldo" : "SMS: queda poco saldo",
        `Saldo actual: ${balance} ${currency}. Recarga en ClickLab para que los clientes puedan cambiar su PIN por SMS.`);
    }
  } catch (err: any) {
    const status = Number(err?.response?.status);
    // 401 = clave inválida. 403 = la clave sirve pero no tiene permiso para ver el saldo
    // (común en claves de ClickLab que solo envían): no es una falla, solo no se puede vigilar el saldo.
    if (status === 401) systemAlert("SMS", "SMS: la clave del proveedor no funciona", `ClickLab/Infobip respondió 401 (clave inválida) al consultar el saldo. Revisa SMS_API_KEY.`);
    else if (status === 403) console.log("ℹ️ SMS: la clave no tiene permiso para ver el saldo (se avisará si un envío falla por saldo)");
  }
}

// ── Recordatorio: pago del VPS (vence el día «vps_due_day», por defecto 28) ──
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export function vpsPaymentReminder(): void {
  const due = Math.min(28, Math.max(2, Number(getAdminSetting("vps_due_day") ?? 28) || 28));
  const now = limaNow();
  const day = now.getUTCDate();
  const month = MONTHS[now.getUTCMonth()];
  if (day < due - 3 || day >= due) return;
  if (day === due - 1) {
    return systemAlert("SERVIDOR", `⚠️ HOY: pagar el VPS (vence mañana ${due} de ${month})`,
      `Último día recomendado para pagar el servidor (VPS). Si no se paga, la tienda, el panel y el bot se caen.`);
  }
  systemAlert("SERVIDOR", `Pagar el VPS antes del ${due} de ${month}`,
    `Recordatorio: el servidor (VPS) vence el ${due}. Págalo a más tardar el ${due - 1} para que no haya ninguna caída.`);
}

/** Arranca los chequeos diarios (9:05 am Lima) y uno al iniciar. */
export function startSystemChecks(): void {
  const run = () => { vpsPaymentReminder(); void checkSmsBalance(); };
  setTimeout(run, 60_000).unref();
  const nowMs = Date.now();
  const lima = limaNow();
  let target = Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate(), 9 + 5, 5, 0);
  if (target <= nowMs) target += 86400e3;
  setTimeout(() => { run(); setInterval(run, 86400e3).unref(); }, target - nowMs).unref();
}
