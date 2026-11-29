import axios from "axios";
import crypto from "crypto";
import { env } from "../config/env";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { onDashboardEvent, emitDashboardEvent } from "../utils/live-events.util";
import {
  getSupportTicketById, listSupportTickets, countPendingSupportTickets, markSupportTicketResolved, type SupportTicket,
} from "../db/support-tickets.repository";
import {
  setTicketInReview, resolveTicketSolved, resetCodesForTicket, replaceOptions, replaceTicketAccount, replyToTicket,
} from "./support-reports.service";
import { approveUnlockRequest, rejectUnlockRequest } from "./login-unlock.service";
import { getUnlockRequest, listUnlockRequests } from "../db/login-unlock-requests.repository";
import * as chatRepo from "../db/support-ai.repository";
import { adminReply, adminClose } from "./support-ai.service";
import { findCustomerById } from "../db/customer.repository";
import { listAccountsByClientPhone } from "../db/access.repository";
import { limaTodayISO } from "./access.service";

// ─────────────────────────────────────────────────────────────
// 📲 LIORDARK OPS — el panel de bolsillo del dueño en Telegram.
// Avisos con botones (reportes, incidencias, desbloqueos, chats esperando)
// y comandos (/pendientes, /cliente, /ayuda). Funciona en un chat privado
// con el bot o en un grupo; SOLO obedecen los usuarios vinculados con un
// código que se genera en el panel (Configuración › 📲 Telegram).
// Transporte: long polling (getUpdates). El token vive en admin_settings y
// nunca sale del servidor (el panel solo ve los últimos 4 caracteres).
// Todo lo que hacen los botones usa la MISMA lógica que el panel.
// ─────────────────────────────────────────────────────────────

const K_TOKEN = "tg_token";
const K_CHAT = "tg_chat";
const K_USERS = "tg_users";
const K_NOTIFY = "tg_notify";
const K_BOT_ID = "tg_bot_id";

export type TgNotify = { reports: boolean; system: boolean; unlocks: boolean; chats: boolean; daily: boolean };
export const NOTIFY_KEYS: (keyof TgNotify)[] = ["reports", "system", "unlocks", "chats", "daily"];
type TgChat = { id: number; type: string; title: string };
type TgUser = { id: number; name: string };

// ── Ajustes guardados ──

function readJson<T>(key: string, fallback: T): T {
  try { const v = getAdminSetting(key); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; }
}
export const getToken = (): string => getAdminSetting(K_TOKEN) || "";
export const getLinkedChat = (): TgChat | null => readJson<TgChat | null>(K_CHAT, null);
export const getUsers = (): TgUser[] => readJson<TgUser[]>(K_USERS, []);
export function getNotify(): TgNotify {
  const saved = readJson<Partial<TgNotify>>(K_NOTIFY, {});
  const out: any = {};
  for (const k of NOTIFY_KEYS) out[k] = saved[k] !== false;
  return out as TgNotify;
}
export function setNotify(patch: Partial<TgNotify>): TgNotify {
  const cur = getNotify();
  for (const k of NOTIFY_KEYS) if (typeof patch[k] === "boolean") cur[k] = patch[k]!;
  setAdminSetting(K_NOTIFY, JSON.stringify(cur));
  return cur;
}

// ── Estado en memoria ──

let failedToken = "";        // token que Telegram rechazó (401/404): no se vuelve a consultar
let lastError = "";          // lo que se le muestra al dueño en el panel
let running: { token: string; abort: AbortController } | null = null;
let botInfo: { token: string; at: number; id: number; username: string; name: string } | null = null;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

/** Mensaje de error sin el token (por si una librería lo incluye en la URL). */
function clean(err: any, token: string): string {
  const raw = String(err?.response?.data?.description || err?.message || "error");
  return (token ? raw.split(token).join("***") : raw).slice(0, 200);
}

// ── API de Telegram ──

