import { Router } from "express";
import { searchClient, applyProrrateo, applyManguitoProrrateo, resolveClientKey, waUrlFor, balanceOf, DEFAULT_REASON } from "../services/prorrateo.service";
import { listProrrateos, markProrrateoWaSent, adjustCredit, listCreditUses } from "../db/customer-credit.repository";
import { findWholesalerById } from "../db/wholesaler.repository";

// Configuración › 💸 Prorrateo. Se monta con requireAuth (src/index.ts).
const router = Router();

router.get("/buscar", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const found = searchClient(String(req.query.phone ?? ""));
  if (!found) return res.status(400).json({ message: "Escribe un celular de 9 dígitos, el celular interno 000… o el correo exacto del cliente." });
  res.json({ ...found, defaultReason: DEFAULT_REASON });
});

router.post("/manguito", (req, res) => {
  const customerId = Number(req.body?.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) return res.status(400).json({ message: "Cliente inválido." });
  try {
    res.json(applyManguitoProrrateo(customerId));
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "No se pudo aplicar." });
  }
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
  res.json({ usos: listCreditUses(100), items: listProrrateos(200).map(p => ({ ...p, waUrl: waUrlFor(p), balance: balanceOf(p), wholesalerName: p.wholesalerId != null ? (findWholesalerById(p.wholesalerId)?.displayName || "Mayorista") : "" })) });
});

router.post("/:id/whatsapp-enviado", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "Id inválido." });
  markProrrateoWaSent(id);
  res.json({ success: true });
});

router.post("/ajuste", (req, res) => {
  const k = resolveClientKey(String(req.body?.phone ?? ""));
  const amount = req.body?.amount;
  if (!k) return res.status(400).json({ message: "Celular inválido (9 dígitos, interno 000… o correo exacto)." });
  const phone = k.internal ? k.key : "51" + k.nine;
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
