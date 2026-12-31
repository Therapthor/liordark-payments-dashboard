import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import { createCustomer, isCustomerSuspended, type Customer } from "../db/customer.repository";
import { hashPassword, issueCustomerSession } from "../services/customer-auth.service";
import { isPhoneBlocked, isIpBlocked, countRegistrationsFromIp, logRegistration } from "../db/security.repository";
import { isPublicIp } from "../services/security.service";
import { db } from "../db/db";
import { createGuestCheckout, findGuestCheckout, countUnpaidGuestOrders } from "../db/guest-checkout.repository";
import { paidRenewalRecently, renewalOrderPaid } from "../db/renewal-log.repository";
import { isBrainPlatform } from "../db/brain-platforms";
import { pickRenewalProfile, setRenewalTarget, markRenewalOrderTime, renewalOrderWindowMs } from "../db/renewal-targets.repository";
import axios from "axios";
import { tiktokPixelId } from "./marketing.routes";
import { metaPixelId, trackMetaOrder } from "../services/meta-capi.service";
import manguitoRoutes from "./manguito.routes";
import manguitoPublicRoutes from "./manguito-public.routes";
import { supportAiPublicRoutes } from "./support-ai.routes";
import { requireAiUser } from "../services/manguito-keys.service";
import { startAiPurchase, aiPurchaseStatus, aiPackExists } from "../services/manguito.service";
import { hasAnyPaidAiPurchase } from "../db/manguito.repository";
import { manguitoMaintenanceGate, manguitoInMaintenance } from "../services/manguito-maintenance.service";
import { env } from "../config/env";
import { isInternalPhone } from "../utils/phone.util";
import { requireCustomerSession, customerIdFromRequest, type RequestWithCustomer } from "../services/customer-auth.service";
import { sendWelcomeEmail } from "../services/customer-update-email.service";
import { findCustomerById, hasUsableEmail, newPlaceholderPhone, setCustomerEmail, findCustomerByEmail } from "../db/customer.repository";
import { listCatalogProducts } from "../db/catalog.repository";
import { listActiveStockAlerts, addStockAlert, removeStockAlert, MAX_ACTIVE_STOCK_ALERTS } from "../db/stock-alerts.repository";
import { listCombos } from "../db/combo.repository";
import { promoTimerGif, promoEndedGif } from "../services/promo-timer-gif.service";
import { activePromoMap, recordStoreSale } from "../services/promos.service";
import { listPaymentMethods } from "../db/payment-method.repository";
import {
  listAccountsByClientPhone, listPlatforms, listRenewalAccountsByPhone,
  listUnnotifiedExpiringClientsForCustomer, listAllUnnotifiedExpiringRetailClients, markExpiryNotified,
} from "../db/access.repository";
import { listArchivedAccountsByPhone, listComboMembersByPhone } from "../db/access-history.repository";
import { daysLeft } from "../services/access.service";
import { normalizePeruPhone } from "../utils/phone.util";
import {
  listClientCodesAccounts,
  getAccountCodeSource,
} from "../db/codes.repository";
import { TOTP_SOURCE_ID } from "../services/codes-lookup.service";
import { clientCodesAccounts } from "../services/client-codes.service";
import { clientInboxState, type InboxAccount } from "../services/client-inbox.service";
import { refreshAndSend, sendCodeOptions, sendInboxMail } from "./code-panel.routes";
import { OZARK_ID, ozarkOptionsFor, ozarkOptionValid } from "../services/ozark.service";
import { describeLookupError } from "../services/codes-lookup.service";
import { codeWaitMinutes } from "./code-viewer.routes";
import {
  createCustomerNotification,
  listCustomerNotifications,
  countUnreadCustomerNotifications,
  markAllCustomerNotificationsRead,
  deleteAllCustomerNotifications,
} from "../db/customer-notifications.repository";
import { verifyRenewalToken } from "../utils/renewal-token.util";
import { findSmsRenewalLink } from "../db/sms-renewal-links.repository";
import { notifyExpiringCombos } from "../services/combo-reminders.service";
import { RENEW_AHEAD_DAYS, PAID_REASON, changeCombo, findPayLink, isPayLinkExpired, itemStates, setPayLinkOrder, isPayLinkOrderPaid, priceSelection, MULTI_DISCOUNT_MIN, MULTI_DISCOUNT_PCT, listPayLinkCandidates, findOrCreateSelfPayLink, cleanOldPayLinks } from "../db/renewal-pay-links.repository";
import { loginRateLimit } from "../utils/rate-limit.util";
import { accountInMaintenance } from "../services/ozark-maintenance.service";
import { canSelfFixEmail, fixEmailAndResend } from "../services/email-fix.service";
import { listReportableAccounts, reportClientProblem, listClientTicketViews, CLIENT_REPORT_REASONS } from "../services/support-reports.service";
import { findOpenTicketForAccount } from "../db/support-tickets.repository";
import { emitDashboardEvent } from "../utils/live-events.util";
import { plansFor, planFor, savePlanOrder, money } from "../services/plans.service";
import { COMBO_MONTHS, comboLabel, comboNoDiscount, comboTotal, saveComboPlan } from "../services/combo-plans.service";
import { isSafeEmail, cleanEmail } from "../utils/email.util";
import { suspiciousReason, autoBlockCustomer, clientIp } from "../services/security.service";
import { CUSTOMER_SESSION_COOKIE } from "../services/customer-auth.service";
import { availableCredit, creditBalance, holdCredit, settleHold, releaseCustomerHolds, debitCreditForOrder, refundCreditForOrder, markCreditReview } from "../db/customer-credit.repository";
import { saleLinkStatus, saleLinkForCustomer } from "./sale-links.routes";
import { findSaleLink, saleLinkState, isSaleLinkUsable, addSaleLinkOrder } from "../db/sale-links.repository";
import { YAPE_PAY_WINDOW_MS, payWindowLeftMs } from "../services/pay-window.service";
import { saveStoreWebOrder, isOrderDelivered, storeOrderPaymentStatus, storeOrderPayWindowMs, listRecentConfirmedPurchases, type RecentPurchase } from "../db/store-orders.repository";
import { listPublishedReviews, publishedReviewsSummary, getCustomerReview, saveCustomerReview, cleanReviewInput, getStoreSections } from "../db/reviews.repository";


// Mismo criterio de disponibilidad que ya usa el bot de WhatsApp
// (GET /api/stock/catalog y /combos) — sellableCount ya excluye
// perfiles libres pero a punto de vencer, no se vuelve a inventar acá.
export function availabilityByPlatform(): Map<string, number> {
  const map = new Map<string, number>();
  for (const s of listPlatforms()) map.set(s.platform.trim().toUpperCase(), s.sellableCount);
  return map;
}

// CANVA, GEMINI AI PRO y YOUTUBE PREMIUM no tienen perfiles pre-cargados
// — se activan a mano tras cada pedido (YOUTUBE sobre la cuenta propia
// del cliente, con su correo y contraseña). Mismo chequeo para dos
// cosas: su sellableCount real es siempre 0 (sin este caso especial la
// web las mostraría como "sin stock" permanentemente), y el checkout
// exige el correo (y, para YOUTUBE, también la contraseña) — sin eso el
// pedido no tiene forma de completarse.
function isManualActivationPlatform(platform: string): boolean {
  return /canva|gemini|youtube/i.test(platform);
}
function requiresPasswordPlatform(platform: string): boolean {
  return /youtube/i.test(platform);
}

// YOUTUBE PREMIUM no es renovable — cada ciclo es una compra nueva (correo
// y contraseña otra vez), nunca una extensión de la cuenta anterior.
function isNonRenewablePlatform(platform: string): boolean {
  return /youtube/i.test(platform);
}

// 999 en vez de Infinity: esto viaja como JSON y JSON.stringify(Infinity)
// serializa a null, lo que volvería a mostrarlo como "sin stock".
export function availableFor(platform: string, stock: Map<string, number>): number {
  if (isManualActivationPlatform(platform)) return 999;
  return stock.get(platform.trim().toUpperCase()) ?? 0;
}

// Sin stock = no se vende ni se reserva: la tienda muestra «Subiendo stock»
// y el servidor rechaza la compra nueva por si alguien tenía la página
// abierta. Las renovaciones y los productos que no usan stock (CANVA, GEMINI,
// YOUTUBE: ver availableFor) no pasan por acá.
function noStockMessage(title: string): string {
  return "Estamos subiendo stock de " + title + ". Vuelve en un rato.";
}

// ─────────────────────────────────────────────────────────────
// COMBO ARMADO POR EL CLIENTE ("¿Quieres armar tu combo? ¡Hazlo!") —
// descuento por cantidad de productos distintos, no por catálogo fijo.
// ─────────────────────────────────────────────────────────────

// (reglas y meses en services/combo-plans.service.ts).

const MIN_CUSTOM_COMBO_ITEMS = 2;

// ─────────────────────────────────────────────────────────────
// TIENDA WEB (liordark.com) — el catálogo (/catalog, más abajo) es
// público a propósito; todo lo demás (comprar, Mis cuentas, Códigos,
// notificaciones) sigue detrás de sesión de cliente, como pidió el negocio.
// ─────────────────────────────────────────────────────────────

// «Contraseña» de la cuenta propia del cliente (YouTube Premium): se ve en
// el panel, así que nunca puede llevar HTML (< >) ni
// caracteres de control. Máximo 64.
const BAD_CLIENT_PASSWORD = "La contraseña no puede tener los símbolos < ni > y debe tener como máximo 64 caracteres.";
function isSafeClientPassword(v: unknown): boolean {
  const s = String(v);
  return s.length <= 64 && !/[<>\u0000-\u001f\u007f]/.test(s);
}

/** Cliente solo-correo (celular interno 000…): se avisa al bot para que NO le escriba por WhatsApp; todo va por correo y campanita. */
const emailOnlyFlag = (phone: string): { emailOnly?: true } => (isInternalPhone(phone) ? { emailOnly: true } : {});

const router = Router();

// ─────────────────────────────────────────────────────────────
// RENOVACIONES — PÚBLICO, sin sesión de cliente a propósito. Muchos
// clientes compraron por WhatsApp y nunca se registraron en la web, así
// que exigir login los dejaría afuera. El celular ya es la identidad que
// se usa en todo el negocio (WhatsApp, Accesos) — acá se reutiliza igual,
// nunca se expone contraseña, solo correo (para reconocer la cuenta) y
// precio (para saber cuánto pagar).
// ─────────────────────────────────────────────────────────────

// Con sesión y SOLO el celular de esa sesión: antes era público por
// ?phone= y cualquiera veía correos y vencimientos de otro (auditoría A2).
function sessionPhone(req: any): string {
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  return c ? normalizePeruPhone(c.phone) : "";
}

router.get("/renewals", requireCustomerSession, (req, res) => {
  const phone = sessionPhone(req).replace(/\D/g, "");
  if (phone.length < 9) {
    return res.status(401).json({ message: "Sesión inválida." });
  }

  const accounts = listRenewalAccountsByPhone(phone).map(a => ({
    ...a,
    daysLeft: daysLeft(a.expiresAt),
  }));

  res.json({ accounts });
});

// La tienda actual pide el correo ANTES de pagar (withEmail); esto solo lo
// ve una página que quedó abierta desde antes, que no tiene dónde escribirlo.
const NEED_EMAIL_MESSAGE = "Confirma tu correo con el código de 4 dígitos para continuar: ahí te llegan tus datos de acceso y los avisos. Si no ves dónde escribirlo, recarga la página (↻).";


