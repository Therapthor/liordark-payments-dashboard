import { db } from "../db/db";
import { limaToday } from "../db/brain-platforms";
import { getCatalogProductByPlatform, setCatalogProductActive } from "../db/catalog.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { planFor, wholesalePlansFor } from "./plans.service";
import { findWholesalerById } from "../db/wholesaler.repository";
import { applyWholesalerCreditChange } from "../db/wholesaler-credit.repository";
import { createWholesalerNotification } from "../db/wholesaler-notifications.repository";
import { normalizePeruPhone, isInternalPhone } from "../utils/phone.util";
import { findCustomerByPhone, findCustomerByEmail, findCustomerById } from "../db/customer.repository";
import { maskEmail } from "./email.service";
import { wallet } from "../db/manguito.repository";
import {
  availableCredit, addCreditMovement, creditBalance, insertProrrateo, getProrrateo, last9, type Prorrateo,
  getProrrateoBatch, saveProrrateoBatch,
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
  wholesalerId: number | null; wholesalerName: string; clientPhone: string;
};

export function previewProrrateo(profileId: number): ProrrateoPreview {
  const r = loadProfile(profileId);
  if (!r || !r.phone) throw new Error("Ese perfil no tiene cliente.");
  const ws = r.wholesaler_id != null ? findWholesalerById(r.wholesaler_id) : null;
  if (r.wholesaler_id != null && !ws) throw new Error("No se encontró al mayorista de este perfil.");
  const left = r.expires ? Math.max(0, daysBetween(limaToday(), r.expires)) : 0;

  let price = 0, period = 30;
  const plan = r.plan_months && r.plan_months > 1 ? planFor(r.platform, r.plan_months) : null;
  const catalog = getCatalogProductByPlatform(r.platform);
  if (ws) {
    // Mayorista: lo que pagó (precio mayorista del plan o del catálogo); si no hay, el de catálogo.
    const wprice = parseFloat(String(catalog?.wholesalePrice ?? "0")) || 0;
    const wplan = plan ? (wholesalePlansFor(r.platform, catalog?.wholesalePrice) ?? []).find(p => p.months === plan.months) : null;
    if (wplan) { price = wplan.wholesalePrice; period = 30 * wplan.months; }
    else { price = wprice || parseFloat(catalog?.price ?? "0") || 0; period = 30; }
  } else if (plan) { price = plan.price; period = 30 * plan.months; }
  else {
    price = parseFloat(catalog?.price ?? "0") || 0;
    period = 30;
  }
  const suggested = Math.max(0, floorTenth(Math.round((price / period) * left * 100) / 100));
  const clientPhone = normalizePeruPhone(r.phone);
  const phone = ws ? normalizePeruPhone(ws.phone) : clientPhone;
  return {
    profileId: r.id, platform: r.platform, accountEmail: r.email, profileName: r.profile_name, expiresAt: r.expires,
    daysLeft: left, priceBase: price, periodDays: period, suggested, phone,
    currentBalance: ws ? ws.balanceCents / 100 : creditBalance(phone),
    wholesalerId: ws ? ws.id : null, wholesalerName: ws ? (ws.displayName || "Mayorista") : "", clientPhone,
  };
}

const money = (n: number) => n.toFixed(2);
const days = (n: number) => `${n} día${n === 1 ? "" : "s"}`;

const ofClient = (suffix: string) => (suffix ? ` de tu cliente …${suffix}` : "");

