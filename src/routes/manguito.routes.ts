import { findCustomerById } from "../db/customer.repository";
import fs from "fs";
import { webPrice } from "../services/manguito-internet";
import path from "path";
import { Router } from "express";
import multer from "multer";
import {
  addMessage, deleteMessage, createConversation, deleteConversation, deleteUploadRows, getConversation, getUpload,
  listConversations, listMessages, renameConversation, rateMessage, lastExchange, editLastMessage, chooseVersion, type AiMessage, saveUpload, touchConversation, deleteAllConversations, deleteAllShares,
  recentUploadBytes, wallet, countConversations, getConvMemory, type AiFile, type UploadKind,
} from "../db/manguito.repository";
import {
  TIERS, UPLOAD_DIR, chatGate, chatQueueFull, acquireChatSlot, isAiConfigured, newUploadId, runChat, uploadPath,
  getMemory, clearMemory, getConversationMemoryView, getConversationFiles, compactMemory, isChatBusy, clientApiError, modelChoicesView, setModelChoice, isImagesOnly, customerMeter, hasAiAccess, publicStoreInfo, startAiPurchase, aiPurchaseStatus, lapsedInfo,
  type ChatEvent, type Tier,
} from "../services/manguito.service";
import { createShareFor, mySharesView, removeShare, continueShare, SHARE_TOKEN_RE } from "../services/manguito-share.service";
import type { AiUser } from "../services/manguito-keys.service";
import { getKey } from "../db/manguito-keys.repository";
import mediaRoutes from "./manguito-media.routes";

// ─────────────────────────────────────────────────────────────
// /api/store/ai — Manguito Pro para el cliente (va DESPUÉS de
// requireCustomerSession en store.routes). Entran los celulares de la lista
// del panel (gratis) y quien tiene créditos; el resto ve los paquetes y
// puede comprar.
// ─────────────────────────────────────────────────────────────

const router = Router();
const MB = 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * MB, files: 1, fields: 8 } });
const MAX_TEXT = 100_000;
const MAX_IMAGES = 10;
const MAX_DOCS = 10;
const MAX_FRAMES = 8;
const MAX_PDF_BYTES_PER_MESSAGE = 15 * MB;
const MAX_TEXT_DOC_CHARS = 800_000;   // ~200 mil tokens (tesis o libros enteros)
// Tope por kind (el navegador ya comprime imágenes y cuadros).
const UPLOAD_LIMIT: Record<UploadKind, number> = { image: 4 * MB, frame: 1.5 * MB, pdf: 10 * MB, text: 3 * MB, pdfpage: 600 * 1024 };
const MAX_PDF_PAGES_SHOWN = 12;        // capturas de páginas por PDF (el navegador manda hasta 12)
// Los archivos originales no tienen tope de peso: se leen en el navegador y aquí
// solo llega su texto y capturas chicas. Nadie llena el disco: 120 MB por hora.
// Un PDF con imágenes cuenta hasta 13 (texto + 12 páginas).
const HOURLY_UPLOADS = 400;
const HOURLY_BYTES = 120 * MB;

/** Nombre de archivo seguro para mostrar (sin rutas ni caracteres raros). */
function cleanName(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f<>"\\/:*?|]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** Quién escribe: cliente de la tienda o cliente de un mayorista (key, id negativo). */
function customerOf(req: unknown): AiUser | null {
  return ((req as { aiUser?: AiUser }).aiUser) ?? null;
}

// Imágenes, videos y lectura de audio/video (motores externos).
router.use("/media", mediaRoutes);

router.get("/access", (req, res) => {
  const c = customerOf(req);
  res.setHeader("Cache-Control", "no-store");
  const allowed = !!c && hasAiAccess(c);
  const k = c?.keyId ? getKey(c.keyId) : null;
  res.json({
    allowed, configured: isAiConfigured(), webPrice: webPrice(), models: allowed ? modelChoicesView(c!.id) : null,
    store: k ? null : publicStoreInfo(c?.phone), meter: allowed ? customerMeter(c!.id) : null,
    lapsed: !allowed && c && !k ? lapsedInfo(c.id) : null,
    email: !allowed && c && !k ? findCustomerById(c.id)?.email || "" : "", // para decirle con qué correo entró
    // Cliente de un mayorista: no compra aquí (se lo renueva su proveedor).
    keyUser: k ? { label: k.label, status: k.status, mode: k.mode, conversations: countConversations(c!.id) } : null,
  });
});

// Comprar créditos (cualquier cliente con sesión). El plan mensual ya no existe.
router.post("/buy", async (req, res) => {
  const c = customerOf(req);
  if (!c) { res.status(401).json({ message: "Inicia sesión." }); return; }
  if (c.keyId) { res.status(403).json({ message: "Tu acceso lo renueva quien te dio tu key." }); return; }
  if (req.body?.kind === "plan") { res.status(400).json({ message: "El plan mensual ya no existe: Manguito Pro es solo con créditos. Recarga la página y elige un paquete." }); return; }
  const r = await startAiPurchase(c, Number(req.body?.pack) || 0, req.body?.kind === "images" ? "images" : "credits");
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ orderName: r.orderName, amount: r.amount, expiresInMs: r.expiresInMs });
});