// ── Saldo a favor en renovaciones ──
// Precio base de renovar una plataforma (el mismo que cobra el bot por la orden).
function renewalBasePrice(platform: string): number {
  const p = listCatalogProducts(false).find(x => x.platform.trim().toUpperCase() === platform.trim().toUpperCase());
  const n = Math.round(parseFloat(String(p?.price ?? "0").replace(",", ".")));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
const wantsCreditFlag = (v: unknown) => v !== false && v !== "false";
const last9Of = (p: string) => String(p || "").replace(/\D/g, "").slice(-9);
/** Cliente con sesión válida (o null). Para las páginas de link, que no exigen login. */
function sessionCustomerOrNull(req: any) {
  const id = customerIdFromRequest(req);
  const c = id ? findCustomerById(id) : null;
  if (!c || isCustomerSuspended(c) || isPhoneBlocked(c.phone)) return null;
  return c;
}
/** Crea la orden de renovación. Con sesión del mismo celular y saldo, el servidor decide:
 *  saldo ≥ precio → se paga entera con saldo; si no, saldo + Yape del resto. useCredit=false: todo Yape. */
async function createRenewalOrder(o: {
  phone: string; platform: string; clientEmail?: string | undefined; clientPassword?: string | undefined;
  profileId: number; customer?: { id: number; phone: string } | null | undefined; useCredit?: boolean | undefined;
}): Promise<{ status: number; body: any }> {
  const headers = { "x-dashboard-key": env.DASHBOARD_API_KEY };
  const mine = o.customer && last9Of(o.customer.phone) === last9Of(o.phone) ? o.customer : null;
  let creditUsed = 0;
  let planPrice: number | undefined;
  if (mine) {
    try { releaseCustomerHolds(mine.phone); } catch (err) { console.error("saldo (liberar):", err); }
    const saldo = o.useCredit === false ? 0 : availableCredit(mine.phone);
    const base = renewalBasePrice(o.platform);
    if (saldo > 0 && base > 0) {
      if (saldo + 0.001 >= base) {
        if (creditCheckoutLocks.has(mine.id)) return { status: 409, body: { message: "Tu pago con saldo ya se está procesando. Espera unos segundos." } };
        creditCheckoutLocks.add(mine.id);
        try {
          let out: { status: number; body: any } = { status: 500, body: {} };
          const fakeRes: any = {
            status(c: number) { out.status = c; return this; },
            json(b: any) { out.body = b; if (out.status === 500) out.status = 200; return this; },
          };
          await payCheckoutWithCredit(fakeRes, {
            customerId: mine.id, phone: mine.phone, platform: o.platform, plan: null, promoPrice: base,
            price: base, clientEmail: o.clientEmail, clientPassword: o.clientPassword, renewalProfileId: o.profileId,
          });
          return out;
        } finally { creditCheckoutLocks.delete(mine.id); }
      }
      const total = Math.max(Math.round((base - saldo) * 100) / 100, 1);
      creditUsed = Math.round((base - total) * 100) / 100;
      planPrice = total;
    }
  }
  try {
    const response = await axios.post(
      env.BOT_BASE_URL + "/api/web-orders",
      { phone: o.phone, platform: o.platform, clientEmail: o.clientEmail, clientPassword: o.clientPassword, isRenewal: true, ...emailOnlyFlag(o.phone),
        ...(planPrice !== undefined ? { planPrice } : {}) },
      { headers, timeout: 15_000 }
    );
    const orderName = String(response.data.orderName);
    setRenewalTarget(orderName, o.profileId);
    try { markRenewalOrderTime(orderName); } catch (err) { console.error("renewal_order_times:", err); }
    if (creditUsed > 0 && mine) {
      try { holdCredit(orderName, mine.phone, creditUsed); } catch (err) { console.error("saldo:", err); }
    }
    // Se guarda siempre (con sesión) para poder responderle si su monto ya venció.
    if (mine) { try { saveStoreWebOrder(orderName, mine.id); } catch (err) { console.error("store_web_orders:", err); } }
    return { status: 200, body: { orderName, amount: response.data.amount, expiresInMs: YAPE_PAY_WINDOW_MS, ...(creditUsed > 0 ? { creditUsed } : {}) } };
  } catch (err: any) {
    const message = err?.response?.data?.message || "No se pudo crear la orden. Intenta de nuevo.";
    return { status: err?.response?.status || 502, body: { message } };
  }
}

// Mis cuentas: saldo y precio para elegir cómo pagar una renovación.
router.get("/renewals/credit", requireCustomerSession, (req, res) => {
  const c = findCustomerById((req as RequestWithCustomer).customerId);
  if (!c) return res.status(401).json({ message: "Sesión inválida." });
  res.setHeader("Cache-Control", "no-store");
  const platform = String(req.query.platform ?? "").trim();
  res.json({ balance: Math.round(creditBalance(c.phone) * 100) / 100, base: platform ? renewalBasePrice(platform) : 0 });
});

router.post("/renewals/checkout", requireCustomerSession, async (req, res) => {
  // Normalizado ACÁ (con el "51" si hace falta) antes de mandarlo al bot —
  // si no, un cliente que tipeó su celular sin el prefijo terminaría con
  // una orden/perfil sin el prefijo, y WhatsApp nunca le llegaría el
  // mensaje de confirmación (la API de Meta exige el número completo).
  const phone          = sessionPhone(req);
  const platform       = req.body?.platform ? String(req.body.platform).trim() : undefined;
  const clientEmail    = cleanEmail(req.body?.clientEmail);
  if (req.body?.clientPassword && !isSafeClientPassword(req.body.clientPassword)) {
    return res.status(400).json({ message: BAD_CLIENT_PASSWORD });
  }
  const clientPassword = req.body?.clientPassword ? String(req.body.clientPassword) : undefined;
  // La cuenta exacta que tocó en «Mis cuentas» (puede tener varias de la misma plataforma).
  const accountEmail   = req.body?.accountEmail ? String(req.body.accountEmail).slice(0, 200) : undefined;
  const profileName    = req.body?.profileName ? String(req.body.profileName).slice(0, 80) : undefined;

  if (phone.length < 9 || !platform) {
    return res.status(400).json({ message: "Falta 'phone' o 'platform'." });
  }
  const renewer = findCustomerById((req as RequestWithCustomer).customerId);
  if (renewer && !hasUsableEmail(renewer)) {
    return res.status(409).json({ message: NEED_EMAIL_MESSAGE, needEmail: true });
  }

  if (isNonRenewablePlatform(platform)) {
    return res.status(400).json({ message: platform + " no es renovable — se compra nuevamente." });
  }

  // CANVA, GEMINI AI PRO y YOUTUBE PREMIUM se activan a mano con el correo
  // del cliente (YOUTUBE además con su contraseña) — igual que en una
  // compra nueva, sin eso el pedido llega sin forma de completarse.
  if (isManualActivationPlatform(platform) && !clientEmail) {
    return res.status(400).json({ message: "Falta el correo para activar " + platform + "." });
  }
  if (requiresPasswordPlatform(platform) && !clientPassword) {
    return res.status(400).json({ message: "Falta la contraseña para activar " + platform + "." });
  }

  // Nunca renovar algo que ese celular no tiene — evita que cualquiera
  // arme una orden de renovación con un platform inventado.
  const target = pickRenewalProfile(phone, platform, accountEmail, profileName);
  if (!target) {
    // Cuenta de un combo: se renueva el combo completo el día que vence.
    const inCombo = listAccountsByClientPhone(phone, { retailOnly: true }).some(a => a.platform.trim().toUpperCase() === platform.trim().toUpperCase() && (a.orderRef ?? "").startsWith("combo:"));
    if (inCombo) return res.status(409).json({ message: "Esta cuenta es parte de un combo: el combo se renueva completo con el botón «Renovar combo» de Mis cuentas, desde 10 días antes de que venza." });
    return res.status(404).json({ message: "No encontramos esa cuenta para este celular." });
  }

  // Ya vencida (el corte ya la quitó): toca comprar de nuevo. El mismo día
  // que vence solo se acepta donde los días se suman al instante (cerebro).
  if (!renewableToday(daysLeft(target.expiresAt), target.platform)) {
    return res.status(400).json({ message: "Esta cuenta ya venció — compra una cuenta nueva." });
  }

  const r = await createRenewalOrder({
    phone, platform, clientEmail, clientPassword, profileId: target.profileId,
    customer: findCustomerById((req as RequestWithCustomer).customerId), useCredit: wantsCreditFlag(req.body?.useCredit),
  });
  // Anuncios de Meta: solo lo que se paga por Yape (con saldo no entra dinero nuevo).
  const meta = r.status === 200 && !r.body?.paidWithCredit ? trackMetaOrder(req, String(r.body?.orderName || ""), r.body?.amount, [platform]) : undefined;
  res.status(r.status).json(meta ? { ...r.body, meta } : r.body);
});

// ─────────────────────────────────────────────────────────────
// RENOVAR DESDE EL CORREO — botón "Renovar ahora" del recordatorio de
// vencimiento (ver expiry-reminder.job.ts). El token ya trae celular +
// plataforma firmados (ver renewal-token.util.ts), así que esta página NO
// pide login — igual de público que /renewals/checkout, solo que acá no
// hace falta que el cliente tipee nada para identificarse.
// ─────────────────────────────────────────────────────────────

// ¿Se puede renovar con estos días? Vencida (corte hecho) nunca; el mismo día
// que vence solo en el cerebro, donde los días se suman al instante.
function renewableToday(left: number | null, platform: string): boolean {
  if (left === null || left < 0) return false;
  return left > 0 || isBrainPlatform(platform);
}

// Saldo a favor del cliente con sesión (solo si es el dueño de esa cuenta): lo ve la página del link.
function renewalCreditInfo(req: any, phone: string, platform: string): { creditBalance?: number; creditBase?: number } {
  const c = req ? sessionCustomerOrNull(req) : null;
  if (!c || last9Of(c.phone) !== last9Of(phone)) return {};
  const bal = Math.round(creditBalance(c.phone) * 100) / 100;
  const base = renewalBasePrice(platform);
  return bal > 0 && base > 0 ? { creditBalance: bal, creditBase: base } : {};
}

// Estado del monto de ESA orden: si ya se pagó gana el pago; si no, cuánto le queda
// (y payExpired cuando ya venció). Sin orden conocida, no dice nada.
function renewalOrderState(phone: string, platform: string, orderName: string): Record<string, unknown> {
  if (!orderName) return {};
  if (renewalOrderPaid(phone, platform, orderName)) return { orderPaid: true };
  const left = renewalOrderWindowMs(orderName);
  return left === null ? {} : { expiresInMs: left, payExpired: left <= 0 };
}

function renewalAccountInfo(phone: string, platform: string, req?: any, orderName = ""): any {
  const account = listRenewalAccountsByPhone(phone)
    .find(a => a.platform.trim().toUpperCase() === platform.trim().toUpperCase());
  if (!account) return null;

  const left = daysLeft(account.expiresAt);
  return {
    platform:    account.platform,
    platformTag: account.platformTag,
    price:       account.price,
    daysLeft:    left,
    needsEmail:    isManualActivationPlatform(account.platform),
    needsPassword: requiresPasswordPlatform(account.platform),
    // Mismo umbral que el checkout: el día que vence (o ya vencida) ya no
    // se puede renovar — el frontend muestra "comprar cuenta nueva" en vez
    // del formulario de renovación.
    canRenew: renewableToday(left, account.platform),
    renewalStatus: account.renewalStatus,
    ...renewalOrderState(phone, platform, orderName),
    ...renewalCreditInfo(req, phone, account.platform),
  };
}

async function renewalCheckout(
  phone: string, platform: string, clientEmail: string | undefined, clientPassword: string | undefined,
  credit?: { customer: { id: number; phone: string } | null; useCredit: boolean }
): Promise<{ status: number; body: any }> {
  if (isNonRenewablePlatform(platform)) {
    return { status: 400, body: { message: platform + " no es renovable — se compra nuevamente." } };
  }
  if (isManualActivationPlatform(platform) && !clientEmail) {
    return { status: 400, body: { message: "Falta el correo para activar " + platform + "." } };
  }
  if (requiresPasswordPlatform(platform) && !clientPassword) {
    return { status: 400, body: { message: "Falta la contraseña para activar " + platform + "." } };
  }

  const account = listRenewalAccountsByPhone(phone).find(a => a.platform.trim().toUpperCase() === platform.trim().toUpperCase());
  const target = pickRenewalProfile(phone, platform);
  if (!account || !target) {
    return { status: 404, body: { message: "Esa cuenta ya no está pendiente de renovar." } };
  }

  // Mismo criterio que /renewals/checkout.
  if (!renewableToday(daysLeft(target.expiresAt), target.platform)) {
    return { status: 400, body: { message: "Esta cuenta ya venció — compra una cuenta nueva." } };
  }
  // Ahora se puede renovar hasta 10 días antes: en las cuentas fuera del
  // cerebro el pago queda como «✅ Renueva» hasta el cambio de ciclo, así
  // que un segundo pago del mismo ciclo se perdería. En el cerebro cada pago
  // suma 30 días a la fecha del cliente, así que ahí sí se puede adelantar.
  if (!isBrainPlatform(platform) && !isManualActivationPlatform(platform)
      && account.renewalStatus === "yes" && paidRenewalRecently(phone, platform)) {
    return { status: 409, body: { message: "Ya pagaste la renovación de esta cuenta. Se aplica al vencer; no tienes que pagar otra vez. 🥭" } };
  }

  return createRenewalOrder({ phone, platform, clientEmail, clientPassword, profileId: target.profileId, customer: credit?.customer ?? null, useCredit: credit?.useCredit });
}

router.get("/renew/:token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const payload = verifyRenewalToken(req.params.token);
  if (!payload) {
    return res.status(410).json({ message: "Este link ya venció. Entra a liordark.com para renovar." });
  }

  const info = renewalAccountInfo(payload.phone, payload.platform, req, String(req.query?.order ?? ""));
  if (!info) {
    return res.status(404).json({ message: "Esa cuenta ya no está pendiente de renovar." });
  }
  res.json(info);
});