export function waMessage(p: Pick<Prorrateo, "platform" | "accountEmail" | "daysLeft" | "amount"> & { wholesalerId?: number | null; clientSuffix?: string }): string {
  const name = getCatalogProductByPlatform(p.platform)?.title || p.platform;
  if (p.platform === MANGUITO_LABEL) {
    return `Hola 👋, te escribimos de Liordark. Terminamos tu plan de Manguito Pro y te hicimos un reembolso proporcional a lo que no usaste: S/ ${money(p.amount)}. ` +
      `Ese monto queda como saldo a tu favor y se descuenta automáticamente en tu próxima compra en liordark.com. ¡Gracias! 🥭`;
  }
  if (p.wholesalerId != null) {
    return `Hola 👋, te escribimos de Liordark. Tuvimos un problema con la cuenta de ${name} (${p.accountEmail})${ofClient(p.clientSuffix ?? "")} y por el momento no tenemos reposición. ` +
      `Te hicimos un reembolso proporcional a los ${days(p.daysLeft)} no usados: S/ ${money(p.amount)}, que ya está sumado a tu saldo del panel mayorista para tus próximas compras. ¡Gracias por tu paciencia! 🥭`;
  }
  return `Hola 👋, te escribimos de Liordark. Tuvimos un problema con tu cuenta de ${name} (${p.accountEmail}) y por el momento no tenemos reposición. ` +
    `Por eso te hicimos un reembolso proporcional a los ${days(p.daysLeft)} que no usaste: S/ ${money(p.amount)}. ` +
    `Ese monto queda como saldo a tu favor y se descuenta automáticamente en tu próxima compra en liordark.com. ¡Gracias por tu paciencia! 🥭`;
}

export function waUrlFor(p: Pick<Prorrateo, "phone" | "platform" | "accountEmail" | "daysLeft" | "amount"> & { wholesalerId?: number | null; clientSuffix?: string }): string {
  if (isInternalPhone(p.phone)) return ""; // cliente solo-correo: nunca WhatsApp (se avisa por campanita)
  return `https://api.whatsapp.com/send?phone=${normalizePeruPhone(p.phone)}&text=${encodeURIComponent(waMessage(p))}`;
}

/** Saldo actual de a quién se le dio el prorrateo (mayorista o cliente de la tienda). */
export function balanceOf(p: Pick<Prorrateo, "phone" | "wholesalerId">): number {
  if (p.wholesalerId != null) return (findWholesalerById(p.wholesalerId)?.balanceCents ?? 0) / 100;
  return creditBalance(p.phone);
}

/** Baja de un perfil + abono de saldo + aviso. Debe correr dentro de una transacción. */
function prorrateoCore(profileId: number, amount: number, reason: string, batchId: string | null): number {
  const pv = previewProrrateo(profileId); // valida cliente (tienda o mayorista)
  const prof = loadProfile(profileId)!;
  // Libera el perfil igual que cuando un cliente se va (brain.service › freeExpired).
  db.prepare(`
    UPDATE access_profiles
    SET client_phone = '', order_ref = '', renewal_status = '', wholesaler_id = NULL, expires_override = NULL,
        plan_months = NULL, moved_at = NULL, reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
        expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
        pin_reset_pending = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(0, profileId); // dic-2026: sin tarea «¿Cambiar PIN?»

  const id = insertProrrateo({
    phone: pv.phone, platform: pv.platform, accountEmail: pv.accountEmail, profileName: pv.profileName,
    expiresAt: pv.expiresAt, daysLeft: pv.daysLeft, priceBase: pv.priceBase, periodDays: pv.periodDays, amount, reason,
    wholesalerId: pv.wholesalerId, clientSuffix: pv.wholesalerId != null ? pv.clientPhone.slice(-3) : "", batchId,
  });
  const name = getCatalogProductByPlatform(pv.platform)?.title || pv.platform;
  if (pv.wholesalerId != null) {
    if (amount > 0) {
      const r = applyWholesalerCreditChange(pv.wholesalerId, Math.round(amount * 100), "prorrateo", `Prorrateo #${id}`, "system");
      if (!r.ok) throw new Error(r.error);
    }
    createWholesalerNotification(pv.wholesalerId, "support_update", pv.platform, pv.accountEmail,
      `Tuvimos un problema con la cuenta de ${name} (${pv.accountEmail})${ofClient(pv.clientPhone.slice(-3))} y por ahora no hay reposición. Te sumamos S/ ${money(amount)} a tu saldo por los ${days(pv.daysLeft)} no usados.`);
    return id;
  }
  if (amount > 0) addCreditMovement(pv.phone, amount, "prorrateo", { prorrateoId: id, note: `${pv.platform} · ${days(pv.daysLeft)}` });
  createCustomerNotification(pv.phone, "support_update", pv.platform, pv.accountEmail,
    `Tuvimos un problema con tu cuenta de ${name} y por ahora no tenemos reposición. Te dimos S/ ${money(amount)} de saldo por los ${days(pv.daysLeft)} que no usaste: se descuenta solo en tu próxima compra en liordark.com.`);
  return id;
}

