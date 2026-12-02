import fs from "fs";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { findWholesalerById } from "../db/wholesaler.repository";
import { Router } from "express";
import multer from "multer";
import { verifyCustomerSessionToken, CUSTOMER_SESSION_COOKIE } from "../services/customer-auth.service";
import { findCustomerById, isCustomerSuspended, type Customer } from "../db/customer.repository";
import { isPhoneBlocked } from "../db/security.repository";
import { clientIp } from "../services/security.service";
import { loginRateLimit } from "../utils/rate-limit.util";
import * as repo from "../db/support-ai.repository";
import {
  LIMITS, GREETINGS, WHOLESALE_GREETING, TOPICS, hashIp, aiAvailable, guardMessage, handleCustomerMessage, handoffChat, closeChat,
  customerView, saveChatImage, uploadPath, adminConfigView, saveSupportConfig, addSupportCredential,
  editSupportCredential, deleteSupportCredential, testSupportConnection,
  adminClose, isBusy,
} from "../services/support-ai.service";
import {
  adminListViewFull, adminChatViewFull, chatAccounts, sendCodeToChat, getQuickReplies, saveQuickReplies, resetQuickReplies,
  adminSend, saveAdminImage, chatCatalog, sendCardToChat, chatTickets,
} from "../services/support-ai-admin.service";
import {
  listInbox, inboxDetail, inboxSend, inboxUpload, inboxAccounts, inboxReplaceOptions, inboxReplace, inboxSendCode, inboxCard, inboxClose, inboxSummarize,
} from "../services/support-inbox.service";
import { listBadEmails, resetBadEmail } from "../services/bad-emails.service";
import { emitDashboardEvent } from "../utils/live-events.util";

// ─────────────────────────────────────────────────────────────
// SOPORTE CON IA
//  · Tienda (sin exigir sesión): /api/store/support-ai/…   (supportAiPublicRoutes)
//  · Panel (requireAuth):        /api/support-ai/…         (supportAiAdminRoutes)
// Ver services/support-ai.service.ts.
// ─────────────────────────────────────────────────────────────

const MB = 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Math.floor(0.8 * MB), files: 1, fields: 4 } });

// ── Soporte web en pausa → WhatsApp (pedido del dueño, dic-2026) ──
// «whatsapp» (por defecto): el chat de la web no abre; los botones de soporte
// mandan al WhatsApp del negocio con el celular del cliente en el mensaje.
// «chat»: vuelve el chat con IA. Se cambia en Configuración › 🎧 Soporte IA.
const WEB_MODE_KEY = "support_web_mode";
export const SUPPORT_WHATSAPP = "51963081436";
export function supportWebMode(): "whatsapp" | "chat" { return getAdminSetting(WEB_MODE_KEY) === "chat" ? "chat" : "whatsapp"; }
const last9 = (p: string) => String(p || "").replace(/\D/g, "").slice(-9);

function sessionCustomer(req: any): Customer | null {
  const id = verifyCustomerSessionToken(req.cookies?.[CUSTOMER_SESSION_COOKIE]);
  const c = id ? findCustomerById(id) : null;
  if (!c || isCustomerSuspended(c) || isPhoneBlocked(c.phone)) return null;
  return c;
}

/**
 * Chat sin sesión y el cliente acaba de iniciar sesión en este navegador: el chat
 * pasa a ser suyo y sigue la misma conversación (la IA ya puede ver sus cuentas).
 */
function claimIfLoggedIn(req: any, chat: repo.SupportChat): repo.SupportChat {
  if (chat.customerId || chat.status === "closed") return chat;
  const c = sessionCustomer(req);
  if (!c) return chat;
  repo.updateChat(chat.id, { customerId: c.id });
  repo.addMessage({ chatId: chat.id, role: "action", text: "El cliente inició sesión: ya puedes ver sus cuentas. Sigue con su mismo tema.", meta: { tool: "login" } });
  return repo.getChat(chat.id) ?? chat;
}