router.get("/buy/:orderName", (req, res) => {
  const c = customerOf(req);
  const st = c ? aiPurchaseStatus(c.id, String(req.params.orderName)) : { found: false, paid: false };
  res.setHeader("Cache-Control", "no-store");
  if (!st.found) { res.status(404).json({ message: "Pedido no encontrado." }); return; }
  res.json(st.paid ? { paid: true } : { paid: false, expiresInMs: st.expiresInMs ?? 0, payExpired: (st.expiresInMs ?? 0) <= 0 });
});

// Todo lo demás: solo quien tiene acceso.
router.use((req, res, next) => {
  const c = customerOf(req);
  if (!c || !hasAiAccess(c)) {
    res.status(403).json(c?.keyId
      ? { code: "key_expired", message: "Se acabaron tus créditos. Pídele a quien te dio tu key que te recargue 🥭" }
      : { code: "no_access", message: "Compra créditos para usar Manguito Pro 🥭" });
    return;
  }
  next();
});

// Modelo elegido por el cliente (lista cerrada, validada y guardada en el servidor).
router.get("/model", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(modelChoicesView(customerOf(req)!.id));
});
router.put("/model", (req, res) => {
  const c = customerOf(req)!;
  const r = setModelChoice(c.id, req.body?.model, req.body?.confirmFable);
  if (!r.ok) { res.status(r.status).json({ message: r.message, needsConfirm: !!r.needsConfirm }); return; }
  res.json(modelChoicesView(c.id));
});

router.get("/meter", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(customerMeter(customerOf(req)!.id));
});

const imageUrl = (id: string) => "/api/store/ai/uploads/" + id;

router.get("/conversations", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ conversations: listConversations(customerOf(req)!.id) });
});

// Memoria («cerebro»): el cliente puede ver qué recuerda Manguito y borrarlo.
router.get("/memory", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ memory: getMemory(customerOf(req)!.id) });
});
router.delete("/memory", (req, res) => {
  clearMemory(customerOf(req)!.id);
  res.json({ ok: true });
});

// Memoria unificada de una conversación (solo lectura) y «Compactar ahora».
router.get("/conversations/:id/memory", (req, res) => {
  const v = getConversationMemoryView(customerOf(req)!.id, Number(req.params.id));
  if (!v) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json(v);
});
router.post("/conversations/:id/compact", async (req, res) => {
  const customerId = customerOf(req)!.id;
  const id = Number(req.params.id);
  if (!getConversationMemoryView(customerId, id)) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  if (isChatBusy(customerId, id)) { res.status(409).json({ message: "Espera a que termine la respuesta anterior." }); return; }
  const gate = chatGate(customerId, id);
  if (!gate.ok) { res.status(gate.status).json({ message: gate.message, code: gate.code || "" }); return; }
  try {
    const ok = await compactMemory(customerId, id, gate.source.kind);
    if (!ok) { res.status(502).json({ message: "No se pudo compactar ahora. Inténtalo de nuevo en un momento." }); return; }
    res.json({ ok: true, ...getConversationMemoryView(customerId, id) });
  } catch (err) {
    res.status(502).json({ message: clientApiError(err) });
  }
});

/** Un mensaje como lo ve la página. */
const messageView = (m: AiMessage) => ({
  id: m.id, role: m.role, text: m.text, images: m.images.map(imageUrl), status: m.status,
  ...(m.role === "assistant" ? { cost: m.costPen, rating: m.rating, sources: m.web?.sources ?? [], versions: m.versions.length || 1, version: m.version } : {}),
  files: m.files.map(f => f.kind === "video"
    ? { kind: "video", name: f.name, bytes: f.bytes, duration: f.duration, thumb: f.frames[0] && getUpload(f.frames[0]) ? imageUrl(f.frames[0]) : null }
    : { kind: f.fromPdf ? "pdf" : f.kind, name: f.name, bytes: f.bytes, available: !!getUpload(f.id) }),
  label: (TIERS as Record<string, { label: string }>)[m.tier]?.label || "",
});

