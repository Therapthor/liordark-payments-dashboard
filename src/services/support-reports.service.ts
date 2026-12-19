import { db } from "../db/db";
import { snapshotReplaceSource, listSharedProfileChoices, suggestSharedProfile, providerRenewalProfileOf, markActivationDone } from "../db/access.repository";
import { recordAccountChange, undoAccountChange, type NewPlace } from "../db/account-undo.repository";
import {
  listAccountsByClientPhone, getActiveAccountForClient, getAccountById, listAccountsWithFreeProfiles,
  replaceClientAccount, replaceClientAccountManual, isFullAccountSource, listWholeFreeAccountIds, getReplaceSourceDate,
} from "../db/access.repository";
import {
  createSupportTicket, findOpenTicketForAccount, countTicketsTodayForClient, getSupportTicketById,
  markSupportTicketSeen, markSupportTicketResolved, listClientTickets, type SupportTicket,
  addSupportTicketReply, listRepliesByTickets, type SupportTicketReply,
} from "../db/support-tickets.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { createWholesalerNotification } from "../db/wholesaler-notifications.repository";
import { findOpenWholesalerTicket, countWholesalerTicketsToday } from "../db/support-tickets.repository";
import { getProfileById } from "../db/access.repository";
import { resetWholesalerCodeQuota, resetClientCodeQuota } from "../db/code-links.repository";
import { getCatalogProductByPlatform } from "../db/catalog.repository";
import { limaTodayISO } from "./access.service";
import { applyProfileRenewal } from "../db/renewal-pay-links.repository";
import { isSingleBrainPlatform, daysBetweenISO } from "../db/brain-platforms";
import { rankBestFit } from "../db/best-fit";
import { markProviderRenewed } from "./brain.service";

// ─────────────────────────────────────────────────────────────
// SOPORTES — el asistente de liordark.com ya no es un chat: el cliente
// solo elige botones y lo único que se guarda es el reporte de una cuenta
// «sin suscripción» (una vez por cuenta mientras siga abierto). Desde el
// panel > Soportes el admin avisa al cliente en su campanita de la web:
// «En revisión», «Tiene suscripción» o «Listo»; «Reemplazar cuenta»
// además da el mensaje con los datos nuevos para WhatsApp.
// ─────────────────────────────────────────────────────────────

const MAX_REPORTS_PER_DAY = 5;
export const NOSUB_PROBLEM = "Sin suscripción";

function last9(phone: string): string {
  return String(phone || "").replace(/\D/g, "").slice(-9);
}