/** Chat del que habla la petición: su token, y si tiene dueño, la sesión de ese dueño. */
function chatOf(req: any, res: any): repo.SupportChat | null {
  let chat = repo.getChatByToken(String(req.params.token || ""));
  if (chat?.wholesalerId) chat = null; // los chats de mayoristas solo se abren desde su portal
  if (!chat) { res.status(404).json({ message: "Ese chat ya no existe." }); return null; }
  chat = claimIfLoggedIn(req, chat);
  if (chat.customerId) {
    const c = sessionCustomer(req);
    if (!c || c.id !== chat.customerId) { res.status(401).json({ message: "Inicia sesión otra vez para seguir este chat.", login: true }); return null; }
  }
  return chat;
}

/** Chat sin sesión que el navegador dice tener (por su código): solo si de verdad es de ese tipo. */
function ownAnonChat(token: string, allowClosed: boolean): repo.SupportChat | null {
  const ch = token ? repo.getChatByToken(token) : null;
  return ch && !ch.customerId && !ch.wholesalerId && (allowClosed || ch.status !== "closed") ? ch : null;
}

const who = (req: any, c: Customer | null) => ({ customerId: c?.id ?? null, ipHash: hashIp(clientIp(req)) });
const cooldownText = (ms: number) => `Cerramos tu último chat por mal uso. Podrás abrir otro en ${Math.max(1, Math.ceil(ms / 60000))} min. 🙏`;

export const supportAiPublicRoutes = Router();

// Estado general + chat abierto (si hay).
supportAiPublicRoutes.get("/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = sessionCustomer(req);
  const w = who(req, c);
  // Con sesión: su chat abierto. Sin sesión: SOLO el chat cuyo código guarda ese navegador
  // (varias personas comparten la misma conexión; nunca se busca por IP).
  const anon = ownAnonChat(String(req.query.chat || ""), true);
  // Con sesión y un chat sin sesión abierto en este navegador: se sigue ese mismo chat.
  const open = c ? (anon && anon.status !== "closed" ? claimIfLoggedIn(req, anon) : repo.openChatFor(w)) : anon;
  const cd = repo.cooldownLeftMs(w, LIMITS.cooldownMs);
  res.json({
    loggedIn: !!c, humanOnly: !aiAvailable().ok, cooldownMs: cd,
    chat: open ? { token: open.token, ...customerView(open) } : null,
  });
});

supportAiPublicRoutes.get("/mode", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const c = sessionCustomer(req);
  res.json({ mode: supportWebMode(), whatsapp: SUPPORT_WHATSAPP, kind: "customer", phone: c ? last9(c.phone) : "" });
});

supportAiPublicRoutes.post("/start", loginRateLimit("sai-start", 40, 3600e3), (req, res) => {
  if (supportWebMode() === "whatsapp") { res.status(409).json({ mode: "whatsapp", message: "El soporte es por WhatsApp." }); return; }
  const c = sessionCustomer(req);
  const w = who(req, c);
  const anon = ownAnonChat(String(req.body?.chat || ""), false);
  const open = c ? (anon ? claimIfLoggedIn(req, anon) : repo.openChatFor(w)) : anon;
  if (open) { res.json({ token: open.token, ...customerView(open) }); return; }
  const cd = repo.cooldownLeftMs(w, LIMITS.cooldownMs);
  if (cd > 0) { res.status(429).json({ message: cooldownText(cd), cooldownMs: cd }); return; }
  if (repo.countChatsSince(w, 24) >= LIMITS.chatsPerDay || repo.countChatsByIp(w.ipHash, 24) >= LIMITS.chatsPerIpDay) {
    res.status(429).json({ message: "Hoy ya abriste varios chats. Vuelve a intentar mañana o escríbenos desde «Soporte» en la tienda. 🙏" });
    return;
  }
  const topicRaw = String(req.body?.topic ?? "general");
  const topic = TOPICS.includes(topicRaw) ? topicRaw : "general";
  const chat = repo.createChat(c?.id ?? null, w.ipHash, topic);
  repo.addMessage({ chatId: chat.id, role: "assistant", text: GREETINGS[topic] ?? GREETINGS.general!, meta: { greeting: true } });
  res.status(201).json({ token: chat.token, ...customerView(chat) });
});

