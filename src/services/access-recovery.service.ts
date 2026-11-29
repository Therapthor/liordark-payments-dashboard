import { findCustomerByEmail, findCustomerByPhone, isCustomerSuspended, normalizeCustomerPhone } from "../db/customer.repository";
import { createPinLink, PIN_EMAIL_LINK_MINUTES } from "../db/pin-links.repository";
import { isPhoneBlocked } from "../db/security.repository";
import { pinResetEmail } from "./customer-update-email.service";
import { sendEmail } from "./email.service";

// Recuperar el acceso a la tienda: se manda al correo REGISTRADO del cliente
// el enlace (de un solo uso) para crear un PIN nuevo. Nunca se devuelve nada
// más que el correo enmascarado. Mismo comportamiento que «¿Olvidaste tu
// PIN?» de la tienda. (Se reemplaza por el login con códigos al unir ramas.)

export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}***@${domain}`;
}

export async function sendAccessCode(identifier: string): Promise<{ sent: boolean; maskedEmail?: string }> {
  const input = String(identifier ?? "").trim().slice(0, 200);
  if (!input) return { sent: false };
  const customer = input.includes("@")
    ? findCustomerByEmail(input)
    : (normalizeCustomerPhone(input).length >= 9 ? findCustomerByPhone(input) : null);
  if (!customer || !customer.email || isCustomerSuspended(customer) || isPhoneBlocked(customer.phone)) return { sent: false };
  const link = createPinLink(customer.id, PIN_EMAIL_LINK_MINUTES);
  const { subject, html } = pinResetEmail("https://liordark.com/cambiar-pin/" + link.token, PIN_EMAIL_LINK_MINUTES);
  sendEmail(customer.email, subject, html).catch(() => { /* sendEmail ya registra el error */ });
  return { sent: true, maskedEmail: maskEmail(customer.email) };
}