async function tg<T = any>(token: string, method: string, body: Record<string, unknown> = {}, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const r = await axios.post(`${env.TELEGRAM_API_BASE}/bot${token}/${method}`, body, {
    timeout: opts.timeoutMs ?? 15_000, ...(opts.signal ? { signal: opts.signal } : {}), validateStatus: s => s >= 200 && s < 300,
  });
  if (!r.data?.ok) throw Object.assign(new Error(String(r.data?.description || "Telegram no respondió bien")), { response: r });
  return r.data.result as T;
}

/** Quién es el bot (se guarda 5 min). Lanza si el token no sirve. */
export async function getBotInfo(token = getToken(), force = false): Promise<{ id: number; username: string; name: string }> {
  if (!force && botInfo && botInfo.token === token && Date.now() - botInfo.at < 5 * 60_000) return botInfo;
  const me = await tg<any>(token, "getMe");
  botInfo = { token, at: Date.now(), id: Number(me.id), username: String(me.username || ""), name: String(me.first_name || "") };
  return botInfo;
}

async function send(chatId: number, text: string, markup?: unknown): Promise<number | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const m = await tg<any>(token, "sendMessage", {
      chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true,
      ...(markup ? { reply_markup: markup } : {}),
    });
    return Number(m.message_id);
  } catch (err) {
    console.warn("⚠️ Telegram: no se pudo enviar el mensaje:", clean(err, token));
    return null;
  }
}

async function edit(chatId: number, messageId: number, text: string, markup?: unknown): Promise<void> {
  const token = getToken();
  if (!token) return;
  try {
    await tg(token, "editMessageText", {
      chat_id: chatId, message_id: messageId, text: text.slice(0, 4000), disable_web_page_preview: true,
      reply_markup: markup ?? { inline_keyboard: [] },
    });
  } catch (err) {
    console.warn("⚠️ Telegram: no se pudo editar el mensaje:", clean(err, token));
  }
}

async function answer(callbackId: string, text = "", alert = false): Promise<void> {
  const token = getToken();
  if (!token) return;
  try { await tg(token, "answerCallbackQuery", { callback_query_id: callbackId, text: text.slice(0, 190), show_alert: alert }); }
  catch { /* el aviso de «cargando» puede vencer: no importa */ }
}

/** Manda un aviso al chat vinculado (si hay y el tipo de aviso está encendido). */
async function notify(kind: keyof TgNotify, text: string, markup?: unknown): Promise<void> {
  const chat = getLinkedChat();
  if (!chat || !getNotify()[kind]) return;
  await send(chat.id, text, markup);
}

// ── Formato ──

const limaTime = () => new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
const last9 = (p: string) => String(p || "").replace(/\D/g, "").slice(-9);
const kb = (rows: { text: string; data: string }[][]) => ({
  inline_keyboard: rows.map(r => r.map(b => ({ text: b.text, callback_data: b.data }))),
});

function ticketText(t: SupportTicket): string {
  if (t.kind === "system") {
    return `🚨 Incidencia del sistema #${t.id}\n${t.problem}\n\n${t.details}`.slice(0, 3800);
  }
  const who = t.wholesalerId ? `Cliente de ${t.wholesalerName || "un mayorista"}${t.clientPhone ? ` (${last9(t.clientPhone)})` : ""}` : `Cliente: ${last9(t.clientPhone)}`;
  const state = t.status === "pending" ? "⏳ Nuevo" : t.status === "seen" ? "🔎 En revisión" : "✅ Atendido";
  return [
    `🆘 Reporte #${t.id} · ${t.platformTag}  ${state}`,
    `Problema: ${t.problem}`,
    who,
    t.accountEmail ? `Cuenta: ${t.accountEmail}` : "",
    t.profileName ? `Perfil: ${t.profileName}` : "",
  ].filter(Boolean).join("\n");
}