router.get("/conversations/:id", (req, res) => {
  const conv = getConversation(customerOf(req)!.id, Number(req.params.id));
  if (!conv) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  res.setHeader("Cache-Control", "no-store");
  const live = activeRun(customerOf(req)!.id, conv.id);
  res.json({
    run: live ? live.rid : null, // respuesta que se está escribiendo ahora mismo
    replacing: !!live?.replacing, // …y es otra versión de la última
    conversation: { id: conv.id, title: conv.title, summary: conv.summary || (conv.compacted > 0 && getConvMemory(conv.id)?.memory ? "El detalle de los mensajes anteriores está en la 🧠 Memoria de este chat." : ""), compacted: conv.compacted, mode: conv.mode },
    // Estado del proyecto guardado en el servidor (los mensajes viejos pueden haberse limpiado).
    files: getConversationFiles(customerOf(req)!.id, conv.id).filter(f => f.code.length <= 120_000),
    messages: listMessages(conv.id).map(messageView),
  });
});

router.patch("/conversations/:id", (req, res) => {
  const title = String(req.body?.title ?? "").replace(/[\u0000-\u001f\s]+/g, " ").trim().slice(0, 60);
  if (!title) { res.status(400).json({ message: "Escribe un nombre para el chat." }); return; }
  if (!renameConversation(customerOf(req)!.id, Number(req.params.id), title)) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  res.json({ ok: true, title });
});

// ‹ 1 de 2 ›: pone otra versión de una respuesta.
router.post("/conversations/:id/messages/:mid/version", (req, res) => {
  const customerId = customerOf(req)!.id, conv = getConversation(customerId, Number(req.params.id));
  const find = () => conv ? listMessages(conv.id).find(m => m.id === Number(req.params.mid) && m.role === "assistant") : undefined;
  const m = find(), i = Math.floor(Number(req.body?.index));
  if (!conv || !m) { res.status(404).json({ message: "Esa respuesta ya no existe." }); return; }
  if (activeRun(customerId, conv.id)) { res.status(409).json({ message: "Espera a que termine la respuesta." }); return; }
  if (!(i >= 0) || !chooseVersion(m, i)) { res.status(400).json({ message: "Esa versión ya no existe." }); return; }
  res.json(messageView(find()!));
});

// 👍 / 👎 de una respuesta: { rating: 1 | -1 | 0 }
router.post("/messages/:id/rating", (req, res) => {
  if (!rateMessage(customerOf(req)!.id, Number(req.params.id), Number(req.body?.rating) || 0)) { res.status(404).json({ message: "Esa respuesta ya no existe." }); return; }
  res.json({ ok: true });
});

// Borrar todo el historial de golpe (y, si lo pide, la memoria y sus links).
router.delete("/conversations", (req, res) => {
  const customerId = customerOf(req)!.id;
  stopRuns(customerId);
  const images = deleteAllConversations(customerId);
  for (const id of images) {
    const up = getUpload(id);
    if (up) fs.promises.unlink(uploadPath(id, up.mediaType)).catch(() => {});
  }
  deleteUploadRows(images);
  if (req.body?.memory) clearMemory(customerId);
  const shares = req.body?.shares ? deleteAllShares(customerId) : 0;
  res.json({ ok: true, shares });
});

// ── Compartir ──
router.get("/shares", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ shares: mySharesView(customerOf(req)!.id) });
});
router.post("/shares", (req, res) => {
  const r = createShareFor(customerOf(req)!.id, req.body);
  if (!r.ok) { res.status(400).json({ message: r.message }); return; }
  res.status(201).json({ token: r.token, url: "/manguito/s/" + r.token });
});
router.delete("/shares/:token", (req, res) => {
  if (!removeShare(customerOf(req)!.id, String(req.params.token))) { res.status(404).json({ message: "Ese link ya no existe." }); return; }
  res.json({ ok: true });
});
router.post("/shares/:token/continue", (req, res) => {
  const token = String(req.params.token);
  if (!SHARE_TOKEN_RE.test(token)) { res.status(404).json({ message: "Este link ya no existe." }); return; }
  const r = continueShare(customerOf(req)!.id, token, String(req.body?.password ?? ""));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ conversationId: r.conversationId });
});

