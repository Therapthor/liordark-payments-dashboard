import { Router } from "express";
import { searchClient, applyProrrateo, waUrlFor, balanceOf, DEFAULT_REASON } from "../services/prorrateo.service";
import { listProrrateos, markProrrateoWaSent, adjustCredit } from "../db/customer-credit.repository";
import { findWholesalerById } from "../db/wholesaler.repository";
import { normalizePeruPhone } from "../utils/phone.util";

// Configuración › 💸 Prorrateo. Se monta con requireAuth (src/index.ts).
const router = Router();

router.get("/buscar", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const found = searchClient(String(req.query.phone ?? ""));
  if (!found) return res.status(400).json({ message: "Escribe un celular de 9 dígitos." });
  res.json({ ...found, defaultReason: DEFAULT_REASON });
});

router.post("/aplicar", (req, res) => {
  const profileId = Number(req.body?.profileId);
  const amount = req.body?.amount;
  if (!Number.isInteger(profileId) || profileId <= 0) return res.status(400).json({ message: "Perfil inválido." });
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 1000) {
    return res.status(400).json({ message: "El monto debe ser un número entre 0 y 1000." });
  }
  try {
    res.json(applyProrrateo(profileId, { amount, reason: String(req.body?.reason ?? "") }));
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "No se pudo aplicar." });
  }
});

router.get("/historial", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ items: listProrrateos(200).map(p => ({ ...p, waUrl: waUrlFor(p), balance: balanceOf(p), wholesalerName: p.wholesalerId != null ? (findWholesalerById(p.wholesalerId)?.displayName || "Mayorista") : "" })) });
});

router.post("/:id/whatsapp-enviado", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "Id inválido." });
  markProrrateoWaSent(id);
  res.json({ success: true });
});

router.post("/ajuste", (req, res) => {
  const phone = normalizePeruPhone(String(req.body?.phone ?? ""));
  const amount = req.body?.amount;
  if (phone.length !== 11 || !phone.startsWith("51")) return res.status(400).json({ message: "Celular inválido." });
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1000) {
    return res.status(400).json({ message: "El monto debe ser un número distinto de 0 (máximo 1000)." });
  }
  try {
    res.json({ balance: adjustCredit(phone, amount, String(req.body?.note ?? "").trim().slice(0, 200)) });
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "No se pudo ajustar." });
  }
});

export default router;
