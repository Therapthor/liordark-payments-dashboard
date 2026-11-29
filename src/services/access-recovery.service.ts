import { findCustomerByEmail, findCustomerByPhone, normalizeCustomerPhone, isCustomerSuspended } from "../db/customer.repository";
import { isPhoneBlocked } from "../db/security.repository";
import { maskEmail } from "./email.service";
import { allowSend, issueCode } from "./email-login.service";

/**
 * Para Soporte (chat): manda un código de acceso de 4 dígitos al correo
 * guardado del cliente. `identifier` es su correo o su celular.
 * Solo devuelve el correo enmascarado («a***@gmail.com»); si no hay cuenta,
 * no tiene correo, está suspendida/bloqueada o se pidió demasiado seguido,
 * responde { sent: false } sin decir cuál de esos casos fue.
 * El cliente escribe ese código en «Entrar» con su correo (y, si el correo
 * aún no estaba verificado, queda verificado).
 */
export async function sendAccessCode(identifier: string): Promise<{ sent: boolean; maskedEmail?: string }> {
  try {
    const raw = String(identifier ?? "").trim().slice(0, 200);
    const customer = raw.includes("@")
      ? findCustomerByEmail(raw)
      : (normalizeCustomerPhone(raw).length >= 9 ? findCustomerByPhone(raw) : null);
    if (!customer || !customer.email || isCustomerSuspended(customer) || isPhoneBlocked(customer.phone)) return { sent: false };
    if (!allowSend(customer.email, "").ok) return { sent: false };
    const sent = await issueCode({ purpose: "login", email: customer.email, customerId: customer.id });
    return sent ? { sent: true, maskedEmail: maskEmail(customer.email) } : { sent: false };
  } catch (err: any) {
    console.error("⚠️ código de acceso (soporte):", err?.message);
    return { sent: false };
  }
}