router.delete("/conversations/:id", (req, res) => {
  stopRuns(customerOf(req)!.id, Number(req.params.id));
  const images = deleteConversation(customerOf(req)!.id, Number(req.params.id));
  if (!images) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  for (const id of images) {
    const up = getUpload(id);
    if (up) fs.promises.unlink(uploadPath(id, up.mediaType)).catch(() => {});
  }
  deleteUploadRows(images);
  res.json({ ok: true });
});

function sniffImage(buf: Buffer): string | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("ascii"))) return "image/gif";
  return null;
}

// POST /api/store/ai/upload — multipart: file (o image, el de antes) + kind:
//   image  foto (JPG/PNG/WEBP/GIF, 4 MB)
//   frame  cuadro de un video (el navegador saca hasta 8; el video no se sube)
//   pdf    documento PDF (10 MB, hasta 100 páginas); solo si el navegador no pudo leerlo
//   pdfpage captura JPG de una página de PDF con imágenes (el navegador lee el
//          PDF con pdf.js: manda su texto como «text» y estas capturas aparte;
//          el servidor las describe en pocas palabras y nunca las abre)
//   text   texto de un documento (txt, csv, código… o lo que el navegador
//          sacó de un Word/Excel/PowerPoint), en UTF-8
// El servidor web deja pasar ~1 MB por pedido: lo más grande llega en
// partes (total, part, id) y aquí se junta; se valida al final.
type PartialUpload = { customerId: number; kind: UploadKind; name: string; total: number; next: number; bytes: number; expires: number; tmp: string };
const partialUploads = new Map<string, PartialUpload>();
const MAX_PARTS = 12;
function dropPartial(id: string): void {
  const p = partialUploads.get(id);
  if (p) fs.promises.unlink(p.tmp).catch(() => {});
  partialUploads.delete(id);
}
setInterval(() => { const now = Date.now(); for (const [id, p] of partialUploads) if (p.expires < now) dropPartial(id); }, 5 * 60e3).unref();