export function applyProrrateo(profileId: number, opts: { amount: number; reason?: string }): { prorrateo: Prorrateo; waUrl: string; balance: number } {
  const amount = Math.round(Number(opts.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0 || amount > 1000) throw new Error("Monto inválido.");
  const reason = (opts.reason ?? "").trim().slice(0, 300) || DEFAULT_REASON;
  const id = db.transaction(() => prorrateoCore(profileId, amount, reason, null))();
  const prorrateo = getProrrateo(id)!;
  return { prorrateo, waUrl: waUrlFor(prorrateo), balance: balanceOf(prorrateo) };
}

// ── Prorrateo masivo por plataforma ──
export type PlatformRow = ProrrateoPreview & { tail: string; internal: boolean; channel: "campanita" | "whatsapp" | "mayorista" };
const PLATFORM_SQL = `
  FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
  WHERE p.client_phone != '' AND UPPER(TRIM(a.platform)) = UPPER(TRIM(?))`;

/** Plataformas con clientes activos (tienda y mayoristas). */
export function listPlatforms(): { platform: string; title: string; clients: number; active: boolean }[] {
  const rows = db.prepare(`
    SELECT MIN(a.platform) AS platform, COUNT(*) AS n
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.client_phone != '' GROUP BY UPPER(TRIM(a.platform)) ORDER BY MIN(a.platform)
  `).all() as { platform: string; n: number }[];
  return rows.map(r => {
    const c = getCatalogProductByPlatform(r.platform);
    return { platform: r.platform, title: c?.title || r.platform, clients: r.n, active: c ? !!c.active : true };
  });
}

export function previewPlatform(platform: string): { platform: string; title: string; saleActive: boolean; rows: PlatformRow[]; total: number } {
  const ids = db.prepare(`SELECT p.id ${PLATFORM_SQL} ORDER BY COALESCE(p.expires_override, a.expires_at), p.id`).all(platform) as { id: number }[];
  const rows: PlatformRow[] = [];
  for (const i of ids) {
    let pv: ProrrateoPreview;
    try { pv = previewProrrateo(i.id); } catch { continue; }
    const internal = isInternalPhone(pv.clientPhone);
    rows.push({ ...pv, tail: pv.clientPhone.slice(-3), internal, channel: pv.wholesalerId != null ? "mayorista" : internal ? "campanita" : "whatsapp" });
  }
  const c = getCatalogProductByPlatform(platform);
  return {
    platform: rows[0]?.platform ?? platform, title: c?.title || platform, saleActive: c ? !!c.active : true,
    rows: rows.map(r => ({ ...r, phone: "", clientPhone: "", accountEmail: r.accountEmail })),
    total: r2(rows.reduce((a, r) => a + r.suggested, 0)),
  };
}

export type PlatformResult = { batchId: string; platform: string; count: number; total: number; paused: boolean; repeated: boolean };

/** Da de baja a los perfiles elegidos de una plataforma y abona a cada cliente su reembolso proporcional.
 *  Una sola transacción; el `batchId` hace la operación idempotente (repetirla no duplica nada). */
export function applyPlatformProrrateo(opts: { platform: string; profileIds: number[]; batchId: string; pause: boolean; confirm: string }): PlatformResult {
  const platform = String(opts.platform ?? "").trim();
  const batchId = String(opts.batchId ?? "");
  if (!platform) throw new Error("Falta la plataforma.");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(batchId)) throw new Error("Operación inválida (recarga la lista).");
  const title = getCatalogProductByPlatform(platform)?.title || platform;
  const norm = (x: string) => x.trim().toUpperCase();
  if (![platform, title].some(n => norm(n) === norm(String(opts.confirm ?? "")))) throw new Error("Escribe el nombre de la plataforma para confirmar.");
  const ids = [...new Set((opts.profileIds ?? []).map(Number).filter(n => Number.isInteger(n) && n > 0))];

  const run = db.transaction((): PlatformResult => {
    const prev = getProrrateoBatch(batchId);
    if (prev) return { ...(JSON.parse(prev.result) as PlatformResult), repeated: true };
    let count = 0, total = 0;
    for (const id of ids) {
      const prof = loadProfile(id);
      if (!prof || !prof.phone || norm(prof.platform) !== norm(platform)) continue; // ya dado de baja u otra plataforma
      const pv = previewProrrateo(id);
      const amount = pv.suggested;
      if (amount > 1000) throw new Error("Monto inválido en un perfil; no se aplicó nada.");
      prorrateoCore(id, amount, `Plataforma retirada: ${title}`, batchId);
      count++; total = r2(total + amount);
    }
    const cat = getCatalogProductByPlatform(platform);
    let paused = false;
    if (opts.pause && cat) { setCatalogProductActive(cat.id, false); paused = true; }
    const result: PlatformResult = { batchId, platform, count, total, paused, repeated: false };
    saveProrrateoBatch(batchId, platform, result);
    return result;
  });
  return run();
}