function ticketKeyboard(t: SupportTicket) {
  if (t.status === "attended") return { inline_keyboard: [] };
  if (t.kind === "system") return kb([[{ text: "✅ Atendido", data: `sy:${t.id}` }]]);
  const row1 = [] as { text: string; data: string }[];
  if (t.status === "pending") row1.push({ text: "🔎 En revisión", data: `rv:${t.id}` });
  row1.push({ text: "🎉 Listo", data: `ok:${t.id}` });
  const rows = [row1];
  const row2 = [{ text: "🔁 Reemplazar", data: `rp:${t.id}` }, { text: "💬 Responder", data: `re:${t.id}` }];
  rows.push(row2);
  if (t.kind === "codes") rows.push([{ text: "🔑 Restablecer códigos", data: `rs:${t.id}` }]);
  return kb(rows);
}

function chatSummary(chatId: number): { text: string; chat: chatRepo.SupportChat } | null {
  const chat = chatRepo.getChat(chatId);
  if (!chat) return null;
  const customer = chat.customerId ? findCustomerById(chat.customerId) : null;
  const phone = customer ? last9(customer.phone) : "";
  const last = chatRepo.listMessages(chat.id).filter(m => m.role === "customer").pop();
  const text = [
    `💬 Chat #${chat.id} espera a una persona`,
    phone ? `Cliente: ${phone}` : "Cliente: sin sesión",
    `Último mensaje: ${(last?.text || "(sin texto)").replace(/\s+/g, " ").slice(0, 300)}`,
    chat.handoffReason ? `Motivo del pase: ${chat.handoffReason}` : "",
  ].filter(Boolean).join("\n");
  return { text, chat };
}
const chatKeyboard = (id: number) => kb([[{ text: "💬 Responder", data: `ch:${id}` }, { text: "🔒 Cerrar", data: `cc:${id}` }]]);

function unlockText(id: number): { text: string; pending: boolean } | null {
  const r = getUnlockRequest(id);
  if (!r) return null;
  return {
    pending: r.status === "pending",
    text: [`🔓 Pedido de desbloqueo #${r.id}`, `Celular: ${r.phone}`, r.note ? `Nota: ${r.note.slice(0, 300)}` : ""].filter(Boolean).join("\n"),
  };
}
const unlockKeyboard = (id: number) => kb([[{ text: "🔓 Desbloquear", data: `ud:${id}` }, { text: "✖️ Rechazar", data: `ur:${id}` }]]);

// ── Avisos (eventos del panel) ──

async function onPanelEvent(evt: any): Promise<void> {
  try {
    if (evt.type === "support_report") {
      const t = getSupportTicketById(evt.id);
      if (!t || t.status === "attended") return;
      await notify(t.kind === "system" ? "system" : "reports", ticketText(t), ticketKeyboard(t));
    } else if (evt.type === "unlock_request") {
      const u = unlockText(evt.id);
      if (u?.pending) await notify("unlocks", u.text, unlockKeyboard(evt.id));
    } else if (evt.type === "support_chat" && evt.kind === "waiting") {
      const c = chatSummary(evt.id);
      if (c && c.chat.status === "waiting") await notify("chats", c.text, chatKeyboard(evt.id));
    }
  } catch (err: any) {
    console.warn("⚠️ Telegram: error preparando un aviso:", err?.message);
  }
}

// ── Vincular ──

let linkCode: { code: string; exp: number; tries: number } | null = null;

export function createLinkCode(): { code: string; expiresAt: string } {
  const code = String(crypto.randomInt(100000, 1000000));
  linkCode = { code, exp: Date.now() + 10 * 60_000, tries: 0 };
  return { code, expiresAt: new Date(linkCode.exp).toISOString() };
}
export function pendingLinkExpiry(): string | null {
  return linkCode && linkCode.exp > Date.now() ? new Date(linkCode.exp).toISOString() : null;
}

