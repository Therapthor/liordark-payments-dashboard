import { db } from "./db";
import { applyPayLinkPayment, applyProfileRenewal } from "./renewal-pay-links.repository";
import { pickRenewalProfile, renewalTargetFor } from "./renewal-targets.repository";
import { createSystemIncident } from "./support-tickets.repository";

function emailOfProfile(profileId: number): string | undefined {
  const r = db.prepare(`SELECT a.email AS email FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?`).get(profileId) as { email: string } | undefined;
  return r?.email;
}

function last9(phone: string): string {
  return phone.replace(/\D/g, "").slice(-9);
}

// ─────────────────────────────────────────────────────────────
// BITÁCORA DE RENOVACIONES
//
// Solo registro para seguimiento del admin. La fecha de vencimiento real
// se actualiza aparte (cuenta nueva vía sellProfile, o el botón "Renovar"
// del panel para la misma cuenta) — esto no decide nada de eso.
// ─────────────────────────────────────────────────────────────

/** Idempotente — si el order_name ya existe, no hace nada. */
export function createRenewalLog(params: {
  orderName: string;
  phone:     string;
  platform:  string;
}): void {
  const target = renewalTargetFor(params.orderName, params.phone);
  const initialEmail = (target !== null ? emailOfProfile(target) : pickRenewalProfile(params.phone, params.platform)?.email) ?? "";

  db.prepare(`
    INSERT OR IGNORE INTO renewals_log (order_name, phone, platform, initial_email)
    VALUES (?, ?, ?, ?)
  `).run(params.orderName, params.phone, params.platform, initialEmail);
}

/**
 * Devuelve found=false si el order_name no existe. Además de marcar la
 * bitácora, marca el checkbox "✅ Renueva" del perfil del cliente — antes
 * esto solo quedaba en el registro y el cliente pagaba sin que se viera
 * reflejado en ningún lado (ver runRenewalCutover en access.service.ts
 * para dónde se aplican de verdad los 30 días extra, 1 día antes de que
 * venza la cuenta).
 */
export function confirmRenewalLog(orderName: string): { found: boolean } {
  const row = db.prepare(`
    SELECT phone, platform, status FROM renewals_log WHERE order_name = ?
  `).get(orderName) as { phone: string; platform: string; status: string } | undefined;
  // El bot puede reintentar la confirmación: la renovación se aplica una sola vez.
  const alreadyConfirmed = row?.status === "Confirmado";

  const result = db.prepare(`
    UPDATE renewals_log SET status = 'Confirmado' WHERE order_name = ?
  `).run(orderName);

  // Pago de un link de varias cuentas (Reno-manual): la orden no es de una
  // sola plataforma, así que se marcan todos los perfiles del link.
  const payLink = applyPayLinkPayment(orderName);
  if (payLink.applied) return { found: true };

  if (result.changes > 0 && row && !alreadyConfirmed) {
    // La cuenta que eligió el cliente al pagar; si no la hay (bot, link de
    // SMS), la suya de esa plataforma que vence primero.
    const profileId = renewalTargetFor(orderName, row.phone) ?? pickRenewalProfile(row.phone, row.platform)?.profileId ?? null;
    // Cerebro: suma los 30 días al cliente ya mismo; si no, «✅ Renueva».
    const applied = profileId !== null && applyProfileRenewal(profileId, { orderName });
    if (!applied) {
      console.error("🚨 Renovación pagada sin cuenta donde aplicarla: " + orderName + " (" + row.platform + ", …" + last9(row.phone).slice(-3) + ")");
      try {
        createSystemIncident(
          "Renovación pagada sin aplicar",
          "La orden " + orderName + " (" + row.platform + ", cliente …" + last9(row.phone).slice(-3) + ") se pagó, pero no se encontró su cuenta para sumarle los días. Revísala en Accesos y súmale los días a mano.",
          "RENOVACIONES",
        );
      } catch { /* el aviso no debe romper la confirmación */ }
    }
  }

  return { found: result.changes > 0 };
}

/** ¿Ese celular ya pagó (confirmado) una renovación de esa plataforma en los
 *  últimos `days` días? Sirve para no cobrar dos veces el mismo ciclo ahora
 *  que se puede renovar desde 10 días antes. */
export function paidRenewalRecently(phone: string, platform: string, days = 15): boolean {
  const last9 = String(phone).replace(/\D/g, "").slice(-9);
  if (!last9) return false;
  return !!db.prepare(`
    SELECT 1 FROM renewals_log
    WHERE substr(phone, -9) = ? AND UPPER(TRIM(platform)) = UPPER(TRIM(?)) AND status = 'Confirmado'
      AND created_at >= datetime('now', ?)
    LIMIT 1
  `).get(last9, platform, `-${Math.max(1, Math.floor(days))} days`);
}

/** ¿Esa orden de renovación (de ese celular y plataforma) ya está confirmada?
 *  La usa la página del link de renovar para mostrar el éxito apenas llega el pago. */
export function renewalOrderPaid(phone: string, platform: string, orderName: string): boolean {
  const last9 = String(phone).replace(/\D/g, "").slice(-9);
  if (!last9 || !orderName || orderName.length > 80) return false;
  return !!db.prepare(`
    SELECT 1 FROM renewals_log
    WHERE order_name = ? AND substr(phone, -9) = ? AND UPPER(TRIM(platform)) = UPPER(TRIM(?)) AND status = 'Confirmado'
    LIMIT 1
  `).get(orderName, last9, platform);
}
