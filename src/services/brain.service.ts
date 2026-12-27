import fs from "fs";
import path from "path";
import { db } from "../db/db";
import {
  brainPlatforms, isRotatePlatform, isBrainPlatform, isSingleBrainPlatform, limaToday, addDays, invalidateBrainPlatforms,
  alignRank, recordGift, daysBetweenISO,
} from "../db/brain-platforms";
import { pickBestFit, fitInfo } from "../db/best-fit";
import { SHARE_MAX_DAYS, SHORT_MAX_EXTRA_DAYS } from "../db/share-host";
import { refreshAutoFloors, planFloorDays, listFloorInfos, usesSellFloor, type FloorInfo } from "../db/sell-floor";
import { listPlatforms } from "../db/access.repository";
import { providerRenewalQueued } from "../db/renewal-pay-links.repository";
import { createCustomerNotification } from "../db/customer-notifications.repository";
import { createWholesalerNotification } from "../db/wholesaler-notifications.repository";
import { createPendingAssignment } from "../db/pending-assignments.repository";

// ─────────────────────────────────────────────────────────────
// CEREBRO DE CUENTAS — corre todas las noches a las 10 pm (y a mano desde
// Pagos › Renovaciones). En las plataformas del cerebro (ver
// db/brain-platforms.ts) cada cliente tiene su propia fecha y la cuenta, la
// fecha pagada al proveedor. Cada noche:
//   1. Libera a los clientes cuya fecha ya pasó (perfil con PIN → pide PIN
//      nuevo; sin PIN → «cambiar contraseña», como siempre).
//   2. Para cada cuenta que vence con el proveedor mañana (o ya venció):
//      decide RENOVAR o DEJAR VENCER, usando el mínimo de cuentas donde
//      quepan todos los que siguen (los que ya pagaron) + un margen de stock
//      para ventas nuevas.
//   3. Mueve a los clientes de las cuentas que se dejan vencer a lugares
//      libres de las que siguen (conservan su fecha) y les avisa por la
//      campanita y por correo.
//   4. Calcula si falta stock y cuántas cuentas comprar.
// ChatGPT y CapCut nunca se renuevan (se cambia de correo cada mes): quien
// sigue pasa a una cuenta nueva con los días que le quedan.
// ─────────────────────────────────────────────────────────────

// Regla del dueño (dic-2026): si en una cuenta de perfiles quedan 3 o más
// lugares sin renovar, no se paga: quien sigue pasa a otra cuenta (o a una
// nueva). Así se mantiene el margen de ganancia.
const MIN_EMPTY_TO_DROP = 3;
// Con el proveedor se renueva con UN DÍA de anticipación (el día que vence
// ya está vencida y no se puede renovar). Una cuenta que vence MAÑANA y a
// esta hora (Lima) no está marcada como renovada ya no se renueva: el
// cerebro de las 10 pm mueve a sus clientes esa misma noche.
const LAST_CALL_HOUR_LIMA = 21;
// Piso de venta por plataforma (28 o 25 días, db/sell-floor.ts): el mismo en la venta, los conteos y el plan de stock.
const RESERVE_MIN = 2;           // perfiles libres mínimos por plataforma para ventas nuevas
const PROVIDER_PERIOD_DAYS = 30;
// Regla del dueño: a un cliente al que le quedan pocos días (≤ 5) no se le gasta un perfil de cuenta nueva:
// comparte el perfil de otro cliente hasta que termine su suscripción (límites en db/share-host.ts).
const REARRANGE_DAYS = 3; // «reacomodo»: mudanzas de los últimos 3 días

type Policy = "normal" | "renewOnly" | "rotate";

type Prof = {
  id: number; accountId: number; slot: number; name: string; pin: string; pinPending: boolean;
  clientPhone: string; wholesalerId: number | null; seen: number; orderRef: string;
  date: string | null; planMonths: number | null; movedAt: string | null;
  sharedOf: number | null; replacedBy: string;
  reminders: { r: string | null; s: string | null; e: string | null; d3: string | null; d1: string | null };
};

type Unit = {
  id: number; platform: string; email: string; password: string; providerDate: string | null;
  hasProfiles: boolean; pinMode: boolean; paused: boolean; action: string; actionFor: string | null;
  /** El dueño tocó «🚫 No renovar» para este vencimiento. */
  noRenew: boolean;
  /** Le quitaron perfiles (menor categoría): ni compartidos ni entrega como cuenta completa. */
  limited: boolean;
  profiles: Prof[]; policy: Policy;
  /** Filas «compartidas» (perfil de otro cliente): no cuentan en la capacidad ni para renovar. */
  shared: Prof[];
};

export type BrainRenew = {
  accountId: number; platform: string; email: string; providerDate: string | null;
  stayers: number; capacity: number; cost: string; overdue: boolean; reason: string;
};
export type BrainMove = {
  platform: string; clientPhone: string; wholesalerId: number | null; date: string | null;
  fromEmail: string; toEmail: string; toAccountId: number; profileName: string;
  reason?: string; // «juntada para renovar menos» cuando se juntó una cuenta para no pagarla
  gift?: number; // días de regalo para alinear su fecha con el ciclo de la cuenta nueva
};
export type BrainStock = {
  platform: string; freeTomorrow: number; reserve: number; missing: number;
  accountsToBuy: number; urgent: boolean; note: string;
  floorDays?: number; oldFree?: number; pinPending?: number;
};
export type BrainPlan = {
  ranAt: string; today: string; origin: string;
  renew: BrainRenew[]; drop: { accountId: number; platform: string; email: string; providerDate: string | null }[];
  moves: BrainMove[]; expired: { platform: string; count: number }[];
  stock: BrainStock[]; pending: { platform: string; clientPhone: string; date: string | null }[];
  forcedRenew: number;
};

const occupied = (p: Prof) => p.clientPhone !== "" || p.wholesalerId !== null;
// «PIN por cambiar» no bloquea: el admin decide si lo cambia o lo deja igual.
const isFree = (p: Prof) => !occupied(p);

function loadUnits(platform: string): Unit[] {
  const accounts = db.prepare(`
    SELECT id, platform, email, password, expires_at, has_profiles, pin_mode, sale_paused, brain_action, brain_action_for, no_renew_for, removed_profiles
    FROM access_accounts WHERE platform = ?
  `).all(platform) as any[];
  const profStmt = db.prepare(`
    SELECT p.*, COALESCE(p.expires_override, a.expires_at) AS client_date
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.account_id = ? ORDER BY p.slot_number ASC
  `);
  const rotate = isRotatePlatform(platform);
  return accounts.map(a => {
    const all: Prof[] = (profStmt.all(a.id) as any[]).map(r => ({
      id: r.id, accountId: r.account_id, slot: r.slot_number, name: r.profile_name ?? "", pin: r.pin ?? "",
      pinPending: r.pin_reset_pending === 1, clientPhone: r.client_phone ?? "", wholesalerId: r.wholesaler_id ?? null,
      seen: r.seen_by_wholesaler ?? 1, orderRef: r.order_ref ?? "", date: r.client_date ?? null,
      planMonths: r.plan_months ?? null, movedAt: r.moved_at ?? null,
      sharedOf: r.shared_of ?? null, replacedBy: r.replaced_by ?? "",
      reminders: { r: r.reminder_sent_at, s: r.sms_reminder_sent_at, e: r.expiry_notified_at, d3: r.email_reminder_3d_sent_at, d1: r.email_reminder_1d_sent_at },
    }));
    const profiles = all.filter(x => x.sharedOf === null);
    const shared = all.filter(x => x.sharedOf !== null);
    return {
      id: a.id, platform: a.platform, email: a.email, password: a.password, providerDate: a.expires_at ?? null,
      hasProfiles: a.has_profiles === 1, pinMode: a.pin_mode === 1, paused: a.sale_paused === 1, action: a.brain_action ?? "", actionFor: a.brain_action_for ?? null,
      limited: a.has_profiles === 1 && a.removed_profiles !== "[]",
      noRenew: !!a.expires_at && a.no_renew_for === a.expires_at,
      profiles, shared, policy: rotate ? "rotate" : a.has_profiles === 1 ? "normal" : "renewOnly",
    } as Unit;
  });
}