/** Revisa el archivo completo: devuelve su tipo o un error para el cliente. */
function checkUpload(kind: UploadKind, buf: Buffer): { mediaType: string } | { error: string } {
  if (kind === "image" || kind === "frame" || kind === "pdfpage") {
    const mediaType = sniffImage(buf);
    if (!mediaType || (kind !== "image" && mediaType === "image/gif")) return { error: "Solo imágenes JPG, PNG, WEBP o GIF." };
    return { mediaType };
  }
  if (kind === "pdf") {
    if (buf.subarray(0, 1024).indexOf("%PDF-") < 0) return { error: "Ese archivo no es un PDF válido." };
    const pages = (buf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
    if (pages > 100) return { error: "El PDF tiene más de 100 páginas. Envía solo la parte que necesitas." };
    return { mediaType: "application/pdf" };
  }
  if (buf.includes(0)) return { error: "Ese archivo no parece de texto." };
  const text = buf.toString("utf8");
  if (text.length > MAX_TEXT_DOC_CHARS) return { error: "El documento es muy largo (máx. 800 000 letras). Envía solo una parte." };
  if (!text.trim()) return { error: "El documento está vacío." };
  return { mediaType: "text/plain" };
}

router.post("/upload", (req, res) => {
  upload.fields([{ name: "file", maxCount: 1 }, { name: "image", maxCount: 1 }])(req, res, (err: unknown) => {
    if (err) { res.status(413).json({ message: "El archivo pesa demasiado." }); return; }
    const files = (req as any).files as Record<string, { buffer: Buffer; originalname?: string }[]> | undefined;
    const file = files?.file?.[0] || files?.image?.[0];
    if (!file) { res.status(400).json({ message: "Falta el archivo." }); return; }
    const body = (req as any).body || {};
    const customerId = customerOf(req)!.id;
    const part = Math.max(0, Math.floor(Number(body.part) || 0));
    let id: string;
    let p: PartialUpload;
    if (part === 0) {
      const kindRaw = String(body.kind || "image");
      const kind: UploadKind = (["image", "frame", "pdf", "text", "pdfpage"] as const).find(k => k === kindRaw) || "image";
      if (kind !== "image" && isImagesOnly(customerId)) {
        res.status(403).json({ code: "images_only", message: "Tu paquete es solo para imágenes: adjunta una foto. Para documentos o videos, recarga créditos." }); return;
      }
      const total = Math.min(MAX_PARTS, Math.max(1, Math.floor(Number(body.total) || 1)));
      const recent = recentUploadBytes(customerId);
      if (recent.count >= HOURLY_UPLOADS || recent.bytes > HOURLY_BYTES) {
        res.status(429).json({ message: "Subiste muchos archivos en poco tiempo. Espera un rato y vuelve a intentar." }); return;
      }
      // Subidas a medias: como mucho 6 a la vez por cliente.
      if ([...partialUploads.values()].filter(x => x.customerId === customerId).length >= 6) {
        res.status(429).json({ message: "Espera a que terminen de subir los archivos anteriores." }); return;
      }
      id = newUploadId();
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      p = { customerId, kind, name: cleanName(body.name || file.originalname || ""), total, next: 0, bytes: 0, expires: Date.now() + 10 * 60e3, tmp: path.join(UPLOAD_DIR, id + ".part") };
      partialUploads.set(id, p);
      fs.writeFileSync(p.tmp, "");
    } else {
      id = String(body.id || "");
      const found = /^[a-f0-9]{24}$/.test(id) ? partialUploads.get(id) : undefined;
      if (!found || found.customerId !== customerId || found.next !== part) { res.status(400).json({ message: "Se cortó la subida. Vuelve a adjuntar el archivo." }); return; }
      p = found;
    }
    p.bytes += file.buffer.length;
    if (p.bytes > UPLOAD_LIMIT[p.kind]) {
      dropPartial(id);
      const max = p.kind === "text" ? "el texto es muy largo" : `máx. ${Math.round(UPLOAD_LIMIT[p.kind] / MB)} MB`;
      res.status(413).json({ message: `El archivo pesa demasiado (${max}).` }); return;
    }
    fs.appendFileSync(p.tmp, file.buffer);
    p.next++;
    p.expires = Date.now() + 10 * 60e3;
    if (p.next < p.total) { res.json({ id, next: p.next }); return; }

    // Completo: se valida y queda guardado.
    const buf = fs.readFileSync(p.tmp);
    const check = checkUpload(p.kind, buf);
    if ("error" in check) { dropPartial(id); res.status(400).json({ message: check.error }); return; }
    fs.renameSync(p.tmp, uploadPath(id, check.mediaType));
    partialUploads.delete(id);
    saveUpload(id, customerId, check.mediaType, buf.length, p.kind, p.name);
    res.status(201).json({ id, kind: p.kind, name: p.name, bytes: buf.length, ...(p.kind === "image" || p.kind === "frame" ? { url: imageUrl(id) } : {}) });
  });
});

// Solo se devuelven imágenes y cuadros (vista previa); los documentos no salen del servidor.
router.get("/uploads/:id", (req, res) => {
  const id = String(req.params.id);
  const up = /^[a-f0-9]{24}$/.test(id) ? getUpload(id) : null;
  if (!up || up.customerId !== customerOf(req)!.id || (up.kind !== "image" && up.kind !== "frame")) { res.status(404).end(); return; }
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(uploadPath(id, up.mediaType), (e: any) => { if (e && !res.headersSent) res.status(404).end(); });
});

// ── Respuestas en curso ──
// La respuesta sigue escribiéndose aunque el cliente recargue, cambie de app o se
// le corte el internet: cada pedido trae un id (rid) y la página lo retoma con
// GET /chat/run/:rid. Solo se corta con «Detener» (POST /chat/stop).
type Run = {
  rid: string; customerId: number; conversationId: number; controller: AbortController; text: string; label: string;
  queued: boolean; active: boolean; status: string; message: string; messageId: number; cost: number; endedAt: number;
  searching: boolean; replacing: boolean; userId: number; sources: { url: string; title: string }[]; versions: number; version: number;
};
const RID_RE = /^[a-f0-9]{32}$/;
const RUN_KEEP_MS = 30 * 60e3;
const runs = new Map<string, Run>();
const runKey = (customerId: number, rid: string) => `${customerId}:${rid}`;
const pruneRuns = () => { for (const [k, r] of runs) if (!r.active && Date.now() - r.endedAt > RUN_KEEP_MS) runs.delete(k); };
function activeRun(customerId: number, conversationId: number): Run | null {
  let last: Run | null = null;
  for (const r of runs.values()) {
    if (!r.active || r.customerId !== customerId || r.conversationId !== conversationId) continue;
    if (!r.queued) return r;
    last ??= r;
  }
  return last;
}
function stopRuns(customerId: number, conversationId?: number): void {
  for (const r of runs.values()) if (r.active && r.customerId === customerId && (conversationId === undefined || r.conversationId === conversationId)) r.controller.abort();
}

router.get("/chat/run/:rid", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const r = runs.get(runKey(customerOf(req)!.id, String(req.params.rid)));
  if (!r) { res.json({ found: false }); return; }
  const from = Math.max(0, Math.floor(Number(req.query.from) || 0));
  res.json({
    found: true, active: r.active, queued: r.queued, conversationId: r.conversationId, label: r.label,
    text: r.text.slice(from), status: r.status, message: r.message, messageId: r.messageId, cost: r.cost,
    searching: r.searching, userId: r.userId, sources: r.sources, versions: r.versions, version: r.version,
  });
});