router.post("/renew/:token/checkout", async (req, res) => {
  const payload = verifyRenewalToken(req.params.token);
  if (!payload) {
    return res.status(410).json({ message: "Este link ya venció. Entra a liordark.com para renovar." });
  }

  const clientEmail    = cleanEmail(req.body?.clientEmail);
  if (req.body?.clientPassword && !isSafeClientPassword(req.body.clientPassword)) {
    return res.status(400).json({ message: BAD_CLIENT_PASSWORD });
  }
  const clientPassword = req.body?.clientPassword ? String(req.body.clientPassword) : undefined;
  const { status, body } = await renewalCheckout(payload.phone, payload.platform, clientEmail, clientPassword,
    { customer: sessionCustomerOrNull(req), useCredit: wantsCreditFlag(req.body?.useCredit) });
  res.status(status).json(body);
});

// RENOVAR DESDE EL SMS — mismo destino final (renovar.html), pero el SMS
// no tiene espacio para el token largo firmado del correo: en su lugar
// lleva un código corto que apunta a la fila con celular + plataforma(s)
// (ver sms-renewal-links.repository.ts). Un combo trae más de una
// plataforma en el mismo código — el cliente elige cuál renovar
// (respuesta con multi:true y la lista, en vez de una sola cuenta).
router.get("/renew-code/:code", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const link = findSmsRenewalLink(req.params.code);
  if (!link) {
    return res.status(410).json({ message: "Este link ya venció. Entra a liordark.com para renovar." });
  }

  if (link.platforms.length === 1) {
    const info = renewalAccountInfo(link.phone, link.platforms[0]!, req, String(req.query?.order ?? ""));
    if (!info) {
      return res.status(404).json({ message: "Esa cuenta ya no está pendiente de renovar." });
    }
    return res.json(info);
  }

  const accounts = link.platforms
    .map(p => renewalAccountInfo(link.phone, p, req, String(req.query?.order ?? "")))
    .filter((a): a is NonNullable<typeof a> => !!a);
  if (accounts.length === 0) {
    return res.status(404).json({ message: "Esas cuentas ya no están pendientes de renovar." });
  }
  res.json({ multi: true, accounts });
});

router.post("/renew-code/:code/checkout", async (req, res) => {
  const link = findSmsRenewalLink(req.params.code);
  if (!link) {
    return res.status(410).json({ message: "Este link ya venció. Entra a liordark.com para renovar." });
  }

  // Un solo código: se renueva directo (compatible con el link viejo,
  // que no mandaba "platform" porque solo había una opción posible).
  // Combo (2+ plataformas): el cliente elige cuál en la página, así que
  // acá hace falta que lo diga.
  const platform = link.platforms.length === 1
    ? link.platforms[0]!
    : String(req.body?.platform ?? "").trim();

  if (!link.platforms.some(p => p.trim().toUpperCase() === platform.trim().toUpperCase())) {
    return res.status(400).json({ message: "Elige una de las cuentas del link." });
  }

  const clientEmail    = cleanEmail(req.body?.clientEmail);
  if (req.body?.clientPassword && !isSafeClientPassword(req.body.clientPassword)) {
    return res.status(400).json({ message: BAD_CLIENT_PASSWORD });
  }
  const clientPassword = req.body?.clientPassword ? String(req.body.clientPassword) : undefined;
  const { status, body } = await renewalCheckout(link.phone, platform, clientEmail, clientPassword,
    { customer: sessionCustomerOrNull(req), useCredit: wantsCreditFlag(req.body?.useCredit) });
  res.status(status).json(body);
});

// ─────────────────────────────────────────────────────────────
// LINK DE PAGO DE RENOVACIÓN (💬 Reno-manual) — varias cuentas, un solo
// pago. Público como /renew-code (el código del link es la llave). Cada
// monto Yape reservado dura 5 min (igual que en el bot); si se vence sin
// pagar, el siguiente POST /order reserva uno nuevo. El link entero vale
// hasta la medianoche (hora Lima) del día en que se creó.
// ─────────────────────────────────────────────────────────────

const PAY_LINK_ORDER_TTL_MS = 5 * 60 * 1000;
// Margen para no mostrar un monto al que le quedan segundos — si quedan
// menos de 30s se reserva uno nuevo de una vez.
const PAY_LINK_ORDER_MIN_LEFT_MS = 30 * 1000;

type PayLinkView =
  | { status: number; error: string }
  | { status: 200; link: NonNullable<ReturnType<typeof findPayLink>>; states: ReturnType<typeof itemStates> };

function loadPayLink(code: string): PayLinkView {
  const link = findPayLink(code);
  if (!link) return { status: 404, error: "Este link no existe. Pídele uno nuevo a tu vendedor." };
  const states = itemStates(link).filter(s => s.valid);
  const allPaid = states.length > 0 && states.every(s => s.paid);
  if (!allPaid && isPayLinkExpired(link)) {
    return { status: 410, error: "Este link ya venció (era válido solo hasta la medianoche). Pídele uno nuevo a tu vendedor." };
  }
  if (states.length === 0) return { status: 410, error: "Estas cuentas ya no están pendientes de renovar." };
  return { status: 200, link, states };
}

function publicPayLinkBody(view: Extract<PayLinkView, { link: unknown }>, extra: Record<string, unknown> = {}) {
  const { link, states } = view;
  return {
    paid: states.every(s => s.paid),
    expiresAt: link.expiresAt,
    discountMin: MULTI_DISCOUNT_MIN, discountPct: MULTI_DISCOUNT_PCT,
    items: states.map(s => ({
      // Link abierto solo con el número (liordark.com/renovar): el nombre
      // del perfil va tapado, por si alguien prueba un número ajeno.
      key: s.key, kind: s.kind, label: s.label, profileName: link.origin === "self" ? maskName(s.profileName) : s.profileName,
      price: s.price, daysLeft: daysLeft(s.expiresAt), paid: s.paid,
      ...(s.change?.add.length ? { adds: s.change.add.map(a => a.label) } : {}),
    })),
    ...extra,
  };
}

function maskName(name: string): string {
  const n = String(name || "").trim();
  return n ? n.slice(0, 2) + "•••" : "";
}

// ─────────────────────────────────────────────────────────────
// RENOVAR CON UN SOLO LINK — liordark.com/renovar
// El mismo enlace para todos (difusión o SMS): el cliente escribe su
// celular y entra directo a su link de pago con TODAS sus cuentas que
// vencen en los próximos 10 días (se puede renovar desde 10 días antes;
// los días se suman a su fecha, no pierde nada). Mismo descuento por 2 o más y mismo pago Yape automático que el
// 💬 Reno-manual). Solo se muestra plataforma, días y precio — nunca
// correos ni contraseñas — y con límite de intentos por conexión.
// ─────────────────────────────────────────────────────────────
const SELF_RENEW_WINDOW_DAYS = RENEW_AHEAD_DAYS;
const renewLookupLimit = loginRateLimit("renew-lookup", 10, 10 * 60 * 1000);

router.post("/renew-lookup", renewLookupLimit, (req, res) => {
  const digits = String(req.body?.phone ?? "").replace(/\D/g, "");
  const last9 = digits.slice(-9);
  if (last9.length < 9 || !last9.startsWith("9")) {
    return res.status(400).json({ message: "Escribe tu número de celular (9 dígitos, empieza con 9)." });
  }
  const all = listPayLinkCandidates(last9, daysLeft);
  const soon = all.filter(c => {
    const left = daysLeft(c.expiresAt);
    return c.eligible && left !== null && left <= SELF_RENEW_WINDOW_DAYS;
  });
  if (soon.length === 0) {
    const alreadyPaid = all.some(c => c.reason === PAID_REASON);
    const later = all
      .filter(c => c.eligible)
      .map(c => daysLeft(c.expiresAt))
      .filter((d): d is number => d !== null && d > SELF_RENEW_WINDOW_DAYS)
      .sort((a, b) => a - b)[0];
    return res.status(404).json({
      message: alreadyPaid
        ? "Ya renovaste tus cuentas. ¡Gracias! 🥭"
        : later !== undefined
          ? `Tu cuenta vence en ${later} días. Podrás renovarla desde ${SELF_RENEW_WINDOW_DAYS} días antes de que venza. 🥭`
          : "No encontramos cuentas por renovar con ese número. Revisa que sea el número con el que compraste.",
    });
  }
  cleanOldPayLinks();
  const link = findOrCreateSelfPayLink("51" + last9, soon);
  res.json({ code: link.code });
});

