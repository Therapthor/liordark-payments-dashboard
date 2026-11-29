import { findCustomerById } from "../db/customer.repository";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { listArchivedAccountsByPhone } from "../db/access-history.repository";
import * as repo from "../db/support-ai.repository";
import { adminListView, adminChatView } from "./support-ai.service";
import { listReportableAccounts } from "./support-reports.service";
import { clientCodesAccounts, openClientCodeLink } from "./client-codes.service";

// ─────────────────────────────────────────────────────────────
// Panel › Soportes › Chats IA — vistas del dueño (celular completo; las del
// chat de la tienda siguen enmascaradas en support-ai.service.ts), cuentas del
// cliente del chat, «enviar código al chat» y respuestas rápidas editables.
// ─────────────────────────────────────────────────────────────

function phoneOf(customerId: number | null): string {
  const c = customerId ? findCustomerById(customerId) : null;
  return c ? String(c.phone || "").replace(/\D/g, "").slice(-9) : "";
}

export function adminListViewFull(filter: "active" | "waiting" | "closed" | "all") {
  const byId = new Map(repo.listChats(filter).map(c => [c.id, c]));
  return adminListView(filter).map(v => ({ ...v, phone: phoneOf(byId.get(v.id)?.customerId ?? null) }));
}

export function adminChatViewFull(chat: repo.SupportChat) {
  const v = adminChatView(chat);
  const messages = v.messages;
  return { ...v, phone: phoneOf(chat.customerId), canTools: !!chat.customerId, messages };
}

// ── Cuentas del cliente del chat ──

export function chatAccounts(chat: repo.SupportChat) {
  const customer = chat.customerId ? findCustomerById(chat.customerId) : null;
  if (!customer) return null;
  const phone = customer.phone;
  const withCodes = new Map(clientCodesAccounts(phone).map(a => [`${a.platform.toUpperCase()}|${a.email.toLowerCase()}`, a.accountId]));
  const active = listReportableAccounts(phone).map(a => ({
    platform: a.platform, platformTag: a.platformTag, email: a.email, profileName: a.profileName, expiresAt: a.expiresAt,
    codesAccountId: withCodes.get(`${a.platform.toUpperCase()}|${a.email.toLowerCase()}`) ?? null,
  }));
  const expired = listArchivedAccountsByPhone(phone).slice(0, 20).map(a => ({
    platform: a.platform, email: a.email, profileName: a.profileName, expiresAt: a.expiresAt,
  }));
  return { active, expired };
}

// ── Enviar un código al chat ──

export function sendCodeToChat(chat: repo.SupportChat, accountId: number):
  { ok: true; remaining: number } | { ok: false; status: number; message: string } {
  if (chat.status === "closed") return { ok: false, status: 409, message: "Este chat ya está cerrado." };
  const customer = chat.customerId ? findCustomerById(chat.customerId) : null;
  if (!customer) return { ok: false, status: 400, message: "El cliente no inició sesión en este chat." };
  const account = clientCodesAccounts(customer.phone).find(a => a.accountId === accountId);
  if (!account) return { ok: false, status: 404, message: "Esa cuenta no tiene códigos disponibles para este cliente." };
  const r = openClientCodeLink(customer.phone, accountId);
  if (!r.ok) return { ok: false, status: r.status, message: r.message };
  repo.addMessage({
    chatId: chat.id, role: "action", text: `El equipo envió el código de ${account.platform} (${account.email})`,
    meta: { tool: "admin_code", card: "code", token: r.token, platform: account.platform, email: account.email },
  });
  repo.updateChat(chat.id, { status: "human", adminUnread: 0 });
  return { ok: true, remaining: r.remaining };
}

// ── Respuestas rápidas (editables, guardadas en admin_settings) ──

export type QuickReply = { id: string; label: string; text: string };
const QUICK_KEY = "sai_quick_replies";
const DEFAULT_QUICK: QuickReply[] = [
  { id: "welcome", label: "👋 Bienvenida", text: "¡Hola! 👋 Soy parte del equipo de Liordark. Ya revisé tu caso y te voy ayudando por aquí. 🥭" },
  { id: "code", label: "🔑 Revisar código", text: "Te envié el código en este chat 🔑 Aparecerá en el cuadro en 1 a 2 minutos; úsalo apenas llegue." },
  { id: "bye", label: "🙏 Despedida y cerrar", text: "¡Listo! Quedó solucionado. Gracias por escribirnos, si necesitas algo más abre un chat nuevo. 🙌🥭" },
];

export function getQuickReplies(): QuickReply[] {
  try {
    const saved = JSON.parse(getAdminSetting(QUICK_KEY) || "[]") as Partial<QuickReply>[];
    return DEFAULT_QUICK.map(d => {
      const s = saved.find(x => x?.id === d.id);
      return { id: d.id, label: d.label, text: typeof s?.text === "string" && s.text.trim() ? s.text.slice(0, 1500) : d.text };
    });
  } catch { return DEFAULT_QUICK; }
}

export function saveQuickReplies(body: unknown): string | null {
  const list = Array.isArray((body as any)?.replies) ? (body as any).replies : null;
  if (!list) return "Faltan los textos.";
  const out = DEFAULT_QUICK.map(d => {
    const s = list.find((x: any) => x?.id === d.id);
    const text = typeof s?.text === "string" ? s.text.replace(/\u0000/g, "").trim().slice(0, 1500) : "";
    return { id: d.id, text: text || d.text };
  });
  setAdminSetting(QUICK_KEY, JSON.stringify(out));
  return null;
}

export function resetQuickReplies(): void { setAdminSetting(QUICK_KEY, "[]"); }
