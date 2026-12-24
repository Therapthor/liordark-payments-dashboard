import { db } from "../db/db";
import { findCustomerByPhone, welcomePending, markWelcomeSent, type Customer } from "../db/customer.repository";
import { getCatalogProductByPlatform } from "../db/catalog.repository";
import { sendEmail, type EmailKind } from "./email.service";
import { htmlToText } from "./email-text";
import { codesUrlForProfile } from "./code-panel.service";
import { mangoEmail, infoBox, infoRows, para, note, actionButton, codeBoxes, esc, STORE_URL, type MangoTone } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// CORREOS AL CLIENTE (diseño Mango Pro, ver mango-email.ts) — solo a quien
// tiene correo registrado:
//   · compra: sus datos de acceso con el PIN del perfil (una compra con
//     varias cuentas, como un combo, llega en un solo correo);
//   · cambios: reemplazo, contraseña nueva, PIN nuevo, avances del soporte;
//   · bienvenida al crear la cuenta y enlace para restablecer el PIN.
// ─────────────────────────────────────────────────────────────

export type UpdateEmailType = "account_replaced" | "password_changed" | "support_update" | "support_resolved" | "renewed" | "manguito" | "activation";

function platformTitle(platform: string): string {
  if (/^manguito pro$/i.test(platform.trim())) return "Manguito Pro";
  return (getCatalogProductByPlatform(platform)?.title || platform.trim()).replace(/[\s·-]*\b(1|un) mes$/i, ""); // sin «1 mes»: pudo comprar 3 o 6
}

