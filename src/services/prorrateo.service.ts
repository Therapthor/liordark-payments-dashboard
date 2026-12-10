import { db } from "../db/db";
import { limaToday } from "../db/brain-platforms";
import { getCatalogProductByPlatform } from "../db/catalog.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { planFor } from "./plans.service";
import { normalizePeruPhone } from "../utils/phone.util";
import {
  availableCredit, addCreditMovement, creditBalance, insertProrrateo, getProrrateo, last9, type Prorrateo,
} from "../db/customer-credit.repository";

// ─────────────────────────────────────────────────────────────
// PRORRATEO — una cuenta se da de baja (el proveedor ya no puede pagarla) y
// el cliente recibe SALDO (nunca dinero) por los días que no usó.
// ─────────────────────────────────────────────────────────────

export const DEFAULT_REASON = "El proveedor ya no puede pagar esta cuenta (método de pago no permitido en su país)";

type Row = {
  id: number; phone: string; wholesaler_id: number | null; plan_months: number | null; order_ref: string;
  profile_name: string; expires: string | null; account_id: number; platform: string; email: string; pin_mode: number;
};

function loadProfile(profileId: number): Row | undefined {
  return db.prepare(`
    SELECT p.id, p.client_phone AS phone, p.wholesaler_id, p.plan_months, p.order_ref, p.profile_name,
           COALESCE(p.expires_override, a.expires_at) AS expires,
           a.id AS account_id, a.platform, a.email, a.pin_mode
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.id = ?
  `).get(profileId) as Row | undefined;
}

function daysBetween(fromISO: string, toISO: string): number {
  return Math.round((Date.parse(toISO.slice(0, 10) + "T00:00:00Z") - Date.parse(fromISO + "T00:00:00Z")) / 86400e3);
}

/** Hacia abajo al décimo: 7.43 → 7.40. */
function floorTenth(n: number): number {
  return Math.floor(n * 10 + 1e-9) / 10;
}

export type ProrrateoPreview = {
  profileId: number; platform: string; accountEmail: string; profileName: string; expiresAt: string | null;
  daysLeft: number; priceBase: number; periodDays: number; suggested: number; phone: string; currentBalance: number;
};

export function previewProrrateo(profileId: number): ProrrateoPreview {
  const r = loadProfile(profileId);
  if (!r || !r.phone) throw new Error("Ese perfil no tiene cliente.");
  if (r.wholesaler_id != null) throw new Error("Solo para clientes de la tienda.");
  const left = r.expires ? Math.max(0, daysBetween(limaToday(), r.expires)) : 0;

  let price = 0, period = 30;
  const plan = r.plan_months && r.plan_months > 1 ? planFor(r.platform, r.plan_months) : null;
  if (plan) { price = plan.price; period = 30 * plan.months; }
  else {
    price = parseFloat(getCatalogProductByPlatform(r.platform)?.price ?? "0") || 0;
    period = 30;
  }
  const suggested = Math.max(0, floorTenth(Math.round((price / period) * left * 100) / 100));
  const phone = normalizePeruPhone(r.phone);
  return {
    profileId: r.id, platform: r.platform, accountEmail: r.email, profileName: r.profile_name, expiresAt: r.expires,
    daysLeft: left, priceBase: price, periodDays: period, suggested, phone, currentBalance: creditBalance(phone),
  };
}

const money = (n: number) => n.toFixed(2);
const days = (n: number) => `${n} día${n === 1 ? "" : "s"}`;

export function waMessage(p: Pick<Prorrateo, "platform" | "accountEmail" | "daysLeft" | "amount">): string {
  const name = getCatalogProductByPlatform(p.platform)?.title || p.platform;
  return `Hola 👋, te escribimos de Liordark. Tuvimos un problema con tu cuenta de ${name} (${p.accountEmail}) y por el momento no tenemos reposición. ` +
    `Por eso te hicimos un reembolso proporcional a los ${days(p.daysLeft)} que no usaste: S/ ${money(p.amount)}. ` +
    `Ese monto queda como saldo a tu favor y se descuenta automáticamente en tu próxima compra en liordark.com. ¡Gracias por tu paciencia! 🥭`;
}

export function waUrlFor(p: Pick<Prorrateo, "phone" | "platform" | "accountEmail" | "daysLeft" | "amount">): string {
  return `https://api.whatsapp.com/send?phone=${normalizePeruPhone(p.phone)}&text=${encodeURIComponent(waMessage(p))}`;
}

export function applyProrrateo(profileId: number, opts: { amount: number; reason?: string }): { prorrateo: Prorrateo; waUrl: string; balance: number } {
  const amount = Math.round(Number(opts.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0 || amount > 1000) throw new Error("Monto inválido.");
  const reason = (opts.reason ?? "").trim().slice(0, 300) || DEFAULT_REASON;

  const run = db.transaction(() => {
    const pv = previewProrrateo(profileId); // valida cliente de tienda
    const prof = loadProfile(profileId)!;
    // Libera el perfil igual que cuando un cliente se va (brain.service › freeExpired).
    db.prepare(`
      UPDATE access_profiles
      SET client_phone = '', order_ref = '', renewal_status = '', wholesaler_id = NULL, expires_override = NULL,
          plan_months = NULL, moved_at = NULL, reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
          expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
          pin_reset_pending = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(prof.pin_mode === 1 ? 1 : 0, profileId);

    const id = insertProrrateo({
      phone: pv.phone, platform: pv.platform, accountEmail: pv.accountEmail, profileName: pv.profileName,
      expiresAt: pv.expiresAt, daysLeft: pv.daysLeft, priceBase: pv.priceBase, periodDays: pv.periodDays, amount, reason,
    });
    if (amount > 0) addCreditMovement(pv.phone, amount, "prorrateo", { prorrateoId: id, note: `${pv.platform} · ${days(pv.daysLeft)}` });
    const name = getCatalogProductByPlatform(pv.platform)?.title || pv.platform;
    createCustomerNotification(pv.phone, "support_update", pv.platform, pv.accountEmail,
      `Tuvimos un problema con tu cuenta de ${name} y por ahora no tenemos reposición. Te dimos S/ ${money(amount)} de saldo por los ${days(pv.daysLeft)} que no usaste: se descuenta solo en tu próxima compra en liordark.com.`);
    return id;
  });
  const id = run();
  const prorrateo = getProrrateo(id)!;
  return { prorrateo, waUrl: waUrlFor(prorrateo), balance: creditBalance(prorrateo.phone) };
}

/** Cuentas activas de un cliente de la tienda (sin mayoristas), con su vista previa y saldo. */
export function searchClient(rawPhone: string): { phone: string; balance: number; accounts: ProrrateoPreview[] } | null {
  const d = String(rawPhone ?? "").replace(/\D/g, "");
  const nine = d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
  if (nine.length !== 9) return null;
  const ids = db.prepare(`
    SELECT id FROM access_profiles
    WHERE client_phone != '' AND wholesaler_id IS NULL AND substr(REPLACE(REPLACE(REPLACE(client_phone, ' ', ''), '+', ''), '-', ''), -9) = ?
    ORDER BY id
  `).all(nine) as { id: number }[];
  return {
    phone: "51" + nine, balance: creditBalance(nine),
    accounts: ids.map(i => previewProrrateo(i.id)),
  };
}

export { availableCredit, last9 };