// Mensajes nuevos (la persona del panel responde por aquí; se consulta cada ~3 s).
supportAiPublicRoutes.get("/chats/:token", (req, res) => {
  const chat = chatOf(req, res);
  if (!chat) return;
  repo.touchPoll(chat.id);
  res.setHeader("Cache-Control", "no-store");
  res.json(customerView(chat, Math.max(0, Math.floor(Number(req.query.after) || 0))));
});

// Subida de una imagen al chat (tienda y mayoristas): `base` es la ruta pública de sus imágenes.
function handleUpload(chat: repo.SupportChat, req: any, res: any, base: string): void {
  if (chat.status === "closed") { res.status(409).json({ message: "Este chat ya está cerrado." }); return; }
  upload.single("image")(req, res, (err: unknown) => {
    if (err) { res.status(413).json({ message: "La imagen pesa demasiado." }); return; }
    const file = (req as any).file as { buffer: Buffer } | undefined;
    if (!file) { res.status(400).json({ message: "Falta la imagen." }); return; }
    const fresh = repo.getChat(chat.id)!;
    const pending = (repo.listUnusedUploads(fresh.id));
    if (fresh.imageCount + pending >= LIMITS.maxImages) { res.status(400).json({ message: `Máximo ${LIMITS.maxImages} imágenes por chat.` }); return; }
    const r = saveChatImage(fresh, file.buffer);
    if ("error" in r) { res.status(400).json({ message: r.error }); return; }
    res.status(201).json({ id: r.id, url: `${base}/chats/${chat.token}/image/${r.id}` });
  });
}
supportAiPublicRoutes.post("/chats/:token/upload", loginRateLimit("sai-up", 80, 3600e3), (req, res) => {
  const chat = chatOf(req, res);
  if (!chat) return;
  handleUpload(chat, req, res, "/api/store/support-ai");
});

function serveChatImage(chat: repo.SupportChat, req: any, res: any): void {
  const id = String(req.params.id);
  const up = /^[a-f0-9]{24}$/.test(id) ? repo.getUpload(id) : null;
  if (!up || up.chatId !== chat.id || up.deleted) { res.status(404).end(); return; }
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(uploadPath(id, up.mediaType), (e: any) => { if (e && !res.headersSent) res.status(404).end(); });
}
supportAiPublicRoutes.get("/chats/:token/image/:id", (req, res) => {
  const chat = chatOf(req, res);
  if (!chat) return;
  serveChatImage(chat, req, res);
});

// Mensaje del cliente → respuesta en streaming (una línea JSON por evento).
async function streamMessage(chat: repo.SupportChat, req: any, res: any): Promise<void> {
  const text = typeof req.body?.text === "string" ? req.body.text : "";
  const rawImages: unknown[] = Array.isArray(req.body?.images) ? req.body.images.slice(0, LIMITS.maxImages + 1) : [];
  const images = [...new Set(rawImages.map(String))];
  for (const id of images) {
    const up = /^[a-f0-9]{24}$/.test(id) ? repo.getUpload(id) : null;
    if (!up || up.chatId !== chat.id || up.deleted) { res.status(400).json({ message: "Una imagen ya no está disponible. Vuelve a adjuntarla." }); return; }
  }
  const g = guardMessage(chat, text, images);
  if (!g.ok) { res.status(g.status).json({ message: g.message, closed: !!g.closed }); return; }

  res.status(200);
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  const emit = (e: Record<string, unknown>) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + "\n"); };
  try {
    await handleCustomerMessage(chat, text, images, emit);
  } catch (err) {
    console.error("⚠️ Soporte IA (mensaje):", (err as any)?.message);
    emit({ type: "error", message: "No se pudo enviar. Intenta de nuevo." });
  }
  emit({ type: "done" });
  if (!res.writableEnded) res.end();
}
supportAiPublicRoutes.post("/chats/:token/message", async (req, res) => {
  const chat = chatOf(req, res);
  if (!chat) return;
  await streamMessage(chat, req, res);
});

