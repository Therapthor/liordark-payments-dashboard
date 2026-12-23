import express, { Router } from "express";
import type { AiUser } from "../services/manguito-keys.service";
import {
  addMediaKey, deleteMediaKey, editMediaKey, getJob, getMedia, mediaAdminView, mediaAvailability, mediaPath, receiveReadChunk,
  askImage, saveMediaCfg, startGeneration, startMediaCleanup, startRead, testMediaKey,
} from "../services/manguito-media.service";
import { isImagesOnly } from "../services/manguito.service";

// /api/store/ai/media — imágenes, videos y lectura de audio/video con motores
// externos (ver services/manguito-media.service.ts). El cliente nunca ve claves.
const router = Router();
startMediaCleanup();
const me = (req: unknown) => (req as { aiUser?: AiUser }).aiUser!;

router.get("/config", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(mediaAvailability());
});

// { kind: "image"|"video", prompt, conversationId?, refImage? } → { jobId }
router.post("/generate", async (req, res) => {
  const kind = req.body?.kind === "video" ? "video" : "image";
  const id = me(req).id, useCredits = req.body?.useCredits === true;
  // Quien solo tiene paquete de imágenes (o pide una corrección): se revisa que sea un pedido de imagen antes de crear.
  if (kind === "image" && (req.body?.auto === true || isImagesOnly(id))) {
    const a = await askImage(id, { prompt: req.body?.prompt, conversationId: Number(req.body?.conversationId) || undefined, refImageId: typeof req.body?.refImage === "string" ? req.body.refImage : undefined, useCredits });
    if (!a.ok) { res.status(a.status).json({ message: a.message, code: a.code || "" }); return; }
    if ("off" in a) { res.json({ off: true, message: a.message }); return; }
    res.status(202).json({ jobId: a.jobId });
    return;
  }
  const r = startGeneration(id, {
    useCredits,
    kind, prompt: req.body?.prompt, conversationId: Number(req.body?.conversationId) || undefined,
    refImageId: kind === "image" && typeof req.body?.refImage === "string" ? req.body.refImage : undefined,
    hd: false, // sin HD: una sola calidad (la HD gastaba el saldo muy rápido)
  });
  if (!r.ok) { res.status(r.status).json({ message: r.message, code: r.code || "" }); return; }
  res.status(202).json({ jobId: r.jobId });
});

router.get("/jobs/:id", (req, res) => {
  const j = getJob(String(req.params.id), me(req).id);
  if (!j) { res.status(404).json({ message: "Ese trabajo ya no existe." }); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json({ status: j.status, phase: j.phase, message: j.error || "", code: j.code || "", result: j.result || null, elapsedMs: Date.now() - j.startedAt });
});

// Archivo generado: solo su dueño. ?dl=1 lo descarga.
router.get("/file/:id", (req, res) => {
  const m = getMedia(String(req.params.id));
  if (!m || m.customerId !== me(req).id) { res.status(404).end(); return; }
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.type(m.mime);
  if (req.query.dl) res.setHeader("Content-Disposition", `attachment; filename="manguito-${m.kind === "video" ? "video.mp4" : "imagen.png"}"`);
  res.sendFile(mediaPath(m), e => { if (e && !res.headersSent) res.status(404).end(); });
});

// Lectura con Gemini: se sube en partes de ≤ 900 KB (límite del servidor web).
router.post("/read/chunk", express.raw({ type: "application/octet-stream", limit: "1000kb" }), (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const q = req.query;
  const r = receiveReadChunk(me(req).id, {
    id: typeof q.id === "string" ? q.id : undefined, part: Math.max(0, Math.floor(Number(q.part) || 0)),
    total: Math.floor(Number(q.total) || 1), name: String(q.name || ""), mime: String(q.mime || ""),
  }, buf);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ id: r.id, next: r.next, done: r.done });
});
router.post("/read", (req, res) => {
  const r = startRead(me(req).id, String(req.body?.id || ""));
  if (!r.ok) { res.status(r.status).json({ message: r.message, code: r.code || "" }); return; }
  res.status(202).json({ jobId: r.jobId });
});

export default router;

// ── Panel › Manguito Pro › 🎨 Motores de imagen y video (solo admin) ──
export const mediaAdminRouter = Router();
mediaAdminRouter.get("/", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(mediaAdminView()); });
mediaAdminRouter.post("/config", (req, res) => {
  const err = saveMediaCfg(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(mediaAdminView());
});
mediaAdminRouter.post("/keys", (req, res) => {
  const err = addMediaKey(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.status(201).json(mediaAdminView());
});
mediaAdminRouter.patch("/keys/:id", (req, res) => {
  const err = editMediaKey(String(req.params.id), req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(mediaAdminView());
});
mediaAdminRouter.delete("/keys/:id", (req, res) => {
  if (!deleteMediaKey(String(req.params.id))) { res.status(404).json({ message: "Esa clave ya no existe." }); return; }
  res.json(mediaAdminView());
});
mediaAdminRouter.post("/keys/:id/test", async (req, res) => {
  const r = await testMediaKey(String(req.params.id));
  res.json({ ...r, view: mediaAdminView() });
});