function ddmmyyyy(iso: string | null | undefined): string {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

import { isInternalPhone } from "../utils/phone.util";
function maskPhone(phone: string): string {
  const d = String(phone || "").replace(/\D/g, "").slice(-9);
  return d.length < 6 ? "" : `${d.slice(0, 3)} *** ${d.slice(-3)}`;
}

function isPinMessage(message: string): boolean {
  return /^🔐/.test(message.trim());
}

// ── Cambios de la cuenta y soporte ──

export function updateEmailSubject(type: UpdateEmailType, platform: string, message: string): string {
  const name = platformTitle(platform);
  if (type === "account_replaced") return `🔁 Tu nueva cuenta de ${name} ya está lista`;
  if (type === "password_changed") return `🔑 Nueva contraseña para tu cuenta de ${name}`;
  if (type === "support_resolved") return `✅ Tu soporte de ${name} está listo`;
  if (type === "renewed") return `✅ Tu renovación de ${name} está activa`;
  if (type === "manguito" && isAiPaid(message)) return `🎉 ¡Tu Manguito Pro está listo! Entra para usarlo`;
  if (type === "manguito") return `🥭 Novedades de tu Manguito Pro`;
  if (type === "activation") return isActivationDone(message) ? `🎉 ¡Tu ${name} ya está activo!` : `✅ Recibimos tu pago de ${name}`;
  return isPinMessage(message) ? `🔐 PIN nuevo en tu perfil de ${name}` : `🛠️ Novedades de tu soporte de ${name}`;
}

/** El aviso de «ya está activo» (el otro es el de pago recibido) — ver notifyActivation. */
const isActivationDone = (message: string): boolean => /ya está activo/i.test(message);

const isAiPaid = (message: string): boolean => /^✅ ¡(Pago recibido|Tu saldo está listo)!/.test(message); // ver onAiPurchasePaid y sellByEmail
const isWholesaleAi = (message: string): boolean => message.startsWith("✅ ¡Tu saldo está listo!"); // lo vendió un mayorista

function heading(type: UpdateEmailType, message: string): { kicker: string; title: string; intro: string; tone: MangoTone; icon: string } {
  if (type === "account_replaced") return { kicker: "Cambio de cuenta", title: "Te dimos una cuenta nueva", intro: "Estos son tus nuevos datos de acceso. Tu fecha de vencimiento no cambia.", tone: "sky", icon: "🔁" };
  if (type === "password_changed") return { kicker: "Contraseña nueva", title: "Tu cuenta tiene contraseña nueva", intro: "Usa estos datos la próxima vez que ingreses.", tone: "ink", icon: "🔑" };
  if (type === "support_resolved") return { kicker: "Soporte", title: "Tu reporte quedó atendido", intro: "Esto es lo que hicimos con tu cuenta:", tone: "leaf", icon: "✅" };
  if (type === "renewed") return { kicker: "Renovación", title: "¡Tu renovación está activa!", intro: "Ya puedes seguir usando tu cuenta con normalidad.", tone: "leaf", icon: "🔄" };
  if (type === "manguito" && isAiPaid(message)) return { kicker: "Compra confirmada", title: "¡Tu Manguito Pro está listo! 🎉", intro: "", tone: "leaf", icon: "🥭" };
  if (type === "manguito") return { kicker: "Manguito Pro", title: "Un aviso de tu Manguito Pro", intro: "", tone: "mango", icon: "🥭" };
  if (type === "activation") return isActivationDone(message)
    ? { kicker: "Compra lista", title: "¡Tu plan ya está activo! 🎉", intro: "", tone: "leaf", icon: "🎉" }
    : { kicker: "Compra confirmada", title: "Recibimos tu pago", intro: "", tone: "leaf", icon: "✅" };
  return isPinMessage(message)
    ? { kicker: "PIN nuevo", title: "Tu perfil tiene PIN nuevo", intro: "Lo necesitarás para entrar a tu perfil.", tone: "ink", icon: "🔐" }
    : { kicker: "Soporte", title: "Novedades de tu reporte", intro: "Así va tu soporte:", tone: "sky", icon: "🛠️" };
}

/** «📧 Correo: x» → fila de datos; el resto, párrafos. */
function messageBody(message: string): string {
  const rows: { label: string; value: string; mono?: boolean }[] = [];
  const texts: string[] = [];
  for (const line of message.split("\n").map(l => l.trim()).filter(Boolean)) {
    const m = line.match(/^(\S{1,3}\s)?([A-Za-zÁÉÍÓÚáéíóúñÑ ]{3,22}):\s+(.+)$/);
    if (m) rows.push({ label: m[2]!.trim(), value: m[3]!.trim(), mono: /pin/i.test(m[2]!) });
    else texts.push(line);
  }
  // «…PIN nuevo: 4821» / «…contraseña nueva: abc» al final de una frase → fila aparte.
  const tail = texts.length === 1 && !rows.length ? texts[0]!.match(/^(.*?(PIN nuevo|contraseña nueva)):\s*(\S+)$/i) : null;
  if (tail) {
    return para(esc(tail[1]!) + ".") + infoBox(infoRows([{ label: /pin/i.test(tail[2]!) ? "PIN" : "Contraseña", value: tail[3]!, mono: true }]));
  }
  return texts.map(t => para(esc(t))).join("") + (rows.length ? infoBox(infoRows(rows)) : "");
}

export function updateEmailHtml(type: UpdateEmailType, platform: string, message: string, codesUrl = "", to = ""): string {
  const h = heading(type, message);
  return mangoEmail({
    preheader: `${h.title} · ${platformTitle(platform)}`,
    kicker: `${h.kicker} · ${platformTitle(platform)}`,
    title: h.title,
    intro: h.intro,
    tone: h.tone,
    icon: h.icon,
    body: messageBody(message) + codesButton(platform, codesUrl) + (type === "manguito" && isAiPaid(message) ? infoBox(infoRows([
      { label: "1. Toca el botón verde y pon este correo", value: to },
      { label: "2. Escribe tu código", value: "Te llega aquí, son 4 dígitos" },
    ]), { title: "Para usarlo, inicia sesión" }) : ""),
    cta: type === "manguito" ? { label: isAiPaid(message) ? "Entrar a Manguito Pro" : "Abrir Manguito Pro", url: STORE_URL + "manguito/" } : { label: "Ver mis cuentas", url: STORE_URL },
  });
}

function updateEmailKind(type: UpdateEmailType, message: string): EmailKind {
  if (type === "support_update") return isPinMessage(message) ? "pin_changed" : "support_update";
  if (type === "activation" || (type === "manguito" && isAiPaid(message))) return "purchase"; // sale primero en la cola, como toda compra
  return type;
}

/** Manda el correo si el cliente tiene uno guardado. Nunca lanza error. */
export async function emailCustomerUpdate(clientPhone: string, type: UpdateEmailType, platform: string, message: string, accountEmail = ""): Promise<void> {
  try {
    const customer = findCustomerByPhone(clientPhone);
    const to = customer?.email?.trim();
    if (!to || !message.trim()) return;
    // Renovada o cambiada: el botón de sus códigos, igual que al comprar.
    const codesUrl = accountEmail && (type === "renewed" || type === "account_replaced") ? deliveredAccount(clientPhone, platform, accountEmail)?.codesUrl ?? "" : "";
    await sendEmail(to, updateEmailSubject(type, platform, message), updateEmailHtml(type, platform, message, codesUrl, to), { kind: updateEmailKind(type, message) });
    if ((type === "activation" || (type === "manguito" && isAiPaid(message) && !isWholesaleAi(message))) && customer) await sendWelcomeEmail(customer); // compró como cliente nuevo
  } catch (err: any) {
    console.error("⚠️ correo de novedades al cliente:", err?.message);
  }
}

/** «Tienes una respuesta de Soporte»: el equipo contestó en el chat de la tienda. Nunca lanza error. */
export async function emailSupportChatReply(clientPhone: string, text: string): Promise<void> {
  try {
    const to = findCustomerByPhone(clientPhone)?.email?.trim();
    const clean = String(text || "").trim().slice(0, 1500);
    if (!to || !clean) return;
    const html = mangoEmail({
      preheader: "El equipo de Liordark te respondió en el chat de Soporte.",
      kicker: "Soporte",
      title: "Tienes una respuesta de Soporte",
      intro: "Esto te escribió el equipo de Liordark:",
      tone: "sky",
      icon: "💬",
      body: infoBox(`<tr><td style="padding: 0 2px;">${para(esc(clean).replace(/\n/g, "<br>"))}</td></tr>`, { title: "💬 Mensaje de Soporte" }),
      cta: { label: "Abrir liordark.com", url: STORE_URL },
      footnote: "Entra a «Soporte» en la tienda para seguir la conversación.",
    });
    await sendEmail(to, "💬 Tienes una respuesta de Soporte", html, { kind: "support_update" });
  } catch (err: any) {
    console.error("⚠️ correo de respuesta del chat de Soporte:", err?.message);
  }
}

// ── Compra: datos de acceso con el PIN del perfil ──

export type DeliveredAccount = {
  platform: string; email: string; password: string; profileName: string; pin: string; expiresAt: string | null;
  /** Bandeja de códigos de esa cuenta, sin iniciar sesión ("" si no usa códigos). */ codesUrl: string;
};

function deliveredAccount(phone: string, platform: string, accountEmail: string): DeliveredAccount | null {
  const d9 = String(phone || "").replace(/\D/g, "").slice(-9);
  const r = db.prepare(`
    SELECT p.id AS profileId, a.platform AS platform, a.email AS email, a.password AS password, a.has_profiles AS hp, a.pin_mode AS pinMode,
           p.profile_name AS profileName, p.pin AS pin, COALESCE(p.expires_override, a.expires_at) AS expiresAt
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE substr(p.client_phone, -9) = ? AND upper(a.platform) = upper(?) AND lower(a.email) = lower(?)
    ORDER BY p.updated_at DESC, p.id DESC LIMIT 1
  `).get(d9, platform, accountEmail) as any;
  if (!r) return null;
  return {
    platform: r.platform, email: r.email, password: r.password,
    profileName: r.hp ? (r.profileName || "") : "",
    pin: r.pinMode && r.pin ? String(r.pin) : "",
    expiresAt: r.expiresAt ?? null,
    codesUrl: codesUrlForProfile(r.profileId),
  };
}

const codesButton = (platform: string, url: string): string => url ? actionButton(`🔑 Ver códigos de ${platformTitle(platform)}`, url) : "";

export function purchaseEmail(accounts: DeliveredAccount[]): { subject: string; html: string } {
  const many = accounts.length > 1;
  const names = accounts.map(a => platformTitle(a.platform));
  const boxes = accounts.map(a => infoBox(infoRows([
    { label: "Correo", value: a.email },
    { label: "Contraseña", value: a.password },
    { label: "Perfil", value: a.profileName },
    { label: "PIN del perfil", value: a.pin, mono: true },
  ]), { title: platformTitle(a.platform), tag: a.expiresAt ? `Vence ${ddmmyyyy(a.expiresAt)}` : "" }) + codesButton(a.platform, a.codesUrl)).join("");
  const html = mangoEmail({
    tone: "leaf",
    icon: "🎉",
    preheader: `Tus datos de acceso de ${names.join(", ")}`,
    kicker: "Compra confirmada",
    title: many ? "¡Tus cuentas están listas! 🎉" : "¡Tu cuenta está lista! 🎉",
    intro: "Gracias por tu compra. Estos son tus datos de acceso; también los tienes siempre en «Mis cuentas».",
    body: boxes +
      (accounts.some(a => a.codesUrl) ? note("🔑 ¿Te pide un código al entrar? Toca <b>Ver códigos</b>: ahí aparece apenas llega, sin iniciar sesión. No compartas ese botón.") : "") +
      (accounts.some(a => a.pin) ? note("🔐 El <b>PIN del perfil</b> es para entrar a tu perfil. No lo compartas con nadie.") : "") +
      note("💡 Usa solo tu perfil y no cambies la contraseña de la cuenta. Si algo no funciona, repórtalo en <b>Soporte</b> dentro de la tienda y lo resolvemos."),
    cta: { label: "Ver mis cuentas", url: STORE_URL },
  });
  return {
    subject: many ? `🎉 ¡Tus cuentas están listas! (${names.join(", ")})` : `🎉 ¡Tu cuenta de ${names[0]} está lista!`,
    html,
  };
}

// Una compra con varias cuentas (combo) avisa varias veces seguidas: se
// juntan las que llegan en pocos segundos y sale un solo correo.
const pendingPurchases = new Map<string, { phone: string; items: { platform: string; email: string }[]; timer: NodeJS.Timeout }>();
const PURCHASE_BATCH_MS = 4000;

export function queuePurchaseEmail(phone: string, platform: string, accountEmail: string): void {
  const key = String(phone || "").replace(/\D/g, "").slice(-9);
  if (!key) return;
  const entry = pendingPurchases.get(key);
  if (entry) {
    entry.items.push({ platform, email: accountEmail });
    return;
  }
  const timer = setTimeout(() => flushPurchase(key), PURCHASE_BATCH_MS);
  pendingPurchases.set(key, { phone, items: [{ platform, email: accountEmail }], timer });
}

async function flushPurchase(key: string): Promise<void> {
  const entry = pendingPurchases.get(key);
  pendingPurchases.delete(key);
  if (!entry) return;
  try {
    const customer = findCustomerByPhone(entry.phone);
    const to = customer?.email?.trim();
    if (!to) return;
    const seen = new Set<string>();
    const accounts = entry.items
      .filter(i => { const k = i.platform.toUpperCase() + "|" + i.email.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
      .map(i => deliveredAccount(entry.phone, i.platform, i.email))
      .filter((a): a is DeliveredAccount => !!a);
    if (!accounts.length) return;
    const { subject, html } = purchaseEmail(accounts);
    await sendEmail(to, subject, html, { kind: "purchase" });
    if (customer) await sendWelcomeEmail(customer); // cliente nuevo: su bienvenida, aparte y una sola vez
  } catch (err: any) {
    console.error("⚠️ correo de compra:", err?.message);
  }
}

/** Correo corregido: se reenvía lo que no le llegó (sus cuentas vigentes, su último aviso de activación o
 *  de Manguito Pro, y la bienvenida). Devuelve cuántos correos salieron. */
export async function resendCustomerEmails(customer: Customer, active: { platform: string; email: string }[]): Promise<number> {
  const to = customer.email.trim();
  if (!to) return 0;
  let sent = 0;
  try {
    // CANVA, GEMINI y YOUTUBE no llevan datos de acceso: van con su aviso de activación.
    const accounts = active.filter(a => !/canva|gemini|youtube/i.test(a.platform)).slice(0, 10)
      .map(a => deliveredAccount(customer.phone, a.platform, a.email)).filter((a): a is DeliveredAccount => !!a);
    if (accounts.length) {
      const { subject, html } = purchaseEmail(accounts);
      if (await sendEmail(to, subject, html, { kind: "purchase" })) sent++;
    }
    const last = db.prepare(`
      SELECT type, platform, message, account_email AS accountEmail, MAX(id) AS id FROM customer_notifications
      WHERE substr(client_phone, -9) = ? AND type IN ('activation', 'manguito') AND created_at >= datetime('now', '-7 days')
      GROUP BY type, platform ORDER BY id LIMIT 4
    `).all(customer.phone.replace(/\D/g, "").slice(-9)) as { type: UpdateEmailType; platform: string; message: string }[];
    for (const n of last) {
      if (await sendEmail(to, updateEmailSubject(n.type, n.platform, n.message), updateEmailHtml(n.type, n.platform, n.message, "", to), { kind: updateEmailKind(n.type, n.message) })) sent++;
    }
    const w = welcomeEmail(customer);
    if (await sendEmail(to, w.subject, w.html, { kind: "welcome" })) { markWelcomeSent(customer.id); sent++; }
  } catch (err: any) {
    console.error("⚠️ reenviar correos:", err?.message);
  }
  return sent;
}

// ── Bienvenida y restablecer PIN ──

export function welcomeEmail(customer: Pick<Customer, "phone" | "email">): { subject: string; html: string } {
  return {
    subject: "🥭 ¡Bienvenido a Manguitope! Tu registro está listo",
    html: mangoEmail({
      tone: "mango",
      icon: "🥭",
      preheader: "Ya puedes comprar, renovar y ver tus cuentas cuando quieras.",
      kicker: "Bienvenido",
      title: "¡Tu cuenta fue creada con éxito!",
      intro: "Ya eres parte de Manguitope. Vuelve cuando quieras: desde la tienda compras, renuevas y ves tus cuentas, y todo te llega a este correo.",
      body: infoBox(infoRows([
        { label: "Entras con", value: "Tu correo y un código de 4 dígitos" },
        { label: "Tus cuentas", value: isInternalPhone(customer.phone) ? "Unidas a tu correo" : `Unidas a tu celular ${maskPhone(customer.phone)}` },
      ])) +
        note("Para comprar solo necesitas tu correo. Para ver tus cuentas, toca <b>Entrar</b> y te mandamos un código aquí. No lo compartas con nadie."),
      cta: { label: "Ir a la tienda", url: STORE_URL },
    }),
  };
}

export async function sendWelcomeEmail(customer: Pick<Customer, "id" | "phone" | "email">): Promise<void> {
  try {
    if (!customer.email || !welcomePending(customer.id)) return;
    const { subject, html } = welcomeEmail(customer);
    if (await sendEmail(customer.email, subject, html, { kind: "welcome" })) markWelcomeSent(customer.id);
  } catch (err: any) {
    console.error("⚠️ correo de bienvenida:", err?.message);
  }
}

export function pinResetEmail(url: string, minutes: number): { subject: string; html: string } {
  return {
    subject: "🔑 Crea tu PIN nuevo de Manguitope",
    html: mangoEmail({
      tone: "ink",
      icon: "🔑",
      preheader: `Tu enlace para crear un PIN nuevo (vale ${minutes} minutos).`,
      kicker: "Restablecer PIN",
      title: "Crea tu PIN nuevo",
      intro: "Recibimos un pedido para cambiar el PIN de tu cuenta. Toca el botón y elige uno nuevo de 4 números.",
      body: note(`⏱️ El enlace vale <b>${minutes} minutos</b> y sirve <b>una sola vez</b>.`),
      cta: { label: "Crear mi PIN nuevo", url },
      footnote: "¿No lo pediste? Ignora este correo: tu PIN actual sigue igual y nadie puede cambiarlo sin este enlace.",
    }),
  };
}

// ── Código de acceso (entrar / activar cuenta / confirmar correo) ──

export function loginCodeEmail(code: string, purpose: "register" | "login" | "verify" | "merge"): { subject: string; html: string; text: string } {
  const texts = {
    register: { kicker: "Ingresar", title: "Tu código para ingresar", intro: "Escríbelo en la tienda para ingresar." },
    login:    { kicker: "Ingresar", title: "Tu código para ingresar", intro: "Escríbelo en la tienda para ingresar." },
    merge:    { kicker: "Unir tus compras", title: "Tu código para unir tus compras", intro: "Escríbelo en la tienda para unir este registro con tus compras de siempre." },
    verify:   { kicker: "Confirmar correo", title: "Confirma tu correo", intro: "Escribe este código en la tienda para confirmar que este correo es tuyo." },
  }[purpose];
  const html = mangoEmail({
      tone: "ink",
      icon: purpose === "verify" ? "✉️" : "🔐",
      preheader: `Tu código es ${code} (vale 10 minutos).`,
      kicker: texts.kicker,
      title: texts.title,
      intro: texts.intro,
      body: codeBoxes(code) + note("⏱️ Vale <b>10 minutos</b> y sirve <b>una sola vez</b>. No lo compartas con nadie: nosotros nunca te lo pedimos."),
      footnote: "¿No lo pediste? Ignora este correo: sin el código nadie puede entrar a tu cuenta.",
  });
  return {
    subject: `Tu código de Liordark: ${code}`,
    html,
    // El texto empieza por el código (es lo que muestran las vistas previas sin HTML).
    text: `Tu código de Liordark: ${code}\n\n` + htmlToText(html, { dropCode: true }),
  };
}

export function emailChangedNotice(newEmailMasked: string): { subject: string; html: string } {
  return {
    subject: "Cambiaste el correo de tu cuenta de Liordark",
    html: mangoEmail({
      tone: "coral",
      icon: "🛡️",
      preheader: "Tu cuenta ahora usa otro correo para entrar.",
      kicker: "Aviso de seguridad",
      title: "Cambiaste tu correo",
      intro: `Tu cuenta ahora entra con ${newEmailMasked}. Desde ahora los códigos llegarán allí.`,
      body: note("Si no fuiste tú, escríbenos desde Soporte en la tienda cuanto antes.", "warn"),
    }),
  };
}
