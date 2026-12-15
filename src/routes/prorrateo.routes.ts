import { Router } from "express";
import { searchClient, applyProrrateo, listPlatforms, previewPlatform, applyPlatformProrrateo, applyManguitoProrrateo, resolveClientKey, waUrlFor, balanceOf, DEFAULT_REASON } from "../services/prorrateo.service";
import { listProrrateos, markProrrateoWaSent, adjustCredit, listCreditUses, creditSummary, listCreditBalances } from "../db/customer-credit.repository";
import { findWholesalerById } from "../db/wholesaler.repository";
import { isInternalPhone } from "../utils/phone.util";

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

const tailOf = (phone: string) => String(phone ?? "").replace(/\D/g, "").slice(-3);

router.get("/historial", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    usos: listCreditUses(200).map(({ phone, ...u }) => ({ ...u, tail: tailOf(phone), internal: isInternalPhone(phone) })),
    items: listProrrateos(300).map(({ phone, ...p }) => ({
      ...p, tail: tailOf(phone), internal: isInternalPhone(phone),
      waUrl: waUrlFor({ ...p, phone }), balance: balanceOf({ phone, wholesalerId: p.wholesalerId }),
      wholesalerName: p.wholesalerId != null ? (findWholesalerById(p.wholesalerId)?.displayName || "Mayorista") : "",
    })),
  });
});

router.get("/resumen", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(creditSummary());
});

router.get("/saldos", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ items: listCreditBalances(100).map(b => ({ tail: tailOf(b.phone), internal: isInternalPhone(b.phone), balance: b.balance, ref: b.phone })) });
});

router.get("/plataformas", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ items: listPlatforms() });
});

router.get("/plataforma", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const name = String(req.query.name ?? "").trim();
  if (!name) return res.status(400).json({ message: "Elige una plataforma." });
  res.json(previewPlatform(name));
});

router.post("/plataforma/aplicar", (req, res) => {
  const b = req.body ?? {};
  if (!Array.isArray(b.profileIds) || b.profileIds.length === 0 || b.profileIds.length > 2000) return res.status(400).json({ message: "No hay clientes para prorratear." });
  try {
    res.json(applyPlatformProrrateo({
      platform: String(b.platform ?? ""), profileIds: b.profileIds, batchId: String(b.batchId ?? ""),
      pause: b.pause !== false, confirm: String(b.confirm ?? ""),
    }));
  } catch (err: any) {
    res.status(400).json({ message: err?.message || "No se pudo aplicar." });
  }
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