// «Hablar con una persona» y «terminar el chat» (tienda y mayoristas).
function doHandoff(chat: repo.SupportChat, req: any, res: any): void {
  if (chat.status === "closed") { res.status(409).json({ message: "Este chat ya está cerrado." }); return; }
  if (isBusy(chat.id)) { res.status(429).json({ message: "Espera un momento…" }); return; }
  if (chat.status === "active") {
    repo.addMessage({ chatId: chat.id, role: "action", text: chat.wholesalerId ? "El mayorista pidió hablar con una persona" : "El cliente pidió hablar con una persona", meta: { tool: "handoff_button" } });
    handoffChat(chat, chat.wholesalerId ? "El mayorista pidió hablar con una persona" : "El cliente pidió hablar con una persona");
  }
  res.json(customerView(repo.getChat(chat.id)!, Math.max(0, Math.floor(Number(req.body?.after) || 0))));
}
function doClose(chat: repo.SupportChat, req: any, res: any): void {
  if (isBusy(chat.id)) { res.status(429).json({ message: "Espera un momento…" }); return; }
  closeChat(chat, { reason: chat.wholesalerId ? "El mayorista terminó el chat" : "El cliente terminó el chat", by: "customer", abuse: false, say: "Chat terminado. ¡Gracias por escribirnos! 🙌" });
  res.json(customerView(repo.getChat(chat.id)!, Math.max(0, Math.floor(Number(req.body?.after) || 0))));
}
supportAiPublicRoutes.post("/chats/:token/handoff", (req, res) => { const chat = chatOf(req, res); if (chat) doHandoff(chat, req, res); });
supportAiPublicRoutes.post("/chats/:token/close", (req, res) => { const chat = chatOf(req, res); if (chat) doClose(chat, req, res); });

// ── Mayoristas (mayorista.liordark.com) ──
// Se montan en wholesaler.routes.ts → /api/wholesaler/support-ai/… con la sesión de mayorista
// (req.wholesalerId). Mismos endpoints que la tienda; cada chat es solo de su mayorista y la IA
// no tiene herramientas de cuentas de clientes.

export const supportAiWholesaleRoutes = Router();
const WBASE = "/api/wholesaler/support-ai";
const wIdOf = (req: any): number => Number((req as { wholesalerId?: number }).wholesalerId) || 0;

function wChatOf(req: any, res: any): repo.SupportChat | null {
  const chat = repo.getChatByToken(String(req.params.token || ""));
  if (!chat || !chat.wholesalerId || chat.wholesalerId !== wIdOf(req)) { res.status(404).json({ message: "Ese chat ya no existe." }); return null; }
  return chat;
}

supportAiWholesaleRoutes.get("/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const wid = wIdOf(req);
  const open = repo.openChatForWholesaler(wid);
  res.json({
    loggedIn: true, humanOnly: !aiAvailable().ok, cooldownMs: repo.cooldownLeftMsWholesaler(wid, LIMITS.cooldownMs),
    chat: open ? { token: open.token, ...customerView(open) } : null,
  });
});

supportAiWholesaleRoutes.get("/mode", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const w = findWholesalerById(wIdOf(req));
  res.json({ mode: supportWebMode(), whatsapp: SUPPORT_WHATSAPP, kind: "wholesaler", phone: w ? last9(w.phone) : "", name: w ? w.displayName : "" });
});

supportAiWholesaleRoutes.post("/start", loginRateLimit("sai-wstart", 40, 3600e3), (req, res) => {
  if (supportWebMode() === "whatsapp") { res.status(409).json({ mode: "whatsapp", message: "El soporte es por WhatsApp." }); return; }
  const wid = wIdOf(req);
  const open = repo.openChatForWholesaler(wid);
  if (open) { res.json({ token: open.token, ...customerView(open) }); return; }
  const cd = repo.cooldownLeftMsWholesaler(wid, LIMITS.cooldownMs);
  if (cd > 0) { res.status(429).json({ message: cooldownText(cd), cooldownMs: cd }); return; }
  if (repo.countChatsSinceWholesaler(wid, 24) >= LIMITS.chatsPerDay * 2) {
    res.status(429).json({ message: "Hoy ya abriste varios chats. Vuelve a intentar mañana. 🙏" });
    return;
  }
  const chat = repo.createChat(null, hashIp(clientIp(req)), "general", wid);
  repo.addMessage({ chatId: chat.id, role: "assistant", text: WHOLESALE_GREETING, meta: { greeting: true } });
  res.status(201).json({ token: chat.token, ...customerView(chat) });
});