function platformTitle(platform: string): string {
  return getCatalogProductByPlatform(platform)?.title || platform;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

// ── Cliente (liordark.com) ──

export type ReportableAccount = {
  platform: string; platformTag: string; email: string; profileName: string;
  expiresAt: string | null; reported: boolean; reportStatus: "pending" | "seen" | null;
};

/** Cuentas vigentes del cliente (sin repetir) y si ya tienen un reporte abierto. */
export function listReportableAccounts(phone: string): ReportableAccount[] {
  const today = limaTodayISO();
  const seen = new Set<string>();
  return listAccountsByClientPhone(phone, { retailOnly: true })
    .filter(a => !a.expiresAt || a.expiresAt >= today)
    .filter(a => {
      const key = a.platform.toUpperCase() + "|" + a.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(a => {
      const open = findOpenTicketForAccount(phone, a.platform, a.email);
      return {
        platform: a.platform, platformTag: platformTitle(a.platform), email: a.email,
        profileName: a.profileName || "", expiresAt: a.expiresAt,
        reported: !!open, reportStatus: open ? (open.status as "pending" | "seen") : null,
      };
    });
}

export type ReportResult =
  | { ok: true; ticket: SupportTicket }
  | { ok: false; status: number; message: string };

// Motivos que el cliente elige en «Soporte» (no escribe mensajes). El
// texto de `problem` es el que ve el admin en Soportes.
export const CLIENT_REPORT_REASONS = [
  { id: "nosub",    label: "No tiene suscripción o me pide pagar", problem: NOSUB_PROBLEM },
  { id: "password", label: "La contraseña no funciona",            problem: "Contraseña incorrecta" },
  { id: "logout",   label: "Me sacaron de la cuenta",              problem: "Le cerraron la sesión" },
  { id: "profile",  label: "Mi perfil está ocupado o lo borraron", problem: "Perfil ocupado o borrado" },
  { id: "code",     label: "Me pide un código y no llega",         problem: "Pide código y no llega" },
  { id: "other",    label: "Otro problema con la cuenta",          problem: "Otro problema" },
] as const;

export function reportNoSubscription(phone: string, platform: string, email: string): ReportResult {
  return reportClientProblem(phone, platform, email, "nosub");
}

/** Reporte de una cuenta del cliente con el motivo elegido (uno abierto por cuenta). */
export function reportClientProblem(phone: string, platform: string, email: string, reasonId: string): ReportResult {
  const reason = CLIENT_REPORT_REASONS.find(r => r.id === reasonId);
  if (!reason) return { ok: false, status: 400, message: "Elige qué le pasa a tu cuenta." };
  const account = getActiveAccountForClient(phone, platform, email);
  if (!account) return { ok: false, status: 404, message: "Esa cuenta no está activa en tu perfil." };
  if (account.expiresAt && account.expiresAt < limaTodayISO()) {
    return { ok: false, status: 409, message: "Esa cuenta ya venció. Renuévala desde «Mis cuentas»." };
  }
  if (findOpenTicketForAccount(phone, account.platform, account.email)) {
    return { ok: false, status: 409, message: "Ya reportaste esta cuenta ✋. Está en revisión; te avisaremos apenas quede lista." };
  }
  if (countTicketsTodayForClient(phone) >= MAX_REPORTS_PER_DAY) {
    return { ok: false, status: 429, message: "Ya enviaste varios reportes hoy ✋. Los estamos revisando: síguelos en «Mis reportes»." };
  }
  const profile = listAccountsByClientPhone(phone, { retailOnly: true })
    .find(a => a.platform.toUpperCase() === account.platform.toUpperCase() && a.email === account.email);
  const ticket = createSupportTicket({
    clientPhone: phone, wholesalerId: null, platform: account.platform, accountEmail: account.email,
    accountPassword: account.password, profileName: profile?.profileName || "",
    provider: account.provider || "", problem: reason.problem,
  });
  return { ok: true, ticket };
}

/** Lo que ve el cliente de cada reporte suyo: estado, cómo se resolvió y la
 *  última novedad. Sin contraseñas ni datos de otros. */
export type ClientTicketView = {
  id: number; kind: string; platform: string; platformTag: string; accountEmail: string; profileName: string;
  problem: string; status: "pending" | "seen" | "attended"; resolution: string; resolutionLabel: string;
  createdAt: string; reviewedAt: string | null; attendedAt: string | null;
  replies: { id: number; text: string; at: string }[];
};

const RESOLUTION_LABEL: Record<string, string> = {
  replaced:    "Te dimos una cuenta nueva",
  reactivated: "Tu cuenta fue reactivada",
  active:      "Tu cuenta tenía la suscripción activa",
  solved:      "El problema quedó solucionado",
  renewed:     "Tu renovación ya está activa ✅",
};

export function listClientTicketViews(phone: string): ClientTicketView[] {
  const tickets = listClientTickets(phone);
  const replies = listRepliesByTickets(tickets.map(t => t.id));
  return tickets.map(t => ({
    id: t.id, kind: t.kind, platform: t.platform, platformTag: t.platformTag, accountEmail: t.accountEmail,
    profileName: t.profileName, problem: t.problem, status: t.status, resolution: t.resolution,
    resolutionLabel: t.kind === "codes" && t.status === "attended"
      ? "Te restablecimos los intentos de códigos"
      : RESOLUTION_LABEL[t.resolution] || (t.status === "attended" ? "Atendido" : ""),
    createdAt: t.createdAt, reviewedAt: t.reviewedAt, attendedAt: t.attendedAt,
    replies: (replies.get(t.id) ?? []).map(r => ({ id: r.id, text: r.text, at: r.createdAt })),
  }));
}

/** El cliente pide (Soporte o «Códigos») que le restablezcan los intentos de
 *  códigos de hoy de una cuenta suya. La ruta ya validó que la cuenta es suya,
 *  tiene códigos y que gastó todos sus intentos de hoy. */
export function requestClientCodesReset(phone: string, accountId: number): ReportResult {
  const account = getAccountById(accountId);
  if (!account) return { ok: false, status: 404, message: "Esa cuenta no está en tu perfil." };
  if (findOpenTicketForAccount(phone, account.platform, account.email, "codes")) {
    return { ok: false, status: 409, message: "Ya pediste restablecer los intentos de esta cuenta ✋. Te avisamos en la campanita 🔔 apenas esté listo." };
  }
  if (countTicketsTodayForClient(phone) >= MAX_REPORTS_PER_DAY) {
    return { ok: false, status: 429, message: "Ya enviaste varios pedidos hoy ✋. Los estamos revisando: síguelos en «Mis reportes»." };
  }
  const profile = db.prepare(`
    SELECT id, profile_name AS profileName FROM access_profiles
    WHERE account_id = ? AND substr(client_phone, -9) = ? ORDER BY slot_number LIMIT 1
  `).get(account.id, last9(phone)) as { id: number; profileName: string } | undefined;
  const ticket = createSupportTicket({
    clientPhone: phone, wholesalerId: null, platform: account.platform, accountEmail: account.email,
    accountPassword: account.password, profileName: profile?.profileName || "",
    provider: account.provider || "", problem: CODES_RESET_PROBLEM, kind: "codes", profileId: profile?.id ?? null,
  });
  return { ok: true, ticket };
}

// ── Mensajes listos para WhatsApp ──

export function reviewMessage(platform: string): string {
  return `🔎 ¡Hola! Recibimos el reporte de tu cuenta de ${platformTitle(platform)} y ya está en revisión 🛠️\n` +
    `Te avisamos apenas quede lista. ¡Gracias por tu paciencia! 🥭`;
}

export function reactivatedMessage(platform: string): string {
  return `♻️ ¡Listo! Reactivamos tu cuenta de ${platformTitle(platform)}: ya tiene suscripción de nuevo ✅\n` +
    `Cierra sesión y vuelve a entrar con tus mismos datos. ¡Gracias por tu paciencia! 🥭`;
}

export function activeMessage(platform: string): string {
  return `✅ ¡Hola! Revisamos tu cuenta de ${platformTitle(platform)}: tiene su suscripción activa y no presenta caídas 🎬\n` +
    `Cierra sesión y vuelve a ingresar con tus datos para que se actualice. ¡Cualquier duda, aquí estamos! 🥭`;
}

export function solvedMessage(platform: string): string {
  return `🎉 ¡Listo! El problema de tu cuenta de ${platformTitle(platform)} ya está solucionado ✅\n` +
    `Si aún no carga, cierra sesión y vuelve a ingresar. ¡Gracias por tu paciencia! 🥭`;
}

export function replacementMessage(p: {
  platform: string; email: string; password: string; profileName: string; expiresAt: string | null; temporary: boolean;
}): string {
  const head = p.temporary
    ? `🔁 ¡Hola! Mientras solucionamos tu cuenta de ${platformTitle(p.platform)}, te dejamos esta cuenta temporal 🙌`
    : `🔁 ¡Hola! Te asignamos una nueva cuenta de ${platformTitle(p.platform)} 🎉`;
  const lines = [
    head, "",
    `📧 Correo: ${p.email}`,
    `🔑 Contraseña: ${p.password}`,
    ...(p.profileName ? [`👤 Perfil: ${p.profileName}`] : []),
    ...(p.expiresAt ? [`📅 Vence: ${fmtDate(p.expiresAt)} (tu misma fecha)`] : []),
    "", "¡Que la disfrutes! 🥭",
  ];
  return lines.join("\n");
}

// ── Panel mayorista (Soporte) ──
// El mayorista reporta un problema con la cuenta de un cliente suyo o
// pide que le restablezcan las consultas de códigos del día de una venta.
// Llega al mismo panel > Soportes; la respuesta le llega a su campanita.

export const WHOLESALE_REPORT_REASONS = [
  "No tiene suscripción / no funciona",
  "Pide código o verificación",
  "Contraseña incorrecta",
  "Otro",
] as const;
export const CODES_RESET_PROBLEM = "Restablecer límite de códigos";
/** «🔁 Pedir reemplazo» del panel mayorista (perfil o cuenta completa sin suscripción). */
export const WHOLESALE_REPLACE_REASON = "Sin suscripción — pide reemplazo";
const MAX_WHOLESALE_REPORTS_PER_DAY = 10;

export function reportWholesalerProblem(params: {
  wholesalerId: number; profileId: number; kind: "account" | "codes"; reason?: string; detail?: string;
  codesRemaining?: number | null;
}): ReportResult {
  const profile = getProfileById(params.profileId);
  if (!profile || profile.wholesalerId !== params.wholesalerId || !profile.clientPhone) {
    return { ok: false, status: 404, message: "No encontramos esa cuenta en tus clientes." };
  }
  const account = getAccountById(profile.accountId);
  if (!account) return { ok: false, status: 404, message: "No encontramos esa cuenta en tus clientes." };

  if (findOpenWholesalerTicket(params.wholesalerId, profile.id, params.kind)) {
    return { ok: false, status: 409, message: params.kind === "codes"
      ? "Ya pediste restablecer el límite de esta cuenta. Te avisamos apenas esté listo."
      : "Ya reportaste esta cuenta y está en revisión. Te avisamos apenas quede lista." };
  }
  if (countWholesalerTicketsToday(params.wholesalerId) >= MAX_WHOLESALE_REPORTS_PER_DAY) {
    return { ok: false, status: 429, message: "Ya enviaste varios reportes hoy. Si es urgente, escríbenos por WhatsApp." };
  }

  let problem: string;
  if (params.kind === "codes") {
    if (params.codesRemaining != null && params.codesRemaining > 0) {
      return { ok: false, status: 409, message: `Todavía te quedan ${params.codesRemaining} consultas hoy para esta cuenta.` };
    }
    problem = CODES_RESET_PROBLEM;
  } else {
    const reason = params.reason === WHOLESALE_REPLACE_REASON ? WHOLESALE_REPLACE_REASON
      : WHOLESALE_REPORT_REASONS.find(r => r === params.reason) ?? "Otro";
    const detail = String(params.detail ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (reason === "Otro" && !detail) return { ok: false, status: 400, message: "Cuéntanos qué pasa con la cuenta." };
    problem = detail ? `${reason} — ${detail}` : reason;
  }

  const ticket = createSupportTicket({
    clientPhone: profile.clientPhone, wholesalerId: params.wholesalerId, platform: account.platform,
    accountEmail: account.email, accountPassword: account.password, profileName: profile.profileName || "",
    provider: account.provider || "", problem, kind: params.kind, profileId: profile.id,
  });
  return { ok: true, ticket };
}

function wholesalerUpdate(t: SupportTicket, text: string): void {
  if (!t.wholesalerId) return;
  createWholesalerNotification(t.wholesalerId, "support_update", t.platform, t.accountEmail, text);
}

function clientRef(t: SupportTicket): string {
  return `${platformTitle(t.platform)} de tu cliente ${String(t.clientPhone).replace(/\D/g, "").slice(-9)}`;
}

// ── Panel ──

export function setTicketInReview(id: number): { ticket: SupportTicket; message: string } | null {
  const before = getSupportTicketById(id);
  if (!before) return null;
  const message = reviewMessage(before.platform);
  const ticket = before.status === "pending" ? markSupportTicketSeen(id) : before;
  if (before.status === "pending" && !before.wholesalerId) {
    createCustomerNotification(before.clientPhone, "support_update", before.platform, before.accountEmail, message);
  }
  if (before.status === "pending" && before.wholesalerId) {
    wholesalerUpdate(before, `🔎 Tu reporte de ${clientRef(before)} está en revisión. Te avisamos apenas quede listo.`);
  }
  return ticket ? { ticket, message } : null;
}

export function resolveTicketActive(id: number): { ticket: SupportTicket; message: string } | null {
  const before = getSupportTicketById(id);
  if (!before) return null;
  const message = activeMessage(before.platform);
  const ticket = markSupportTicketResolved(id, "active", message);
  if (before.status !== "attended" && !before.wholesalerId) {
    createCustomerNotification(before.clientPhone, "support_update", before.platform, before.accountEmail, message);
  }
  if (before.status !== "attended" && before.wholesalerId) {
    wholesalerUpdate(before, `✅ Revisamos ${clientRef(before)}: tiene su suscripción activa. Que cierre sesión y vuelva a entrar con sus datos.`);
  }
  return ticket ? { ticket, message } : null;
}

/** «♻️ Reactivada»: se reactivó la MISMA cuenta (sin cambiarla). */
export function resolveTicketReactivated(id: number): { ticket: SupportTicket; message: string } | null {
  const before = getSupportTicketById(id);
  if (!before) return null;
  const message = reactivatedMessage(before.platform);
  const ticket = markSupportTicketResolved(id, "reactivated", message);
  if (before.status !== "attended" && !before.wholesalerId) {
    createCustomerNotification(before.clientPhone, "support_update", before.platform, before.accountEmail, message);
  }
  if (before.status !== "attended" && before.wholesalerId) {
    wholesalerUpdate(before, `♻️ Reactivamos ${clientRef(before)}: ya tiene suscripción de nuevo. Que cierre sesión y vuelva a entrar con sus mismos datos.`);
  }
  return ticket ? { ticket, message } : null;
}

export function resolveTicketSolved(id: number): { ticket: SupportTicket; message: string } | null {
  const before = getSupportTicketById(id);
  if (!before) return null;
  const message = solvedMessage(before.platform);
  const ticket = markSupportTicketResolved(id, "solved", message);
  if (before.status !== "attended" && !before.wholesalerId) {
    createCustomerNotification(before.clientPhone, "support_update", before.platform, before.accountEmail, message);
  }
  if (before.status !== "attended" && before.wholesalerId) {
    wholesalerUpdate(before, `🎉 Listo: el problema de ${clientRef(before)} ya está solucionado.`);
  }
  return ticket ? { ticket, message } : null;
}

/** «✅ Ya la renové» (Spotify / Canva / Gemini): el dueño ya renovó con su
 *  proveedor → recién ahora se le suman los días al cliente y se le avisa
 *  («renovada»). Spotify (cuenta individual del cerebro): la cuenta también
 *  queda renovada con el proveedor. */
export function resolveTicketProviderRenewed(id: number): { ok: true; ticket: SupportTicket; message: string } | { ok: false; message: string } {
  const before = getSupportTicketById(id);
  if (!before) return { ok: false, message: "Pendiente no encontrado." };
  if (before.kind !== "renewal") return { ok: false, message: "Esto no es una renovación con el proveedor." };
  if (before.status === "attended") return { ok: true, ticket: before, message: "Ya estaba renovada." };
  const profile = before.profileId ? getProfileById(before.profileId) : null;
  if (!profile || !before.profileId) return { ok: false, message: "La cuenta del cliente ya no está en Accesos: súmale los días a mano." };
  if (!applyProfileRenewal(before.profileId, { now: true })) return { ok: false, message: "No se pudo sumar los días: revísalo en Accesos." };
  if (isSingleBrainPlatform(before.platform)) { try { markProviderRenewed(profile.accountId); } catch { /* la fecha del cliente ya quedó */ } }
  const message = `✅ Tu renovación de ${platformTitle(before.platform)} ya está activa.`;
  const ticket = markSupportTicketResolved(id, "renewed", message);
  return ticket ? { ok: true, ticket, message } : { ok: false, message: "No se pudo cerrar el pendiente." };
}

/** «✅ Renovada» en Pedidos pendientes (renovación de Spotify): igual que
 *  «Ya la renové» de Soportes — suma los días al cliente, renueva la cuenta
 *  y le avisa. Devuelve false si ese pendiente no es una renovación de proveedor. */
export function completeProviderRenewalPending(accountId: number): { handled: false } | { handled: true; ok: boolean; message: string } {
  const profileId = providerRenewalProfileOf(accountId);
  if (!profileId) return { handled: false };
  const profile = getProfileById(profileId);
  if (!profile) { markActivationDone(accountId); return { handled: true, ok: false, message: "La cuenta del cliente ya no está en Accesos: súmale los días a mano." }; }
  if (!applyProfileRenewal(profileId, { now: true })) return { handled: true, ok: false, message: "No se pudo sumar los días: revísalo en Accesos." };
  if (isSingleBrainPlatform((db.prepare(`SELECT platform FROM access_accounts WHERE id = ?`).get(profile.accountId) as { platform: string } | undefined)?.platform)) { try { markProviderRenewed(profile.accountId); } catch { /* la fecha del cliente ya quedó */ } }
  markActivationDone(accountId);
  return { handled: true, ok: true, message: "Renovada." };
}

/** «Restablecer límite» (reporte de códigos del mayorista): las consultas de
 *  hoy de esa venta dejan de contar y se cierra el reporte. */
export function resetCodesForTicket(id: number): { ok: true; ticket: SupportTicket; message: string } | { ok: false; message: string } {
  const before = getSupportTicketById(id);
  if (!before) return { ok: false, message: "Reporte no encontrado." };
  if (before.kind !== "codes") return { ok: false, message: "Este reporte no es de códigos." };
  if (!before.wholesalerId) {
    // Cliente de liordark.com: se restablecen sus intentos de hoy de esa cuenta.
    const accountId = before.profileId ? getProfileById(before.profileId)?.accountId : undefined;
    resetClientCodeQuota(before.clientPhone, accountId);
    const message = `🔑 Listo: te restablecimos los intentos de códigos de hoy de tu cuenta de ${platformTitle(before.platform)}. Ya puedes volver a pedir tu código en «Códigos».`;
    const ticket = markSupportTicketResolved(id, "solved", message);
    if (before.status !== "attended") {
      createCustomerNotification(before.clientPhone, "support_update", before.platform, before.accountEmail, message);
    }
    return { ok: true, ticket: ticket ?? before, message };
  }
  if (!before.profileId) return { ok: false, message: "Este reporte no es de códigos." };
  resetWholesalerCodeQuota(before.profileId);
  const message = `🔑 Listo: te restablecimos las consultas de códigos de hoy de ${clientRef(before)}. Ya puedes volver a consultar.`;
  const ticket = markSupportTicketResolved(id, "solved", message);
  if (before.status !== "attended") wholesalerUpdate(before, message);
  return { ok: true, ticket: ticket ?? before, message };
}

export const MAX_REPLY_CHARS = 600;

/** El equipo responde un reporte con un mensaje: se guarda bajo el reporte y
 *  avisa en la campanita (y por correo, si el cliente tiene) o al mayorista.
 *  Nunca por WhatsApp. */
export function replyToTicket(id: number, rawText: string):
  { ok: true; reply: SupportTicketReply } | { ok: false; status: number; message: string } {
  const ticket = getSupportTicketById(id);
  if (!ticket) return { ok: false, status: 404, message: "Reporte no encontrado." };
  if (ticket.kind === "system" || (!ticket.clientPhone && !ticket.wholesalerId)) {
    return { ok: false, status: 400, message: "Este aviso es automático: no tiene a quién responder." };
  }
  const text = String(rawText ?? "").replace(/\u0000/g, "").trim();
  if (!text) return { ok: false, status: 400, message: "Escribe el mensaje." };
  if (text.length > MAX_REPLY_CHARS) return { ok: false, status: 400, message: `Máximo ${MAX_REPLY_CHARS} letras.` };
  const reply = addSupportTicketReply(id, text);
  if (ticket.wholesalerId) {
    wholesalerUpdate(ticket, `💬 Soporte respondió tu reporte de ${clientRef(ticket)}:\n${text}`);
  } else {
    createCustomerNotification(ticket.clientPhone, "support_update", ticket.platform, ticket.accountEmail,
      `💬 Soporte respondió tu reporte de ${platformTitle(ticket.platform)}:\n${text}`);
  }
  return { ok: true, reply };
}

export type ReplaceOption = {
  id: number; email: string; expiresAt: string | null; freeCount: number; usedCount: number; totalCount: number;
  codes: number; // 1 = tiene «🔑 Código» (el cliente verá Códigos con esa cuenta)
  renewing?: number;
  daysLeft?: number | null; // días que le quedan a la cuenta con el proveedor
  isNew?: boolean;          // cuenta nueva vendible (si se usa de reemplazo se pierde para venta)
  covers?: boolean;         // dura hasta la fecha del cliente
  // «Ya en uso»: perfiles de la cuenta para elegir (el mejor viene marcado).
  profiles?: { name: string; free: boolean; guests: number }[];
  suggestedProfile?: string;
};

/** Mejor opción (regla «mejor hueco», db/best-fit.ts) para mostrar arriba en el panel. */
export type ReplaceBest = { id: number; tail: string; daysLeft: number | null; clientDays: number | null; isNew: boolean; covers: boolean };

/** Destinos para el reemplazo: cuentas vigentes de la misma plataforma.
 *  fresh = con perfil libre (el cliente ocupa ese perfil); shared = todas
 *  (uso temporal: se le pasan los datos sin ocupar perfil). */
/** A quién se le cambia la cuenta: lo mismo sirve para un reporte de
 *  Soportes que para «Cambiar cuenta» desde Accesos. */
export type ReplaceSubject = { clientPhone: string; platform: string; accountEmail: string; wholesalerId: number | null };

type ReplaceOptions = { fresh: ReplaceOption[]; shared: ReplaceOption[]; full: boolean; single: boolean; best: ReplaceBest | null };

export function replaceOptions(ticket: SupportTicket): ReplaceOptions {
  return replaceOptionsFor(ticket);
}

/** Según lo que compró: single = su cuenta actual es de un solo lugar → «nueva»
 *  = otra cuenta ENTERA libre. full = además la plataforma tiene perfiles (es
 *  una cuenta completa de verdad, no una venta normal de una plataforma sin
 *  perfiles como ChatGPT). Un perfil → un perfil libre. */
export function replaceOptionsFor(ticket: ReplaceSubject): ReplaceOptions {
  const today = limaTodayISO();
  const rows = db.prepare(`
    SELECT a.id AS id, a.email AS email, a.expires_at AS expiresAt,
           SUM(CASE WHEN p.id IS NOT NULL AND p.client_phone = '' AND p.wholesaler_id IS NULL THEN 1 ELSE 0 END) AS freeCount,
           SUM(CASE WHEN p.client_phone != '' OR p.wholesaler_id IS NOT NULL THEN 1 ELSE 0 END) AS usedCount,
           COUNT(p.id) AS totalCount,
           (a.codes_enabled = 1 AND a.code_source IS NOT NULL) AS codes,
           (a.brain_action = 'renew' AND a.brain_action_for = a.expires_at) AS renewing
    FROM access_accounts a
    LEFT JOIN access_profiles p ON p.account_id = a.id
    WHERE a.platform = ? AND (a.expires_at IS NULL OR a.expires_at >= ?) AND lower(a.email) != lower(?) AND a.sale_paused = 0
    GROUP BY a.id
    ORDER BY a.expires_at DESC
  `).all(ticket.platform.toUpperCase(), today, ticket.accountEmail) as ReplaceOption[];
  const single = isFullAccountSource(ticket.clientPhone, ticket.platform, ticket.accountEmail, ticket.wholesalerId);
  const full = single && (getCatalogProductByPlatform(ticket.platform)?.hasProfiles ?? true);
  const freeIds = single
    ? listWholeFreeAccountIds(ticket.platform, today)
    : new Set(listAccountsWithFreeProfiles(ticket.platform, 1, today).map(a => a.id));
  // «Mejor hueco»: el cliente conserva su fecha; se sugiere la cuenta que menos
  // sobra y se marcan las nuevas (se pierden para venta).
  const clientDate = getReplaceSourceDate(ticket.clientPhone, ticket.platform, ticket.accountEmail, ticket.wholesalerId);
  const daysOf = (d: string | null) => (d ? daysBetweenISO(today, d) : null);
  const freshRows = rows.filter(r => r.freeCount > 0 && freeIds.has(r.id));
  const ranked = rankBestFit(ticket.platform.toUpperCase(), freshRows.map(r => ({
    accountId: r.id, providerDate: r.expiresAt, inUse: r.usedCount > 0, renewing: r.renewing === 1, row: r,
  })), clientDate, today);
  const fresh = ranked.map(x => ({ ...x.row, daysLeft: daysOf(x.row.expiresAt), isNew: x.fit.isNew, covers: x.fit.covers }));
  const top = ranked[0];
  const best: ReplaceBest | null = top ? {
    id: top.row.id, tail: top.row.email.slice(-4), daysLeft: daysOf(top.row.expiresAt),
    clientDays: daysOf(clientDate), isNew: top.fit.isNew, covers: top.fit.covers,
  } : null;
  return {
    fresh,
    shared: rows.map(r => {
      const profiles = listSharedProfileChoices(r.id);
      return { ...r, daysLeft: daysOf(r.expiresAt), profiles, suggestedProfile: suggestSharedProfile(profiles)?.name ?? "" };
    }),
    full,
    single,
    best,
  };
}

export function replaceTicketAccount(
  id: number, mode: "fresh" | "shared", targetAccountId: number, profileName: string
): { ok: true; ticket: SupportTicket; message: string; codesWarning: string; undoId: number | null } | { ok: false; message: string } {
  const ticket = getSupportTicketById(id);
  if (!ticket) return { ok: false, message: "Reporte no encontrado." };
  if (ticket.status === "attended") return { ok: false, message: "Este reporte ya está resuelto." };
  const done = replaceClientTo(ticket, mode, targetAccountId, profileName, ticket.id);
  if (!done.ok) return done;
  const resolved = markSupportTicketResolved(id, "replaced", done.message);
  return { ok: true, ticket: resolved ?? ticket, message: done.message, codesWarning: done.codesWarning, undoId: done.undoId };
}

/** Cambia la cuenta del cliente: «fresh» = pasa a un perfil libre de la
 *  cuenta elegida; «shared» = uso temporal con los datos de una cuenta que
 *  ya usan otros (no ocupa perfil). Conserva su fecha y le avisa por la
 *  campanita (cliente o mayorista). Devuelve el mensaje para enviarle. */
export function replaceClientTo(
  ticket: ReplaceSubject, mode: "fresh" | "shared", targetAccountId: number, profileName: string, ticketId: number | null = null
): { ok: true; message: string; email: string; codesWarning: string; undoId: number | null } | { ok: false; message: string } {
  const target = getAccountById(targetAccountId);
  if (!target || target.platform.toUpperCase() !== ticket.platform.toUpperCase()) {
    return { ok: false, message: "Elige una cuenta de la misma plataforma." };
  }
  if (target.email.toLowerCase() === ticket.accountEmail.toLowerCase()) {
    return { ok: false, message: "Elige una cuenta distinta a la actual." };
  }
  let newProfile = "";
  let fullAccount = false;
  let expiresAt: string | null = null;
  let temporary = mode === "shared";
  let undoId: number | null = null;
  try {
    const from = snapshotReplaceSource(ticket.clientPhone, ticket.platform, ticket.accountEmail, ticket.wholesalerId);
    const accBefore = db.prepare(`SELECT expires_at AS e FROM access_accounts WHERE id = ?`).get(targetAccountId) as { e: string | null } | undefined;
    let to: NewPlace | null = null;
    const apply = db.transaction(() => {
      // «Ya en uso»: SIEMPRE con un perfil de esa cuenta (el cliente tiene que saber cuál usar).
      let sharedProfile = "";
      let freeProfileId: number | null = null;
      if (mode === "shared") {
        const choices = listSharedProfileChoices(targetAccountId);
        if (choices.length) {
          const wanted = profileName.trim().toLowerCase();
          let pick = wanted ? (choices.find(c => c.name.trim().toLowerCase() === wanted && c.free) ?? choices.find(c => c.name.trim().toLowerCase() === wanted)) : suggestSharedProfile(choices);
          if (!pick) throw new Error("Ese perfil no es de la cuenta elegida. Elige uno de la lista.");
          sharedProfile = pick.name;
          // Perfil libre: el cliente lo ocupa (igual que en «cuenta libre»), salvo cuenta completa que pide la cuenta entera libre.
          if (pick.free && !isFullAccountSource(ticket.clientPhone, ticket.platform, ticket.accountEmail, ticket.wholesalerId)) {
            const nm = pick.name;
            const r = db.prepare(`SELECT id FROM access_profiles WHERE account_id = ? AND profile_name = ? AND client_phone = '' AND wholesaler_id IS NULL AND pin_reset_pending = 0 ORDER BY slot_number LIMIT 1`).get(targetAccountId, nm) as { id: number } | undefined;
            freeProfileId = r?.id ?? null;
          }
        }
      }
      if (mode === "fresh" || freeProfileId) {
        temporary = false;
        replaceClientAccount({
          clientPhone: ticket.clientPhone, platform: ticket.platform, email: ticket.accountEmail,
          targetAccountId, wholesalerId: ticket.wholesalerId, ...(freeProfileId ? { profileId: freeProfileId } : {}),
        });
        const row = db.prepare(`
          SELECT p.id AS profileId, p.profile_name AS profileName, COALESCE(p.expires_override, a.expires_at) AS expiresAt, a.has_profiles AS hasProfiles
          FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
          WHERE p.account_id = ? AND substr(p.client_phone, -9) = ? ORDER BY p.id DESC LIMIT 1
        `).get(targetAccountId, last9(ticket.clientPhone)) as { profileId: number; profileName: string; expiresAt: string | null; hasProfiles: number } | undefined;
        // Cuenta completa: no hay perfil que nombrar.
        fullAccount = !!row && !row.hasProfiles;
        newProfile = fullAccount ? "" : row?.profileName || "";
        expiresAt = row?.expiresAt ?? null;
        to = { kind: "profile", accountId: targetAccountId, accountEmail: target.email, profileId: row?.profileId ?? null, overrideId: null, profileName: newProfile, accountExpiresBefore: accBefore?.e ?? null };
      } else {
        replaceClientAccountManual({
          clientPhone: ticket.clientPhone, platform: ticket.platform, email: ticket.accountEmail,
          wholesalerId: ticket.wholesalerId,
          newEmail: target.email, newPassword: target.password,
          newProfileName: sharedProfile.slice(0, 60), newProvider: target.provider || "",
        });
        const row = db.prepare(`
          SELECT id, profile_name AS profileName, expires_at AS expiresAt FROM manual_account_overrides
          WHERE substr(client_phone, -9) = ? AND platform = ? AND email = ? ORDER BY id DESC LIMIT 1
        `).get(last9(ticket.clientPhone), ticket.platform.toUpperCase(), target.email) as { id: number; profileName: string; expiresAt: string | null } | undefined;
        newProfile = row?.profileName || "";
        expiresAt = row?.expiresAt ?? null;
        to = { kind: "override", accountId: targetAccountId, accountEmail: target.email, profileId: null, overrideId: row?.id ?? null, profileName: newProfile, accountExpiresBefore: null };
      }
      if (from && to) {
        undoId = recordAccountChange({
          platform: ticket.platform, clientPhone: ticket.clientPhone, wholesalerId: ticket.wholesalerId,
          mode, temporary, from, to, ticketId,
        });
      }
    });
    apply();
  } catch (err: any) {
    return { ok: false, message: err?.message || "No se pudo reemplazar la cuenta." };
  }

  const message = replacementMessage({
    platform: ticket.platform, email: target.email, password: target.password,
    profileName: newProfile, expiresAt, temporary,
  });
  if (ticket.wholesalerId) {
    const detail = [
      `Cliente: ${String(ticket.clientPhone).replace(/\D/g, "").slice(-9)}`,
      `📧 Correo: ${target.email}`, `🔑 Contraseña: ${target.password}`,
      ...(newProfile ? [`👤 Perfil: ${newProfile}`] : fullAccount ? ["👤 Cuenta completa"] : []),
      ...(expiresAt ? [`📅 Vence: ${fmtDate(expiresAt)}`] : []),
    ].join("\n");
    createWholesalerNotification(ticket.wholesalerId, "account_replaced", ticket.platform, target.email, detail);
  }
  if (!ticket.wholesalerId) {
    const detail = [
      `📧 Correo: ${target.email}`, `🔑 Contraseña: ${target.password}`,
      ...(newProfile ? [`👤 Perfil: ${newProfile}`] : fullAccount ? ["👤 Cuenta completa"] : []),
      ...(expiresAt ? [`📅 Vence: ${fmtDate(expiresAt)}`] : []),
    ].join("\n");
    createCustomerNotification(ticket.clientPhone, "account_replaced", ticket.platform, target.email, detail);
  }
  const codesWarning = target.codesEnabled && target.codeSource ? ""
    : "La cuenta nueva no tiene «🔑 Código»: no verá Códigos hasta que lo actives (Accesos › ⋯ › Editar cuenta).";
  return { ok: true, message, email: target.email, codesWarning, undoId };
}

/** «↩️ Reversa»: regresa al cliente (o mayorista) a la cuenta de antes y le avisa
 *  por la campanita, igual que un reemplazo. Si un reporte se resolvió con ese
 *  cambio, le deja una nota (no lo reabre). */
export function undoReplacement(undoId: number):
  { ok: true; message: string; email: string; profileName: string } | { ok: false; message: string } {
  let r;
  try {
    r = undoAccountChange(undoId);
  } catch (err: any) {
    return { ok: false, message: err?.message || "No se pudo regresar al cliente." };
  }
  const u = r.undo;
  const acc = r.accountId ? getAccountById(r.accountId) : null;
  const fromOv = u.fromSnapshot as Record<string, any>;
  const email = acc?.email ?? r.email;
  const password = acc?.password ?? String(fromOv.password ?? "");
  const detail = [
    ...(u.wholesalerId ? [`Cliente: ${String(u.clientPhone).replace(/\D/g, "").slice(-9)}`] : []),
    `↩️ Te regresamos a tu cuenta anterior de ${platformTitle(u.platform)}.`,
    `📧 Correo: ${email}`, `🔑 Contraseña: ${password}`,
    ...(r.profileName ? [`👤 Perfil: ${r.profileName}`] : r.fullAccount ? ["👤 Cuenta completa"] : []),
    ...(r.expiresAt ? [`📅 Vence: ${fmtDate(r.expiresAt)}`] : []),
  ].join("\n");
  if (u.wholesalerId) createWholesalerNotification(u.wholesalerId, "account_replaced", u.platform, email, detail);
  else createCustomerNotification(u.clientPhone, "account_replaced", u.platform, email, detail);
  if (u.ticketId && getSupportTicketById(u.ticketId)) {
    addSupportTicketReply(u.ticketId, "↩️ Reversa: el cambio de cuenta se deshizo y el cliente volvió a su cuenta anterior.", "sistema");
  }
  return { ok: true, message: `Listo: ${localLast3(u.clientPhone)} volvió a su cuenta anterior.`, email, profileName: r.profileName };
}

const localLast3 = (phone: string) => "…" + String(phone).replace(/\D/g, "").slice(-3);