export function unlink(): void {
  setAdminSetting(K_CHAT, "");
  setAdminSetting(K_USERS, "[]");
  linkCode = null;
}
export function removeUser(id: number): void {
  setAdminSetting(K_USERS, JSON.stringify(getUsers().filter(u => u.id !== id)));
}

function tryLink(code: string, chat: any, from: any): string {
  if (!linkCode || linkCode.exp < Date.now()) return "Ese código ya venció. Genera uno nuevo en el panel.";
  linkCode.tries++;
  const ok = code.length === 6 && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(linkCode.code));
  if (!ok) {
    if (linkCode.tries >= 5) linkCode = null;
    return "Código incorrecto.";
  }
  linkCode = null;
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username || String(from.id);
  const users = getUsers().filter(u => u.id !== from.id);
  users.push({ id: Number(from.id), name: String(name).slice(0, 60) });
  setAdminSetting(K_USERS, JSON.stringify(users));
  const title = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || "Chat privado";
  setAdminSetting(K_CHAT, JSON.stringify({ id: Number(chat.id), type: String(chat.type), title: String(title).slice(0, 80) } satisfies TgChat));
  return "✅ Vinculado. Aquí llegarán tus avisos de Liordark. Escribe /ayuda para ver qué puedo hacer.";
}

const isAuthorized = (fromId: unknown) => getUsers().some(u => u.id === Number(fromId));

// ── Comandos ──

const HELP = [
  "📲 Liordark Ops",
  "/pendientes — reportes, chats y desbloqueos por atender",
  "/cliente 9XXXXXXXX — cuentas vigentes de un cliente",
  "/ayuda — esta lista",
  "",
  "Los avisos nuevos llegan solos con botones.",
].join("\n");

async function sendPending(chatId: number): Promise<void> {
  const open = listSupportTickets(500).filter(t => t.status !== "attended");
  const waiting = chatRepo.chatCounts().waiting;
  const unlocks = listUnlockRequests(true);
  await send(chatId, [
    "📋 Pendientes",
    `🆘 Reportes abiertos: ${countPendingSupportTickets()}`,
    `💬 Chats esperando: ${waiting}`,
    `🔓 Desbloqueos pendientes: ${unlocks.length}`,
    open.length ? "\nLos 5 reportes más viejos:" : "",
  ].filter(Boolean).join("\n"));
  for (const t of open.slice(0, 5)) await send(chatId, ticketText(t), ticketKeyboard(t));
}

