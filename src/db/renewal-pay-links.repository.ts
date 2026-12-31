import crypto from "crypto";
import { db } from "./db";
import { getProfileById, sellProfile, setProfileRenewal, markProviderRenewalPending, limaTodayISOLocal, addDaysISOLocal } from "./access.repository";
import { isBrainPlatform, extendClientDate } from "./brain-platforms";
import { createCustomerNotification } from "./customer-notifications.repository";
import { createWholesalerNotification } from "./wholesaler-notifications.repository";
import { listComboMembersByPhone } from "./access-history.repository";
import { isPlanCombo } from "./combo-plans.repository";
import { createPendingAssignment } from "./pending-assignments.repository";
import { createSupportTicket, createSystemIncident } from "./support-tickets.repository";

// Plataformas que el dueño renueva a mano con su proveedor (dic-2026): el pago
// del cliente NO suma los días solo; queda un pendiente en Soportes con
// «✅ Ya la renové», y recién ahí se le suman los días y se le avisa.
const PROVIDER_RENEW_RE = /spotify|canva|gemini/i;
export function renewsWithProvider(platform: string | null | undefined): boolean {
  return PROVIDER_RENEW_RE.test(String(platform ?? ""));
}

/** ¿Ya pagó su renovación y solo falta que el dueño la renueve con el proveedor? */
export function providerRenewalQueued(profileId: number): boolean {
  return !!db.prepare(`
    SELECT 1 FROM access_accounts WHERE activation_pending = 1 AND renewal_profile_id = @id
    UNION ALL
    SELECT 1 FROM support_tickets WHERE kind = 'renewal' AND profile_id = @id AND status IN ('pending', 'seen')
    LIMIT 1
  `).get({ id: profileId });
}

/** Cuenta entera de un solo cliente (sin perfiles): suma 30 días a la cuenta
 *  (y a la fecha propia del cliente si la tiene), desde hoy si ya venció. */
function extendWholeAccount(profileId: number): boolean {
  const r = db.prepare(`
    SELECT a.id AS accountId, a.has_profiles AS hp, a.expires_at AS acc, p.expires_override AS ov,
           (SELECT COUNT(*) FROM access_profiles q WHERE q.account_id = a.id AND q.client_phone != '') AS owners
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(profileId) as { accountId: number; hp: number; acc: string | null; ov: string | null; owners: number } | undefined;
  if (!r || r.hp === 1 || r.owners > 1) return false;
  const today = limaTodayISOLocal();
  const plus30 = (d: string | null) => addDaysISOLocal(d && d >= today ? d : today, 30);
  db.transaction(() => {
    db.prepare(`UPDATE access_accounts SET expires_at = ?, updated_at = datetime('now') WHERE id = ?`).run(plus30(r.acc), r.accountId);
    db.prepare(`
      UPDATE access_profiles SET expires_override = ?, renewal_status = '', reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
        expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(r.ov ? plus30(r.ov) : null, profileId);
  })();
  return true;
}

