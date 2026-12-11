import { db } from "../db/db";
import { createManualActivationForWholesaler, addDaysISOLocal, limaTodayISOLocal } from "../db/access.repository";
import type { FullAccountOrder } from "../db/wholesale-full-account.repository";

/**
 * «Cuenta completa a pedido» entregada → se registra como cuenta del mayorista
 * en Accesos (sin perfiles, con su cliente), igual que «Asignar cuenta completa».
 * Antes solo quedaba en el pedido: no salía en «Mis clientes» y no se podía renovar.
 */
export function linkFullAccountOrder(order: FullAccountOrder, expiresAt?: string): "created" | "exists" | "skipped" {
  if (order.status !== "delivered" || !order.deliveredAccountEmail.trim()) return "skipped";
  const ref = "full-order:" + order.id;
  const already = db.prepare(`
    SELECT 1 FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.order_ref = ? OR (p.wholesaler_id = ? AND LOWER(TRIM(a.email)) = LOWER(TRIM(?)) AND UPPER(TRIM(a.platform)) = UPPER(TRIM(?)))
    LIMIT 1
  `).get(ref, order.wholesalerId, order.deliveredAccountEmail, order.platform);
  if (already) return "exists";
  createManualActivationForWholesaler({
    platform:      order.platform,
    email:         order.deliveredAccountEmail.trim(),
    password:      order.deliveredAccountPassword,
    expiresAt:     expiresAt ?? addDaysISOLocal(limaTodayISOLocal(), 30),
    wholesalerId:  order.wholesalerId,
    clientPhone:   order.endClientPhone,
    orderRef:      ref,
    activationPending: false,
  });
  return "created";
}