// «Renovar combo» de Mis cuentas, antes de que venza: el mismo link de pago, solo
// con ese combo. Conserva sus cuentas (Spotify la renueva el dueño con el proveedor).
router.post("/renewals/combo", requireCustomerSession, (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  if (!hasUsableEmail(customer)) return res.status(409).json({ message: NEED_EMAIL_MESSAGE, needEmail: true });
  const key = "c:" + String(req.body?.key ?? "").slice(0, 120);
  const combo = listPayLinkCandidates(customer.phone, daysLeft).find(c => c.kind === "combo" && c.key === key);
  if (!combo) return res.status(404).json({ message: "No encontramos ese combo en tu cuenta." });
  const left = daysLeft(combo.expiresAt);
  if (combo.reason === PAID_REASON) return res.status(409).json({ message: "Ya pagaste la renovación de este combo. ¡Gracias! 🥭" });
  if (!combo.eligible || left === null || left > SELF_RENEW_WINDOW_DAYS) {
    return res.status(409).json({ message: left !== null && left > SELF_RENEW_WINDOW_DAYS
      ? `Podrás renovar tu combo desde ${SELF_RENEW_WINDOW_DAYS} días antes de que venza.`
      : "Este combo no se puede renovar por ahora: " + combo.reason.toLowerCase() + "." });
  }
  // Puede quitar o cambiar productos: el precio siempre lo calcula el servidor.
  const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).slice(0, 12).map(x => String(x).trim().toUpperCase()).filter(Boolean))];
  const stock = availabilityByPlatform(), promos = activePromoMap(), add = [];
  for (const platform of list(req.body?.add)) {
    const product = listCatalogProducts(true).find(p => p.platform.trim().toUpperCase() === platform);
    if (!product || isManualActivationPlatform(platform)) return res.status(409).json({ message: "Ese producto no se puede agregar al renovar." });
    if (availableFor(platform, stock) <= 0) return res.status(409).json({ message: noStockMessage(product.title), noStock: true });
    add.push({ platform, label: product.title, price: promos.get(platform)?.promoPrice ?? parseFloat(product.price) });
  }
  const changed = changeCombo(combo, list(req.body?.remove), add);
  if (!changed.ok) return res.status(409).json({ message: changed.message });
  if (req.body?.quote === true) {
    return res.json({ price: changed.combo.price, before: combo.price, sum: changed.sum.toFixed(2), pct: Math.round(changed.rate * 100), changed: changed.combo !== combo, oneMonth: combo.priceSource === "catalog_sum",
      items: (combo.parts ?? []).map(p => ({ platform: p.platform, label: p.label, price: p.price.toFixed(2) })) });
  }
  cleanOldPayLinks();
  res.json({ code: findOrCreateSelfPayLink(customer.phone, [changed.combo]).code });
});

// GET ?order=<orderName> → además dice si ESA orden ya se pagó (la página
// lo consulta cada 4s mientras muestra el monto).
router.get("/renew-pack/:code", (req, res) => {
  const view = loadPayLink(req.params.code);
  if (!("link" in view)) return res.status(view.status).json({ message: view.error });
  const order = String(req.query.order ?? "");
  res.json(publicPayLinkBody(view, order ? { orderPaid: isPayLinkOrderPaid(view.link.code, order) } : {}));
});

// POST { keys } → reserva (o reutiliza) el monto Yape para lo que el
// cliente marcó. Si cambia la selección se reserva otro monto; el anterior
// se vence solo en 5 min (el bot lo borra).
router.post("/renew-pack/:code/order", async (req, res) => {
  const view = loadPayLink(req.params.code);
  if (!("link" in view)) return res.status(view.status).json({ message: view.error });
  const { link, states } = view;

  const requested: string[] = Array.isArray(req.body?.keys) ? req.body.keys.map(String) : states.map(s => s.key);
  const chosen = states.filter(s => !s.paid && requested.includes(s.key));
  if (chosen.length === 0) {
    return res.json(publicPayLinkBody(view, { order: null }));
  }
  for (const a of chosen.flatMap(s => s.change?.add ?? [])) {
    if (availableFor(a.platform, availabilityByPlatform()) <= 0) return res.status(409).json({ message: noStockMessage(a.label), noStock: true });
  }
  const keys = chosen.map(s => s.key).sort();
  const pricing = priceSelection(chosen);

  const sameSelection = link.currentKeys.slice().sort().join("|") === keys.join("|");
  if (sameSelection && link.currentOrder && link.currentAmount && link.currentOrderAt
      && !isPayLinkOrderPaid(link.code, link.currentOrder)) {
    const expiresAtMs = new Date(link.currentOrderAt).getTime() + PAY_LINK_ORDER_TTL_MS;
    if (expiresAtMs - Date.now() > PAY_LINK_ORDER_MIN_LEFT_MS) {
      return res.json(publicPayLinkBody(view, { ...pricing, order: { name: link.currentOrder, amount: link.currentAmount, expiresAtMs } }));
    }
  }

  const label = ("RENOVACIÓN x" + chosen.length + ": " + chosen.map(c => c.label).join(" + ")).slice(0, 120);
  try {
    const response = await axios.post(
      env.BOT_BASE_URL + "/api/web-orders",
      {
        phone: link.clientPhone,
        ...emailOnlyFlag(link.clientPhone),
        isRenewal: true,
        renewalBundle: { platforms: chosen.flatMap(c => c.platforms), totalPrice: parseFloat(pricing.total), label },
      },
      { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 15_000 }
    );
    const orderName = String(response.data.orderName);
    const amount    = String(response.data.amount);
    setPayLinkOrder(link.code, orderName, amount, keys);
    res.json(publicPayLinkBody(view, { ...pricing, order: { name: orderName, amount, expiresAtMs: Date.now() + PAY_LINK_ORDER_TTL_MS } }));
  } catch (err: any) {
    const message = err?.response?.data?.message || "No se pudo generar el monto. Intenta de nuevo en unos segundos.";
    res.status(err?.response?.status === 422 ? 409 : 502).json({ message });
  }
});

// GET /api/store/tracking — ID de los píxeles de TikTok y Meta (o null). Público: la
// tienda lo carga solo si el admin lo configuró en el panel.
router.get("/tracking", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ tiktokPixelId: tiktokPixelId(), metaPixelId: metaPixelId() });
});

// GET /api/store/stock — SOLO «hay / no hay» por producto (nunca cantidades,
// ni cuentas): la tienda lo consulta cada pocos segundos para pasar una tarjeta
// a «Subiendo stock» (o devolverla a «Comprar») sin recargar la página.
router.get("/stock", (_req, res) => {
  const available = availabilityByPlatform();
  const products: Record<string, boolean> = {};
  for (const p of listCatalogProducts(true)) products[p.platform] = availableFor(p.platform, available) > 0;
  res.setHeader("Cache-Control", "no-store");
  res.json({ products });
});

// GET /api/store/catalog — productos + combos activos, con disponibilidad
// real (mismo dato que ya usa el bot) para que la web no venda algo que
// no se puede entregar. Solo un booleano `inStock`, nunca la cantidad. PÚBLICO a propósito — liordark.com ahora abre
// directo en el catálogo, sin pedir sesión; recién se exige login al
// intentar comprar (ver /checkout, /checkout de combo, etc. abajo).
export function publicCatalog() {
  const available = availabilityByPlatform();

  const promos = activePromoMap();
  const products = listCatalogProducts(true).map(p => {
    const plans = plansFor(p.platform);
    const pv = promos.get(p.platform.trim().toUpperCase());
    // Este catálogo lo puede leer cualquiera: nunca van los precios de mayorista.
    const { planPrices: _pp, wholesalePrice: _w, wholesaleFullPrice: _wf, ...pub } = p;
    return {
      ...pub,
      // Promo (solo plan de 1 mes). La tienda solo la muestra; el precio real lo recalcula /checkout.
      ...(pv ? { promo: { price: money(pv.promoPrice), mode: pv.mode, endsAt: pv.endsAt, ...(pv.mode === "stock" ? { left: Math.max(0, pv.stockTotal - pv.stockSold) } : {}) } } : {}),
      ...(plans ? {
        price: money(plans[0]!.price),
        plans: plans.map(pl => ({ months: pl.months, label: pl.label, price: money(pl.price) })),
      } : {}),
      inStock: availableFor(p.platform, available) > 0,
    };
  });

  const combos = listCombos(true).map(c => ({
    ...c,
    inStock: c.items.every(i => availableFor(i.platform, available) >= i.quantity),
  }));

  // Sin descuento en los combos de varios meses (los de 1 mes no cambian).
  return { products, combos, comboNoLongDiscount: comboNoDiscount(products.map(p => p.platform)), now: Date.now() };
}
router.get("/catalog", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(publicCatalog());
});

// GET /api/store/promo-timer.gif?c=<fin de la campaña en segundos> — reloj del correo de promos (público, sin datos de nadie).
router.get("/promo-timer.gif", (req, res) => {
  const endMs = Number(req.query.c) * 1000;
  const now = Date.now();
  res.setHeader("Content-Type", "image/gif");
  if (!Number.isFinite(endMs) || endMs <= now || endMs > now + 90 * 86400_000) {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.end(promoEndedGif());
    return;
  }
  res.setHeader("Cache-Control", "public, max-age=1");
  res.end(promoTimerGif(endMs, now));
});

// GET /api/store/payment-methods — QR de Yape, etc. PÚBLICO a propósito,
// igual que /catalog: no es sensible, y ahora también lo usa renovar.html
// (link del correo, sin sesión de cliente).
router.get("/payment-methods", (_req, res) => {
  res.json({ methods: listPaymentMethods().filter(m => m.active) });
});

// GET /api/store/recent-purchases — «movimiento» de la tienda: compras
// CONFIRMADAS de las últimas 72 h (máx. 20, la más nueva primero). PÚBLICO:
// solo { platformLabel, minutesAgo } — sin nombres, celulares, correos ni
// montos. Se guarda 60 s en memoria para no consultar la base en cada visita.
const RECENT_PURCHASES_TTL_MS = 60_000;
let recentPurchasesCache: { at: number; data: RecentPurchase[] } | null = null;
router.get("/recent-purchases", (_req, res) => {
  if (!recentPurchasesCache || Date.now() - recentPurchasesCache.at > RECENT_PURCHASES_TTL_MS) {
    let data: RecentPurchase[] = [];
    try { data = listRecentConfirmedPurchases(72, 20); } catch (err) { console.error("recent-purchases:", err); }
    recentPurchasesCache = { at: Date.now(), data };
  }
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json({ purchases: recentPurchasesCache.data });
});

// Link de venta: estado público (vencido/pagado/anulado), sin datos del pedido.
router.get("/sale-link-status/:code", (req, res) => {
  res.json(saleLinkStatus(String(req.params.code)));
});

// GET /api/store/reviews — reseñas PUBLICADAS (las aprueba el dueño en el
// panel). PÚBLICO: nombre, estrellas, texto y si es compra verificada; nunca
// el celular. 60 s en memoria (se limpia al publicar/ocultar en el panel).
const REVIEWS_TTL_MS = 60_000;
let reviewsCache: { at: number; data: unknown } | null = null;
export function invalidateStoreReviewsCache(): void { reviewsCache = null; }
export function publicReviews(): unknown {
  if (!reviewsCache || Date.now() - reviewsCache.at > REVIEWS_TTL_MS) {
    let data: unknown = { reviews: [], summary: { count: 0, avg: 0 }, sections: { reviewsEnabled: false, faqEnabled: false } };
    try {
      // Apagadas en el panel: ni reseñas ni contador (solo los interruptores).
      const sections = getStoreSections();
      data = {
        reviews: sections.reviewsEnabled ? listPublishedReviews(20).map(r => ({
          id: r.id, author: r.author, stars: r.stars, body: r.body,
          verified: r.source === "cliente", date: r.createdAt.slice(0, 10),
        })) : [],
        summary: sections.reviewsEnabled ? publishedReviewsSummary() : { count: 0, avg: 0 },
        sections,
      };
    } catch (err) { console.error("reviews:", err); }
    reviewsCache = { at: Date.now(), data };
  }
  return reviewsCache.data;
}
router.get("/reviews", (_req, res) => {
  const data = publicReviews();
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json(data);
});

// Manguito Pro sin sesión: planes a la venta y links compartidos.
router.use("/ai-public", manguitoPublicRoutes);
// Chat de Soporte con IA: abierto con o sin sesión (quien no puede entrar también necesita ayuda).
router.use("/support-ai", supportAiPublicRoutes);