// ── Manguito Pro ──
export const MANGUITO_LABEL = "Manguito Pro";
const r2 = (x: number) => Math.round(x * 100) / 100;
const DAY_MS = 86400e3;

export type ManguitoPlan = {
  customerId: number; credits: number; planActive: boolean; paidSoles: number; boughtUsd: number;
  startedAt: string | null; endsAt: string | null; daysLeft: number | null; periodDays: number; suggested: number;
};

/** Plan/créditos de Manguito Pro de un cliente y su reembolso proporcional (null si no tiene nada vigente). */
export function manguitoPlanFor(customerId: number, now = Date.now()): ManguitoPlan | null {
  const w = wallet(customerId);
  const planActive = w.planEnd > now;
  if (!(w.credits > 0.0001) && !planActive) return null;
  const rows = db.prepare(`SELECT kind, usd, amount_soles AS soles, created_at AS at FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND kind != 'images' ORDER BY id`).all(customerId) as { kind: string; usd: number; soles: string; at: string }[];
  const paid = rows.filter(r => r.kind !== "gift").map(r => ({ ...r, s: parseFloat(String(r.soles ?? "").replace(/[^\d.]/g, "")) || 0 }));
  const paidSoles = r2(paid.reduce((a, r) => a + r.s, 0));
  const boughtUsd = paid.reduce((a, r) => a + (r.s > 0 ? r.usd : 0), 0);
  let amount = 0, daysLeft: number | null = null;
  if (w.credits > 0 && boughtUsd > 0) amount += Math.min(w.credits, boughtUsd) * (paidSoles / boughtUsd);
  if (planActive) {
    daysLeft = Math.max(0, Math.ceil((w.planEnd - now) / DAY_MS));
    const lastPlan = [...paid].reverse().find(r => r.kind === "plan");
    if (lastPlan) amount += lastPlan.s * Math.min(1, daysLeft / 30);
  }
  return {
    customerId, credits: r2(w.credits), planActive, paidSoles, boughtUsd: r2(boughtUsd),
    startedAt: rows.length ? String(rows[0]!.at).slice(0, 10) : null,
    endsAt: planActive ? new Date(w.planEnd).toISOString().slice(0, 10) : null,
    daysLeft, periodDays: 30, suggested: r2(amount),
  };
}