/** Lugares que quedan vacíos cuando la cuenta vence (libres + los que no renovaron). */
function emptyAfter(u: Unit): number {
  return u.profiles.length - renewersOf(u).length;
}

function limaHour(): number {
  return new Date(Date.now() - 5 * 3600e3).getUTCHours();
}

function stayersOf(u: Unit): Prof[] {
  if (!u.providerDate) return [];
  return u.profiles.filter(p => occupied(p) && !!p.date && p.date > u.providerDate!);
}
/** Los que hay que mover si la cuenta no se paga: los que siguen + los que comparten perfil en ella. */
function movingOf(u: Unit): Prof[] {
  if (!u.providerDate) return [];
  return [...stayersOf(u), ...u.shared.filter(p => occupied(p) && !!p.date && p.date > u.providerDate!)];
}

/** Días después del vencimiento de la cuenta que NO justifican pagarla (dic-2026, dueño:
 *  no se renueva un mes entero por clientes a los que les queda 1–2 días). Esos clientes
 *  igual se mueven con su fecha si la cuenta no se paga. */
const RENEW_GRACE_DAYS = 2;
/** Los que justifican renovar: su fecha pasa el vencimiento de la cuenta por más de 2 días. */
function renewersOf(u: Unit): Prof[] {
  if (!u.providerDate) return [];
  const limit = addDays(u.providerDate, RENEW_GRACE_DAYS);
  return stayersOf(u).filter(p => p.date! > limit);
}

/** Perfiles libres que conviene tener para ventas nuevas: lo que se vende en
 *  ~2 días (ventas de los últimos 7: aviso de cuenta nueva al cliente o al
 *  mayorista). Plataforma que no se vendió en la semana: sin margen (no se
 *  renueva una cuenta vacía «por si acaso»). */
function reserveFor(platform: string): number {
  const row = db.prepare(`
    SELECT (SELECT COUNT(*) FROM customer_notifications WHERE type = 'new_account' AND UPPER(TRIM(platform)) = @p AND created_at >= datetime('now', '-7 days'))
         + (SELECT COUNT(*) FROM wholesaler_notifications WHERE type = 'purchase_added' AND UPPER(TRIM(platform)) = @p AND created_at >= datetime('now', '-7 days')) AS n
  `).get({ p: platform }) as { n: number };
  if (!row.n) return 0;
  return Math.max(RESERVE_MIN, Math.ceil((row.n / 7) * 2));
}

function providerCost(platform: string): string {
  const row = db.prepare(`SELECT provider_cost AS c FROM catalog_products WHERE UPPER(TRIM(platform)) = ? ORDER BY id LIMIT 1`).get(platform) as { c: string } | undefined;
  return row?.c ?? "";
}

// ── Mover a un cliente (conserva su fecha, plan y avisos ya enviados) ──

