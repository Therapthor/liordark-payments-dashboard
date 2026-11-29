import { Router } from "express";
import { masivoOverview, validateDraft, renderMasivoEmail, startMasivo, pauseMasivo, resumeMasivo, setMasivoDailyCap } from "../services/masivo.service";

// Pagos › Renovaciones › «📣 Primer masivo» (requiere sesión del panel).
// Nunca devuelve direcciones de correo.
const router = Router();

router.get("/", (_req, res) => { res.json(masivoOverview()); });

router.post("/preview", (req, res) => {
  const d = validateDraft(req.body?.subject, req.body?.message);
  if ("error" in d) return res.status(400).json({ message: d.error });
  res.json(renderMasivoEmail(d.subject, d.message));
});

router.post("/send", (req, res) => {
  const d = validateDraft(req.body?.subject, req.body?.message);
  if ("error" in d) return res.status(400).json({ message: d.error });
  if (String(req.body?.confirm ?? "").trim() !== "ENVIAR") return res.status(400).json({ message: "Escribe ENVIAR para confirmar." });
  let r;
  try { r = startMasivo(d.subject, d.message, !!req.body?.includeWholesalers); }
  catch { return res.status(409).json({ message: "El primer masivo ya se usó: no se puede enviar de nuevo." }); }
  if ("error" in r) return res.status(409).json({ message: r.error });
  res.json(masivoOverview());
});

router.post("/pause", (_req, res) => {
  const r = pauseMasivo();
  if ("error" in r) return res.status(409).json({ message: r.error });
  res.json(masivoOverview());
});

router.post("/resume", (_req, res) => {
  const r = resumeMasivo();
  if ("error" in r) return res.status(409).json({ message: r.error });
  res.json(masivoOverview());
});

router.post("/daily-cap", (req, res) => {
  const r = setMasivoDailyCap(req.body?.cap);
  if ("error" in r) return res.status(400).json({ message: r.error });
  res.json(masivoOverview());
});

export default router;