// Manguito Pro (chat con Claude) — ver routes/manguito.routes.ts. Entra
// quien tiene sesión de la tienda o una key de un mayorista.
router.use("/ai", manguitoMaintenanceGate, requireAiUser, manguitoRoutes);

// ───────────────────────────────────────────────────────────
// COMPRA EN 1 PASO — sin cuenta, solo con correo. PÚBLICO a propósito (va antes
// de exigir sesión). Reglas de seguridad:
//  · El precio lo calcula el servidor (mismo /checkout); promos igual; el saldo NO aplica.
//  · Máx. 5 pedidos sin pagar por hora por IP y por correo.
//  · Correo NUEVO: se crea el cliente solo-correo (celular interno 000…, correo sin verificar)
//    y, al pagar, ESE navegador queda con sesión. Correo que YA existe: la compra se suma a ese
//    cliente, nunca se inicia sesión ni se muestra nada de otras compras.
//  · El navegador nunca ve el nombre del pedido (lleva el celular): usa un gid + secreto propio.
// ───────────────────────────────────────────────────────────
const GUEST_MAX_UNPAID_PER_HOUR = 5;
const GUEST_MAX_NEW_CUSTOMERS_PER_IP_DAY = 5;
const GUEST_TTL_HOURS = 48;

/** Cliente creado por «1 paso» que nunca llegó a recibir una cuenta ni a verificar su correo: sigue siendo «nuevo». */
function isUnclaimedGuestCustomer(c: Customer): boolean {
  if (!isInternalPhone(c.phone) || c.emailVerified) return false;
  const made = db.prepare(`SELECT 1 FROM guest_checkouts WHERE customer_id = ? AND created_new = 1 LIMIT 1`).get(c.id);
  // Con un pago de Manguito Pro ya es de alguien: adentro están su saldo y sus chats.
  return !!made && listAccountsByClientPhone(c.phone).length === 0 && !hasAnyPaidAiPurchase(c.id);
}

router.post("/guest/checkout", async (req, res) => {
  if (customerIdFromRequest(req)) {
    return res.status(409).json({ message: "Ya tienes sesión: compra desde tu cuenta.", hasSession: true });
  }
  const email = cleanEmail(req.body?.email)?.toLowerCase();
  if (!email) return res.status(400).json({ message: "Escribe un correo válido para enviarte tu cuenta." });
  const ip = clientIp(req);
  const lim = countUnpaidGuestOrders(ip, email);
  if (lim.byIp >= GUEST_MAX_UNPAID_PER_HOUR || lim.byEmail >= GUEST_MAX_UNPAID_PER_HOUR) {
    return res.status(429).json({ message: "Tienes varios pedidos sin pagar. Espera un rato o escríbenos desde Soporte." });
  }
  const existing = findCustomerByEmail(email);
  if (existing && (isCustomerSuspended(existing) || isPhoneBlocked(existing.phone))) {
    return res.status(403).json({ message: "No pudimos procesar tu compra. Escríbenos desde Soporte en la tienda." });
  }
  const ctx: GuestCheckoutCtx = {
    email, ip,
    async ensureCustomer() {
      if (existing) return { customer: existing, createdNew: isUnclaimedGuestCustomer(existing) };
      if (isPublicIp(ip) && isIpBlocked(ip)) {
        res.status(403).json({ message: "No se pueden crear cuentas nuevas desde esta conexión. Escríbenos desde Soporte en la tienda." });
        return null;
      }
      if (isPublicIp(ip) && countRegistrationsFromIp(ip) >= GUEST_MAX_NEW_CUSTOMERS_PER_IP_DAY) {
        res.status(429).json({ message: "Se hicieron demasiados pedidos nuevos desde esta conexión hoy. Inicia sesión o escríbenos desde Soporte." });
        return null;
      }
      try {
        const c = createCustomer(newPlaceholderPhone(), await hashPassword(crypto.randomBytes(18).toString("base64url")), "", true);
        db.prepare(`UPDATE customers SET pin_recovery = 'not_found' WHERE id = ?`).run(c.id); // no hay PIN que buscar
        const withEmail = setCustomerEmail(c.id, email) ?? c; // correo SIN verificar hasta que entre con código
        logRegistration(ip);
        emitDashboardEvent({ type: "customer_registered", phone: withEmail.phone, isGuest: true });
        return { customer: withEmail, createdNew: true };
      } catch (err) {
        console.error("compra 1 paso (crear cliente):", err);
        res.status(500).json({ message: "No pudimos preparar tu pedido ahora. Intenta de nuevo." });
        return null;
      }
    },
  };
  if (req.body?.ai) return guestAiCheckout(req, res, ctx);
  return runCheckout(req, res, null, ctx);
});

/** Manguito Pro sin sesión: el saldo queda en la cuenta de ese correo; para usarlo hay que entrar con él. */
async function guestAiCheckout(req: any, res: any, guest: GuestCheckoutCtx) {
  if (manguitoInMaintenance()) return res.status(503).json({ message: "Manguito Pro está en mantenimiento. Vuelve en un rato." });
  const kind = req.body.ai.kind === "images" ? "images" : "credits";
  const pack = Number(req.body.ai.pack);
  if (!Number.isInteger(pack) || pack < 0 || !aiPackExists(pack, kind)) return res.status(400).json({ message: "Ese paquete ya no existe. Recarga la página." });
  const got = await guest.ensureCustomer();
  if (!got) return;
  const r = await startAiPurchase(got.customer, pack, kind);
  if (!r.ok) return res.status(r.status).json({ message: r.message });
  const g = createGuestCheckout({ orderName: r.orderName, customerId: got.customer.id, createdNew: got.createdNew, email: guest.email, ip: guest.ip });
  res.json({ gid: g.gid, token: g.token, amount: r.amount, expiresInMs: r.expiresInMs, newCustomer: got.createdNew });
}

// POST /api/store/guest/status { gid, token } — ¿ya pagó? Devuelve SOLO la(s) cuenta(s) de ESE pedido.
// Para un correo nuevo, al pagar deja la sesión iniciada en este navegador (correo aún sin verificar).
router.post("/guest/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const g = findGuestCheckout(String(req.body?.gid ?? ""), String(req.body?.token ?? ""));
  if (!g) return res.status(404).json({ message: "Pedido no encontrado." });
  const ageH = (Date.now() - new Date(g.createdAt.replace(" ", "T") + "Z").getTime()) / 3600_000;
  if (!(ageH < GUEST_TTL_HOURS)) return res.status(410).json({ message: "Este pedido venció.", expired: true });
  // Gana el pago confirmado; si no hay pago y el monto ya venció, se avisa (200, no 410: el pedido sigue siendo suyo).
  if (!storeOrderPaymentStatus(g.orderName, g.customerId).paid && !aiPurchaseStatus(g.customerId, g.orderName).paid) {
    const left = payWindowLeftMs(g.createdAt);
    return res.json({ paid: false, expiresInMs: left, payExpired: left <= 0 });
  }
  const customer = findCustomerById(g.customerId);
  if (!customer) return res.status(404).json({ message: "Pedido no encontrado." });
  try { settleHold(g.orderName); } catch { /* sin saldo en este flujo */ }
  const accounts = listAccountsByClientPhone(customer.phone, { retailOnly: true })
    .filter(a => a.orderRef === g.orderName || a.orderRef === "combo:" + g.orderName)
    .map(a => ({ platform: a.platform, email: a.email, password: a.password, profileName: a.profileName, pin: a.pin, expiresAt: a.expiresAt, link: a.link }));
  // Si mientras tanto alguien confirmó ese correo con su código, la cuenta ya tiene dueño: que entre con él.
  const fresh = g.createdNew && !customer.emailVerified;
  let loggedIn = false;
  if (fresh && !isCustomerSuspended(customer) && !isPhoneBlocked(customer.phone)) {
    issueCustomerSession(req, res, customer.id);
    loggedIn = true;
  }
  res.json({ paid: true, accounts, loggedIn, existing: !fresh });
});

router.use(requireCustomerSession);