function moveClient(from: Prof, fromUnit: Unit, to: Prof, toUnit: Unit, newDate: string | null = from.date): void {
  db.transaction(() => {
    db.prepare(`
      UPDATE access_profiles
      SET client_phone = ?, order_ref = ?, renewal_status = '', wholesaler_id = ?, seen_by_wholesaler = ?,
          expires_override = ?, plan_months = ?, moved_at = datetime('now'),
          replaced_from = ?, replaced_at = datetime('now'), replaced_by = 'cerebro',
          reminder_sent_at = ?, sms_reminder_sent_at = ?, expiry_notified_at = ?,
          email_reminder_3d_sent_at = ?, email_reminder_1d_sent_at = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(from.clientPhone, from.orderRef, from.wholesalerId, from.wholesalerId === null ? 1 : 0,
      newDate, from.planMonths, fromUnit.email + (fromUnit.hasProfiles && from.name ? " · " + from.name : ""), from.reminders.r, from.reminders.s, from.reminders.e, from.reminders.d3, from.reminders.d1, to.id);
    db.prepare(`
      UPDATE access_profiles
      SET client_phone = '', order_ref = '', renewal_status = '', wholesaler_id = NULL, expires_override = NULL,
          plan_months = NULL, moved_at = NULL, reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
          expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
          pin_reset_pending = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(0, from.id); // dic-2026: sin tarea «¿Cambiar PIN?»: el perfil vuelve a venderse directo
  })();
  // Estado en memoria para el resto de la corrida.
  const oldDate = from.date;
  const gift = from.date && newDate && newDate > from.date ? Math.round((Date.parse(newDate) - Date.parse(from.date)) / 86400e3) : 0;
  Object.assign(to, { clientPhone: from.clientPhone, wholesalerId: from.wholesalerId, date: newDate, planMonths: from.planMonths, orderRef: from.orderRef, movedAt: new Date().toISOString() });
  Object.assign(from, { clientPhone: "", wholesalerId: null, date: null, planMonths: null, orderRef: "", pinPending: false });
  if (from.sharedOf !== null) fromUnit.shared = fromUnit.shared.filter(x => x !== from); // su fila se borra sola (trigger)
  if (gift > 0 && oldDate && newDate) recordGift("mudanza", toUnit.platform, toUnit.id, to.id, oldDate, newDate);
  notifyMoved(to, toUnit, gift);
}

function reasonText(stayers: number, capacity: number, providerDate: string | null): string {
  const empty = capacity - stayers;
  const why = capacity <= 1 ? "cuenta individual: el cliente sigue"
    : `${empty === 0 ? "ningún lugar" : empty === 1 ? "solo 1 lugar" : `solo ${empty} lugares`} sin renovar (se paga si son menos de ${MIN_EMPTY_TO_DROP})`;
  return `${stayers} cliente(s) siguen después del ${ddmmyyyy(providerDate)} · ${why}`;
}

function overviewReason(stayers: number, capacity: number, providerDate: string | null): string {
  return reasonText(stayers, capacity, providerDate);
}

/** Por qué conviene pagar esta cuenta (lo ve el admin en «Pagos al proveedor»). */
function renewReason(st: Prof[], capacity: number, providerDate: string | null): string {
  return reasonText(st.length, capacity, providerDate);
}

function ddmmyyyy(d: string | null): string {
  if (!d) return "—";
  const [y, m, dd] = d.split("-");
  return `${dd}/${m}/${y}`;
}

function movedDetail(p: Prof, u: Unit, gift = 0): string {
  return `📧 Correo: ${u.email}\n🔑 Contraseña: ${u.password}` +
    (u.hasProfiles && p.name ? `\n👤 Perfil: ${p.name}` : "") +
    (u.pinMode && p.pin ? `\n🔐 PIN: ${p.pin}` : "") +
    (gift > 0 ? `\n📅 Tu nueva fecha: ${ddmmyyyy(p.date)} (+${gift} día(s) de regalo 🎁)` : `\n📅 Tu fecha sigue igual: ${ddmmyyyy(p.date)}`) +
    (p.sharedOf !== null
      ? `\n\nComo te quedan pocos días, usarás el perfil «${p.name}» de esta cuenta hasta que termine tu suscripción. 😊`
      : `\n\nTe pasamos a otra cuenta para darte un mejor servicio. Tus días se mantienen. 😊`);
}

function notifyMoved(p: Prof, u: Unit, gift = 0): void {
  if (!p.clientPhone && p.wholesalerId === null) return;
  const detail = movedDetail(p, u, gift);
  if (p.wholesalerId !== null) {
    createWholesalerNotification(p.wholesalerId, "account_replaced", u.platform, u.email,
      (p.clientPhone ? `👤 Cliente: ${p.clientPhone}\n` : "") + detail);
    return;
  }
  createCustomerNotification(p.clientPhone, "account_replaced", u.platform, u.email, detail);
  // El correo (mismo diseño que los demás cambios de cuenta) sale solo de createCustomerNotification.
}

function freeExpired(p: Prof, u: Unit): void {
  db.prepare(`
    UPDATE access_profiles
    SET client_phone = '', order_ref = '', renewal_status = '', wholesaler_id = NULL, expires_override = NULL,
        plan_months = NULL, moved_at = NULL, reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
        expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
        pin_reset_pending = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(0, p.id); // dic-2026: sin tarea «¿Cambiar PIN?»
  // Sin PIN, quien se fue sabe la contraseña de una cuenta que sigue en uso
  // (ChatGPT/CapCut se cambian de correo cada mes: ahí no hace falta).
  // dic-2026: el dueño no quiere tareas de «Cambiar contraseña»: el cerebro sigue solo.
  Object.assign(p, { clientPhone: "", wholesalerId: null, date: null, planMonths: null, orderRef: "", pinPending: false });
  if (p.sharedOf !== null) u.shared = u.shared.filter(x => x !== p); // la fila compartida se borra sola (trigger)
}

// ── Perfiles compartidos (pocos días) ──

/** Anfitrión: perfil OCUPADO que cubre la fecha del cliente. De una cuenta USADA; con
 *  `anyAccount`, también de una nueva (compartir no gasta lugares). */
function findHost(platform: string, p: Prof, from: Unit, units: Unit[], dropList: Set<Unit>, renewList: Set<Unit>,
  today: string, tomorrow: string, dayAfter: string, anyAccount = false): { host: Prof; unit: Unit } | null {
  if (!p.date) return null;
  let best: { host: Prof; unit: Unit; k1: number; k2: number } | null = null;
  for (const t of units) {
    if (t.id === from.id || t.policy !== "normal" || !t.hasProfiles || t.limited || t.paused || dropList.has(t) || !t.providerDate) continue;
    // Misma regla que el resto de mudanzas: nunca a una que vence pronto sin renovar.
    if (!(t.providerDate > dayAfter || (renewList.has(t) && t.providerDate > tomorrow))) continue;
    const fit = fitInfo(platform, { accountId: t.id, providerDate: t.providerDate, inUse: true, renewing: renewList.has(t) }, p.date, today);
    if ((fit.isNew && !anyAccount) || !fit.covers) continue;
    for (const h of t.profiles) {
      if (h.sharedOf !== null || h.clientPhone === "" || !h.date || h.date < p.date) continue;
      if (t.shared.some(x => x.sharedOf === h.id)) continue; // máximo 1 compartido por anfitrión
      const k1 = Math.max(0, fit.excessDays ?? 0), k2 = daysBetweenISO(p.date, h.date);
      if (!best || k1 < best.k1 || (k1 === best.k1 && (k2 < best.k2 || (k2 === best.k2 && h.id < best.host.id)))) best = { host: h, unit: t, k1, k2 };
    }
  }
  return best ? { host: best.host, unit: best.unit } : null;
}

/** El cliente pasa a COMPARTIR el perfil del anfitrión (fila nueva); su perfil viejo se libera. */
function shareClient(from: Prof, fromUnit: Unit, host: Prof, hostUnit: Unit): Prof {
  const date = from.date;
  const id = db.transaction(() => {
    const slot = (db.prepare(`SELECT COALESCE(MAX(slot_number), 99) + 1 AS n FROM access_profiles WHERE account_id = ? AND slot_number >= 100`).get(hostUnit.id) as { n: number }).n;
    const r = db.prepare(`
      INSERT INTO access_profiles (account_id, slot_number, profile_name, pin, client_phone, order_ref, wholesaler_id, seen_by_wholesaler,
        expires_override, plan_months, moved_at, replaced_from, replaced_at, replaced_by, shared_of,
        reminder_sent_at, sms_reminder_sent_at, expiry_notified_at, email_reminder_3d_sent_at, email_reminder_1d_sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, datetime('now'), 'cerebro', ?, ?, ?, ?, ?, ?)
    `).run(hostUnit.id, slot, host.name, host.pin, from.clientPhone, from.orderRef, from.wholesalerId, from.wholesalerId === null ? 1 : 0,
      date, from.planMonths, fromUnit.email + (fromUnit.hasProfiles && from.name ? " · " + from.name : ""), host.id,
      from.reminders.r, from.reminders.s, from.reminders.e, from.reminders.d3, from.reminders.d1);
    db.prepare(`
      UPDATE access_profiles
      SET client_phone = '', order_ref = '', renewal_status = '', wholesaler_id = NULL, expires_override = NULL,
          plan_months = NULL, moved_at = NULL, reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
          expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
          pin_reset_pending = 0, updated_at = datetime('now')
      WHERE id = ?
    `).run(from.id);
    return Number(r.lastInsertRowid);
  })();
  const row: Prof = {
    id, accountId: hostUnit.id, slot: 0, name: host.name, pin: host.pin, pinPending: false,
    clientPhone: from.clientPhone, wholesalerId: from.wholesalerId, seen: from.wholesalerId === null ? 1 : 0, orderRef: from.orderRef,
    date, planMonths: from.planMonths, movedAt: new Date().toISOString(), sharedOf: host.id, replacedBy: "cerebro",
    reminders: { ...from.reminders },
  };
  hostUnit.shared.push(row);
  Object.assign(from, { clientPhone: "", wholesalerId: null, date: null, planMonths: null, orderRef: "", pinPending: false });
  if (from.sharedOf !== null) fromUnit.shared = fromUnit.shared.filter(x => x !== from);
  notifyMoved(row, hostUnit, 0);
  return row;
}

/** Cuenta ENTERA libre a la que puede pasar un cliente que tiene la suya completa (Spotify o cuenta completa). */
function wholeFreeUnitFor(platform: string, p: Prof, from: Unit, units: Unit[], dropList: Set<Unit>, today: string, dayAfter: string): Unit | null {
  const cands = units.filter(t => t.id !== from.id && !t.paused && !t.limited && !dropList.has(t) && t.policy !== "rotate"
      && !!t.providerDate && t.providerDate > dayAfter && t.profiles.length > 0 && t.shared.length === 0 && t.profiles.every(isFree))
    .map(t => ({ accountId: t.id, providerDate: t.providerDate, inUse: false, unit: t }));
  // Primero una que ya es de un solo lugar (no gasta los perfiles de otra).
  const solo = cands.filter(c => !c.unit.hasProfiles);
  return pickBestFit(platform, solo.length ? solo : cands, p.date, today)?.unit ?? null;
}

/** Días que le quedan al cliente (negativo si ya pasó); null sin fecha. */
const daysLeftOf = (p: Prof, today: string): number | null => (p.date ? daysBetweenISO(today, p.date) : null);

function setDecision(u: Unit, action: "renew" | "drop" | ""): void {
  db.prepare(`UPDATE access_accounts SET brain_action = ?, brain_action_for = ? WHERE id = ?`)
    .run(action, action ? u.providerDate : null, u.id);
  u.action = action;
  u.actionFor = action ? u.providerDate : null;
}

// ─────────────────────────────────────────────────────────────

export function runBrain(origin: "auto" | "manual" = "auto"): BrainPlan {
  const today = limaToday();
  const tomorrow = addDays(today, 1);
  const dayAfter = addDays(today, 2);
  const lastCall = limaHour() >= LAST_CALL_HOUR_LIMA;
  const plan: BrainPlan = {
    ranAt: new Date().toISOString(), today, origin,
    renew: [], drop: [], moves: [], expired: [], stock: [], pending: [], forcedRenew: 0,
  };
  // Piso de venta automático (28 o 25 días según lo que vende cada plataforma): se recalcula cada noche.
  try { refreshAutoFloors(); } catch (err: any) { console.error("⚠️ piso de venta:", err?.message); }

  for (const platform of [...brainPlatforms()].sort()) {
    const units = loadUnits(platform);
    if (units.length === 0) continue;

    // 1) Clientes cuya fecha ya pasó → perfil libre.
    let expiredCount = 0;
    for (const u of units) for (const p of [...u.profiles, ...u.shared]) {
      // Solo clientes de verdad: el stock reservado a un mayorista sigue a la cuenta.
      // Ya pagó y falta que el dueño la renueve con el proveedor (Spotify): conserva su cuenta.
      if (p.clientPhone && p.date && p.date < today && !providerRenewalQueued(p.id)) { freeExpired(p, u); expiredCount++; }
    }
    if (expiredCount) plan.expired.push({ platform, count: expiredCount });

    // Decisiones viejas de otro vencimiento ya no valen (la cuenta se renovó o cambió).
    for (const u of units) if (u.action && u.actionFor !== u.providerDate) setDecision(u, "");

    const reserve = reserveFor(platform);
    // Se decide 2 noches antes del vencimiento: así hay todo el día anterior para pagarla.
    const due = (u: Unit) => !!u.providerDate && u.providerDate <= dayAfter;
    // Ya no se puede (o no se alcanzó a) renovar: venció, o vence hoy y ya son las 9 pm.
    // Ya no se puede (o no se alcanzó a) renovar: vence hoy o ya venció, o vence mañana y ya son las 9 pm.
    const closing = (u: Unit) => !!u.providerDate && (u.providerDate <= today || (u.providerDate === tomorrow && lastCall));
    const cost = providerCost(platform);
    const renewList = new Set<Unit>();
    const dropList = new Set<Unit>();
    const movers: { p: Prof; u: Unit }[] = [];
    const juntados = new Set<Prof>();
    let singlesWaiting = 0;

    // 2a) Cuentas completas (un solo cliente dueño de toda la cuenta): se renuevan si sigue.
    for (const u of units.filter(x => x.policy === "renewOnly" && due(x))) {
      if (renewersOf(u).length > 0 && !closing(u) && !u.noRenew) renewList.add(u); else dropList.add(u);
    }
    // «🚫 No renovar» en una cuenta de un solo cliente (Spotify o cuenta completa): pasa a otra
    // cuenta entera libre. Si no hay, se queda donde está y se intenta en cada corrida.
    for (const u of units.filter(x => x.policy === "renewOnly" && x.noRenew && dropList.has(x))) {
      for (const p of stayersOf(u)) {
        const t = wholeFreeUnitFor(platform, p, u, units, dropList, today, dayAfter);
        if (!t) { singlesWaiting++; continue; }
        const snapshot = { phone: p.clientPhone, wid: p.wholesalerId, date: p.date };
        const to = t.profiles[0]!;
        db.transaction(() => {
          // Igual que un reemplazo de cuenta completa: la cuenta destino entera pasa a ser del cliente.
          if (t.hasProfiles) {
            db.prepare(`DELETE FROM access_profiles WHERE account_id = ? AND id <> ?`).run(t.id, to.id);
            db.prepare(`UPDATE access_accounts SET has_profiles = 0, updated_at = datetime('now') WHERE id = ?`).run(t.id);
            Object.assign(t, { hasProfiles: false, policy: "renewOnly", profiles: [to] });
          }
          moveClient(p, u, to, t, snapshot.date);
        })();
        plan.moves.push({
          platform, clientPhone: snapshot.phone, wholesalerId: snapshot.wid, date: snapshot.date,
          fromEmail: u.email, toEmail: t.email, toAccountId: t.id, profileName: "", reason: "no renovar",
        });
      }
    }

    // 2b) Perfiles (regla del dueño, dic-2026):
    //   · Nunca se paga una cuenta sin clientes que sigan.
    //   · Si quedan 3 o más lugares sin renovar, no se paga: sus clientes
    //     pasan a lugares libres de otras cuentas (o a una cuenta nueva:
    //     se pide en «Stock por comprar»). Aplica también a los anuales.
    //   · Si quedan menos de 3, se paga (el margen se mantiene).
    //   · Una cuenta que vence hoy y a las 9 pm no está marcada como
    //     renovada, o que ya venció, no se renueva: sus clientes se mueven.
    //   · «🚫 No renovar» (el dueño): no se renueva aunque convenga; se mueven en esta corrida.
    if (units.some(x => x.policy === "normal")) {
      const normal = units.filter(x => x.policy === "normal");
      const dueUnits = normal.filter(due);
      for (const u of dueUnits) {
        const st = renewersOf(u);
        if (st.length > 0 && !closing(u) && !u.noRenew && emptyAfter(u) < MIN_EMPTY_TO_DROP) renewList.add(u);
        else dropList.add(u);
      }
      // Juntar cuentas antes de renovar (regla del dueño): si TODOS los que siguen de una
      // cuenta por renovar caben en lugares libres de otras cuentas que se quedan, no se
      // paga esa cuenta y se los mueve (cada uno conserva su fecha). Primero las de menos
      // clientes; nunca se reparte a medias. Solo toca cuentas pendientes de renovar:
      // una cuenta ya renovada (no vence en esta corrida) jamás pierde clientes.
      const freeLeft = new Map<Unit, number>();
      const receivers = new Set<Unit>();
      const canReceive = (t: Unit) => t.policy === "normal" && !t.paused && !dropList.has(t)
        && (renewList.has(t) || !due(t))
        && (!t.providerDate || t.providerDate > dayAfter || (renewList.has(t) && t.providerDate > tomorrow));
      const candidates = [...renewList].filter(x => x.policy === "normal" && due(x) && !closing(x))
        .sort((a, b) => stayersOf(a).length - stayersOf(b).length || a.id - b.id);
      for (const u of candidates) {
        if (receivers.has(u)) continue; // ya recibe clientes de otra: se queda
        const st = [...stayersOf(u)].sort((a, b) => String(b.date).localeCompare(String(a.date)));
        const used = new Map<Unit, number>();
        let ok = true;
        for (const p of st) {
          const cands = normal.filter(t => t.id !== u.id && canReceive(t)
            && (freeLeft.get(t) ?? t.profiles.filter(isFree).length) - (used.get(t) ?? 0) > 0)
            .map(t => ({ accountId: t.id, providerDate: t.providerDate, inUse: t.profiles.some(occupied), renewing: renewList.has(t), unit: t }))
            .filter(c => fitInfo(platform, c, p.date, today).covers);
          const best = pickBestFit(platform, cands, p.date, today)?.unit;
          if (!best) { ok = false; break; }
          used.set(best, (used.get(best) ?? 0) + 1);
        }
        if (!ok || st.length === 0) continue;
        for (const [t, n] of used) { freeLeft.set(t, (freeLeft.get(t) ?? t.profiles.filter(isFree).length) - n); receivers.add(t); }
        renewList.delete(u); dropList.add(u);
        for (const p of st) juntados.add(p);
      }
      for (const u of [...dropList].filter(x => x.policy === "normal")) for (const p of movingOf(u)) movers.push({ p, u });
    }

    // 2c) ChatGPT / CapCut: nunca se renuevan, quien sigue pasa a otro correo.
    for (const u of units.filter(x => x.policy === "rotate" && due(x))) {
      dropList.add(u);
      for (const p of movingOf(u)) movers.push({ p, u });
    }

    // 3) Mover. Primero los de plan largo y los que más días tienen.
    movers.sort((a, b) => (b.p.planMonths ?? 1) - (a.p.planMonths ?? 1) || String(b.p.date).localeCompare(String(a.p.date)));
    const keptUnits = () => units.filter(u => !dropList.has(u) && (renewList.has(u) || !due(u)) && (u.policy !== "renewOnly"));
    for (const { p, u } of movers) {
      const pool = keptUnits()
        .filter(t => t.id !== u.id && !t.paused && (u.policy === "rotate" ? t.policy === "rotate" : t.policy === "normal"))
        // (Nunca a una que vence hoy: si no se marca como renovada, esta noche se mueve otra vez.)
        .filter(t => !t.providerDate || t.providerDate > dayAfter || (renewList.has(t) && t.providerDate > tomorrow));
      // «Mejor hueco» (db/best-fit.ts): el cliente conserva SU fecha. Primero una
      // cuenta en uso que lo cubra y a la que menos le sobre; luego una que ya
      // no se vende como nueva; si ninguna cubre, la en uso que más dura (se
      // vuelve a mover antes de que venza); la cuenta nueva, al final.
      const cands = pool.filter(t => t.profiles.some(isFree)).map(t => ({
        accountId: t.id, providerDate: t.providerDate, inUse: t.profiles.some(occupied), renewing: renewList.has(t), unit: t,
      }));
      const bestUnit = pickBestFit(platform, cands, p.date, today)?.unit;
      const bestQ = bestUnit ? bestUnit.profiles.filter(isFree).sort((x, y) => (Number(x.pinPending) - Number(y.pinPending)) || x.slot - y.slot)[0] : undefined;
      const pick = bestUnit && bestQ ? { q: bestQ, t: bestUnit } : undefined;
      // Pocos días (≤ 5) y al mejor destino le sobran muchos (o no hay): comparte el perfil de otro cliente.
      // Primero en una cuenta usada; si el lugar era de una cuenta nueva (vendible), en cualquiera.
      const left = daysLeftOf(p, today);
      const destFit = bestUnit ? fitInfo(platform, cands.find(c => c.unit === bestUnit)!, p.date, today) : null;
      const tooLong = !!destFit && (destFit.isNew || (destFit.excessDays ?? Infinity) > SHORT_MAX_EXTRA_DAYS);
      if ((!pick || tooLong) && left !== null && left <= SHARE_MAX_DAYS && u.policy === "normal") {
        const h = findHost(platform, p, u, units, dropList, renewList, today, tomorrow, dayAfter)
          ?? (!pick || destFit?.isNew ? findHost(platform, p, u, units, dropList, renewList, today, tomorrow, dayAfter, true) : null);
        if (h) {
          const snapshot = { phone: p.clientPhone, wid: p.wholesalerId, date: p.date };
          shareClient(p, u, h.host, h.unit);
          plan.moves.push({
            platform, clientPhone: snapshot.phone, wholesalerId: snapshot.wid, date: snapshot.date,
            fromEmail: u.email, toEmail: h.unit.email, toAccountId: h.unit.id, profileName: h.host.name,
            reason: "compartido (pocos días)",
          });
          continue;
        }
      }
      if (pick) {
        const snapshot = { phone: p.clientPhone, wid: p.wholesalerId, date: p.date };
        moveClient(p, u, pick.q, pick.t, snapshot.date);
        plan.moves.push({
          platform, clientPhone: snapshot.phone, wholesalerId: snapshot.wid, date: snapshot.date,
          fromEmail: u.email, toEmail: pick.t.email, toAccountId: pick.t.id, profileName: pick.q.name,
          ...(juntados.has(p) ? { reason: "juntada para renovar menos" } : {}),
        });
        continue;
      }
      // Sin lugar libre hoy. Si la cuenta ya se corta (venció, o vence hoy
      // de noche sin renovar), el cliente queda en «Pendientes de cuenta
      // nueva»: se acomoda solo apenas subas una cuenta. Si no, espera a la
      // próxima corrida (el stock urgente avisa que falta cuenta).
      if (u.policy === "normal" ? closing(u) : (u.providerDate ?? "") < today) {
        createPendingAssignment({
          platform, clientPhone: p.clientPhone, wholesalerId: p.wholesalerId,
          profileName: "", expiresAt: p.date ?? addDays(today, PROVIDER_PERIOD_DAYS), fromEmail: u.email,
        });
        plan.pending.push({ platform, clientPhone: p.clientPhone, date: p.date });
        freeExpired(p, u);
      }
      // Si no, espera a la próxima corrida (mañana se liberan lugares).
    }

    // 3b) «Reacomodo»: clientes que el cerebro mudó en los últimos 3 días a una cuenta NUEVA y les
    // quedan ≤ 5 días → pasan a compartir perfil en otra cuenta (si hay anfitrión; si no, se quedan).
    const sinceMs = Date.now() - REARRANGE_DAYS * 86400e3;
    for (const t of units) {
      if (t.policy !== "normal" || !t.hasProfiles || !t.providerDate) continue;
      for (const p of [...t.profiles]) {
        if (!p.clientPhone && p.wholesalerId === null) continue;
        if (p.replacedBy !== "cerebro" || !p.movedAt || !p.date || p.date < today) continue;
        const ts = Date.parse(p.movedAt.includes("T") ? p.movedAt : p.movedAt.replace(" ", "T") + "Z");
        if (!(ts >= sinceMs)) continue;
        const left = daysLeftOf(p, today);
        if (left === null || left > SHARE_MAX_DAYS) continue;
        if (!fitInfo(platform, { accountId: t.id, providerDate: t.providerDate, inUse: true, renewing: renewList.has(t) }, p.date, today).isNew) continue;
        const h = findHost(platform, p, t, units, dropList, renewList, today, tomorrow, dayAfter)
          ?? findHost(platform, p, t, units, dropList, renewList, today, tomorrow, dayAfter, true);
        if (!h) continue;
        const snapshot = { phone: p.clientPhone, wid: p.wholesalerId, date: p.date };
        shareClient(p, t, h.host, h.unit);
        plan.moves.push({
          platform, clientPhone: snapshot.phone, wholesalerId: snapshot.wid, date: snapshot.date,
          fromEmail: t.email, toEmail: h.unit.email, toAccountId: h.unit.id, profileName: h.host.name,
          reason: "compartido (pocos días)",
        });
      }
    }

    // Una cuenta que se renueva para no cortarle a alguien no puede quedar marcada para vencer.
    for (const u of renewList) {
      if (u.action !== "renew") setDecision(u, "renew");
      plan.renew.push({
        accountId: u.id, platform, email: u.email, providerDate: u.providerDate,
        stayers: renewersOf(u).length, capacity: u.profiles.length, cost,
        overdue: !!u.providerDate && u.providerDate < today,
        reason: renewReason(renewersOf(u), u.profiles.length, u.providerDate),
      });
    }
    for (const u of dropList) {
      if (renewList.has(u)) continue;
      if (u.action !== "drop") setDecision(u, "drop");
      plan.drop.push({ accountId: u.id, platform, email: u.email, providerDate: u.providerDate });
    }

    // 4) Stock para mañana: lugares libres (o que se liberan) en cuentas que siguen.
    // Cuentas individuales (Spotify): cada cuenta libre es 1 lugar.
    const single = isSingleBrainPlatform(platform);
    // Regla del negocio: solo se vende una cuenta con el piso de la plataforma
    // (28 o 25 días, db/sell-floor.ts) o que ya se va a renovar: los lugares
    // de cuentas más cortas no cuentan como stock (venderlos obligaría al
    // cliente a saltar de cuenta después). Spotify (individual): se renueva
    // mientras el cliente siga, no salta.
    const floorDays = planFloorDays(platform);
    const floorDate = addDays(today, floorDays);
    const sellableUnit = (u: Unit) => !dropList.has(u) && (renewList.has(u) || !due(u))
      && (single ? u.policy === "renewOnly" : u.policy !== "renewOnly") && !u.paused;
    const kept = units.filter(u => sellableUnit(u) && (single || renewList.has(u) || (!!u.providerDate && u.providerDate >= floorDate)));
    // «PIN por cambiar» no se vende hasta que el admin lo resuelva: no cuenta como libre.
    const freeTomorrow = kept.reduce((s, u) => s + u.profiles.filter(p => (!occupied(p) && !p.pinPending) || (occupied(p) && (!p.date || p.date <= tomorrow))).length, 0);
    // Libres en cuentas viejas (menos días que el piso, sin renovar): no se venden.
    const oldFree = !usesSellFloor(platform) ? 0 : units.filter(u => sellableUnit(u) && !kept.includes(u) && !!u.providerDate && u.providerDate >= tomorrow)
      .reduce((s, u) => s + u.profiles.filter(p => !occupied(p) && !p.pinPending).length, 0);
    const pinPending = kept.reduce((s, u) => s + u.profiles.filter(p => !occupied(p) && p.pinPending).length, 0);
    // Esperan lugar: los que no se pudieron mover todavía + los que quedaron
    // en «Pendientes de cuenta nueva» en esta corrida.
    const waiting = singlesWaiting + movers.filter(m => occupied(m.p) && dropList.has(m.u)).length
      + plan.pending.filter(x => x.platform === platform).length;
    const missing = reserve + waiting - freeTomorrow;
    if (missing > 0) {
      const caps = units.filter(u => u.policy === "normal").map(u => u.profiles.length).sort((a, b) => a - b);
      const cap = isRotatePlatform(platform) || single ? 1 : (caps[Math.floor(caps.length / 2)] ?? 5) || 5;
      const accountsToBuy = isRotatePlatform(platform) || single ? missing : Math.ceil(missing / cap);
      plan.stock.push({
        platform, freeTomorrow, reserve, missing, accountsToBuy, urgent: waiting > 0,
        floorDays, oldFree, pinPending,
        note: (isRotatePlatform(platform)
          ? `Faltan ${missing} acceso(s)${waiting ? ` — ${waiting} cliente(s) esperan cuenta nueva` : ""}`
          : `Compra ${accountsToBuy} cuenta(s)${waiting ? ` — ${waiting} cliente(s) esperan lugar` : ""}`)
          + (oldFree ? ` · ${oldFree} perfil(es) libre(s) en cuentas viejas (menos de ${floorDays} días: no se venden)` : "")
          + (pinPending ? ` · ${pinPending} con PIN por cambiar` : ""),
      });
    }
  }

  db.prepare(`INSERT INTO brain_runs (origin, plan_json) VALUES (?, ?)`).run(origin, JSON.stringify(plan));
  db.prepare(`DELETE FROM brain_runs WHERE ran_at < datetime('now', '-30 days')`).run();
  db.prepare(`DELETE FROM brain_sales WHERE at < datetime('now', '-60 days')`).run();
  return plan;
}

// ── Lo que ve el admin en Pagos › Renovaciones ──

export type BrainOverview = {
  today: string;
  renew: (BrainRenew & { daysLeft: number | null; plans: PlanMix })[];
  lastRun: BrainPlan | null;
  // «🚫 No renovar»: cuentas cuyos clientes se mueven en la próxima corrida (10 pm).
  noRenew: { accountId: number; platform: string; email: string; providerDate: string; clients: number; free: number }[];
  pinTasks: { profileId: number; accountId: number; platform: string; email: string; password: string; profileName: string; slot: number }[];
  passwordTasks: { accountId: number; platform: string; email: string }[];
  totalCostUSDT: number;
  // Próximos 7 días (aún sin decidir): cuentas con clientes que siguen.
  upcoming: { accountId: number; platform: string; email: string; providerDate: string; stayers: number; capacity: number;
    cost: string; daysLeft: number; decideOn: string; plans: PlanMix; willMove: boolean }[];
  // Piso de venta por plataforma (28/25 días) y por qué.
  floors: FloorInfo[];
  // Plataformas agotadas porque solo quedan perfiles libres en cuentas viejas.
  oldStock: { platform: string; oldFree: number; floorDays: number; accountsToBuy: number; note: string }[];
  // Perfiles libres con «PIN por cambiar»: no se venden hasta resolverlos.
  pinStock: { platform: string; pinPending: number; sellable: number }[];
  // Días de regalo para alinear fechas (últimos 30 días).
  gifts: { count: number; days: number; recent: { at: string; kind: string; platform: string; days: number; toDate: string }[] };
};

/** Cuántos clientes de cada plan (12 = anual) siguen después de la fecha del proveedor. */
export type PlanMix = { months: number; count: number }[];

function planMixOf(accountId: number, providerDate: string | null): PlanMix {
  if (!providerDate) return [];
  return (db.prepare(`
    SELECT COALESCE(p.plan_months, 1) AS months, COUNT(*) AS count
    FROM access_profiles p
    WHERE p.account_id = ? AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL)
      AND COALESCE(p.expires_override, ?) > ?
    GROUP BY COALESCE(p.plan_months, 1)
    ORDER BY months DESC
  `).all(accountId, providerDate, providerDate) as PlanMix);
}

export function brainOverview(): BrainOverview {
  const today = limaToday();
  const rows = db.prepare(`
    SELECT a.id, a.platform, a.email, a.expires_at, COALESCE(c.provider_cost, '') AS cost,
      (SELECT COUNT(*) FROM access_profiles p WHERE p.account_id = a.id AND p.shared_of IS NULL) AS capacity,
      (SELECT COUNT(*) FROM access_profiles p WHERE p.account_id = a.id AND p.shared_of IS NULL AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL)
         AND COALESCE(p.expires_override, a.expires_at) > date(a.expires_at, '+2 days')) AS stayers -- 1–2 días de más no justifican pagar
    FROM access_accounts a
    LEFT JOIN catalog_products c ON UPPER(TRIM(c.platform)) = a.platform
    WHERE a.brain_action = 'renew' AND a.brain_action_for = a.expires_at
    GROUP BY a.id
    ORDER BY a.expires_at ASC, a.platform ASC
  `).all() as any[];
  // Solo cuentas con clientes que siguen: nunca se paga una cuenta vacía.
  // Ni las ya vencidas: con el proveedor ya no se pueden renovar (el cerebro mueve a sus clientes).
  const renew = rows.filter(r => r.stayers > 0 && !!r.expires_at && r.expires_at > today).map(r => ({
    accountId: r.id, platform: r.platform, email: r.email, providerDate: r.expires_at, stayers: r.stayers,
    capacity: r.capacity, cost: r.cost, overdue: !!r.expires_at && r.expires_at < today,
    reason: overviewReason(r.stayers, r.capacity, r.expires_at),
    daysLeft: r.expires_at ? Math.round((Date.parse(r.expires_at) - Date.parse(today)) / 86400e3) : null,
    plans: planMixOf(r.id, r.expires_at),
  }));
  const noRenew = listNoRenew(today);
  const last = db.prepare(`SELECT plan_json FROM brain_runs ORDER BY id DESC LIMIT 1`).get() as { plan_json: string } | undefined;
  let lastRun: BrainPlan | null = null;
  try { lastRun = last ? JSON.parse(last.plan_json) : null; } catch { lastRun = null; }
  const pinTasks = (db.prepare(`
    SELECT p.id AS profileId, a.id AS accountId, a.platform, a.email, a.password, p.profile_name AS profileName, p.slot_number AS slot
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE p.pin_reset_pending = 1 AND a.pin_mode = 1 AND p.client_phone = '' AND p.wholesaler_id IS NULL
    ORDER BY a.platform, a.email, p.slot_number
  `).all() as any[]);
  const passwordTasks = (db.prepare(`
    SELECT id AS accountId, platform, email FROM access_accounts WHERE password_change_pending = 1 ORDER BY platform, email
  `).all() as any[]).filter(r => isBrainPlatform(r.platform));
  const totalCostUSDT = renew.reduce((s, r) => s + (Number(r.cost) || 0), 0);
  // Sin decidir todavía: desde hoy hasta 7 días
  // adelante. El cerebro decide la víspera (10 pm) si se paga o se mueve.
  const upcoming = (db.prepare(`
    SELECT a.id AS accountId, a.platform, a.email, a.expires_at AS providerDate, COALESCE(c.provider_cost, '') AS cost,
      (SELECT COUNT(*) FROM access_profiles p WHERE p.account_id = a.id AND p.shared_of IS NULL) AS capacity,
      (SELECT COUNT(*) FROM access_profiles p WHERE p.account_id = a.id AND p.shared_of IS NULL AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL)
         AND COALESCE(p.expires_override, a.expires_at) > date(a.expires_at, '+2 days')) AS stayers -- 1–2 días de más no justifican pagar
    FROM access_accounts a
    LEFT JOIN catalog_products c ON UPPER(TRIM(c.platform)) = a.platform
    WHERE a.expires_at >= ? AND a.expires_at <= ?
      AND (a.brain_action = '' OR a.brain_action_for IS NULL OR a.brain_action_for != a.expires_at)
    GROUP BY a.id
    ORDER BY a.expires_at ASC, a.platform ASC
  `).all(addDays(today, 1), addDays(today, 7)) as any[])
    .filter(r => isBrainPlatform(r.platform) && !isRotatePlatform(r.platform) && r.stayers > 0)
    .map(r => {
      const daysLeft = Math.round((Date.parse(r.providerDate) - Date.parse(today)) / 86400e3);
      return { ...r, daysLeft, decideOn: daysLeft <= 2 ? today : addDays(r.providerDate, -2), plans: planMixOf(r.accountId, r.providerDate),
        willMove: r.capacity > 1 && r.capacity - r.stayers >= MIN_EMPTY_TO_DROP };
    });
  const platforms = listPlatforms();
  const oldStock = platforms.filter(p => usesSellFloor(p.platform) && p.sellableCount === 0 && p.oldFreeCount > 0).map(p => {
    const buy = lastRun?.stock?.find(x => x.platform === p.platform)?.accountsToBuy ?? 1;
    return {
      platform: p.platform, oldFree: p.oldFreeCount, floorDays: p.floorDays ?? 28, accountsToBuy: Math.max(1, buy),
      note: `${p.platform}: ${p.oldFreeCount} perfil(es) libre(s) en cuentas viejas (menos de ${p.floorDays} días: no se venden); compra ${Math.max(1, buy)} cuenta(s)`,
    };
  });
  const pinStock = platforms.filter(p => p.pinPendingCount > 0).map(p => ({ platform: p.platform, pinPending: p.pinPendingCount, sellable: p.sellableCount }));
  const g = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(gift_days), 0) AS d FROM brain_gifts WHERE at >= datetime('now', '-30 days')`).get() as { n: number; d: number };
  const recentGifts = (db.prepare(`SELECT at, kind, platform, gift_days AS days, to_date AS toDate FROM brain_gifts ORDER BY id DESC LIMIT 10`).all() as any[]);
  return {
    today, renew, lastRun, noRenew, pinTasks, passwordTasks, totalCostUSDT: Math.round(totalCostUSDT * 100) / 100, upcoming,
    floors: listFloorInfos(), oldStock, pinStock, gifts: { count: g.n, days: g.d, recent: recentGifts },
  };
}