async function sendClient(chatId: number, arg: string): Promise<void> {
  const phone = last9(arg);
  if (phone.length !== 9) return void await send(chatId, "Escribe el celular así: /cliente 9XXXXXXXX");
  const today = limaTodayISO();
  const seen = new Set<string>();
  const rows = listAccountsByClientPhone(phone)
    .filter(a => !a.expiresAt || a.expiresAt >= today)
    .filter(a => { const k = a.platform + "|" + a.email.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(a => `• ${a.platform} · ${a.email}${a.profileName ? ` · ${a.profileName}` : ""} · vence ${a.expiresAt ? a.expiresAt.split("-").reverse().join("/") : "sin fecha"}`);
  await send(chatId, rows.length ? `👤 ${phone}\n${rows.join("\n")}`.slice(0, 3900) : `👤 ${phone}\nNo tiene cuentas vigentes.`);
}

async function onMessage(msg: any): Promise<void> {
  const chat = msg.chat, from = msg.from;
  if (!chat || !from || from.is_bot) return;
  const text = String(msg.text || "").trim();

  // /vincular lo puede escribir cualquiera (si acierta el código, queda autorizado).
  const cmd = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  if (cmd && cmd[1].toLowerCase() === "vincular") {
    const reply = tryLink((cmd[2] || "").replace(/\s/g, ""), chat, from);
    await send(chat.id, reply);
    return;
  }
  if (!isAuthorized(from.id)) return; // desconocidos: se ignoran

  // Respuesta (reply) a un «Escribe tu respuesta…»
  const prompt = msg.reply_to_message?.text ? /^💬 Respondiendo al (reporte|chat) #(\d+)/.exec(String(msg.reply_to_message.text)) : null;
  if (prompt && text && !text.startsWith("/")) {
    const id = Number(prompt[2]);
    if (prompt[1] === "reporte") {
      const r = replyToTicket(id, text);
      await send(chat.id, r.ok ? `✅ Respuesta enviada al reporte #${id}.` : `⚠️ ${r.message}`);
    } else {
      const c = chatRepo.getChat(id);
      const err = c ? adminReply(c, text) : "Ese chat no existe.";
      await send(chat.id, err ? `⚠️ ${err}` : `✅ Respuesta enviada al chat #${id}.`);
    }
    return;
  }

  if (!cmd) return;
  switch (cmd[1].toLowerCase()) {
    case "pendientes": return sendPending(chat.id);
    case "cliente": return sendClient(chat.id, cmd[2] || "");
    case "ayuda": case "start": case "help": return void await send(chat.id, HELP);
  }
}

// ── Botones ──

async function finish(cb: any, text: string, markup?: unknown, toast = ""): Promise<void> {
  const m = cb.message;
  if (m) await edit(m.chat.id, m.message_id, `${m.text || ""}\n\n${text} · ${limaTime()}`, markup);
  await answer(cb.id, toast);
}

async function onCallback(cb: any): Promise<void> {
  if (!isAuthorized(cb.from?.id)) return void await answer(cb.id, "No autorizado", true);
  const m = cb.message;
  const [act, a, b] = String(cb.data || "").split(":");
  const id = Number(a);
  if (!m || !id) return void await answer(cb.id);

  // Reportes
  if (["rv", "ok", "rs", "rp", "rx", "bk", "re", "sy"].includes(act)) {
    const t = getSupportTicketById(id);
    if (!t) return finish(cb, "⚠️ Ese reporte ya no existe", { inline_keyboard: [] });
    if (t.status === "attended" && act !== "re") return finish(cb, "ℹ️ Ya estaba atendido", { inline_keyboard: [] });
    switch (act) {
      case "rv": {
        const r = setTicketInReview(id);
        return finish(cb, "🔎 En revisión (se avisó al cliente)", r ? ticketKeyboard(r.ticket) : undefined);
      }
      case "ok": {
        resolveTicketSolved(id);
        return finish(cb, "🎉 Listo (se avisó al cliente)", { inline_keyboard: [] });
      }
      case "sy": {
        markSupportTicketResolved(id, "solved", "");
        return finish(cb, "✅ Atendido", { inline_keyboard: [] });
      }
      case "rs": {
        const r = resetCodesForTicket(id);
        return r.ok ? finish(cb, "🔑 Códigos restablecidos", { inline_keyboard: [] }) : finish(cb, `⚠️ ${r.message}`, ticketKeyboard(t));
      }
      case "bk": return finish(cb, "↩️ Volviste", ticketKeyboard(t));
      case "rp": {
        const free = replaceOptions(t).fresh.slice(0, 3);
        if (!free.length) return finish(cb, "⚠️ No hay cuentas libres para reemplazar", ticketKeyboard(t));
        const rows = free.map(o => [{ text: `${o.email} · ${o.freeCount} libre(s)`.slice(0, 60), data: `rx:${id}:${o.id}` }]);
        rows.push([{ text: "↩️ Volver", data: `bk:${id}` }]);
        return finish(cb, "🔁 Elige la cuenta de reemplazo", kb(rows));
      }
      case "rx": {
        const r = replaceTicketAccount(id, "fresh", Number(b), "");
        return r.ok ? finish(cb, "🔁 Reemplazada (se avisó al cliente)", { inline_keyboard: [] }) : finish(cb, `⚠️ ${r.message}`, ticketKeyboard(t));
      }
      case "re": {
        await answer(cb.id);
        await send(m.chat.id, `💬 Respondiendo al reporte #${id}\nEscribe tu respuesta…`, { force_reply: true, input_field_placeholder: "Tu respuesta al cliente" });
        return;
      }
    }
  }

  // Desbloqueos
  if (act === "ud" || act === "ur") {
    const r = act === "ud" ? approveUnlockRequest(id) : rejectUnlockRequest(id);
    if (!r.ok) return finish(cb, r.status === 409 ? "ℹ️ Ya estaba atendido" : `⚠️ ${r.message}`, { inline_keyboard: [] });
    return finish(cb, act === "ud" ? "✅ Desbloqueado" : "✖️ Rechazado", { inline_keyboard: [] });
  }

  // Chats de Soporte IA
  if (act === "ch" || act === "cc") {
    const chat = chatRepo.getChat(id);
    if (!chat) return finish(cb, "⚠️ Ese chat ya no existe", { inline_keyboard: [] });
    if (chat.status === "closed") return finish(cb, "ℹ️ El chat ya estaba cerrado", { inline_keyboard: [] });
    if (act === "ch") {
      await answer(cb.id);
      await send(m.chat.id, `💬 Respondiendo al chat #${id}\nEscribe tu respuesta…`, { force_reply: true, input_field_placeholder: "Tu respuesta al cliente" });
      return;
    }
    adminClose(chat);
    emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "closed" });
    return finish(cb, "🔒 Chat cerrado", { inline_keyboard: [] });
  }
  await answer(cb.id);
}