supportAiWholesaleRoutes.get("/chats/:token", (req, res) => {
  const chat = wChatOf(req, res);
  if (!chat) return;
  repo.touchPoll(chat.id);
  res.setHeader("Cache-Control", "no-store");
  res.json(customerView(chat, Math.max(0, Math.floor(Number(req.query.after) || 0))));
});
supportAiWholesaleRoutes.post("/chats/:token/upload", loginRateLimit("sai-wup", 80, 3600e3), (req, res) => {
  const chat = wChatOf(req, res);
  if (chat) handleUpload(chat, req, res, WBASE);
});
supportAiWholesaleRoutes.get("/chats/:token/image/:id", (req, res) => { const chat = wChatOf(req, res); if (chat) serveChatImage(chat, req, res); });
supportAiWholesaleRoutes.post("/chats/:token/message", async (req, res) => { const chat = wChatOf(req, res); if (chat) await streamMessage(chat, req, res); });
supportAiWholesaleRoutes.post("/chats/:token/handoff", (req, res) => { const chat = wChatOf(req, res); if (chat) doHandoff(chat, req, res); });
supportAiWholesaleRoutes.post("/chats/:token/close", (req, res) => { const chat = wChatOf(req, res); if (chat) doClose(chat, req, res); });

// ── Panel ──

export const supportAiAdminRoutes = Router();
const cfgView = () => adminConfigView();

supportAiAdminRoutes.get("/config", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(cfgView()); });