/** Cuentas marcadas «🚫 No renovar» con clientes por mover, y cuántos lugares libres hay para ellos. */
function listNoRenew(today: string): BrainOverview["noRenew"] {
  const rows = db.prepare(`
    SELECT id, platform FROM access_accounts WHERE no_renew_for IS NOT NULL AND no_renew_for = expires_at ORDER BY platform, email
  `).all() as { id: number; platform: string }[];
  const dayAfter = addDays(today, 2);
  const cache = new Map<string, Unit[]>();
  return rows.flatMap(r => {
    const units = cache.get(r.platform) ?? loadUnits(r.platform);
    cache.set(r.platform, units);
    const u = units.find(x => x.id === r.id);
    const clients = u ? movingOf(u).filter(p => p.date! >= today).length : 0;
    if (!u || clients === 0) return [];
    const others = units.filter(t => t.id !== u.id && !t.paused && !t.noRenew && t.action !== "drop" && (!t.providerDate || t.providerDate > dayAfter));
    const free = u.policy === "renewOnly"
      ? others.filter(t => !t.limited && t.profiles.length > 0 && t.shared.length === 0 && t.profiles.every(isFree)).length
      : others.filter(t => t.policy === "normal").reduce((s, t) => s + t.profiles.filter(isFree).length, 0);
    return [{ accountId: u.id, platform: u.platform, email: u.email, providerDate: u.providerDate!, clients, free }];
  });
}