// ── Transporte: long polling ──

async function handleUpdate(u: any): Promise<void> {
  try {
    if (u.callback_query) await onCallback(u.callback_query);
    else if (u.message) await onMessage(u.message);
  } catch (err: any) {
    console.warn("⚠️ Telegram: error atendiendo un mensaje:", clean(err, getToken()));
  }
}

async function pollLoop(token: string, signal: AbortSignal): Promise<void> {
  let offset = 0;
  try { await tg(token, "deleteWebhook", {}, { signal }); } catch { /* sigue: si falla de verdad, getUpdates lo dirá */ }
  while (!signal.aborted) {
    try {
      const updates = await tg<any[]>(token, "getUpdates", { timeout: 25, offset, allowed_updates: ["message", "callback_query"] }, { signal, timeoutMs: 40_000 });
      if (signal.aborted) return;
      lastError = "";
      for (const u of updates) {
        offset = Math.max(offset, Number(u.update_id) + 1);
        await handleUpdate(u);
      }
    } catch (err: any) {
      if (signal.aborted) return;
      const status = err?.response?.status;
      if (status === 401 || status === 404) {
        failedToken = token;
        lastError = "Telegram no acepta esta clave (token). Pega una nueva en el paso 1.";
        if (running?.token === token) running = null;
        return;
      }
      lastError = status === 409
        ? "Otro sistema está usando este bot a la vez. Revisa que no tenga otro programa conectado."
        : `No se pudo hablar con Telegram (${clean(err, token)}). Reintentando…`;
      await sleep(status === 409 ? 10_000 : 5_000, signal);
    }
  }
}

/** Arranca, reinicia o detiene la consulta a Telegram según el token guardado. */
export function restartTelegramPolling(): void {
  const token = getToken();
  if (running && running.token === token) return;
  if (running) { running.abort.abort(); running = null; }
  if (!token) { lastError = ""; return; }
  if (token === failedToken) return;
  lastError = "";
  const abort = new AbortController();
  running = { token, abort };
  pollLoop(token, abort.signal).catch(err => console.warn("⚠️ Telegram: se detuvo la consulta:", clean(err, token)));
}

// ── Token (rutas del panel) ──

