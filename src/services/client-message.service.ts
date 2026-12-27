import { findCustomerByPhone } from "../db/customer.repository";
import { isSafeEmail } from "../utils/email.util";
import { normalizePeruPhone, isInternalPhone } from "../utils/phone.util";
import { sendEmail, isEmailConfigured, rejectedAddressLog, emailHash } from "./email.service";
import { getCatalogProductByPlatform } from "../db/catalog.repository";
import { mangoEmail, para, note, esc, STORE_URL } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// 📣 MENSAJE A CLIENTES (Accesos y Clientes) — el dueño escribe un mensaje o
// una advertencia: por correo a quien tiene uno, y por WhatsApp a mano (el
// panel solo abre el chat con el texto puesto, ver public/js/client-msg.js).
// Un correo por persona: nadie ve a los demás.
// ─────────────────────────────────────────────────────────────

export const MESSAGE_MAX = 1500;
export const RECIPIENTS_MAX = 40;
const REPEAT_MS = 2 * 60_000; // doble toque: el mismo texto a la misma persona no sale dos veces
const recent = new Map<string, number>();

export type MessageDraft = { phones: string[]; warning: boolean; platform: string; message: string };

export function parsePhones(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(p => normalizePeruPhone(String(p ?? ""))).filter(p => /^\d{9,15}$/.test(p)))].slice(0, RECIPIENTS_MAX);
}

/** Lo que el panel necesita para mostrar por dónde se le puede escribir. */
export function messageContacts(phones: string[]): { phone: string; email: string; bad: boolean; whatsapp: boolean }[] {
  const rejected = rejectedAddressLog(60);
  return phones.map(phone => {
    const email = findCustomerByPhone(phone)?.email ?? "";
    const ok = !!email && isSafeEmail(email);
    return { phone, email: ok ? email : "", bad: ok && rejected.has(emailHash(email)), whatsapp: !isInternalPhone(phone) };
  });
}

export function validateMessage(body: any): MessageDraft | { error: string } {
  const message = String(body?.message ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (message.length < 3) return { error: "Escribe el mensaje." };
  if (message.length > MESSAGE_MAX) return { error: `El mensaje es muy largo (máximo ${MESSAGE_MAX} letras).` };
  const phones = parsePhones(body?.phones);
  if (!phones.length) return { error: "No hay a quién enviarle." };
  return { phones, message, warning: body?.kind === "warning", platform: String(body?.platform ?? "").trim().slice(0, 60) };
}

/** *negrita* de WhatsApp → negrita del correo; saltos de línea tal cual. */
const rich = (t: string) => esc(t).replace(/\*([^*\n]+)\*/g, "<b>$1</b>").replace(/\n/g, "<br>");

export function renderMessageEmail(d: Pick<MessageDraft, "message" | "warning" | "platform">): { subject: string; html: string } {
  const name = d.platform ? (getCatalogProductByPlatform(d.platform)?.title || d.platform) : "";
  const about = name ? ` sobre tu cuenta de ${name}` : " de Liordark";
  // El título del correo ya dice que es un aviso: no se repite adentro.
  const parts = d.message.replace(/^⚠️?\s*\*?Aviso importante\*?\s*/i, "").split(/\n{2,}/).filter(p => p.trim());
  const body = parts.length ? parts : [d.message];
  return {
    subject: d.warning ? `⚠️ Aviso importante${about}` : `💬 Un mensaje${about}`,
    html: mangoEmail({
      preheader: body.join(" ").replace(/[*\n]+/g, " ").slice(0, 120),
      kicker: d.warning ? "Aviso importante" : "Mensaje",
      title: d.warning ? "Lee este aviso, por favor" : "Tenemos un mensaje para ti",
      tone: d.warning ? "coral" : "sky", icon: d.warning ? "⚠️" : "💬",
      body: d.warning ? note(`<span style="font-size: 15px;">${body.map(rich).join("<br><br>")}</span>`, "warn") : body.map(p => para(rich(p))).join(""),
      cta: { label: "Ir a mis cuentas", url: STORE_URL },
      footnote: "¿Dudas? Escríbenos por el chat de Soporte en liordark.com.",
    }),
  };
}

export type SendResult = { phone: string; status: "sent" | "repeated" | "no_email" | "failed" };

export async function sendClientMessage(d: MessageDraft): Promise<SendResult[]> {
  if (!isEmailConfigured() && process.env.NODE_ENV === "production") throw new Error("El envío de correos no está configurado.");
  const now = Date.now();
  for (const [k, at] of recent) if (now - at > REPEAT_MS) recent.delete(k);
  const { subject, html } = renderMessageEmail(d);
  return Promise.all(messageContacts(d.phones).map(async (c): Promise<SendResult> => {
    if (!c.email) return { phone: c.phone, status: "no_email" };
    const key = c.email.toLowerCase() + "|" + d.warning + "|" + d.message;
    if (recent.has(key)) return { phone: c.phone, status: "repeated" };
    recent.set(key, now);
    const ok = await sendEmail(c.email, subject, html, { kind: "notice" });
    if (!ok) recent.delete(key);
    return { phone: c.phone, status: ok ? "sent" : "failed" };
  }));
}
