import { Router } from "express";
import { metaStatus, saveMetaConfig, sendMetaTest } from "../services/meta-capi.service";

// Configuración › 📈 Publicidad › 📣 Meta. requireAuth al montar en index.ts.
// El token nunca se devuelve: solo sus últimos 4 caracteres.
const router = Router();

router.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(metaStatus());
});

router.post("/", (req, res) => {
  const r = saveMetaConfig(req.body);
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json(metaStatus());
});

router.post("/test", async (req, res) => {
  const r = await sendMetaTest(req);
  if (!r.ok) return res.status(400).json({ message: r.message });
  res.json({ ok: true });
});

export default router;