router.post("/chat/stop", (req, res) => {
  const r = runs.get(runKey(customerOf(req)!.id, String(req.body?.rid ?? "")));
  if (r?.active) r.controller.abort();
  res.json({ ok: true });
});

// POST /api/store/ai/chat — { conversationId?, text, images: [ids], docs: [ids],
//   video: { name, bytes, duration, frames: [ids] } }.
// Responde en líneas JSON (una por evento) a medida que escribe.
router.post("/chat", async (req, res) => {
  const customer = customerOf(req)!;
  let text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const rid = RID_RE.test(String(req.body?.rid ?? "")) ? String(req.body.rid) : "";
  if (rid && runs.has(runKey(customer.id, rid))) { res.status(409).json({ message: "Ese mensaje ya se está respondiendo.", code: "running" }); return; }
  // «Reintentar»: si el mensaje ya quedó guardado sin respuesta (o con una fallida), se
  // usa ese mismo en vez de guardarlo dos veces. Si no llegó a guardarse, sigue como nuevo.
  const again = req.body?.retry === true ? pendingMessage(customer.id, Number(req.body?.conversationId), typeof req.body?.text === "string" ? text : null) : null;
  if (req.body?.retry === true && typeof req.body?.text !== "string" && !again) { res.status(409).json({ message: "Ese mensaje ya tiene respuesta. Recarga la página.", code: "answered" }); return; }
  // «Otra respuesta» { regen: id de la respuesta } y «Editar» { edit: id del mensaje, text }: solo en el último intercambio.
  const regenId = Number(req.body?.regen) || 0, editId = again ? 0 : Number(req.body?.edit) || 0;
  const target = regenId || editId ? changeTarget(customer.id, Number(req.body?.conversationId), regenId, editId) : null;
  if ((regenId || editId) && !target) { res.status(409).json({ message: "Ese mensaje ya cambió. Recarga la página.", code: "stale" }); return; }
  const reuse = again?.user ?? target?.user;
  let images: string[] = reuse ? [] : Array.isArray(req.body?.images) ? req.body.images.map(String).slice(0, MAX_IMAGES + 1) : [];
  if (text.length > MAX_TEXT) { res.status(400).json({ message: "El mensaje es muy largo (máx. 100 000 caracteres)." }); return; }
  if (images.length > MAX_IMAGES) { res.status(400).json({ message: `Máximo ${MAX_IMAGES} imágenes por mensaje.` }); return; }
  const own = (id: string, kinds: UploadKind[]) => {
    const up = /^[a-f0-9]{24}$/.test(id) ? getUpload(id) : null;
    return up && up.customerId === customer.id && kinds.includes(up.kind) ? up : null;
  };
  for (const id of images) {
    if (!own(id, ["image"])) { res.status(400).json({ message: "Una de las imágenes ya no está disponible." }); return; }
  }
  let files: AiFile[] = [];
  const docIds: string[] = !reuse && Array.isArray(req.body?.docs) ? req.body.docs.map(String).slice(0, MAX_DOCS + 1) : [];
  if (docIds.length > MAX_DOCS) { res.status(400).json({ message: `Máximo ${MAX_DOCS} documentos por mensaje.` }); return; }
  let pdfBytes = 0;
  for (const id of docIds) {
    const up = own(id, ["pdf", "text"]);
    if (!up) { res.status(400).json({ message: "Uno de los documentos ya no está disponible. Vuelve a adjuntarlo." }); return; }
    if (up.kind === "pdf") pdfBytes += up.bytes;
    files.push({ kind: up.kind as "pdf" | "text", id, name: up.name || (up.kind === "pdf" ? "documento.pdf" : "documento.txt"), bytes: up.bytes });
  }
  // PDF leído en el navegador: pdfs = [{ doc: id del texto, pages: [{ id, n }] }]
  const pdfs: any[] = !reuse && Array.isArray(req.body?.pdfs) ? req.body.pdfs.slice(0, MAX_DOCS) : [];
  for (const g of pdfs) {
    const f = files.find(x => x.kind === "text" && x.id === String(g?.doc));
    const pages: { id: string; n: number }[] = Array.isArray(g?.pages) ? g.pages.slice(0, MAX_PDF_PAGES_SHOWN + 1).map((q: any) => ({ id: String(q?.id), n: Math.floor(Number(q?.n)) })) : [];
    if (!f || f.kind !== "text" || pages.length > MAX_PDF_PAGES_SHOWN || pages.some(q => !(q.n >= 1 && q.n <= 100000) || !own(q.id, ["pdfpage"]))) {
      res.status(400).json({ message: "Una página del PDF ya no está disponible. Vuelve a adjuntarlo." }); return;
    }
    f.fromPdf = true;
    if (pages.length) f.pages = pages;
  }
  if (pdfBytes > MAX_PDF_BYTES_PER_MESSAGE) { res.status(400).json({ message: "Los PDF de un mensaje suman más de 15 MB. Envíalos por separado." }); return; }
  const v = reuse ? null : req.body?.video;
  if (v && typeof v === "object") {
    const frames: string[] = Array.isArray(v.frames) ? v.frames.map(String).slice(0, MAX_FRAMES + 1) : [];
    const bytes = Number(v.bytes) || 0, duration = Number(v.duration) || 0;
    if (!frames.length || frames.length > MAX_FRAMES || frames.some(id => !own(id, ["frame"]))) { res.status(400).json({ message: "El video ya no está disponible. Vuelve a adjuntarlo." }); return; }
    files.push({ kind: "video", name: cleanName(v.name) || "video", bytes, duration: Math.max(0, Math.min(duration, 6 * 3600)), frames });
  }
  if (reuse) { if (!editId) text = reuse.text; images = reuse.images; files = reuse.files; }
  if (!text && !images.length && !files.length) { res.status(400).json({ message: "Escribe un mensaje." }); return; }
  const gate0 = chatGate(customer.id, Number(req.body?.conversationId) || undefined);
  if (!gate0.ok) { res.status(gate0.status).json({ message: gate0.message, code: gate0.code || "" }); return; }
  if (chatQueueFull(customer.id)) { res.status(429).json({ message: "Tienes varios mensajes en espera; espera a que terminen." }); return; }

  let conv = req.body?.conversationId ? getConversation(customer.id, Number(req.body.conversationId)) : null;
  if (req.body?.conversationId && !conv) { res.status(404).json({ message: "Conversación no encontrada." }); return; }
  if (!conv) conv = createConversation(customer.id, autoTitle(text || files[0]?.name || "Imagen"), req.body?.mode === "code" ? "code" : "chat");

  res.status(200);
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no"); // nginx: no juntar, mandar al toque
  res.flushHeaders();

  const controller = new AbortController();
  // Con rid, si se corta la conexión la respuesta sigue; sin rid (página abierta desde antes), se detiene.
  res.on("close", () => { if (!res.writableEnded && !rid) controller.abort(); });
  const send = (e: object) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + "\n"); };
  const run: Run = {
    rid, customerId: customer.id, conversationId: conv.id, controller, text: "", label: "",
    queued: false, active: true, status: "", message: "", messageId: 0, cost: -1, endedAt: 0,
    searching: false, replacing: false, userId: 0, sources: [], versions: 1, version: 0,
  };
  pruneRuns();
  if (rid) runs.set(runKey(customer.id, rid), run);
  const endRun = () => {
    if (!run.active) return;
    run.active = false; run.queued = false; run.endedAt = Date.now();
    run.status ||= controller.signal.aborted ? "stopped" : "error";
  };
  const emit = (e: ChatEvent) => {
    if (e.type === "text") { run.text += e.text; run.searching = false; }
    else if (e.type === "web") run.searching = true;
    else if (e.type === "meta") { run.label = e.label; run.queued = false; }
    else if (e.type === "queued") run.queued = true;
    else { run.status = e.status; run.message = e.message || ""; run.messageId = e.messageId; run.cost = e.cost ?? -1; run.sources = e.sources ?? []; run.versions = e.versions ?? 1; run.version = e.version ?? 0; endRun(); }
    send(e.type === "done" ? { ...e, userId: run.userId } : e);
  };
  if (rid) send({ type: "start", conversationId: conv.id });
  // Latido cada 15 s: mientras el modelo piensa o lee archivos grandes no sale
  // texto, y nginx corta una conexión callada a los 60 s («se traba»).
  const beat = setInterval(() => send({ type: "ping" }), 15_000);
  res.on("close", () => clearInterval(beat));
  res.on("finish", () => clearInterval(beat));

  // Una respuesta a la vez por cliente: si hay otra en curso, este mensaje espera su turno.
  const release = await acquireChatSlot(customer.id, controller.signal, position => emit({ type: "queued", position }));
  if (!release) { endRun(); clearInterval(beat); if (!res.writableEnded) res.end(); return; }
  try {
    // El saldo se revisa de nuevo: la respuesta anterior pudo gastar los créditos.
    const gate = chatGate(customer.id, conv.id);
    if (!gate.ok) { emit({ type: "done", status: "error", messageId: 0, message: gate.message }); clearInterval(beat); if (!res.writableEnded) res.end(); release(); return; }
    const prev = listMessages(conv.id).filter(m => m.role === "assistant" && m.tier).pop();
    // El turno pudo tardar: se vuelve a mirar que siga sin respuesta y que el chat exista.
    if (!getConversation(customer.id, conv.id)) { emit({ type: "done", status: "stopped", messageId: 0 }); return; }
    const still = again ? pendingMessage(customer.id, conv.id, text) : null;
    const change = target ? changeTarget(customer.id, conv.id, regenId, editId) : null;
    if (target && !change) { emit({ type: "done", status: "error", messageId: 0, message: "Ese mensaje ya cambió. Recarga la página." }); return; }
    if (still) { for (const m of still.failed) deleteMessage(conv.id, m.id); run.userId = still.user.id; }
    else if (change) {
      run.userId = change.user.id;
      if (editId) {
        // El chat se llama como su primer mensaje: si es el que cambió, el nombre también.
        if (conv.title === autoTitle(change.user.text) && listMessages(conv.id)[0]?.id === change.user.id) renameConversation(customer.id, conv.id, autoTitle(text || files[0]?.name || "Imagen"));
        editLastMessage(conv.id, change.user.id, text, change.replies.map(m => m.id));
      } else run.replacing = true;
    }
    else run.userId = addMessage({ conversationId: conv.id, role: "user", text, images, files });
    touchConversation(conv.id);
    await runChat({
      customerId: customer.id, conversationId: conv.id, text, imageCount: images.length + files.length, source: gate.source,
      prevTier: (prev?.tier as Tier) || null, signal: controller.signal, emit, fast: req.body?.fast === true, voice: req.body?.voice === true, web: req.body?.web === true, release,
      ...(run.replacing && change ? { replace: change.replies[change.replies.length - 1]! } : {}),
    });
    touchConversation(conv.id);
  } catch (err) {
    console.error("⚠️ Manguito Pro: falló una respuesta:", (err as Error)?.message);
    if (run.active) emit({ type: "done", status: "error", messageId: 0, message: clientApiError(err) });
  } finally {
    endRun(); release(); clearInterval(beat);
    if (!res.writableEnded) res.end();
  }
});

const autoTitle = (t: string) => t.replace(/\s+/g, " ").slice(0, 60);

/** Último intercambio, si es el que se quiere cambiar. Las imágenes y videos creados se corrigen por su propio camino. */
function changeTarget(customerId: number, conversationId: number, regenId: number, editId: number) {
  const x = conversationId && getConversation(customerId, conversationId) ? lastExchange(conversationId) : null;
  if (!x || x.replies.some(m => m.text.includes("[[mgmedia:"))) return null;
  const last = x.replies[x.replies.length - 1];
  return regenId ? (last?.id === regenId && last.status !== "error" ? x : null) : x.user.id === editId ? x : null;
}

/** Último mensaje del cliente que se quedó sin respuesta (o con una que falló). */
function pendingMessage(customerId: number, conversationId: number, text: string | null) {
  const conv = conversationId ? getConversation(customerId, conversationId) : null;
  if (!conv) return null;
  const list = listMessages(conv.id), failed: typeof list = [];
  while (list.length && list[list.length - 1]!.role === "assistant" && list[list.length - 1]!.status === "error") failed.push(list.pop()!);
  const user = list.pop();
  return user && user.role === "user" && (text === null || user.text === text) ? { user, failed } : null;
}

export default router;