export async function saveToken(raw: string): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const token = String(raw || "").trim();
  if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) return { ok: false, status: 400, message: "Esa clave no tiene el formato de @BotFather (números, dos puntos y letras)." };
  let me;
  try { me = await getBotInfo(token, true); }
  catch (err: any) {
    const s = err?.response?.status;
    return s === 401 || s === 404
      ? { ok: false, status: 400, message: "Telegram no aceptó esa clave. Cópiala de nuevo desde @BotFather." }
      : { ok: false, status: 502, message: "No pude hablar con Telegram para comprobar la clave. Intenta otra vez." };
  }
  const prevBot = getAdminSetting(K_BOT_ID);
  if (prevBot && prevBot !== String(me.id)) unlink(); // otro bot = otro vínculo
  setAdminSetting(K_BOT_ID, String(me.id));
  setAdminSetting(K_TOKEN, token);
  failedToken = "";
  restartTelegramPolling();
  return { ok: true };
}

export function deleteToken(): void {
  setAdminSetting(K_TOKEN, "");
  setAdminSetting(K_BOT_ID, "");
  unlink();
  botInfo = null; failedToken = ""; lastError = "";
  restartTelegramPolling();
}

export async function telegramStatus() {
  const token = getToken();
  let bot: { username: string; name: string } | null = null;
  let botError = "";
  if (token) {
    try { const b = await getBotInfo(token); bot = { username: b.username, name: b.name }; }
    catch (err: any) { botError = clean(err, token); }
  }
  return {
    configured: !!token,
    tokenTail: token ? token.slice(-4) : "",
    bot,
    chat: getLinkedChat() ? { type: getLinkedChat()!.type, title: getLinkedChat()!.title } : null,
    users: getUsers(),
    notify: getNotify(),
    linkExpiresAt: pendingLinkExpiry(),
    error: lastError || (botError && !bot ? "No se pudo consultar al bot: " + botError : ""),
  };
}

export async function sendTest(): Promise<{ ok: true } | { ok: false; message: string }> {
  const chat = getLinkedChat();
  if (!getToken() || !chat) return { ok: false, message: "Primero vincula un chat." };
  const id = await send(chat.id, "✅ Prueba de Liordark Ops");
  return id ? { ok: true } : { ok: false, message: "Telegram no pudo entregar el mensaje. Revisa que el bot siga en el chat." };
}

// ── Resumen diario 8:00 am Lima ──

function daysToVps(): number {
  const due = Math.min(28, Math.max(2, Number(getAdminSetting("vps_due_day") ?? 28) || 28));
  const lima = new Date(Date.now() - 5 * 3600e3);
  const day = lima.getUTCDate();
  if (day <= due) return due - day;
  const dim = new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth() + 1, 0)).getUTCDate();
  return dim - day + due;
}

export async function sendDailySummary(): Promise<void> {
  const d = daysToVps();
  await notify("daily", [
    "☀️ Resumen de hoy",
    `🆘 Reportes abiertos: ${countPendingSupportTickets()}`,
    `💬 Chats esperando: ${chatRepo.chatCounts().waiting}`,
    `🔓 Desbloqueos pendientes: ${listUnlockRequests(true).length}`,
    d === 0 ? "🖥️ Hoy vence el VPS: págalo hoy." : `🖥️ VPS: faltan ${d} día${d === 1 ? "" : "s"} para pagar.`,
  ].join("\n"));
}

function scheduleDaily(): void {
  const lima = new Date(Date.now() - 5 * 3600e3);
  let target = Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate(), 8, 0, 0);
  if (target <= lima.getTime()) target += 24 * 3600e3;
  setTimeout(() => {
    sendDailySummary().catch(() => {});
    scheduleDaily();
  }, target - lima.getTime()).unref?.();
}

let started = false;
export function startTelegramOps(): void {
  if (started) return;
  started = true;
  onDashboardEvent(evt => { void onPanelEvent(evt); });
  restartTelegramPolling();
  scheduleDaily();
}