// Soporte en la web: «whatsapp» (chat en pausa, todo al WhatsApp) o «chat» (IA).
supportAiAdminRoutes.get("/web-mode", (_req, res) => { res.json({ mode: supportWebMode(), whatsapp: SUPPORT_WHATSAPP }); });
supportAiAdminRoutes.post("/web-mode", (req, res) => {
  const mode = req.body?.mode === "chat" ? "chat" : "whatsapp";
  setAdminSetting(WEB_MODE_KEY, mode);
  res.json({ ok: true, mode });
});
supportAiAdminRoutes.post("/config", (req, res) => {
  const err = saveSupportConfig(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(cfgView());
});
supportAiAdminRoutes.post("/keys", (req, res) => {
  const err = addSupportCredential(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.status(201).json(cfgView());
});
supportAiAdminRoutes.patch("/keys/:id", (req, res) => {
  const err = editSupportCredential(String(req.params.id), req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(cfgView());
});
supportAiAdminRoutes.delete("/keys/:id", (req, res) => {
  if (!deleteSupportCredential(String(req.params.id))) { res.status(404).json({ message: "Esa clave ya no existe." }); return; }
  res.json(cfgView());
});
supportAiAdminRoutes.post("/keys/:id/test", async (req, res) => { const r = await testSupportConnection(String(req.params.id)); res.json({ ...r, view: cfgView() }); });
supportAiAdminRoutes.post("/test", async (_req, res) => { const r = await testSupportConnection(); res.json({ ...r, view: cfgView() }); });

supportAiAdminRoutes.get("/chats", (req, res) => {
  const f = String(req.query.filter || "active");
  const filter = (["active", "waiting", "closed", "all"] as const).find(x => x === f) || "active";
  res.setHeader("Cache-Control", "no-store");
  res.json({ chats: adminListViewFull(filter), counts: repo.chatCounts() });
});
supportAiAdminRoutes.get("/chats/:id", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  if (chat.adminUnread) repo.updateChat(chat.id, { adminUnread: 0 });
  res.setHeader("Cache-Control", "no-store");
  res.json(adminChatViewFull(chat));
});
supportAiAdminRoutes.get("/chats/:id/image/:img", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  const id = String(req.params.img);
  const up = chat && /^[a-f0-9]{24}$/.test(id) ? repo.getUpload(id) : null;
  if (!chat || !up || up.chatId !== chat.id || up.deleted) { res.status(404).end(); return; }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(uploadPath(id, up.mediaType), (e: any) => { if (e && !res.headersSent) res.status(404).end(); });
});
supportAiAdminRoutes.post("/chats/:id/reply", async (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  const r = await adminSend(chat, req.body ?? {});
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "message" });
  res.json({ ...adminChatViewFull(repo.getChat(chat.id)!), polished: r.polished });
});
// Imagen del equipo (una por petición; ya comprimida en el navegador, máx. 700 KB). Se valida por bytes.
supportAiAdminRoutes.post("/chats/:id/upload", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  if (chat.status === "closed") { res.status(409).json({ message: "Este chat ya está cerrado." }); return; }
  upload.single("image")(req, res, (err: unknown) => {
    if (err) { res.status(413).json({ message: "La imagen pesa demasiado (máx. 700 KB)." }); return; }
    const file = (req as any).file as { buffer: Buffer } | undefined;
    if (!file) { res.status(400).json({ message: "Falta la imagen." }); return; }
    const r = saveAdminImage(chat, file.buffer);
    if ("error" in r) { res.status(400).json({ message: r.error }); return; }
    res.status(201).json({ id: r.id });
  });
});
// Reportes abiertos del cliente de este chat.
supportAiAdminRoutes.get("/chats/:id/tickets", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json({ tickets: chatTickets(chat) });
});
// Servicios del catálogo para el cuadro «Comprar».
supportAiAdminRoutes.get("/catalog", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json({ products: chatCatalog() }); });
// Cuadro «Comprar» / «Renovar» en el chat del cliente.
supportAiAdminRoutes.post("/chats/:id/card", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  const r = sendCardToChat(chat, req.body ?? {});
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "message" });
  res.json(adminChatViewFull(repo.getChat(chat.id)!));
});
supportAiAdminRoutes.post("/chats/:id/close", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  adminClose(chat);
  emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "closed" });
  res.json(adminChatViewFull(repo.getChat(chat.id)!));
});

