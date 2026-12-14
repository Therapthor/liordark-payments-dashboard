import { Router } from "express";
import { listCreditReviews, setCreditReviewStatus } from "../db/customer-credit.repository";
import { refundCreditReview } from "../services/credit-review.service";
import axios from "axios";
import { env } from "../config/env";
import { phoneSearchDigits } from "../utils/phone.util";
import { getRecentApprovedOrders, searchApprovedOrders } from "../db/orders.repository";

const router = Router();

// ─────────────────────────────────────────────────────────────
// GET /api/orders/pending
//
// Proxy en vivo a GET /api/dashboard/orders del bot — es estado
// actual (qué está pendiente ahora mismo), no se guarda acá, se pide
// fresco cada vez que el panel lo necesita.
// ─────────────────────────────────────────────────────────────

router.get("/pending", async (_req, res) => {
  try {
    const response = await axios.get(env.BOT_BASE_URL + "/api/dashboard/orders", {
      headers: { "x-dashboard-key": env.DASHBOARD_API_KEY },
      timeout: 10_000,
    });
    res.json({ orders: [...(response.data?.orders ?? []), ...creditReviewItems()] });
  } catch (err: any) {
    const extra = creditReviewItems();
    if (extra.length) return res.json({ orders: extra });
    console.error("❌ No se pudo obtener pendientes del bot:", err?.response?.status || err?.message);
    res.status(502).json({ message: "No se pudo conectar con el bot." });
  }
});

// ─────────────────────────────────────────────────────────────
// GET /api/orders/approved
//
// Historial propio (permanente) de órdenes aprobadas.
// ─────────────────────────────────────────────────────────────

router.get("/approved", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 200);
  const phone = phoneSearchDigits(String(req.query.phone ?? ""));

  if (phone) {
    res.json({ orders: searchApprovedOrders(phone, limit) });
    return;
  }
  res.json({ orders: getRecentApprovedOrders(limit) });
});

// ─────────────────────────────────────────────────────────────
// POST /api/orders/sweep
//
// Barrido manual del botón 🧹 en "Pedidos pendientes" — proxy directo
// a POST /api/dashboard/orders/sweep del bot (borra ahí, no acá).
// ─────────────────────────────────────────────────────────────

router.post("/sweep", async (_req, res) => {
  try {
    const response = await axios.post(
      env.BOT_BASE_URL + "/api/dashboard/orders/sweep",
      {},
      { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 15_000 }
    );
    res.status(response.status).json(response.data);
  } catch (err: any) {
    const status = err?.response?.status ?? 502;
    res.status(status).json(err?.response?.data ?? { success: false, message: "No se pudo conectar con el bot." });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/orders/:orderName/<accion>
//
// Proxy directo al endpoint equivalente del bot — la lógica de
// aprobar/rechazar/etc. vive ahí. Acá solo se reenvía la acción con la
// clave compartida.
// ─────────────────────────────────────────────────────────────

function creditReviewItems() {
  try {
    return listCreditReviews(["review", "manual"]).map(r => ({
      orderName: r.orderName, phone: r.phone, platform: r.platform, price: r.amount.toFixed(2),
      status: "CREDIT_REVIEW", createdAt: r.createdAt, creditReview: true, isRenewal: false, clientEmail: "", clientPassword: "",
    }));
  } catch { return []; }
}

// Decisión del dueño sobre un pago con saldo sin confirmar.
router.post("/:orderName/credit-delivered", (req, res) => {
  res.json({ success: setCreditReviewStatus(req.params.orderName, "ok") });
});
router.post("/:orderName/credit-refund", (req, res) => {
  const r = listCreditReviews(["review", "manual"]).find(x => x.orderName === req.params.orderName);
  if (!r) return res.status(404).json({ success: false, message: "Ya estaba resuelto." });
  res.json({ success: true, refunded: refundCreditReview(r.orderName, r.phone, r.platform) });
});

const ALLOWED_ACTIONS = new Set(["approve", "reject", "clear", "renew-message-only"]);

router.post("/:orderName/:action", async (req, res) => {
  const { orderName, action } = req.params;
  if (!ALLOWED_ACTIONS.has(action)) {
    res.status(404).json({ success: false, message: "Acción no reconocida." });
    return;
  }

  try {
    const response = await axios.post(
      env.BOT_BASE_URL + "/api/dashboard/orders/" + encodeURIComponent(orderName) + "/" + action,
      {},
      { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 30_000 }
    );
    res.status(response.status).json(response.data);
  } catch (err: any) {
    const status = err?.response?.status ?? 502;
    res.status(status).json(err?.response?.data ?? { success: false, message: "No se pudo conectar con el bot." });
  }
});

export default router;
