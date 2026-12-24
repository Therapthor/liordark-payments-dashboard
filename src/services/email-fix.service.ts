import { db } from "../db/db";
import { findCustomerById, findCustomerByEmail, setCustomerEmail, type Customer } from "../db/customer.repository";
import { listAccountsByClientPhone } from "../db/access.repository";
import { isInternalPhone } from "../utils/phone.util";
import { isSafeEmail } from "../utils/email.util";
import { emailIsDead, mergeCustomers, mergePair } from "./customer-merge.service";
import { resendCustomerEmails } from "./customer-update-email.service";
import { clearBadEmailsCache } from "./bad-emails.service";

// ─────────────────────────────────────────────────────────────
// CORREGIR UN CORREO MAL ESCRITO Y REENVIAR LO QUE NO LLEGÓ
//  · El dueño, desde el panel (Clientes y Soportes): cualquier cliente.
//  · El propio cliente, en la tienda: solo si entra con correo (sin celular),
//    nunca lo confirmó con un código y ese correo rebotó.
// ─────────────────────────────────────────────────────────────

export type FixResult = { ok: true; email: string; customerId: number; sent: number }
  | { ok: false; status: number; message: string; taken?: boolean };

/** ¿Este cliente compró con un correo que no existe y puede corregirlo él mismo? */
export function canSelfFixEmail(c: Customer): boolean {
  return !!c.email && !c.emailVerified && isInternalPhone(c.phone) && emailIsDead(c.email);
}

export async function fixEmailAndResend(customerId: number, raw: unknown, opts: { by: "admin" | "customer"; merge?: boolean }): Promise<FixResult> {
  const c = findCustomerById(customerId);
  if (!c) return { ok: false, status: 404, message: "Cliente no encontrado." };
  const email = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!isSafeEmail(email)) return { ok: false, status: 400, message: "Escribe un correo válido." };
  const mine = c.email.trim().toLowerCase() === email;
  if (opts.by === "customer") {
    if (!canSelfFixEmail(c)) return { ok: false, status: 409, message: "Tu correo ya está bien: no hace falta cambiarlo." };
    if (mine) return { ok: false, status: 400, message: "Ese es el mismo correo que no existe. Revísalo letra por letra." };
  }
  if (!mine && emailIsDead(email)) return { ok: false, status: 409, message: "Ese correo tampoco existe o rechaza mensajes. Prueba con otro." };

  let id = c.id;
  const other = mine ? null : findCustomerByEmail(email);
  if (other && other.id !== c.id) {
    if (opts.by === "customer") {
      return { ok: false, status: 409, message: "Ese correo ya tiene una cuenta. Escríbenos por Soporte y pasamos tu compra ahí." };
    }
    if (!opts.merge) return { ok: false, status: 409, taken: true, message: "Ese correo ya tiene otro registro en la tienda." };
    // El cliente ya había entrado con el correo bueno: sus compras pasan a ese registro.
    const bothMail = isInternalPhone(c.phone) && isInternalPhone(other.phone);
    if (bothMail && c.emailVerified) return { ok: false, status: 409, message: "Los dos correos están confirmados: son clientes distintos." };
    const pair = bothMail ? { ok: true as const, keep: other, drop: c } : mergePair(c.id, other.id);
    if (!pair.ok) return pair;
    const m = mergeCustomers(pair.keep.id, pair.drop.id, { bothMail });
    if (!m.ok) return m;
    id = m.keep.id;
  }
  const saved = setCustomerEmail(id, email);
  clearBadEmailsCache();
  if (!saved) return { ok: false, status: 500, message: "No se pudo guardar el correo." };
  db.prepare(`UPDATE customers SET email_reset_at = NULL WHERE id = ?`).run(id);
  const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const accounts = listAccountsByClientPhone(saved.phone, { retailOnly: true }).filter(a => !a.expiresAt || a.expiresAt >= today);
  const sent = await resendCustomerEmails(saved, accounts);
  console.log(`✉️ Correo corregido (${opts.by}): cliente #${id} · ${sent} correo(s) reenviado(s)`);
  return { ok: true, email, customerId: id, sent };
}