/** Termina el plan de Manguito Pro de un cliente y le abona el reembolso como SALDO (nunca dinero). */
export function applyManguitoProrrateo(customerId: number): { prorrateo: Prorrateo; waUrl: string; balance: number } {
  const run = db.transaction(() => {
    const c = findCustomerById(customerId);
    if (!c) throw new Error("No se encontró al cliente.");
    const pv = manguitoPlanFor(customerId);
    if (!pv) throw new Error("Este cliente no tiene Manguito Pro vigente.");
    const phone = normalizePeruPhone(c.phone);
    const amount = pv.suggested;
    if (amount > 1000) throw new Error("Monto inválido.");
    db.prepare(`UPDATE ai_wallets SET credits_usd = 0, plan_end = 0, window_start = 0, notice_low = 0, notice_out = 0 WHERE customer_id = ?`).run(customerId);
    const id = insertProrrateo({
      phone, platform: MANGUITO_LABEL, accountEmail: c.email ? maskEmail(c.email) : "", profileName: "",
      expiresAt: pv.endsAt, daysLeft: pv.daysLeft ?? 0, priceBase: pv.paidSoles, periodDays: pv.periodDays, amount,
      reason: "Plan de Manguito Pro terminado: reembolso proporcional como saldo", wholesalerId: null, clientSuffix: "",
    });
    if (amount > 0) addCreditMovement(phone, amount, "prorrateo", { prorrateoId: id, note: `Manguito Pro · US$ ${pv.credits.toFixed(2)} sin usar` });
    createCustomerNotification(phone, "support_update", "MANGUITO PRO", "",
      `Terminamos tu plan de Manguito Pro y te dimos S/ ${money(amount)} de saldo por lo que no usaste: se descuenta solo en tu próxima compra en liordark.com.`);
    return id;
  });
  const id = run();
  const prorrateo = getProrrateo(id)!;
  return { prorrateo, waUrl: waUrlFor(prorrateo), balance: balanceOf(prorrateo) };
}

export type ClientSearch = {
  phone: string; label: string; internal: boolean; balance: number; accounts: ProrrateoPreview[];
  wholesaler: { id: number; name: string; balance: number } | null;
  manguito: ManguitoPlan | null;
};

/** Qué cliente es: celular de 9 dígitos, celular interno 000… (solo-correo) o correo exacto de un cliente web. */
export function resolveClientKey(raw: string): { key: string; nine: string; internal: boolean; customerId: number | null; label: string } | null {
  const q = String(raw ?? "").trim();
  if (q.includes("@")) {
    const c = findCustomerByEmail(q);
    if (!c) return null;
    const internal = isInternalPhone(c.phone);
    const d = c.phone.replace(/\D/g, "");
    return { key: d, nine: d.slice(-9), internal, customerId: c.id, label: internal ? `Cliente solo-correo ${maskEmail(c.email)}` : `Cliente ${normalizePeruPhone(d)} (${maskEmail(c.email)})` };
  }
  const d = q.replace(/\D/g, "");
  let key: string;
  if (isInternalPhone(d)) key = d;
  else {
    const nine = d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
    if (nine.length !== 9) return null;
    key = nine;
  }
  const internal = isInternalPhone(key);
  const c = findCustomerByPhone(key);
  return {
    key, nine: key.slice(-9), internal, customerId: c?.id ?? null,
    label: internal ? `Cliente solo-correo${c?.email ? " " + maskEmail(c.email) : ""}` : `Cliente ${normalizePeruPhone(key)}`,
  };
}

/** Busca por celular (9 dígitos o interno 000…) o correo exacto: cliente de tienda, cliente final de un mayorista o el mayorista mismo. */
export function searchClient(rawPhone: string): ClientSearch | null {
  const k = resolveClientKey(rawPhone);
  if (!k) return null;
  const nine = k.nine;
  const ws = k.internal ? undefined : db.prepare(`SELECT id FROM wholesalers WHERE substr(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '+', ''), '-', ''), -9) = ?`).get(nine) as { id: number } | undefined;
  const ids = db.prepare(`
    SELECT id FROM access_profiles
    WHERE client_phone != '' AND (
      substr(REPLACE(REPLACE(REPLACE(client_phone, ' ', ''), '+', ''), '-', ''), -9) = ?
      ${ws ? "OR wholesaler_id = ?" : ""}
    )
    ORDER BY id
  `).all(...(ws ? [nine, ws.id] : [nine])) as { id: number }[];
  const w = ws ? findWholesalerById(ws.id) : null;
  return {
    phone: k.internal ? "" : "51" + nine, label: k.label, internal: k.internal, balance: creditBalance(nine),
    wholesaler: w ? { id: w.id, name: w.displayName || "Mayorista", balance: w.balanceCents / 100 } : null,
    accounts: ids.map(i => previewProrrateo(i.id)),
    manguito: k.customerId != null ? manguitoPlanFor(k.customerId) : null,
  };
}

export { availableCredit, last9 };