// Reseña del cliente (una por cliente; solo con alguna compra). Queda
// pendiente hasta que el dueño la publica en Configuración › Reseñas.
function hasPurchased(phone: string): boolean {
  try { return listAccountsByClientPhone(phone, { retailOnly: true }).length > 0 || listArchivedAccountsByPhone(phone).length > 0; }
  catch { return false; }
}
router.get("/my-review", (req, res) => {
  const customer = findCustomerById((req as unknown as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  const r = getCustomerReview(customer.id);
  res.json({
    canReview: getStoreSections().reviewsEnabled && hasPurchased(customer.phone),
    review: r ? { author: r.author, stars: r.stars, body: r.body, status: r.status } : null,
  });
});
const reviewLimit = loginRateLimit("store-review", 5, 60 * 60 * 1000);
router.post("/my-review", reviewLimit, (req, res) => {
  const customer = findCustomerById((req as unknown as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  if (!getStoreSections().reviewsEnabled) return res.status(403).json({ message: "Las reseñas no están disponibles por ahora." });
  if (!hasPurchased(customer.phone)) return res.status(403).json({ message: "Podrás dejar tu reseña después de tu primera compra." });
  const input = cleanReviewInput(req.body);
  if ("error" in input) return res.status(400).json({ message: input.error });
  const r = saveCustomerReview(customer.id, input.author, input.stars, input.body);
  emitDashboardEvent({ type: "review_pending" });
  res.json({ review: { author: r.author, stars: r.stars, body: r.body, status: r.status } });
});

// GET /api/store/orders/:orderName/status — ¿ya se confirmó el pago de MI
// pedido? Solo responde por pedidos hechos por este mismo cliente desde la
// tienda (ver store_web_orders); para cualquier otro, 404. Lo usa el
// checkout de una reserva sin stock para mostrar «¡Pago aprobado!» recién
// cuando el pago de esa orden está confirmado, nunca antes.
router.get("/orders/:orderName/status", (req, res) => {
  const customerId = (req as unknown as RequestWithCustomer).customerId;
  const orderName = String(req.params.orderName || "");
  if (!orderName || orderName.length > 80) return res.status(400).json({ message: "Pedido inválido." });
  const status = storeOrderPaymentStatus(orderName, customerId);
  if (!status.found) return res.status(404).json({ message: "Ese pedido no es de tu cuenta." });
  res.setHeader("Cache-Control", "no-store");
  if (status.paid) { try { settleHold(orderName); } catch (err) { console.error("saldo:", err); } } // saldo usado en esta orden
  if (status.paid) return res.json({ paid: true });
  const left = storeOrderPayWindowMs(orderName, customerId) ?? 0;
  res.json({ paid: false, expiresInMs: left, payExpired: left <= 0 });
});

// Link de venta: el pedido armado por el admin (solo si es de este cliente).
router.get("/sale-link/:code", (req, res) => {
  const data = saleLinkForCustomer(String(req.params.code), (req as unknown as RequestWithCustomer).customerId);
  if (!data) return res.status(404).json({ message: "Este link no es de tu cuenta." });
  res.json(data);
});

// ─────────────────────────────────────────────────────────────
// CÓDIGOS — el cliente ve, por cada cuenta suya, todos los códigos que
// llegaron en las últimas 24 h y toca «Actualizar» cuando quiera (sin límite
// por día). El cliente nunca elige qué se consulta ni a quién: solo el id de
// una cuenta que sea suya; el resto lo decide client-inbox.service.ts.
// ─────────────────────────────────────────────────────────────

router.get("/codes", (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  res.json({
    accounts: clientCodesAccounts(customer.phone).map(a => ({
      accountId: a.accountId, platform: a.platform, email: a.email, profileName: a.profileName || "", expiresAt: a.expiresAt,
      is2fa: getAccountCodeSource(a.accountId) === TOTP_SOURCE_ID,
      // Ozark: el cliente elige qué solicita (ver GET /codes/:accountId/options).
      needsOption: getAccountCodeSource(a.accountId) === OZARK_ID,
      maintenance: accountInMaintenance(a.accountId),
    })),
  });
});

/** La cuenta con códigos, solo si es de quien inició sesión. */
function ownCodesAccount(req: Request, res: Response): InboxAccount | null {
  res.setHeader("Cache-Control", "no-store");
  const customer = findCustomerById((req as unknown as RequestWithCustomer).customerId);
  if (!customer) { res.status(401).json({ message: "Sesión inválida." }); return null; }
  const account = clientCodesAccounts(customer.phone).find(a => a.accountId === Number(req.params.accountId));
  if (!account) { res.status(404).json({ message: "Esa cuenta no tiene códigos disponibles en tu perfil." }); return null; }
  return account;
}

router.get("/codes/:accountId/options", async (req, res) => {
  const account = ownCodesAccount(req, res);
  if (account) await sendCodeOptions(account, res);
});
router.get("/codes/:accountId/inbox", (req, res) => {
  const account = ownCodesAccount(req, res);
  if (account) res.json(clientInboxState(account));
});
router.post("/codes/:accountId/refresh", async (req, res) => {
  const account = ownCodesAccount(req, res);
  if (account) await refreshAndSend(account, req, res);
});
router.get("/codes/:accountId/mail/:mailId", (req, res) => {
  const account = ownCodesAccount(req, res);
  if (account) sendInboxMail(account, req, res);
});

// GET /api/store/dashboard — cuentas activas del cliente logueado, con
// días restantes. El checkout de la web hace polling acá para saber si
// ya le llegó la cuenta que acaba de pagar (no hay WhatsApp que le avise).
// Saldo a favor disponible (prorrateos) — la tienda lo usa para mostrar el
// precio con descuento en cada producto (diseño «billetera mango»).
router.get("/credit", (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  res.setHeader("Cache-Control", "no-store");
  res.json({ balance: availableCredit(customer.phone), total: Math.max(0, Math.round(creditBalance(customer.phone) * 100) / 100) });
});

router.get("/dashboard", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) {
    return res.status(401).json({ message: "Sesión inválida." });
  }

  // support: reporte abierto de esa cuenta (Mis cuentas la marca en rojo).
  // combo: las cuentas compradas juntas en un combo — se ven como combo y se
  // renuevan completas el día que vencen (compra nueva, credenciales nuevas).
  const all = listAccountsByClientPhone(customer.phone, { retailOnly: true });
  // Los productos del combo salen de combo_members (sobreviven al vencimiento):
  // los que ya no tienen cuenta activa se marcan vencidos.
  const norm = (x: string) => x.trim().toUpperCase();
  const members = listComboMembersByPhone(customer.phone);
  const combos = new Map<string, { platforms: string[]; expired: string[]; daysLeft: number | null }>();
  const activeByRef = new Map<string, Map<string, { name: string; left: number | null }>>();
  for (const a of all) {
    if (!a.orderRef || !a.orderRef.startsWith("combo:")) continue;
    const m = activeByRef.get(a.orderRef) ?? new Map();
    const left = daysLeft(a.expiresAt);
    const prev = m.get(norm(a.platform));
    if (!prev || (left !== null && (prev.left === null || left < prev.left))) m.set(norm(a.platform), { name: a.platform, left });
    activeByRef.set(a.orderRef, m);
  }
  for (const ref of new Set([...members.keys(), ...activeByRef.keys()])) {
    const act = activeByRef.get(ref) ?? new Map<string, { name: string; left: number | null }>();
    const keys = [...new Set([...(members.get(ref) ?? []), ...act.keys()])];
    const c = { platforms: [] as string[], expired: [] as string[], daysLeft: null as number | null };
    for (const k of keys) {
      const hit = act.get(k);
      c.platforms.push(hit ? hit.name : k);
      if (!hit) { c.expired.push(k); c.daysLeft = Math.min(c.daysLeft ?? 0, 0); continue; }
      if (hit.left !== null && (c.daysLeft === null || hit.left < c.daysLeft)) c.daysLeft = hit.left;
    }
    combos.set(ref, c);
  }
  // «Renovar combo» antes de que venza (conserva sus cuentas): precio, o si ya lo pagó.
  const early = new Map<string, { price?: string; paid?: boolean }>();
  if (activeByRef.size) for (const c of listPayLinkCandidates(customer.phone, daysLeft)) {
    if (c.kind !== "combo") continue;
    const left = daysLeft(c.expiresAt);
    if (c.reason === PAID_REASON) early.set("combo:" + c.key.slice(2), { paid: true });
    else if (c.eligible && left !== null && left <= SELF_RENEW_WINDOW_DAYS) early.set("combo:" + c.key.slice(2), { price: c.price });
  }
  const accounts = all.map(({ orderRef, ...a }) => {
    const open = findOpenTicketForAccount(customer.phone, a.platform, a.email);
    const combo = orderRef ? combos.get(orderRef) : undefined;
    return {
      ...a,
      daysLeft: daysLeft(a.expiresAt),
      support: open ? { id: open.id, status: open.status, problem: open.problem } : null,
      ...(combo && combo.platforms.length > 1 ? { combo: { key: orderRef!.slice(6), platforms: combo.platforms, expired: combo.expired, daysLeft: combo.daysLeft, renew: early.get(orderRef!) ?? null } } : {}),
    };
  });
  // Combos con TODOS sus productos vencidos: salen en «Vencidas» con «Renovar combo».
  const expiredCombos = [...combos.entries()]
    .filter(([ref, c]) => !activeByRef.has(ref) && c.platforms.length > 1
      // ya renovado: otro combo vigente cubre todos sus productos
      && ![...activeByRef.keys()].some(r2 => c.platforms.every(pl => (combos.get(r2)?.platforms ?? []).some(q => norm(q) === norm(pl)))))
    .map(([ref, c]) => ({ key: ref.slice(6), platforms: c.platforms }));

  // Vencidas — sin password, ver listArchivedAccountsByPhone.
  const expiredAccounts = listArchivedAccountsByPhone(customer.phone);

  const avail = availableCredit(customer.phone);
  res.json({ accounts, expiredAccounts, expiredCombos, credit: { balance: avail, reserved: Math.max(0, Math.round((creditBalance(customer.phone) - avail) * 100) / 100) } });
});

// ─────────────────────────────────────────────────────────────
// CORREO PARA AVISO DE VENCIMIENTO — banner al ingresar (si no tiene) y
// botón "Recordatorio de vencimiento" en Mis cuentas. GET lo consulta
// (para no volver a pedirlo si ya lo tiene), POST lo guarda/actualiza.
// ─────────────────────────────────────────────────────────────

router.get("/account/email", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) {
    return res.status(401).json({ message: "Sesión inválida." });
  }
  // dead: compró con un correo que no existe (rebotó) → la tienda le pide corregirlo.
  res.json({ email: customer.email, verified: hasUsableEmail(customer), dead: canSelfFixEmail(customer) });
});

const emailFixLimit = loginRateLimit("store-email-fix", 6, 60 * 60 * 1000);
router.post("/account/email/fix", emailFixLimit, async (req, res) => {
  const r = await fixEmailAndResend((req as unknown as RequestWithCustomer).customerId, req.body?.email, { by: "customer" });
  if (!r.ok) return res.status(r.status).json({ message: r.message });
  res.json({ ok: true, email: r.email });
});

// El correo ya no se guarda directo: se confirma con un código de 4 dígitos
// (POST /api/store/auth/email/send y /email/verify).
router.post("/account/email", (_req, res) => {
  res.status(410).json({ message: "Para guardar o cambiar tu correo te enviamos un código de 4 dígitos: recarga la página (↻) e inténtalo de nuevo." });
});

// Igual que generateExpiryNotifications en wholesaler.routes.ts — "cuenta por
// vencer" no tiene un evento propio, se genera acá mismo, de forma perezosa,
// cada vez que ESTE cliente pide sus notificaciones (mismo polling del front).
const EXPIRY_NOTIFY_DAYS = 1;

function generateExpiryNotificationsForCustomer(phone: string): void {
  notifyExpiringCombos(EXPIRY_NOTIFY_DAYS, phone);
  const expiring = listUnnotifiedExpiringClientsForCustomer(phone, EXPIRY_NOTIFY_DAYS);
  for (const c of expiring) {
    createCustomerNotification(phone, "expiring", c.platform, c.email);
    markExpiryNotified(c.profileId);
  }
}

/** Mismo criterio, pero para TODOS los clientes de una — job proactivo
 *  (ver runGenerateExpiryNotifications en index.ts) para que la campanita
 *  no dependa de que el cliente entre a la web a pedirla. */
export function generateExpiryNotificationsForAllCustomers(): void {
  notifyExpiringCombos(EXPIRY_NOTIFY_DAYS);
  const expiring = listAllUnnotifiedExpiringRetailClients(EXPIRY_NOTIFY_DAYS);
  for (const c of expiring) {
    createCustomerNotification(c.clientPhone, "expiring", c.platform, c.email);
    markExpiryNotified(c.profileId);
  }
}

// GET /api/store/notifications — campanita del topbar: solo avisos de
// cuenta nueva o renovada, para ESTE cliente logueado.
router.get("/notifications", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) {
    return res.status(401).json({ message: "Sesión inválida." });
  }

  generateExpiryNotificationsForCustomer(customer.phone);

  res.json({
    notifications: listCustomerNotifications(customer.phone),
    unreadCount:   countUnreadCustomerNotifications(customer.phone),
  });
});

// «Avísame cuando haya stock» — solo para productos del catálogo; máx 20 activos por cliente.
router.get("/stock-alerts", (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  res.json({ platforms: listActiveStockAlerts(customer.id), hasEmail: hasUsableEmail(customer) });
});

router.post("/stock-alerts", (req, res) => {
  const customer = findCustomerById((req as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  if (!hasUsableEmail(customer)) return res.status(409).json({ message: "Confirma tu correo para recibir el aviso.", needEmail: true });
  const platform = String(req.body?.platform ?? "").trim().toUpperCase();
  const product = listCatalogProducts(true).find(p => p.platform.trim().toUpperCase() === platform);
  if (!product) return res.status(404).json({ message: "Ese producto no existe." });
  if (availableFor(product.platform, availabilityByPlatform()) > 0) return res.status(409).json({ message: "¡Ya hay stock! Puedes comprarlo ahora.", inStock: true });
  if (addStockAlert(customer.id, product.platform) === "limit") {
    return res.status(409).json({ message: `Ya tienes ${MAX_ACTIVE_STOCK_ALERTS} avisos activos. Quita alguno para agregar otro.` });
  }
  res.json({ ok: true, platforms: listActiveStockAlerts(customer.id) });
});

router.delete("/stock-alerts/:platform", (req, res) => {
  const customer = findCustomerById((req as unknown as RequestWithCustomer).customerId);
  if (!customer) return res.status(401).json({ message: "Sesión inválida." });
  removeStockAlert(customer.id, String(req.params.platform ?? ""));
  res.json({ ok: true, platforms: listActiveStockAlerts(customer.id) });
});

// POST /api/store/notifications/read — marca todas las notificaciones
// como leídas (se llama al abrir la campanita).
router.post("/notifications/read", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) {
    return res.status(401).json({ message: "Sesión inválida." });
  }

  markAllCustomerNotificationsRead(customer.phone);
  res.json({ ok: true });
});

