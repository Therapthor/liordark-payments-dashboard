import { db } from "../db/db";
import { findCustomerById, resetCustomerEmail } from "../db/customer.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import * as chatRepo from "../db/support-ai.repository";
import { emailHash, rejectedAddressLog, EMAIL_KIND_LABELS, type EmailKind } from "./email.service";
import { isInternalPhone } from "../utils/phone.util";
import { fixUserName } from "../utils/email-names.util";
import { emitDashboardEvent } from "../utils/live-events.util";

// ─────────────────────────────────────────────────────────────
// CORREOS MAL ESCRITOS (panel › Soportes › ⚙️ Sistema).
// email_log NO guarda direcciones: solo una huella con llave de las que Resend
// rechazó (to_hash). Aquí se compara esa huella con el correo ACTUAL de cada
// cliente: si coincide, ese correo falló; si el cliente ya lo cambió, ya no
// coincide y sale de la lista solo. Además se revisan los correos sin verificar
// por formato y dominio (para los rechazos anteriores a la huella).
// Los mayoristas no tienen correo guardado: solo clientes de la tienda.
// ─────────────────────────────────────────────────────────────

export const BAD_EMAIL_DAYS = 60;

// Dominios mal escritos → el correcto. Mismo diccionario que la tienda (EMAIL_DOMAIN_FIXES en
// public-store/js/app.js) más lo obvio: terminaciones .con/.cm/.co/.om… y nombres mal tecleados.
const BASE_DOMAINS = ["gmail", "hotmail", "outlook", "yahoo", "icloud"];
const BAD_TLDS = ["con", "cm", "co", "om", "vom", "xom", "comm", "copm", "cim", "c0m", "ocm", "cpm", "coom", "cmo"];
const BAD_NAMES: Record<string, string[]> = {
  gmail: ["gmial", "gamil", "gmai", "gmal", "gnail", "gmaill", "gmeil", "gmil", "gimail", "gmail1", "gemail", "gmaul", "gmqil", "hmail", "gmaol"],
  hotmail: ["hotmial", "hotmal", "hotmai", "hotmaill", "hormail", "hotmil", "hotnail", "hotmaul", "hitmail", "gotmail", "hotmeil"],
  outlook: ["outlok", "outllok", "outlock", "outloook", "outook", "outlool", "autlook"],
  yahoo: ["yaho", "yahooo", "yahho", "yaoo", "yajoo", "yahou", "yhoo"],
  icloud: ["iclod", "icloud", "iclould", "icolud", "icloudd"],
};
const FIXES: Record<string, string> = (() => {
  const m: Record<string, string> = {
    "gmail.es": "gmail.com", "gmail.com.pe": "gmail.com", "gmail.pe": "gmail.com", "hotmail.com.pe": "hotmail.com", "yahoo.com.pe": "yahoo.com",
  };
  for (const b of BASE_DOMAINS) {
    for (const t of BAD_TLDS) m[`${b}.${t}`] = `${b}.com`;
    m[`${b}.co`] = `${b}.com`;
    m[`${b}com`] = `${b}.com`;
    for (const bad of BAD_NAMES[b] ?? []) if (bad !== b) { m[`${bad}.com`] = `${b}.com`; for (const t of BAD_TLDS) m[`${bad}.${t}`] = `${b}.com`; }
  }
  return m;
})();

const SIMPLE_EMAIL = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/** Corrección de un correo mal escrito (solo el dominio y los descuidos de formato), o "" si no hay una clara. */
export function suggestEmailFix(raw: string): string {
  let v = String(raw || "").trim().toLowerCase().replace(/\s+/g, "").replace(/[,;]+/g, ".").replace(/\.{2,}/g, ".").replace(/\.+$/, "");
  const at = v.lastIndexOf("@");
  if (at <= 0) return "";
  const user = v.slice(0, at).replace(/^\.+/, "");
  let domain = v.slice(at + 1);
  if (!user || !domain) return "";
  domain = FIXES[domain] ?? domain;
  const out = `${user}@${domain}`;
  return out !== String(raw || "").trim() && SIMPLE_EMAIL.test(out) ? out : "";
}

/** ¿Se ve mal por sí solo? (sin huella en el registro: correos viejos sin verificar). */
function looksBad(email: string): boolean {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return false;
  return !SIMPLE_EMAIL.test(e) || !!FIXES[e.slice(e.lastIndexOf("@") + 1)];
}

/** Tramo del correo que está mal [desde, hasta): lo que difiere de la sugerencia, o el dominio si no hay sugerencia. */
function badSpan(email: string, fix: string): [number, number] {
  if (fix) {
    let p = 0;
    while (p < email.length && p < fix.length && email[p] === fix[p]) p++;
    let s = 0;
    while (s < email.length - p && s < fix.length - p && email[email.length - 1 - s] === fix[fix.length - 1 - s]) s++;
    if (email.length - s > p) return [p, email.length - s];
    // La dirección es un trozo de la sugerencia (ej. «…outlook.co» → «…outlook.com»): se marca la terminación.
    const dot = email.lastIndexOf(".");
    if (dot > email.lastIndexOf("@")) return [dot + 1, email.length];
  }
  const at = email.lastIndexOf("@");
  return at >= 0 && at < email.length - 1 ? [at + 1, email.length] : [0, email.length];
}

