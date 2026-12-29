import { manguitoInMaintenance, setManguitoMaintenance } from "../services/manguito-maintenance.service";
import { Router } from "express";
import {
  aiConfig, saveAiConfig, testAiConnection, isAiConfigured, listCredentials, credentialState,
  addCredential, editCredential, deleteCredential, storeAdminView, saveStoreConfig, giftToPhone,
} from "../services/manguito.service";
import { usageSummary, ratingsSummary, monthSpendByCredential } from "../db/manguito.repository";
import {
  adminKeys, adminSellByEmail, fixSaleEmail, adminRechargeKey, adminRotateKey, setAccess, revokedList, refundPreview, refundCustomer,
} from "../services/manguito-keys.service";
import { balanceView, noteRecharge } from "../services/manguito-balance.service";
import { listKeyBlocks, clearKeyBlock } from "../services/manguito-key-guard.service";

// ── Configuración › 🥭 Manguito Pro (solo admin) ──
// Las claves nunca vuelven al navegador: solo sus últimos 4 caracteres.
const router = Router();

function view() {
  const c = aiConfig();
  const spend = monthSpendByCredential();
  return {
    configured: isAiConfigured(),
    credentials: listCredentials().map(k => ({
      id: k.id, label: k.label, kind: k.kind, tail: k.secret.slice(-4), baseUrl: k.baseUrl,
      enabled: k.enabled, reader: !!k.reader, ...credentialState(k), failedAt: k.failedAt, lastOkAt: k.lastOkAt,
      monthUsd: spend[k.id] ?? 0,
    })),
    phones: c.phones,
    freePaused: c.freePaused,
    phoneCaps: Object.entries(c.phoneCaps).map(([p, v]) => `${p} = ${v}`).join("\n"),
    burstMessages: c.burstMessages,
    pausesPerDay: c.pausesPerDay,
    dailyCap: c.dailyCap,
    clientMonthlyCap: c.clientMonthlyCap,
    monthlyCap: c.monthlyCap,
    usage: { ...usageSummary(), ratings: ratingsSummary() },
    keyBlocks: listKeyBlocks(),
    ownerKeys: adminKeys().map(k => ({ ...k, key: k.key && "…" + k.key.slice(-4) })), // la key completa solo se ve al generarla
    revoked: revokedList(),
    ...storeAdminView(),
  };
}

// Mantenimiento de Manguito Pro (prender/apagar).
router.get("/maintenance", (_req, res) => { res.json({ on: manguitoInMaintenance() }); });
router.post("/maintenance", (req, res) => { setManguitoMaintenance(!!req.body?.on); res.json({ on: manguitoInMaintenance() }); });

// Saldo estimado por conexión de IA (Claude, ChatGPT, Gemini).
router.get("/balance", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(balanceView()); });
router.post("/balance/:provider", (req, res) => {
  const err = noteRecharge(String(req.params.provider), req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(balanceView());
});

router.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(view());
});

// Celulares con acceso y topes.
router.post("/", (req, res) => {
  const err = saveAiConfig(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(view());
});

// Venta: activar en la tienda, paquetes de créditos, tipo de cambio.
router.post("/store", (req, res) => {
  const err = saveStoreConfig(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(view());
});

// Regalar créditos a un cliente (por celular).
router.post("/gift", (req, res) => {
  const err = giftToPhone(req.body?.phone, req.body?.usd);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(view());
});

// Vender Manguito Pro con el correo del cliente (para quien le compra directo al dueño).
router.post("/owner-keys", async (req, res) => {
  const r = await adminSellByEmail(req.body);
  if (!r.ok) { res.status(r.status).json({ message: r.message, ...("suggest" in r ? { suggest: r.suggest } : {}) }); return; }
  res.status(201).json({ ...view(), created: r.key });
});
router.post("/owner-keys/:id/email", async (req, res) => {
  const r = await fixSaleEmail(0, Number(req.params.id), req.body);
  if (!r.ok) { res.status(r.status).json({ message: r.message, ...("suggest" in r ? { suggest: r.suggest } : {}) }); return; }
  res.json({ ...view(), created: r.key });
});
router.post("/owner-keys/:id/recharge", (req, res) => {
  const r = adminRechargeKey(Number(req.params.id), req.body);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json(view());
});
router.post("/owner-keys/:id/rotate", (req, res) => {
  const r = adminRotateKey(Number(req.params.id));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ ...view(), created: r.key });
});

// Retirar / restaurar el acceso a Manguito Pro (por celular de cliente o por key).
router.post("/access", (req, res) => {
  const allowed = req.body?.allowed === true;
  const r = setAccess({ keyId: Number(req.body?.keyId) || undefined, phone: req.body?.phone }, allowed, req.body?.zero === true);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json(view());
});

// Reembolso proporcional (customerId negativo = key). El dinero lo devuelve el dueño por Yape.
router.get("/refund/:customerId", (req, res) => {
  const r = refundPreview(Number(req.params.customerId));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json(r.quote);
});
router.post("/refund", (req, res) => {
  const r = refundCustomer(Number(req.body?.customerId));
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json({ ...view(), refund: r.quote });
});

// Lista de claves: agregar, editar (activar, subir/bajar, quitar pausa), borrar, probar.
router.post("/keys", (req, res) => {
  const err = addCredential(req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.status(201).json(view());
});

router.patch("/keys/:id", (req, res) => {
  const err = editCredential(String(req.params.id), req.body);
  if (err) { res.status(400).json({ message: err }); return; }
  res.json(view());
});

router.delete("/keys/:id", (req, res) => {
  if (!deleteCredential(String(req.params.id))) { res.status(404).json({ message: "Esa clave ya no existe." }); return; }
  res.json(view());
});

router.post("/keys/:id/test", async (req, res) => {
  const r = await testAiConnection(String(req.params.id));
  res.json({ ...r, view: view() });
});

router.post("/test", async (_req, res) => {
  const r = await testAiConnection();
  res.json({ ...r, view: view() });
});

// Conexiones bloqueadas por probar keys de clientes: quitar el bloqueo
// (el cliente da el código «MG-123» que le sale en pantalla).
router.delete("/key-blocks/:id", (req, res) => {
  if (!clearKeyBlock(req.params.id)) { res.status(404).json({ message: "Ese bloqueo ya no existe." }); return; }
  res.json(view());
});

export default router;