// Cuentas del cliente del chat (vigentes con sus códigos, y vencidas).
supportAiAdminRoutes.get("/chats/:id/accounts", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  const data = chatAccounts(chat);
  if (!data) { res.status(409).json({ message: "El cliente no inició sesión: no hay cuentas que mostrar." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(data);
});
// «Enviar código al chat»: mismo límite de 3 consultas al día por cuenta.
supportAiAdminRoutes.post("/chats/:id/send-code", (req, res) => {
  const chat = repo.getChat(Number(req.params.id));
  if (!chat) { res.status(404).json({ message: "Ese chat no existe." }); return; }
  const r = sendCodeToChat(chat, Number(req.body?.accountId));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  emitDashboardEvent({ type: "support_chat", id: chat.id, kind: "message" });
  res.json({ ...adminChatViewFull(repo.getChat(chat.id)!), remaining: r.remaining });
});
// Respuestas rápidas editables.
supportAiAdminRoutes.get("/quick-replies", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json({ replies: getQuickReplies() }); });
supportAiAdminRoutes.post("/quick-replies", (req, res) => {
  const err = req.body?.reset ? (resetQuickReplies(), null) : saveQuickReplies(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json({ replies: getQuickReplies() });
});

// ── Bandeja única de Soportes (como WhatsApp Web): una conversación por persona ──
// Clave: c:<cliente> · w:<mayorista> · a:<chat sin sesión> · p:<celular sin cuenta> · sys.
// Las rutas /chats… de arriba se quedan (Telegram y otras partes las usan).

const keyOf = (req: any): string => String(req.params.key || "").slice(0, 40);
const live = (chatId?: number) => emitDashboardEvent({ type: "support_chat", id: chatId ?? 0, kind: "message" });

supportAiAdminRoutes.get("/inbox", (req, res) => {
  const f = String(req.query.filter || "all");
  const filter = (["all", "waiting", "closed"] as const).find(x => x === f) || "all";
  res.setHeader("Cache-Control", "no-store");
  res.json(listInbox(filter, String(req.query.q || "").slice(0, 60)));
});
// Correos mal escritos (Resend los rechazó por dirección inválida, últimos 60 días) para avisar al cliente o reiniciarlos.
// Va ANTES de /inbox/:key para que «bad-emails» no se tome como clave de conversación.
supportAiAdminRoutes.get("/inbox/bad-emails", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ rows: listBadEmails() });
});
supportAiAdminRoutes.post("/inbox/bad-emails/:customerId/reset", (req, res) => {
  const id = Number(req.params.customerId);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ message: "Cliente no válido." }); return; }
  const r = resetBadEmail(id);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  live();
  res.json({ ok: true, key: r.key, rows: listBadEmails() });
});
supportAiAdminRoutes.get("/inbox/:key", (req, res) => {
  const d = inboxDetail(keyOf(req));
  if (!d) { res.status(404).json({ message: "Esa conversación ya no está." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(d);
});
supportAiAdminRoutes.post("/inbox/:key/send", async (req, res) => {
  const key = keyOf(req);
  const r = await inboxSend(key, req.body ?? {});
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  live(r.chatId);
  res.json({ ...inboxDetail(key), polished: r.polished });
});
// Imagen del equipo (una por petición, ya comprimida en el navegador; máx. 700 KB). Crea el chat si la persona no tenía uno abierto.
supportAiAdminRoutes.post("/inbox/:key/upload", (req, res) => {
  upload.single("image")(req, res, (err: unknown) => {
    if (err) { res.status(413).json({ message: "La imagen pesa demasiado (máx. 700 KB)." }); return; }
    const file = (req as any).file as { buffer: Buffer } | undefined;
    if (!file) { res.status(400).json({ message: "Falta la imagen." }); return; }
    const r = inboxUpload(keyOf(req), file.buffer);
    if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
    res.status(201).json({ id: r.id });
  });
});
supportAiAdminRoutes.get("/inbox/:key/accounts", (req, res) => {
  const r = inboxAccounts(keyOf(req));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(r.data);
});
supportAiAdminRoutes.get("/inbox/:key/replace-options", (req, res) => {
  const r = inboxReplaceOptions(keyOf(req), String(req.query.ref ?? "").slice(0, 20));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(r.data);
});
supportAiAdminRoutes.post("/inbox/:key/replace", (req, res) => {
  const key = keyOf(req);
  const r = inboxReplace(key, { ref: req.query.ref, mode: req.body?.mode, targetAccountId: req.body?.targetAccountId, profileName: req.body?.profileName });
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  if (r.chatId) live(r.chatId);
  res.json({ ok: true, message: r.message, codesWarning: r.codesWarning });
});
supportAiAdminRoutes.post("/inbox/:key/send-code", (req, res) => {
  const key = keyOf(req);
  const r = inboxSendCode(key, Number(req.body?.accountId));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  live(r.chatId);
  res.json({ ...inboxDetail(key), remaining: r.remaining });
});
supportAiAdminRoutes.post("/inbox/:key/card", (req, res) => {
  const key = keyOf(req);
  const r = inboxCard(key, req.body ?? {});
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  live(r.chatId);
  res.json(inboxDetail(key));
});
supportAiAdminRoutes.post("/inbox/:key/close", (req, res) => {
  const key = keyOf(req);
  const r = inboxClose(key);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  for (const id of r.chatIds) emitDashboardEvent({ type: "support_chat", id, kind: "closed" });
  res.json(inboxDetail(key));
});
supportAiAdminRoutes.post("/inbox/:key/summary", async (req, res) => {
  const key = keyOf(req);
  const r = await inboxSummarize(key);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json(inboxDetail(key));
});
void fs;