/** «🚫 No renovar» / «Deshacer»: la cuenta por pagar se deja vencer y en la próxima corrida
 *  (10 pm) sus clientes pasan solos a otra cuenta. Desde ya no se vende ni recibe a nadie. */
export function setNoRenew(accountId: number, on: boolean): { ok: true } | { ok: false; message: string } {
  // Con la fecha en el WHERE: si justo se marcó como renovada, no se pisa.
  const r = on
    ? db.prepare(`
        UPDATE access_accounts SET no_renew_for = expires_at, brain_action = 'drop', brain_action_for = expires_at, updated_at = datetime('now')
        WHERE id = ? AND expires_at IS NOT NULL AND brain_action = 'renew' AND brain_action_for = expires_at
      `).run(accountId)
    : db.prepare(`
        UPDATE access_accounts SET no_renew_for = NULL, brain_action = 'renew', brain_action_for = expires_at, updated_at = datetime('now')
        WHERE id = ? AND expires_at IS NOT NULL AND no_renew_for = expires_at AND expires_at > ?
      `).run(accountId, limaToday());
  if (r.changes > 0) return { ok: true };
  return { ok: false, message: on ? "Esta cuenta ya no está por pagar. Actualiza la página." : "Ya no se puede deshacer: la cuenta venció o cambió." };
}