export type BadEmailRow = {
  customerId: number; key: string; phone: string; /** Entra solo con correo (sin celular). */ solo: boolean; email: string; suggestion: string; bad: [number, number];
  lastAt: string; kinds: { kind: string; label: string; count: number }[]; count: number; source: "registro" | "formato";
};

let cache: { at: number; rows: BadEmailRow[] } | null = null;

export function clearBadEmailsCache(): void { cache = null; }

/** Clientes cuyo correo actual fue rechazado por Resend (últimos 60 días) o se ve mal escrito. Caché de 10 s. */
export function listBadEmails(): BadEmailRow[] {
  if (cache && Date.now() - cache.at < 10_000) return cache.rows;
  const log = rejectedAddressLog(BAD_EMAIL_DAYS);
  const customers = db.prepare(`SELECT id, phone, email, email_verified_at FROM customers WHERE email != ''`).all() as
    { id: number; phone: string; email: string; email_verified_at: string | null }[];
  const rows: BadEmailRow[] = [];
  for (const c of customers) {
    if (c.email_verified_at) continue; // confirmó un código en ese correo: sí le llega
    const email = c.email.trim();
    const hit = log.get(emailHash(email));
    if (!hit && !looksBad(email)) continue;
    let suggestion = suggestEmailFix(email);
    if (hit) { // rebotó: también se mira el nombre («alejadro» → «alejandro»)
      const base = suggestion || email.toLowerCase(), at = base.lastIndexOf("@"), user = at > 0 ? fixUserName(base.slice(0, at)) : "";
      if (user) suggestion = user + base.slice(at);
    }
    const kinds = hit ? [...hit.kinds.entries()].map(([kind, count]) => ({ kind, label: EMAIL_KIND_LABELS[kind as EmailKind] || kind, count })).sort((a, b) => b.count - a.count) : [];
    rows.push({
      customerId: c.id, key: `c:${c.id}`, phone: c.phone, solo: isInternalPhone(c.phone), email, suggestion, bad: badSpan(email, suggestion),
      lastAt: hit ? hit.lastAt : "", kinds, count: hit ? hit.total : 0, source: hit ? "registro" : "formato",
    });
  }
  rows.sort((a, b) => (a.source === b.source ? 0 : a.source === "registro" ? -1 : 1) || b.lastAt.localeCompare(a.lastAt) || b.customerId - a.customerId);
  cache = { at: Date.now(), rows };
  return rows;
}

export function badEmailOf(customerId: number): BadEmailRow | null {
  return listBadEmails().find(r => r.customerId === customerId) ?? null;
}

const RESET_NOTICE = "✉️ Tu correo estaba mal escrito y no te llegaban nuestros avisos. Entra a liordark.com y escríbelo de nuevo para recibirlos.";

/** Reinicia el correo malo de un cliente. Registra la acción en su conversación y le deja un aviso en la campanita (sin correo). */
export function resetBadEmail(customerId: number): { ok: true; key: string } | { ok: false; status: number; message: string } {
  const c = findCustomerById(customerId);
  if (!c) return { ok: false, status: 404, message: "Ese cliente ya no existe." };
  if (c.emailVerified) return { ok: false, status: 409, message: "Ese cliente ya confirmó su correo con un código: no hace falta reiniciarlo." };
  // Sin celular, el correo es su única forma de entrar: se corrige, no se borra.
  if (isInternalPhone(c.phone)) return { ok: false, status: 409, message: "Este cliente entra solo con su correo: usa «Corregir y reenviar»." };
  const row = badEmailOf(customerId);
  if (!row) return { ok: false, status: 409, message: "Ese cliente ya no tiene un correo mal escrito en la lista (quizá ya lo cambió)." };

  resetCustomerEmail(customerId);
  clearBadEmailsCache();
  createCustomerNotification(c.phone, "support_update", "SOPORTE", "", RESET_NOTICE, false, { noEmail: true });

  // Línea de tiempo: mensaje de sistema en su chat más reciente (si no tiene ninguno, uno cerrado solo para guardar el registro).
  const open = chatRepo.openChatFor({ customerId, ipHash: "" });
  let chat = open ?? chatRepo.listInboxChats(365, 600).find(x => x.customerId === customerId) ?? null;
  if (!chat) {
    chat = chatRepo.createChat(customerId, "", "general");
    chatRepo.updateChat(chat.id, { status: "closed", closeReason: "registro interno", closedBy: "admin", adminUnread: 0 });
  }
  chatRepo.addMessage({
    chatId: chat.id, role: "system", meta: { event: "email_reset" },
    text: "✉️ Se reinició su correo (estaba mal escrito). Al entrar a la tienda con su celular y PIN se le pedirá escribirlo de nuevo y confirmarlo con un código. Ya tiene un aviso en la campanita.",
  });
  emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "message" });
  return { ok: true, key: `c:${customerId}` };
}
