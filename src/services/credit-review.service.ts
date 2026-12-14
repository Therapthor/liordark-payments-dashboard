import axios from "axios";
import { env } from "../config/env";
import { listCreditReviews, setCreditReviewStatus, refundCreditForOrder } from "../db/customer-credit.repository";
import { isOrderDelivered } from "../db/store-orders.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";

/** Devuelve el saldo (una sola vez) y avisa al cliente por campanita/correo. */
export function refundCreditReview(orderName: string, phone: string, platform: string): number {
  if (!setCreditReviewStatus(orderName, "refunded")) return 0;
  const back = refundCreditForOrder(orderName, "Devolución: la compra no se pudo entregar");
  if (back > 0) {
    try {
      createCustomerNotification(phone, "support_update", platform, "",
        "💰 No pudimos entregar tu compra de " + platform + " con saldo. Te devolvimos S/ " + back.toFixed(2) + " a tu saldo.");
    } catch (err) { console.error("saldo (aviso):", err); }
  }
  return back;
}

/** Barrido: para pagos con saldo sin confirmación de entrega (más de 10 min) pregunta al bot. */
export async function sweepCreditReviews(): Promise<void> {
  for (const r of listCreditReviews(["review"], 10)) {
    try {
      if (isOrderDelivered(r.orderName)) { setCreditReviewStatus(r.orderName, "ok"); continue; }
      let state: { exists?: boolean; status?: string } | null = null;
      try {
        const resp = await axios.get(env.BOT_BASE_URL + "/api/dashboard/orders/" + encodeURIComponent(r.orderName) + "/state",
          { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 10_000 });
        if (resp.data && typeof resp.data.exists === "boolean") state = resp.data;
      } catch { /* bot caído o sin el endpoint: no se puede saber */ }
      if (!state) { setCreditReviewStatus(r.orderName, "manual"); continue; }          // el dueño decide
      if (isOrderDelivered(r.orderName)) { setCreditReviewStatus(r.orderName, "ok"); continue; }
      if (!state.exists) { refundCreditReview(r.orderName, r.phone, r.platform); continue; } // el bot ya no la tiene y no se entregó
      if (state.status === "PENDING_APPROVAL") { setCreditReviewStatus(r.orderName, "ok"); continue; } // en cola de activación manual
      setCreditReviewStatus(r.orderName, "manual");                                       // sigue abierta: que decida el dueño
    } catch (err: any) { console.error("⚠️ barrido saldo:", err?.message); }
  }
}