// POST /api/store/notifications/clear — tachito: borra todo el historial.
router.post("/notifications/clear", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) {
    return res.status(401).json({ message: "Sesión inválida." });
  }

  deleteAllCustomerNotifications(customer.phone);
  res.json({ ok: true });
});

// ── Pago total con saldo a favor ──
const creditCheckoutLocks = new Set<number>(); // un solo pago con saldo a la vez por cliente (doble clic / dos pestañas)

async function payCheckoutWithCredit(res: any, o: {
  customerId: number; phone: string; platform: string; plan: ReturnType<typeof planFor> | null;
  unitPlanPrice?: number | undefined; promoPrice?: number | undefined; price: number; clientEmail?: string | undefined; clientPassword?: string | undefined;
  renewalProfileId?: number | undefined; // renovación: cuenta exacta a la que se suman los días
}) {
  const headers = { "x-dashboard-key": env.DASHBOARD_API_KEY };
  // 1) El pedido se crea igual que para Yape (el bot calcula/valida).
  let orderName = "";
  try {
    const created = await axios.post(env.BOT_BASE_URL + "/api/web-orders", {
      phone: normalizePeruPhone(o.phone), ...emailOnlyFlag(o.phone),
      platform: o.platform, clientEmail: o.clientEmail, clientPassword: o.clientPassword,
      ...(o.renewalProfileId !== undefined ? { isRenewal: true } : {}),
      ...(o.plan ? { planPrice: o.unitPlanPrice, planMonths: o.plan.months } : o.promoPrice !== undefined ? { planPrice: o.promoPrice } : {}),
    }, { headers, timeout: 15_000 });
    orderName = String(created.data?.orderName || "");
  } catch (err: any) {
    return res.status(err?.response?.status || 502).json({ message: err?.response?.data?.message || "No se pudo crear la orden. Intenta de nuevo." });
  }
  if (!orderName) return res.status(502).json({ message: "No se pudo crear la orden. Intenta de nuevo." });
  if (o.renewalProfileId !== undefined) setRenewalTarget(orderName, o.renewalProfileId);
  const clearOrder = () => axios.post(env.BOT_BASE_URL + "/api/dashboard/orders/" + encodeURIComponent(orderName) + "/clear", {}, { headers, timeout: 10_000 }).catch(() => {});

  // 2) Descuento atómico (una sola vez por orden; revisa el saldo dentro de la transacción).
  let debit: "ok" | "dup" | "insufficient";
  try { debit = debitCreditForOrder(o.phone, orderName, o.price); } catch (err) { console.error("saldo (descuento):", err); debit = "insufficient"; }
  if (debit !== "ok") {
    await clearOrder();
    return res.status(409).json({ message: "Tu saldo cambió. Vuelve a intentar la compra." });
  }
  try { saveStoreWebOrder(orderName, o.customerId); } catch (err) { console.error("store_web_orders:", err); }

  // 3) Entrega inmediata por el mismo camino de un pago confirmado.
  let status = "";
  try {
    const r = await axios.post(env.BOT_BASE_URL + "/api/dashboard/orders/" + encodeURIComponent(orderName) + "/pay-with-credit", {}, { headers, timeout: 100_000 });
    status = String(r.data?.status || "");
  } catch (err: any) {
    const d = err?.response?.data;
    if (d && typeof d.status === "string") status = d.status;
    else if (err?.response) status = "failed"; // el bot respondió con error (ej. endpoint aún no desplegado): no entregó
    else {
      // Sin respuesta clara del bot: si la cuenta ya quedó entregada, todo bien; si no, NO se
      // devuelve a ciegas (podría estar entregándose): se informa que sigue en proceso.
      let delivered = false;
      try { delivered = isOrderDelivered(orderName); } catch { /* ignora */ }
      console.error("saldo total: sin respuesta del bot para " + orderName + (delivered ? " (ya entregada)" : " (en proceso)"));
      status = delivered ? "delivered" : "unknown";
      if (!delivered) { try { markCreditReview(orderName, o.phone, o.platform, o.price); } catch (e) { console.error("saldo (revisión):", e); } }
    }
  }

  if (status === "delivered" || status === "queued" || status === "unknown" || status === "duplicate") {
    if (o.renewalProfileId === undefined) { try { recordStoreSale([{ platform: o.platform }]); } catch (err) { console.error("promos stock:", err); } }
    return res.json({ orderName, amount: o.price.toFixed(2), paidWithCredit: true, creditUsed: o.price, ...(status === "unknown" ? { processing: true } : {}) });
  }

  // 4) No se pudo entregar (sin stock u otro fallo): el saldo vuelve solo y se avisa.
  let back = 0;
  try { back = refundCreditForOrder(orderName, status === "no_stock" ? "Devolución: producto sin stock" : "Devolución: la compra no se pudo entregar"); } catch (err) { console.error("saldo (devolución):", err); }
  if (back > 0) {
    try {
      createCustomerNotification(o.phone, "support_update", o.platform, "",
        "💰 No pudimos entregar tu " + (o.renewalProfileId !== undefined ? "renovación" : "compra") + " de " + o.platform + " con saldo (" + (status === "no_stock" ? "sin stock por ahora" : "hubo un problema") + "). Te devolvimos S/ " + back.toFixed(2) + " a tu saldo.");
    } catch (err) { console.error("saldo (aviso):", err); }
  }
  return res.status(409).json({
    message: status === "no_stock"
      ? "Este producto se quedó sin stock justo ahora. Te devolvimos tu saldo (S/ " + o.price.toFixed(2) + ")."
      : "No pudimos " + (o.renewalProfileId !== undefined ? "aplicar tu renovación" : "entregar tu compra") + ". Tu saldo fue devuelto.",
    noStock: status === "no_stock", creditRefunded: back,
  });
}

// POST /api/store/checkout — { platform } o { comboId } → reserva el
// monto único en el bot (mismo mecanismo que ya usa WhatsApp) y lo devuelve.
router.post("/checkout", async (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const found      = findCustomerById(customerId);
  if (!found) {
    return res.status(401).json({ message: "Sesión inválida." });
  }
  return runCheckout(req, res, found, null);
});

/** «Compra en 1 paso»: el pedido de alguien SIN sesión. El cliente se resuelve (o se crea) recién al final, con todo validado. */
type GuestCheckoutCtx = { email: string; ip: string; ensureCustomer: () => Promise<{ customer: Customer; createdNew: boolean } | null> };

