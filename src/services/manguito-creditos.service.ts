import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import {
  wallet, planSpentSince, convertPlanWallet, activePlanWallets, lastPlanPaidSoles,
} from "../db/manguito.repository";
import { getKey, setKeyMode } from "../db/manguito-keys.repository";
import { findCustomerById } from "../db/customer.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { createWholesalerNotification } from "../db/wholesaler-notifications.repository";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — el plan mensual se retiró (nov-2026): solo créditos.
// Cada plan mensual vigente (de clientes y de keys de mayoristas) pasa a
// créditos UNA sola vez.
//
// REGLA DE CONVERSIÓN (la más justa para el cliente):
//   créditos (US$) = el MAYOR entre
//     A) lo que pagó por los días que le faltan, a la equivalencia de los
//        paquetes de créditos:
//          S/ pagados en su última compra de plan × (días que faltan ÷ 30) × (US$ por S/ del mejor paquete)
//     B) lo que todavía no gastó de su plan: el saldo de este ciclo que
//        le queda + el saldo completo de los ciclos ya pagados que vienen.
//   Así nunca recibe menos de lo que tenía y, si ya había gastado mucho,
//   recibe al menos lo que pagó por el tiempo que le faltaba.
// Se suma a los créditos que ya tenga, el plan queda cerrado (plan_end = 0 y
// plan_converted_at) y la key del mayorista queda en modo «créditos».
// ─────────────────────────────────────────────────────────────

const CYCLE_MS = 30 * 24 * 3600e3;
export const MIGRATION_KEY = "manguito_creditos_v1";
const r2 = (x: number) => Math.round(x * 100) / 100;

/** US$ por cada S/ del mejor paquete de créditos (los paquetes del panel, o los de fábrica). */
export function bestCreditRate(): number {
  let packs: { priceSoles: number; usd: number }[] = [{ priceSoles: 10, usd: 10 }, { priceSoles: 20, usd: 20 }, { priceSoles: 50, usd: 50 }, { priceSoles: 100, usd: 100 }, { priceSoles: 200, usd: 200 }];
  try {
    const raw = getAdminSetting("ai_credit_packs");
    if (raw) {
      const parsed = (JSON.parse(raw) as { priceSoles: number; usd: number }[]).filter(p => p && p.priceSoles > 0 && p.usd > 0);
      if (parsed.length) packs = parsed;
    }
  } catch { /* se usan los de fábrica */ }
  return Math.max(...packs.map(p => p.usd / p.priceSoles));
}

export type Conversion = { customerId: number; credits: number; isKey: boolean };

/** Créditos que le tocan a una cartera con plan vigente (sin tocar nada). */
export function creditsForPlan(customerId: number, now = Date.now()): number {
  const w = wallet(customerId);
  if (!(w.planEnd > now)) return 0;
  const remaining = w.planEnd - now;
  const cycleStart = w.planStart + Math.floor((now - w.planStart) / CYCLE_MS) * CYCLE_MS;
  const cycleEnd = Math.min(cycleStart + CYCLE_MS, w.planEnd);
  const thisCycle = Math.max(0, w.planUsd - planSpentSince(customerId, cycleStart));
  const laterCycles = Math.max(0, Math.round((w.planEnd - cycleEnd) / CYCLE_MS));
  const unspent = thisCycle + laterCycles * w.planUsd;                          // B
  const paid = lastPlanPaidSoles(customerId);
  const bySoles = paid > 0 ? paid * (remaining / CYCLE_MS) * bestCreditRate() : 0; // A
  return r2(Math.max(unspent, bySoles));
}

/** Pasa a créditos el plan vigente de UNA cartera (cliente o key) y avisa.
 *  null si no tenía plan vigente o ya estaba convertido. Nunca lanza. */
export function convertWalletPlan(customerId: number): Conversion | null {
  try {
    const now = Date.now();
    const w = wallet(customerId);
    if (!(w.planEnd > now)) return null;
    const credits = creditsForPlan(customerId, now);
    const done = convertPlanWallet(customerId, credits, w.planStart);
    if (!done) return null;
    const isKey = customerId < 0;
    if (isKey) setKeyMode(-customerId, "credits");
    notify(customerId, credits);
    return { customerId, credits, isKey };
  } catch (err: any) {
    console.error("⚠️ Manguito Pro: no se pudo pasar un plan a créditos:", err?.message);
    return null;
  }
}

function notify(customerId: number, credits: number): void {
  try {
    const amount = `US$ ${credits.toFixed(2)}`;
    if (customerId > 0) {
      const c = findCustomerById(customerId);
      if (!c?.phone) return;
      createCustomerNotification(c.phone, "manguito", "MANGUITO PRO", "",
        `🥭 Tu plan mensual de Manguito Pro pasó a créditos: te dimos ${amount} en créditos. No vencen y ya no tienen límites por horas ni por semana. Entra a Manguito Pro y sigue conversando.`);
    } else {
      const k = getKey(-customerId);
      if (!k) return;
      createWholesalerNotification(k.wholesalerId, "support_update", "MANGUITO PRO", "",
        `🥭 La key «${k.label || "Key #" + k.id}» de Manguito Pro pasó de plan mensual a créditos: tiene ${amount} más de saldo, sin vencimiento ni límites por horas. Cuando se acabe, la recargas con créditos.`);
    }
  } catch (err: any) { console.error("⚠️ aviso de plan a créditos:", err?.message); }
}

/** Migración única al arrancar: todos los planes mensuales vigentes → créditos.
 *  La marca queda en admin_settings solo si no falló ninguno (si falla uno,
 *  se reintenta en el próximo arranque; los ya convertidos no se repiten). */
export function runMonthlyToCreditsMigration(): void {
  try {
    if (getAdminSetting(MIGRATION_KEY)) return;
    let customers = 0, keys = 0, failed = 0, total = 0;
    for (const id of activePlanWallets()) {
      const r = convertWalletPlan(id);
      if (r) { if (r.isKey) keys++; else customers++; total += r.credits; }
      else if (wallet(id).planEnd > Date.now()) failed++;
    }
    // Las keys que quedaron en «mensual» (vencidas) ahora son de créditos.
    db.prepare(`UPDATE ai_keys SET mode = 'credits' WHERE mode <> 'credits'`).run();
    if (failed === 0) {
      setAdminSetting(MIGRATION_KEY, JSON.stringify({ at: new Date().toISOString(), customers, keys, totalUsd: r2(total) }));
    }
    console.log(`🥭 Manguito Pro: planes mensuales → créditos: ${customers} cliente(s), ${keys} key(s), US$ ${r2(total).toFixed(2)} en total${failed ? `; ${failed} sin convertir (se reintenta)` : ""}`);
  } catch (err: any) {
    console.error("⚠️ Migración de planes mensuales a créditos falló:", err?.message);
  }
}
