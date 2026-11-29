import fs from "fs";
import { Resend } from "resend";
import { env } from "../config/env";

// ─────────────────────────────────────────────────────────────
// CORREOS (Resend) — recordatorio de vencimiento a clientes retail que
// registraron su correo. Sin RESEND_API_KEY configurado, sendEmail() no
// hace nada (no rompe el job diario, solo no manda nada — mismo criterio
// que sms.service.ts con SMS_API_KEY).
//
// Los logs solo llevan el correo enmascarado («a***@gmail.com») y nunca el
// asunto (el correo de acceso lleva el código en el asunto).
// Pruebas locales: fuera de producción y sin clave, EMAIL_OUTBOX_FILE
// guarda cada correo (JSON por línea) en ese archivo en vez de enviarlo.
// ─────────────────────────────────────────────────────────────

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

/** «ana.perez@gmail.com» → «a***@gmail.com». */
export function maskEmail(email: string): string {
  const [user, domain] = String(email || "").trim().split("@");
  if (!user || !domain) return "***";
  return `${user[0]}***@${domain}`;
}

export async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  if (!resend) {
    const outbox = env.NODE_ENV !== "production" ? process.env.EMAIL_OUTBOX_FILE : "";
    if (outbox) {
      try { fs.appendFileSync(outbox, JSON.stringify({ to, subject, html }) + "\n"); return true; }
      catch { /* se avisa abajo */ }
    }
    console.warn("⚠️ RESEND_API_KEY no configurado — correo no enviado:", maskEmail(to));
    return false;
  }
  try {
    const { error } = await resend.emails.send({
      from:    env.RESEND_FROM_EMAIL,
      to,
      subject,
      html,
    });
    if (error) {
      console.error("⚠️ Resend rechazó el correo:", maskEmail(to), error.message);
      return false;
    }
    return true;
  } catch (err: any) {
    console.error("⚠️ Error enviando correo:", maskEmail(to), err?.message);
    return false;
  }
}