async function runCheckout(req: any, res: any, customerArg: Customer | null, guest: GuestCheckoutCtx | null) {
  let customer: Customer = customerArg as Customer;
  let customerId = customer?.id ?? 0;
  // Desde ahora el correo es obligatorio para comprar (sin sesión, el correo se escribe en el mismo pago).
  if (!guest && !hasUsableEmail(customer)) {
    return res.status(409).json({ message: NEED_EMAIL_MESSAGE, needEmail: true });
  }

  const platform       = req.body?.platform ? String(req.body.platform).trim() : undefined;
  const comboId        = req.body?.comboId ? Number(req.body.comboId) : undefined;
  const clientEmail    = cleanEmail(req.body?.clientEmail);
  if (req.body?.clientPassword && !isSafeClientPassword(req.body.clientPassword)) {
    return res.status(400).json({ message: BAD_CLIENT_PASSWORD });
  }
  const clientPassword = req.body?.clientPassword ? String(req.body.clientPassword) : undefined;

  // Planes por meses (GEMINI): 1, 3, 6 o 12 meses — el precio sale del plan,
  // nunca del navegador.
  const planOptions = platform ? plansFor(platform) : null;
  const plan = platform && planOptions ? planFor(platform, req.body?.months ?? 1) : null;
  if (planOptions && !plan) {
    return res.status(400).json({ message: "Elige un plan válido (1, 3, 6 o 12 meses)." });
  }

  // Promo vigente (solo 1 mes, solo compra suelta): precio decidido acá.
  const promoMap = activePromoMap();
  const promo = platform && (!plan || plan.months === 1) ? promoMap.get(platform.trim().toUpperCase()) : undefined;
  const unitPlanPrice = plan ? (promo ? promo.promoPrice : plan.price) : undefined;

  // Combo armado por el cliente ("¿Quieres armar tu combo? ¡Hazlo!") —
  // lista de plataformas elegidas, sin id de catálogo. Se valida y se
  // calcula el precio ACÁ (el panel es la fuente real de precios), nunca
  // se confía en un total que mande el navegador.
  const rawCustomCombo: unknown[] | undefined = Array.isArray(req.body?.customComboPlatforms) ? req.body.customComboPlatforms : undefined;
  const customComboPlatforms: string[] | undefined = rawCustomCombo
    ? [...new Set(rawCustomCombo.map((p: unknown) => String(p).trim().toUpperCase()).filter((s: string) => s.length > 0))]
    : undefined;
  // Meses del combo entero y extras anuales (a precio normal, fuera del combo).
  const comboMonths = Number(req.body?.comboMonths ?? 1);
  const comboExtras: string[] = customComboPlatforms && Array.isArray(req.body?.comboExtras)
    ? [...new Set<string>(req.body.comboExtras.map((p: unknown) => String(p).trim().toUpperCase()).filter((s: string) => s.length > 0))]
    : [];
  const comboAll = customComboPlatforms ? [...customComboPlatforms, ...comboExtras] : undefined;

  if (!platform && !comboId && !customComboPlatforms) {
    return res.status(400).json({ message: "Falta 'platform', 'comboId' o 'customComboPlatforms'." });
  }
  // Sin sesión se compra TODO (planes por meses, combos armados y lo que se activa a mano): regla del
  // dueño (dic-2026), nadie pone un código para comprar. Solo cambia que el saldo a favor no aplica.

  // CANVA, GEMINI AI PRO y YOUTUBE PREMIUM se activan a mano con el correo
  // del cliente (YOUTUBE además con su contraseña) — sin eso el pedido
  // llega sin forma de completarse.
  if (platform && isManualActivationPlatform(platform) && !clientEmail) {
    return res.status(400).json({ message: "Falta el correo para activar " + platform + "." });
  }
  if (platform && requiresPasswordPlatform(platform) && !clientPassword) {
    return res.status(400).json({ message: "Falta la contraseña para activar " + platform + "." });
  }

  // Sin stock no se vende ni se reserva (defensa por si alguien tenía la
  // página abierta con el producto aún «Comprar»). Un pago YA hecho cuyo
  // stock se agotó después sigue como siempre: queda pendiente de cuenta
  // (lo maneja el bot, no esta ruta). CANVA/GEMINI/YOUTUBE no usan stock.
  const available = availabilityByPlatform();
  let customComboTotalPrice = 0;

  if (platform) {
    if (availableFor(platform, available) <= 0) {
      const prod = listCatalogProducts(true).find(p => p.platform.trim().toUpperCase() === platform.trim().toUpperCase());
      return res.status(409).json({ message: noStockMessage(prod?.title || platform), noStock: true });
    }
  } else if (comboId) {
    const combo = listCombos(true).find(c => c.id === comboId);
    if (!combo) {
      return res.status(404).json({ message: "Combo no encontrado." });
    }
    const inStock = combo.items.every(i => availableFor(i.platform, available) >= i.quantity);
    if (!inStock) {
      return res.status(409).json({ message: "Estamos subiendo stock de " + combo.name + ". Vuelve en un rato.", noStock: true });
    }
  } else if (customComboPlatforms && comboAll) {
    if (!COMBO_MONTHS.includes(comboMonths)) {
      return res.status(400).json({ message: "Elige un combo de 1, 3, 6 o 12 meses." });
    }
    if (comboExtras.some(p => customComboPlatforms.includes(p))) {
      return res.status(400).json({ message: "Un producto está en tu combo y también como extra. Quita uno de los dos." });
    }
    if (customComboPlatforms.length < MIN_CUSTOM_COMBO_ITEMS) {
      return res.status(400).json({ message: `Un combo armado necesita al menos ${MIN_CUSTOM_COMBO_ITEMS} productos.` });
    }
    // CANVA, GEMINI AI PRO y YOUTUBE PREMIUM dentro de un combo armado —
    // mismo correo (y, si incluye YOUTUBE, contraseña) que se les pide en
    // la compra suelta, acá para todo el combo de una vez.
    if (comboAll.some(isManualActivationPlatform) && !clientEmail) {
      return res.status(400).json({ message: "Falta el correo para activar las plataformas de tu combo." });
    }
    if (comboAll.some(requiresPasswordPlatform) && !clientPassword) {
      return res.status(400).json({ message: "Falta la contraseña para activar YouTube Premium en tu combo." });
    }
    const catalog = listCatalogProducts(true);
    const items: { platform: string; monthly: number }[] = [];
    for (const plat of comboAll) {
      const product = catalog.find(p => p.platform.trim().toUpperCase() === plat);
      if (!product) {
        return res.status(404).json({ message: "Producto no encontrado: " + plat });
      }
      if (availableFor(plat, available) <= 0) {
        return res.status(409).json({ message: noStockMessage(product.title), noStock: true });
      }
      if (!comboExtras.includes(plat)) items.push({ platform: plat, monthly: promoMap.get(plat)?.promoPrice ?? parseFloat(product.price) });
    }
    const priced = comboTotal(items, comboMonths, comboExtras);
    if (!priced.ok) {
      const title = catalog.find(p => p.platform.trim().toUpperCase() === priced.platform)?.title || priced.platform;
      return res.status(400).json({ message: title + " no tiene ese plan. Quítalo o elige otra duración." });
    }
    customComboTotalPrice = priced.total;
  }

  // Saldo a favor (prorrateos): se descuenta SOLO del precio de una plataforma suelta.
  // Regla del dueño (dic-2026): el saldo NUNCA aplica en combos (armados o de
  // catálogo); en renovaciones de una cuenta sí (ver createRenewalOrder). Si el saldo cubre todo se paga sin Yape; si no, el Yape necesita al menos S/ 1.
  let creditUsed = 0;
  let finalPlatformPrice: number | undefined;
  let fullCreditPrice: number | undefined;
  // Un pedido nuevo reemplaza a los anteriores sin pagar: su saldo apartado se
  // libera, así el cliente no pierde el saldo si vuelve a intentar la compra.
  if (!guest) { try { releaseCustomerHolds(customer.phone); } catch (err) { console.error("saldo (liberar):", err); } }
  // El cliente elige: useCredit === false = «Pagar todo con Yape» (el saldo no se toca ni se aparta).
  const wantsCredit = req.body?.useCredit !== false && req.body?.useCredit !== "false";
  const saldo = guest || !wantsCredit ? 0 : availableCredit(customer.phone); // el saldo NO aplica sin sesión
  if (saldo > 0 && platform && !comboId && !customComboPlatforms) {
    let base = 0;
    if (platform) {
      base = plan ? unitPlanPrice! : promo ? promo.promoPrice : Math.round(parseFloat(String(listCatalogProducts(true).find(p => p.platform.trim().toUpperCase() === platform.trim().toUpperCase())?.price ?? "0").replace(",", ".")) * 100) / 100;
    }
    if (Number.isFinite(base) && base > 0 && saldo + 0.001 >= base) {
      // El saldo cubre TODO: se paga sin Yape (el servidor decide, nunca el navegador).
      fullCreditPrice = Math.round(base * 100) / 100;
    } else if (Number.isFinite(base) && base > 0 && saldo > 0) {
      // Saldo parcial: se usa todo el saldo y el resto va por Yape. Solo el
      // mínimo técnico de Yape (S/ 1) puede subir lo que se paga por Yape.
      const total = Math.max(Math.round((base - saldo) * 100) / 100, 1);
      creditUsed = Math.round((base - total) * 100) / 100;
      finalPlatformPrice = total;
    }
  }

  // ── Compra pagada entera con saldo: pedido + descuento + entrega inmediata ──
  if (fullCreditPrice !== undefined && platform) {
    if (creditCheckoutLocks.has(customerId)) {
      return res.status(409).json({ message: "Tu compra con saldo ya se está procesando. Espera unos segundos." });
    }
    creditCheckoutLocks.add(customerId);
    try {
      return await payCheckoutWithCredit(res, {
        customerId, phone: customer.phone, platform, plan, unitPlanPrice, promoPrice: promo?.promoPrice,
        price: fullCreditPrice, clientEmail, clientPassword,
      });
    } finally {
      creditCheckoutLocks.delete(customerId);
    }
  }

  let guestNew = false;
  if (guest) {
    const got = await guest.ensureCustomer();
    if (!got) return; // ya respondió con su error
    customer = got.customer; customerId = customer.id; guestNew = got.createdNew;
  }

  try {
    // normalizePeruPhone por si el customer.phone quedó guardado sin el
    // "51" (cuenta creada antes del fix, o dato viejo) — igual que en
    // /renewals/checkout, evita mandar una orden sin el prefijo completo.
    const response = await axios.post(
      env.BOT_BASE_URL + "/api/web-orders",
      {
        phone: normalizePeruPhone(customer.phone),
        ...emailOnlyFlag(customer.phone),
        platform, comboId, clientEmail, clientPassword,
        ...(plan ? { planPrice: finalPlatformPrice ?? unitPlanPrice, planMonths: plan.months }
          : finalPlatformPrice !== undefined ? { planPrice: finalPlatformPrice }
          : promo ? { planPrice: promo.promoPrice } : {}),
        customCombo: customComboPlatforms && comboAll
          ? {
              platforms:  comboAll,
              totalPrice: customComboTotalPrice,
              comboName:  comboLabel(customComboPlatforms.length, comboMonths, comboExtras),
            }
          : undefined,
      },
      { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 15_000 }
    );
    if (plan && platform && response.data?.orderName) savePlanOrder(String(response.data.orderName), platform, plan.months);
    if (customComboPlatforms && response.data?.orderName) saveComboPlan(String(response.data.orderName), customComboPlatforms, comboMonths, comboExtras);
    // Si guardar el dueño del pedido falla, la compra sigue igual (solo no
    // se podrá mostrar «¡Pago aprobado!» para esa reserva).
    if (response.data?.orderName) {
      try {
        const soldItems = platform ? [{ platform }]
          : customComboPlatforms ? (comboMonths === 1 ? customComboPlatforms : []).map(pl => ({ platform: pl })) // promos: solo 1 mes
          : (listCombos(true).find(c => c.id === comboId)?.items ?? []).map(i => ({ platform: i.platform, qty: i.quantity }));
        recordStoreSale(soldItems);
      } catch (err) { console.error("promos stock:", err); }
      try { saveStoreWebOrder(String(response.data.orderName), customerId); } catch (err) { console.error("store_web_orders:", err); }
    }
    // Compra que vino de un link de venta: la orden queda ligada al link
    // (el panel lo marca «Pagado» cuando llega el Yape de esa orden).
    if (!guest && req.body?.saleLink && response.data?.orderName) {
      const sl = findSaleLink(String(req.body.saleLink));
      if (sl && sl.customerId === customerId && isSaleLinkUsable(saleLinkState(sl))) {
        addSaleLinkOrder(sl.code, String(response.data.orderName));
      }
    }
    if (creditUsed > 0 && response.data?.orderName) {
      try { holdCredit(String(response.data.orderName), customer.phone, creditUsed); } catch (err) { console.error("saldo:", err); }
    }
    const metaProducts = platform ? [platform]
      : comboAll ?? (listCombos(true).find(c => c.id === comboId)?.items ?? []).map(i => i.platform);
    const meta = trackMetaOrder(req, String(response.data?.orderName || ""), response.data?.amount, metaProducts);
    if (guest) {
      // Sin nombre de pedido (lleva el celular del cliente): el navegador recibe un id propio y un secreto.
      const g = createGuestCheckout({ orderName: String(response.data.orderName), customerId, createdNew: guestNew, email: guest.email, ip: guest.ip });
      return res.json({ gid: g.gid, token: g.token, amount: response.data.amount, expiresInMs: YAPE_PAY_WINDOW_MS, newCustomer: guestNew, ...(meta ? { meta } : {}) });
    }
    res.json({ orderName: response.data.orderName, amount: response.data.amount, expiresInMs: YAPE_PAY_WINDOW_MS, ...(creditUsed > 0 ? { creditUsed } : {}), ...(meta ? { meta } : {}) });
  } catch (err: any) {
    const message = err?.response?.data?.message || "No se pudo crear la orden. Intenta de nuevo.";
    res.status(err?.response?.status || 502).json({ message });
  }
}

// ─────────────────────────────────────────────────────────────
// SOPORTE — el asistente de la tienda es solo botones y no guarda ninguna
// conversación. Lo único que llega al panel (Soportes) es el reporte de
// una cuenta «sin suscripción», una vez por cuenta mientras siga abierto.
// El resto (no puedo ingresar, otro problema) va directo a WhatsApp.
// ─────────────────────────────────────────────────────────────

function requireStoreUser(req: any, res: any): { phone: string } | null {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = findCustomerById(customerId);
  if (!customer) { res.status(401).json({ message: "Sesión inválida." }); return null; }
  return { phone: customer.phone };
}

router.get("/support/accounts", (req, res) => {
  const who = requireStoreUser(req, res);
  if (!who) return;
  res.json({ accounts: listReportableAccounts(who.phone), reasons: CLIENT_REPORT_REASONS.map(r => ({ id: r.id, label: r.label })) });
});

// «Soporte» › Mis reportes: estado de cada reporte del cliente.
router.get("/support/tickets", (req, res) => {
  const who = requireStoreUser(req, res);
  if (!who) return;
  res.json({ tickets: listClientTicketViews(who.phone) });
});

router.post("/support/reports", (req, res) => {
  const who = requireStoreUser(req, res);
  if (!who) return;
  const platform = String(req.body?.platform ?? "").trim().slice(0, 60);
  const email    = String(req.body?.email ?? "").trim().slice(0, 200);
  if (!platform || !email) return res.status(400).json({ message: "Falta elegir la cuenta." });
  const reason = String(req.body?.reason ?? "nosub").trim().slice(0, 20);
  const result = reportClientProblem(who.phone, platform, email, reason);
  if (!result.ok) return res.status(result.status).json({ message: result.message });
  emitDashboardEvent({ type: "support_report", id: result.ticket.id, platform: result.ticket.platform });
  res.status(201).json({ ok: true, platformTag: result.ticket.platformTag, email: result.ticket.accountEmail });
});

// El chat ya no existe. Si alguien igual intenta escribir con enlaces o
// código (scripts del atacante), se trata como ataque.
router.use("/chat", (req, res) => {
  const customerId = (req as RequestWithCustomer).customerId;
  const customer   = customerId ? findCustomerById(customerId) : null;
  const raw = String(req.body?.text ?? "").slice(0, 5000);
  const suspicious = raw ? suspiciousReason(raw) : null;
  if (customer && suspicious) {
    autoBlockCustomer(customer.phone, clientIp(req), suspicious, raw);
    res.clearCookie(CUSTOMER_SESSION_COOKIE);
    return res.status(403).json({ message: "Por seguridad cerramos tu sesión. Escríbenos por WhatsApp al +51 963 081 436.", blocked: true });
  }
  res.status(410).json({ message: "El chat ya no está disponible. Usa «Soporte» o escríbenos por WhatsApp al +51 963 081 436." });
});

export default router;