/** «✅ Ya la renové»: la cuenta suma 30 días con el proveedor (desde su fecha
 *  si sigue vigente, o desde hoy si ya venció). No toca la fecha de los clientes. */
export function markProviderRenewed(accountId: number): { ok: true; expiresAt: string } | { ok: false; message: string } {
  const acc = db.prepare(`SELECT id, expires_at FROM access_accounts WHERE id = ?`).get(accountId) as { id: number; expires_at: string | null } | undefined;
  if (!acc) return { ok: false, message: "Cuenta no encontrada." };
  const today = limaToday();
  const base = acc.expires_at && acc.expires_at >= today ? acc.expires_at : today;
  const expiresAt = addDays(base, PROVIDER_PERIOD_DAYS);
  db.prepare(`
    UPDATE access_accounts SET expires_at = ?, brain_action = '', brain_action_for = NULL, no_renew_for = NULL, renewal_pending_at = NULL,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(expiresAt, acc.id);
  return { ok: true, expiresAt };
}

// ─────────────────────────────────────────────────────────────
// MIGRACIÓN (una sola vez): las cuentas del cerebro pasan a fecha propia
// por cliente; «Crunchyroll Anual» se une a «Crunchyroll».
// ─────────────────────────────────────────────────────────────

const DEFAULT_PROVIDER_COST: Record<string, string> = {
  "NETFLIX PREMIUN": "13", "CRUNCHYROLL": "1.5", "AMAZON": "1.5", "HBO": "2", "PARAMOUNT": "4.5",
  "DISNEY+ PLUS": "3.8", "DISNEY PREMIUN CON ESPN": "8", "CHATGPT": "11", "CAPCUT PRO": "2.5", "VIX": "1", "SPOTIFY PREMIUN": "2",
};

/** Quita el «Pagar» de cuentas sin clientes que sigan (decisiones de antes
 *  de nov-2026, cuando se renovaba para tener stock). Se corre al arrancar. */
export function clearEmptyRenewDecisions(): number {
  return db.prepare(`
    UPDATE access_accounts SET brain_action = '', brain_action_for = NULL
    WHERE brain_action = 'renew' AND NOT EXISTS (
      SELECT 1 FROM access_profiles p WHERE p.account_id = access_accounts.id
        AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL)
        AND COALESCE(p.expires_override, access_accounts.expires_at) > access_accounts.expires_at)
  `).run().changes;
}

/** Pasa cuentas al cerebro: cada cliente queda con su fecha propia (la que
 *  tenía; +30 si ya había pagado la renovación) y la cuenta con la fecha que
 *  se le pagó al proveedor. Usado por las migraciones brain-v1 y brain-v2. */
function migrateAccountsToBrain(accounts: any[], today: string): { fixed: number; providerMoved: number; paidRenewals: number } {
  let fixed = 0, providerMoved = 0, paidRenewals = 0;
  for (const a of accounts) {
    // Cuenta con el ciclo ya confirmado: quien no pagó vence en la fecha vieja.
    if (a.renewal_cleanup_due_at) {
      db.prepare(`
        UPDATE access_profiles SET expires_override = ?
        WHERE account_id = ? AND client_phone != '' AND expires_override IS NULL AND COALESCE(renewal_status, '') != 'yes'
      `).run(a.renewal_cleanup_due_at, a.id);
    } else {
      // Pagaron la renovación y esperaban la confirmación: se les suman sus 30 días.
      const yes = db.prepare(`SELECT id FROM access_profiles WHERE account_id = ? AND client_phone != '' AND renewal_status = 'yes'`).all(a.id) as { id: number }[];
      for (const p of yes) {
        const cur = (db.prepare(`SELECT COALESCE(expires_override, ?) AS d FROM access_profiles WHERE id = ?`).get(a.expires_at, p.id) as { d: string | null }).d;
        const base = cur && cur >= today ? cur : today;
        db.prepare(`UPDATE access_profiles SET expires_override = ? WHERE id = ?`).run(addDays(base, 30), p.id);
        paidRenewals++;
      }
    }
    if (a.expires_at) {
      fixed += db.prepare(`
        UPDATE access_profiles SET expires_override = ?
        WHERE account_id = ? AND client_phone != '' AND expires_override IS NULL
      `).run(a.expires_at, a.id).changes;
    }
    db.prepare(`UPDATE access_profiles SET renewal_status = '' WHERE account_id = ?`).run(a.id);
    // Las que se pagaban mes a mes en «Renovaciones con proveedor» (anuales):
    // la cuenta queda con la fecha pagada al proveedor; el cerebro pide renovarla.
    let expires = a.expires_at;
    if (a.provider_renewal_enabled === 1 && a.provider_renewal_next_date && (!expires || a.provider_renewal_next_date < expires)) {
      // Si la próxima fecha ya pasó sin marcarla, vence hoy: el cerebro la
      // pide renovar esta noche (nunca mueve a los anuales por eso).
      expires = a.provider_renewal_next_date < today ? today : a.provider_renewal_next_date;
      providerMoved++;
    }
    db.prepare(`
      UPDATE access_accounts SET expires_at = ?, renewal_cleanup_due_at = NULL, renewal_pending_at = NULL,
        provider_renewal_enabled = CASE WHEN ? = 1 THEN 0 ELSE provider_renewal_enabled END
      WHERE id = ?
    `).run(expires, a.provider_renewal_enabled === 1 && a.provider_renewal_next_date ? 1 : 0, a.id);
  }
  return { fixed, providerMoved, paidRenewals };
}

export function runBrainMigration(): string[] {
  const done = db.prepare(`SELECT 1 FROM app_migrations WHERE name = ?`).get("brain-v1");
  if (done) return runBrainMigrationV2();
  const log: string[] = [];
  // Copia de seguridad de la base ANTES de tocar nada (una sola vez), por si
  // hay que volver atrás: data/payments-antes-del-cerebro.db.
  try {
    const backup = path.join(path.dirname(db.name), "payments-antes-del-cerebro.db");
    if (!fs.existsSync(backup)) {
      db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      log.push("Copia de seguridad: " + path.basename(backup));
    }
  } catch (err: any) {
    // El resto del sistema ya trabaja con fecha por cliente: se migra igual.
    log.push("⚠️ No se pudo hacer la copia de seguridad: " + (err?.message ?? "error"));
  }
  const today = limaToday();
  db.transaction(() => {
    // Crunchyroll Anual → Crunchyroll (sus clientes quedan como plan de 12 meses).
    const anual = db.prepare(`SELECT id FROM access_accounts WHERE UPPER(TRIM(platform)) = 'CRUNCHYROLL ANUAL'`).all() as { id: number }[];
    for (const a of anual) {
      db.prepare(`UPDATE access_profiles SET plan_months = 12 WHERE account_id = ? AND (client_phone != '' OR wholesaler_id IS NOT NULL)`).run(a.id);
      db.prepare(`UPDATE access_accounts SET platform = 'CRUNCHYROLL' WHERE id = ?`).run(a.id);
    }
    db.prepare(`UPDATE catalog_products SET active = 0, title = 'CRUNCHYROLL ANUAL (unido a Crunchyroll)' WHERE UPPER(TRIM(platform)) = 'CRUNCHYROLL ANUAL'`).run();
    if (anual.length) log.push(`Crunchyroll Anual unido a Crunchyroll: ${anual.length} cuentas`);
    invalidateBrainPlatforms();

    const platforms = brainPlatforms();
    const accounts = (db.prepare(`SELECT * FROM access_accounts`).all() as any[]).filter(a => platforms.has(String(a.platform).trim().toUpperCase()));
    const c = migrateAccountsToBrain(accounts, today);
    const { fixed, providerMoved, paidRenewals } = c;
    for (const [platform, cost] of Object.entries(DEFAULT_PROVIDER_COST)) {
      db.prepare(`UPDATE catalog_products SET provider_cost = ? WHERE UPPER(TRIM(platform)) = ? AND provider_cost = ''`).run(cost, platform);
    }
    log.push(`Clientes con fecha propia: ${fixed}`, `Renovaciones pagadas aplicadas: ${paidRenewals}`, `Cuentas con fecha de proveedor: ${providerMoved}`);
    db.prepare(`INSERT INTO app_migrations (name) VALUES ('brain-v1')`).run();
    // Con todo ya en el cerebro, la v2 no tiene nada que hacer.
    db.prepare(`INSERT OR IGNORE INTO app_migrations (name) VALUES ('brain-v2-spotify')`).run();
  })();
  return log;
}

/** brain-v2 (nov-2026): Spotify entra al cerebro como cuenta individual con
 *  planes por meses. Sus clientes conservan su fecha; la cuenta queda como lo
 *  pagado al proveedor (2 USDT al mes). Una sola vez. */
function runBrainMigrationV2(): string[] {
  if (db.prepare(`SELECT 1 FROM app_migrations WHERE name = 'brain-v2-spotify'`).get()) return [];
  const today = limaToday();
  let out: string[] = [];
  invalidateBrainPlatforms();
  db.transaction(() => {
    const accounts = (db.prepare(`SELECT * FROM access_accounts WHERE UPPER(platform) LIKE '%SPOTIFY%'`).all() as any[]);
    const c = migrateAccountsToBrain(accounts, today);
    db.prepare(`UPDATE catalog_products SET provider_cost = '2' WHERE UPPER(platform) LIKE '%SPOTIFY%' AND provider_cost = ''`).run();
    out = [`Spotify al cerebro: ${accounts.length} cuentas · ${c.fixed} clientes con fecha propia · ${c.paidRenewals} renovaciones pagadas aplicadas`];
    db.prepare(`INSERT INTO app_migrations (name) VALUES ('brain-v2-spotify')`).run();
  })();
  return out;
}