/** Deja el pendiente «Renovar con el proveedor» (Soportes) y avisa al cliente que se está activando. */
function queueProviderRenewal(profileId: number, orderName?: string): boolean {
  const row = db.prepare(`
    SELECT p.client_phone AS phone, p.wholesaler_id AS wid, COALESCE(p.profile_name, '') AS profileName,
           a.platform AS platform, a.email AS email, a.password AS password, COALESCE(a.provider, '') AS provider
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(profileId) as { phone: string; wid: number | null; profileName: string; platform: string; email: string; password: string; provider: string } | undefined;
  if (!row) return false;
  const msg = `🔄 Recibimos el pago de tu renovación de ${row.platform}. La estamos activando con el proveedor y te avisamos apenas esté lista.`;
  // Spotify: queda en «Pedidos pendientes» (🔁 Renovar Spotify), no en Soportes.
  if (/spotify/i.test(row.platform)) {
    const acc = db.prepare(`SELECT account_id AS id FROM access_profiles WHERE id = ?`).get(profileId) as { id: number } | undefined;
    if (!acc) return false;
    const already = db.prepare(`SELECT 1 FROM access_accounts WHERE id = ? AND activation_pending = 1 AND renewal_profile_id = ?`).get(acc.id, profileId);
    if (already) return true;
    markProviderRenewalPending(acc.id, profileId);
    if (row.wid !== null) createWholesalerNotification(row.wid, "renewal_active", row.platform, row.email);
    else if (row.phone) createCustomerNotification(row.phone, "support_update", row.platform, row.email, msg);
    return true;
  }
  // Una orden ya en cola no se repite (el bot puede reintentar la confirmación).
  const dup = db.prepare(`SELECT 1 FROM support_tickets WHERE kind = 'renewal' AND profile_id = ? AND status IN ('pending', 'seen')`).get(profileId);
  if (dup) return true;
  createSupportTicket({
    clientPhone: row.phone || "", wholesalerId: row.wid, platform: row.platform, accountEmail: row.email,
    accountPassword: row.password, profileName: row.profileName, provider: row.provider, kind: "renewal", profileId,
    problem: "Renovación pagada" + (orderName ? " (" + orderName + ")" : "") + ": la estamos activando con el proveedor. Te avisamos apenas esté lista.",
  });
  if (row.wid !== null) createWholesalerNotification(row.wid, "renewal_active", row.platform, row.email);
  else if (row.phone) createCustomerNotification(row.phone, "support_update", row.platform, row.email, msg);
  return true;
}

/** Renovación pagada de un perfil: en el cerebro suma los 30 días al
 *  cliente al instante (y le avisa); si no, queda marcado «✅ Renueva» para
 *  que el admin lo confirme como siempre. Devuelve true si se aplicó. */
export function applyProfileRenewal(profileId: number, opts: { now?: boolean; orderName?: string } = {}): boolean {
  const row = db.prepare(`
    SELECT p.client_phone AS phone, p.wholesaler_id AS wid, a.platform AS platform, a.email AS email
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(profileId) as { phone: string; wid: number | null; platform: string; email: string } | undefined;
  if (!row) return false;
  // Spotify / Canva / Gemini: primero el dueño la renueva con su proveedor.
  if (!opts.now && renewsWithProvider(row.platform)) return queueProviderRenewal(profileId, opts.orderName);
  if (!isBrainPlatform(row.platform)) {
    // Ya renovada con el proveedor (Canva / Gemini, cuenta de un solo
    // cliente): los 30 días se suman al instante, no en el corte.
    if (opts.now && extendWholeAccount(profileId)) {
      if (row.wid !== null) createWholesalerNotification(row.wid, "renewal_active", row.platform, row.email);
      else if (row.phone) createCustomerNotification(row.phone, "renewed", row.platform, row.email);
      return true;
    }
    setProfileRenewal(profileId, "yes");
    if (opts.now) {
      if (row.wid !== null) createWholesalerNotification(row.wid, "renewal_active", row.platform, row.email);
      else if (row.phone) createCustomerNotification(row.phone, "renewed", row.platform, row.email);
    }
    return true;
  }
  const date = extendClientDate(profileId, 30);
  if (!date) return false;
  if (row.wid !== null) createWholesalerNotification(row.wid, "renewal_active", row.platform, row.email);
  else if (row.phone) createCustomerNotification(row.phone, "renewed", row.platform, row.email);
  return true;
}

/** Ítems de este link ya pagados (en cualquiera de sus órdenes). */
function paidKeysOf(code: string): Set<string> {
  const rows = db.prepare(`SELECT keys_json FROM renewal_pay_link_orders WHERE code = ? AND paid_at IS NOT NULL`).all(code) as { keys_json: string | null }[];
  const out = new Set<string>();
  for (const r of rows) { try { for (const k of JSON.parse(r.keys_json || "[]")) out.add(String(k)); } catch { /* sin selección */ } }
  return out;
}

// ─────────────────────────────────────────────────────────────
// LINK DE PAGO DE RENOVACIÓN (botón 💬 Reno-manual del panel)
//
// El admin elige las cuentas por vencer de un cliente; se arma UN link
// (liordark.com/renovar.html?pack=CODE). El link vale hasta la medianoche
// (hora Lima) del día en que se creó. En la página el cliente marca qué
// renovar; cada selección reserva un monto Yape único en el bot (5 min,
// luego el bot lo borra y la página pide otro). Cuando el bot detecta el
// pago, confirmRenewalLog → applyPayLinkPayment marca "✅ Renueva" a los
// perfiles de lo que eligió en ESA orden.
//
// Ítems:
//   - "single": un perfil suelto, precio del catálogo.
//   - "combo":  todos los perfiles de un combo (order_ref "combo:<orden>"),
//               se renueva completo al precio que pagó la vez anterior.
// Descuento: 10% sobre las plataformas sueltas si elige 2 o más a la vez
// (los combos ya tienen su propio precio).
// ─────────────────────────────────────────────────────────────

export const RENEW_AHEAD_DAYS = 10; // se puede renovar desde 10 días antes de vencer
export const PAID_REASON = "Ya pagó su renovación";
export const RENEWING_REASON = "Una de sus cuentas ya se está renovando";
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH   = 8;
export const MULTI_DISCOUNT_MIN = 2;
export const MULTI_DISCOUNT_PCT = 10;

export type PayLinkItem = {
  key:         string;           // "p<profileId>" o "c:<orderName del combo>"
  kind:        "single" | "combo";
  label:       string;           // "Netflix" o "Combo Netflix + Disney+"
  platforms:   string[];
  profileIds:  number[];
  profileName: string;
  email:       string;
  expiresAt:   string | null;    // la fecha más próxima (en combos, la del ítem que vence antes)
  price:       string;           // "10.00"
  priceSource?: "catalog" | "paid" | "catalog_sum";
  until?: string[]; // fecha de cada perfil al crear el link (para no cobrar algo ya renovado)
  // El cliente cambió su combo al renovar (perfiles que quita y productos nuevos).
  change?: { remove: number[]; add: { platform: string; label: string }[] };
};

export type PayLink = {
  code:           string;
  clientPhone:    string;
  items:          PayLinkItem[];
  expiresAt:      string;
  currentOrder:   string | null;
  currentAmount:  string | null;
  currentOrderAt: string | null;
  currentKeys:    string[];
  origin:         "admin" | "self"; // self = lo abrió el cliente desde liordark.com/renovar
};

function last9(phone: string): string {
  return String(phone).replace(/\D/g, "").slice(-9);
}

function money(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** Fin del día de hoy en Lima (UTC-5 fijo, Perú no usa horario de verano). */
export function endOfTodayLimaISO(): string {
  const tomorrow = addDaysISOLocal(limaTodayISOLocal(), 1);
  return new Date(tomorrow + "T00:00:00-05:00").toISOString();
}

/** Subtotal, descuento (10% a las sueltas si son 3+) y total de una selección. */
export function priceSelection(items: PayLinkItem[]): { subtotal: string; discount: string; total: string; singles: number } {
  const singles = items.filter(i => i.kind === "single");
  const singlesSum = singles.reduce((s, i) => s + parseFloat(i.price), 0);
  const combosSum  = items.filter(i => i.kind === "combo").reduce((s, i) => s + parseFloat(i.price), 0);
  const discount = singles.length >= MULTI_DISCOUNT_MIN ? singlesSum * MULTI_DISCOUNT_PCT / 100 : 0;
  const subtotal = singlesSum + combosSum;
  return { subtotal: money(subtotal), discount: money(discount), total: money(subtotal - discount), singles: singles.length };
}

export type PayLinkCandidate = PayLinkItem & {
  renewalStatus: string;   // "yes" si ya está todo pagado
  eligible:      boolean;
  reason:        string;
  parts?:        ComboPart[]; // combos: cada producto con su precio suelto
};
export type ComboPart = { profileId: number; platform: string; label: string; price: number };

type ProfileRow = {
  profileId: number; profileName: string; renewalStatus: string; orderRef: string;
  platform: string; email: string; expiresAt: string | null; platformTag: string; price: string;
};

function platformBlockReason(platform: string): string {
  if (/youtube/i.test(platform))       return "No es renovable (se compra de nuevo)";
  if (/canva|gemini/i.test(platform))  return "Se activa a mano";
  return "";
}

/** Monto que pagó el cliente por un pedido (pago Yape emparejado), o null. */
function paidAmountForOrder(orderName: string): number | null {
  const row = db.prepare(`
    SELECT amount FROM payments WHERE order_name = ? ORDER BY id DESC LIMIT 1
  `).get(orderName) as { amount: string } | undefined;
  const n = row ? parseFloat(String(row.amount).replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Mismo descuento que «Arma tu combo» (store.routes.ts), para combos sin pago registrado.
const comboRate = (n: number): number => (n >= 5 ? 0.2 : n >= 3 ? 0.15 : n === 2 ? 0.05 : 0);

/**
 * El cliente cambia su combo al renovar: quita productos y/o pone otros.
 * Lo que deja conserva su cuenta; lo nuevo se entrega al pagar. Precio: los
 * productos sueltos con el descuento por cantidad («Arma tu combo»); si solo
 * quitó, nunca más de lo que pagaba por el combo entero.
 */
export function changeCombo(c: PayLinkCandidate, remove: string[], add: { platform: string; label: string; price: number }[]):
  { ok: true; combo: PayLinkCandidate; sum: number; rate: number } | { ok: false; message: string } {
  const up = (s: string) => s.trim().toUpperCase();
  const parts = c.parts ?? [];
  const gone = new Set(remove.map(up));
  const kept = parts.filter(p => !gone.has(up(p.platform)));
  const dropped = parts.filter(p => gone.has(up(p.platform)));
  if (dropped.length !== gone.size) return { ok: false, message: "Ese producto ya no está en tu combo. Recarga la página." };
  if (kept.length === 0) return { ok: false, message: "Deja al menos un producto de tu combo. Si los cambias todos, arma un combo nuevo." };
  if (add.some(a => parts.some(p => up(p.platform) === up(a.platform)))) return { ok: false, message: "Ese producto ya es parte de tu combo." };
  const all = [...kept, ...add];
  if (all.some(p => !(p.price > 0))) return { ok: false, message: "Uno de los productos no tiene precio por ahora. Escríbenos por Soporte." };
  const sum = Math.round(all.reduce((s, p) => s + p.price, 0) * 100) / 100;
  const rate = comboRate(all.length);
  if (!dropped.length && !add.length) return { ok: true, combo: c, sum, rate };
  let price = Math.round(sum * (1 - rate) * 100) / 100;
  if (!add.length) price = Math.min(price, parseFloat(c.price));
  return { ok: true, sum, rate, combo: {
    ...c,
    key: c.key + "|" + all.map(p => up(p.platform)).sort().join(","),
    label: (all.length > 1 ? "Combo " : "") + all.map(p => p.label).join(" + "),
    platforms: all.map(p => p.platform), profileIds: kept.map(p => p.profileId), price: money(price), priceSource: "catalog_sum",
    change: { remove: dropped.map(p => p.profileId), add: add.map(a => ({ platform: up(a.platform), label: a.label })) },
  } };
}

/** Pagado: suelta lo que quitó (le dura hasta su fecha), entrega lo nuevo y deja el combo con su precio nuevo. */
function applyComboChange(it: PayLinkItem, phone: string): void {
  const change = it.change;
  if (!change) return;
  const orderName = it.key.slice(2).split("|")[0]!, ref = "combo:" + orderName;
  const loose = (id: number) => {
    const r = db.prepare(`SELECT UPPER(TRIM(a.platform)) AS platform FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ? AND p.order_ref = ?`).get(id, ref) as { platform: string } | undefined;
    if (!r) return;
    db.prepare(`UPDATE access_profiles SET order_ref = ? WHERE id = ?`).run(orderName, id);
    db.prepare(`DELETE FROM combo_members WHERE order_ref = ? AND platform = ?`).run(ref, r.platform);
  };
  for (const id of change.remove) loose(id);
  let added = 0;
  for (const a of change.add) {
    if (sellProfile(a.platform, phone, ref)) { added++; continue; }
    // Se acabó justo antes de pagar: queda en «Pendientes de cuenta nueva» y avisa.
    createPendingAssignment({ platform: a.platform, clientPhone: phone, wholesalerId: null, profileName: "", expiresAt: addDaysISOLocal(limaTodayISOLocal(), 30), fromEmail: "" });
    try {
      createSystemIncident("Combo renovado sin stock", `Un cliente (…${last9(phone).slice(-3)}) cambió un producto de su combo por ${a.label} y ya pagó, pero no hay cuenta libre. Queda en «Pendientes de cuenta nueva»: se le entrega sola apenas subas una.`, "RENOVACIONES");
    } catch { /* el aviso no debe romper la entrega */ }
  }
  // Quedó un solo producto: ya no es combo, se renueva como cualquier cuenta.
  if (it.profileIds.length + added < 2) for (const id of it.profileIds) loose(id);
  else db.prepare(`INSERT INTO combo_prices (order_ref, price) VALUES (?, ?) ON CONFLICT(order_ref) DO UPDATE SET price = excluded.price, updated_at = datetime('now')`).run(ref, it.price);
}

/** Cuentas (perfiles sueltos y combos) del cliente que podrían ir en el link. */
export function listPayLinkCandidates(
  clientPhone: string,
  daysLeftOf: (expiresAt: string | null) => number | null
): PayLinkCandidate[] {
  const digits = last9(clientPhone);
  if (digits.length < 9) return [];

  const rows = db.prepare(`
    SELECT p.id AS profileId, p.profile_name AS profileName, p.renewal_status AS renewalStatus,
           p.order_ref AS orderRef, a.platform AS platform, a.email AS email,
           COALESCE(p.expires_override, a.expires_at) AS expiresAt,
           COALESCE(c.title, '') AS platformTag, COALESCE(c.price, '') AS price
    FROM access_profiles p
    JOIN access_accounts a ON a.id = p.account_id
    LEFT JOIN catalog_products c ON UPPER(TRIM(c.platform)) = a.platform
    WHERE substr(p.client_phone, -9) = ?
    ORDER BY expiresAt ASC
  `).all(digits) as ProfileRow[];

  // Ya pagado (marcado «Renueva» o esperando al proveedor): no se cobra otra vez.
  const paidUp = (r: ProfileRow) => r.renewalStatus === "yes" || providerRenewalQueued(r.profileId);
  const members = listComboMembersByPhone(clientPhone);

  const out: PayLinkCandidate[] = [];
  const combos = new Map<string, ProfileRow[]>();

  for (const r of rows) {
    if (r.orderRef && r.orderRef.startsWith("combo:")) {
      const list = combos.get(r.orderRef) ?? [];
      list.push(r);
      combos.set(r.orderRef, list);
      continue;
    }
    const priceNum = parseFloat(String(r.price || "").replace(",", "."));
    const left = daysLeftOf(r.expiresAt);
    let reason = platformBlockReason(r.platform);
    if (!reason && (!Number.isFinite(priceNum) || priceNum <= 0)) reason = "Sin precio en el catálogo";
    if (!reason && (left === null || left <= 0))                 reason = "Vence hoy o ya venció";
    if (!reason && paidUp(r))                                     reason = "Ya pagó su renovación";
    out.push({
      key: "p" + r.profileId, kind: "single",
      label: r.platformTag || r.platform, platforms: [r.platform], profileIds: [r.profileId],
      profileName: r.profileName || "", email: r.email, expiresAt: r.expiresAt ?? null,
      price: Number.isFinite(priceNum) ? money(priceNum) : "0.00", priceSource: "catalog",
      renewalStatus: r.renewalStatus || "", eligible: reason === "", reason,
    });
  }

  for (const [orderRef, list] of combos) {
    const orderName = orderRef.slice("combo:".length);
    const earliest = list.map(r => r.expiresAt).filter((d): d is string => !!d).sort()[0] ?? null;
    const left = daysLeftOf(earliest);
    const tags = list.map(r => r.platformTag || r.platform);
    const own = (db.prepare(`SELECT price FROM combo_prices WHERE order_ref = ?`).get(orderRef) as { price: string } | undefined)?.price;
    // Combo de varios meses o con extras: lo que pagó no es el precio de 1 mes más.
    const paid = own ? parseFloat(own) : isPlanCombo(orderName) ? null : paidAmountForOrder(orderName);
    const catalogSum = list.reduce((s, r) => s + (parseFloat(String(r.price || "").replace(",", ".")) || 0), 0);
    const price = paid ?? Math.round(catalogSum * (1 - comboRate(list.length)) * 100) / 100;
    // Combo ya pagado: unas esperan al proveedor o al corte y a las demás ya se les sumaron los días.
    const waiting = list.filter(paidUp);
    const allYes = waiting.length > 0 && list.every(r => waiting.includes(r) || (daysLeftOf(r.expiresAt) ?? 0) > RENEW_AHEAD_DAYS);
    const has = new Set(list.map(r => r.platform.trim().toUpperCase()));
    const missing = (members.get(orderRef) ?? []).some(p => !has.has(p.trim().toUpperCase()));

    let reason = list.map(r => platformBlockReason(r.platform)).find(Boolean) ?? "";
    if (reason) reason = "Incluye una plataforma que no se renueva así";
    if (!reason && !(price > 0))                  reason = "Sin precio";
    if (!reason && allYes)                        reason = PAID_REASON;
    if (!reason && waiting.length)                reason = RENEWING_REASON;
    if (!reason && (left === null || left <= 0))  reason = "Vence hoy o ya venció";
    if (!reason && missing)                       reason = "Un producto del combo ya venció";

    out.push({
      key: "c:" + orderName, kind: "combo",
      label: "Combo " + tags.join(" + "), platforms: list.map(r => r.platform), profileIds: list.map(r => r.profileId),
      profileName: "", email: [...new Set(list.map(r => r.email))].join(", "), expiresAt: earliest,
      price: money(price), priceSource: paid !== null ? "paid" : "catalog_sum",
      renewalStatus: allYes ? "yes" : "", eligible: reason === "", reason,
      parts: list.map(r => ({ profileId: r.profileId, platform: r.platform, label: r.platformTag || r.platform, price: parseFloat(String(r.price || "").replace(",", ".")) || 0 })),
    });
  }

  return out.sort((a, b) => String(a.expiresAt ?? "9999").localeCompare(String(b.expiresAt ?? "9999")));
}

function toItem(c: PayLinkCandidate): PayLinkItem {
  const { renewalStatus, eligible, reason, parts, ...item } = c;
  return { ...item, until: item.profileIds.map(id => profileDate(id) ?? "") };
}

export function createPayLink(clientPhone: string, candidates: PayLinkCandidate[], origin: "admin" | "self" = "admin"): PayLink {
  const items = candidates.map(toItem);
  const total = priceSelection(items).total;
  const expiresAt = endOfTodayLimaISO();
  for (let attempt = 0; attempt < 5; attempt++) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    const exists = db.prepare(`SELECT 1 FROM renewal_pay_links WHERE code = ?`).get(code);
    if (exists) continue;
    db.prepare(`
      INSERT INTO renewal_pay_links (code, client_phone, items_json, total, expires_at, origin)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(code, clientPhone, JSON.stringify(items), total, expiresAt, origin);
    return findPayLink(code)!;
  }
  throw new Error("No se pudo generar un link único.");
}

/** Links creados con el formato anterior (un perfil por ítem, sin key). */
function normalizeItem(raw: any): PayLinkItem {
  if (raw && raw.key) return raw as PayLinkItem;
  return {
    key: "p" + raw.profileId, kind: "single", label: raw.platformTag || raw.platform,
    platforms: [raw.platform], profileIds: [raw.profileId], profileName: raw.profileName || "",
    email: raw.email || "", expiresAt: raw.expiresAt ?? null, price: raw.price, priceSource: "catalog",
  };
}

function toPayLink(row: any): PayLink {
  let items: PayLinkItem[] = [];
  try { items = (JSON.parse(row.items_json) as any[]).map(normalizeItem); } catch { /* fila corrupta → sin items */ }
  let currentKeys: string[] = [];
  try { currentKeys = JSON.parse(row.current_keys || "[]"); } catch { /* sin selección */ }
  return {
    code:           row.code,
    clientPhone:    row.client_phone,
    items,
    expiresAt:      row.expires_at,
    currentOrder:   row.current_order ?? null,
    currentAmount:  row.current_amount ?? null,
    currentOrderAt: row.current_order_at ?? null,
    currentKeys,
    origin:         row.origin === "self" ? "self" : "admin",
  };
}

/** liordark.com/renovar: si el cliente ya abrió hoy su link con las mismas
 *  cuentas, se reutiliza (no se crea uno nuevo cada vez que entra). */
export function findOrCreateSelfPayLink(clientPhone: string, candidates: PayLinkCandidate[]): PayLink {
  const same = (l: { key: string; price: string }[]) => l.map(i => i.key + "=" + i.price).sort().join("|");
  const keys = same(candidates);
  const rows = db.prepare(`
    SELECT * FROM renewal_pay_links
    WHERE origin = 'self' AND substr(client_phone, -9) = ? AND expires_at > ?
    ORDER BY created_at DESC LIMIT 5
  `).all(last9(clientPhone), new Date().toISOString()) as any[];
  for (const row of rows) {
    const link = toPayLink(row);
    if (same(link.items) === keys) return link;
  }
  return createPayLink(clientPhone, candidates, "self");
}

export function findPayLink(code: string): PayLink | null {
  const row = db.prepare(`SELECT * FROM renewal_pay_links WHERE code = ?`).get(String(code).toUpperCase());
  return row ? toPayLink(row) : null;
}

export function isPayLinkExpired(link: PayLink): boolean {
  return new Date(link.expiresAt).getTime() < Date.now();
}

export type PayLinkItemState = PayLinkItem & { paid: boolean; valid: boolean };

function profileDate(id: number): string | null {
  return (db.prepare(`SELECT COALESCE(p.expires_override, a.expires_at) AS d FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?`).get(id) as { d: string | null } | undefined)?.d ?? null;
}

/**
 * Estado actual de cada ítem: paid = todos sus perfiles ya están "✅
 * Renueva"; valid = sus perfiles siguen siendo de ese celular (si el admin
 * liberó alguno después de mandar el link, ya no se cobra por él).
 */
export function itemStates(link: PayLink): PayLinkItemState[] {
  // En el cerebro el perfil no queda marcado «Renueva» (se suma al instante):
  // lo pagado se reconoce por las órdenes pagadas de este mismo link.
  const paidKeys = paidKeysOf(link.code);
  return link.items.map(it => {
    const profiles = it.profileIds.map(id => getProfileById(id));
    const valid = profiles.every(p => !!p && last9(p.clientPhone) === last9(link.clientPhone));
    // También si ya se renovó por otro link (o lo renovó el dueño): su fecha
    // avanzó. En un combo basta una cuenta: nunca se cobra dos veces.
    const done = it.profileIds.map((id, i) => {
      if (providerRenewalQueued(id)) return true;
      const was = it.until?.[i], now = profileDate(id);
      return !!was && !!now && now >= addDaysISOLocal(was, 25);
    });
    const paid  = valid && (paidKeys.has(it.key) || (it.kind === "combo" && done.some(Boolean))
      || profiles.every((p, i) => p!.renewalStatus === "yes" || done[i]));
    return { ...it, paid, valid };
  });
}

export function setPayLinkOrder(code: string, orderName: string, amount: string, keys: string[]): void {
  db.prepare(`
    UPDATE renewal_pay_links SET current_order = ?, current_amount = ?, current_order_at = ?, current_keys = ? WHERE code = ?
  `).run(orderName, amount, new Date().toISOString(), JSON.stringify(keys), code);
  db.prepare(`
    INSERT OR IGNORE INTO renewal_pay_link_orders (order_name, code, amount, keys_json) VALUES (?, ?, ?, ?)
  `).run(orderName, code, amount, JSON.stringify(keys));
}

export function isPayLinkOrderPaid(code: string, orderName: string): boolean {
  const row = db.prepare(`SELECT paid_at FROM renewal_pay_link_orders WHERE order_name = ? AND code = ?`)
    .get(orderName, code) as { paid_at: string | null } | undefined;
  return !!row?.paid_at;
}

/**
 * Llamado al confirmarse el pago de una orden (confirmRenewalLog). Si la
 * orden es de un link de pago, marca "✅ Renueva" a cada perfil de lo que
 * el cliente eligió en esa orden. Idempotente.
 */
export function applyPayLinkPayment(orderName: string): { applied: boolean; profiles: number } {
  const ref = db.prepare(`SELECT code, keys_json, paid_at FROM renewal_pay_link_orders WHERE order_name = ?`)
    .get(orderName) as { code: string; keys_json: string | null; paid_at: string | null } | undefined;
  if (!ref) return { applied: false, profiles: 0 };
  if (ref.paid_at) return { applied: true, profiles: 0 };

  const link = findPayLink(ref.code);
  if (!link) return { applied: false, profiles: 0 };

  let keys: string[] = [];
  try { keys = JSON.parse(ref.keys_json || "[]"); } catch { /* sin selección guardada */ }
  // Órdenes del formato anterior (sin keys) pagaban el link completo.
  const chosen = keys.length ? link.items.filter(i => keys.includes(i.key)) : link.items;

  let count = 0;
  db.transaction(() => {
    for (const it of chosen) {
      for (const id of it.profileIds) {
        const profile = getProfileById(id);
        if (!profile || last9(profile.clientPhone) !== last9(link.clientPhone)) continue;
        if (applyProfileRenewal(id)) count++;
      }
      applyComboChange(it, link.clientPhone);
    }
    db.prepare(`UPDATE renewal_pay_link_orders SET paid_at = datetime('now') WHERE order_name = ?`).run(orderName);
  })();
  return { applied: true, profiles: count };
}

/** Borra links vencidos hace más de 7 días (se llama de paso al crear uno nuevo). */
export function cleanOldPayLinks(): void {
  const cutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
  db.prepare(`
    DELETE FROM renewal_pay_link_orders WHERE code IN (SELECT code FROM renewal_pay_links WHERE expires_at < ?)
  `).run(cutoff);
  db.prepare(`DELETE FROM renewal_pay_links WHERE expires_at < ?`).run(cutoff);
}
