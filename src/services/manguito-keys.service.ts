import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env";
import { db } from "../db/db";
import {
  createKey, findKey, getKey, keyIdentity, listKeys, normalizeKey, rotateKey, setKeyLabel, setKeyStatus, touchKeyLogin, setKeyMode,
  ADMIN_OWNER, listAdminKeys, isBlocked, setBlocked, blockedIdentities, keysByPhone, setKeyMeta,
  type AiKey,
} from "../db/manguito-keys.repository";
import { createAiPurchase, markAiPurchasePaid, wallet, countConversations, zeroWallet, refundQuote, recordRefund, type RefundQuote } from "../db/manguito.repository";
import { applyWholesalerCreditChange, hasRecentLedgerEntry } from "../db/wholesaler-credit.repository";
import { requireCustomerSession, type RequestWithCustomer } from "./customer-auth.service";
import { findCustomerById, findCustomerByPhone } from "../db/customer.repository";
import { normalizePeruPhone } from "../utils/phone.util";
import { storeConfig, isAiConfigured, WHOLESALE_DISCOUNT } from "./manguito.service";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — keys de mayoristas.
// · El mayorista compra una key con su saldo (precio mayorista del plan
//   paquete de créditos, mismo precio que en la tienda) y se la da a su cliente. Cada key es un
//   saldo de créditos sin vencimiento ni límites por horas; se recarga.
//   (El plan mensual se retiró en nov-2026: pasó a créditos.)
// · El cliente entra en liordark.com/manguito/ con la key: queda una sesión
//   (cookie firmada con la key). Si el mayorista cambia la key, esa sesión
//   deja de valer y el cliente pone la nueva; su historial sigue igual.
// · Dada de baja: no entra; sus conversaciones quedan guardadas.
// ─────────────────────────────────────────────────────────────

export const REVOKED_MSG = "Tu acceso a Manguito Pro fue retirado. Escríbenos si crees que es un error.";

export const KEY_COOKIE = "mg_key_session";
const KEY_SESSION_DAYS = 180;

export type AiUser = { id: number; phone: string; keyId: number | null };

function sign(k: AiKey): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(`mgkey.${k.id}.${k.key}`).digest("hex");
}

type KeySession = { ok: true; key: AiKey } | { ok: false; code: "key_off" | "key_changed"; message: string } | null;

/** Lee la cookie de key: la key vigente, o por qué ya no vale (null si no hay). */
export function keySessionOf(token: unknown): KeySession {
  const [idStr, sig] = String(token ?? "").split(".");
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0 || !sig) return null;
  const k = getKey(id);
  if (!k) return null;
  const expected = sign(k);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, code: "key_changed", message: "Tu key cambió. Ingresa la nueva key que te dio tu proveedor." };
  }
  if (k.status !== "active") return { ok: false, code: "key_off", message: "Tu acceso fue dado de baja. Pídele una key nueva a quien te dio Manguito Pro." };
  return { ok: true, key: k };
}

function setKeyCookie(res: Response, k: AiKey): void {
  res.cookie(KEY_COOKIE, `${k.id}.${sign(k)}`, {
    httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax", path: "/",
    maxAge: KEY_SESSION_DAYS * 24 * 3600e3,
  });
}
export function clearKeyCookie(res: Response): void {
  res.clearCookie(KEY_COOKIE, { path: "/" });
}

/** Entrar con una key (liordark.com/manguito/). */
export function loginWithKey(raw: unknown, res: Response): { ok: true } | { ok: false; status: number; message: string } {
  const k = findKey(normalizeKey(raw));
  if (!k) return { ok: false, status: 401, message: "Esa key no existe. Revísala (son 12 letras y números) o pídela otra vez." };
  if (k.status !== "active") return { ok: false, status: 403, message: "Esta key fue dada de baja. Pídele una nueva a quien te dio Manguito Pro." };
  if (isBlocked(keyIdentity(k.id))) return { ok: false, status: 403, message: REVOKED_MSG };
  touchKeyLogin(k.id);
  setKeyCookie(res, k);
  return { ok: true };
}

/** /api/store/ai: entra quien tiene una key válida o una sesión de la tienda.
 *  Si hay key, manda la key (el cliente la puso a propósito en este equipo). */
export function requireAiUser(req: Request, res: Response, next: NextFunction): void {
  const ks = keySessionOf(req.cookies?.[KEY_COOKIE]);
  if (ks && ks.ok && isBlocked(keyIdentity(ks.key.id))) {
    // Acceso retirado: la cookie se queda (si lo restauran, sigue entrando).
    if (!req.cookies?.ldp_customer_session) { res.status(403).json({ code: "key_off", message: REVOKED_MSG }); return; }
  } else if (ks && ks.ok) {
    (req as any).aiUser = { id: keyIdentity(ks.key.id), phone: "", keyId: ks.key.id } satisfies AiUser;
    next();
    return;
  }
  if (ks && !ks.ok) {
    clearKeyCookie(res);
    // Si además tiene cuenta en la tienda, sigue con esa.
    if (!req.cookies?.ldp_customer_session) { res.status(401).json({ code: ks.code, message: ks.message }); return; }
  }
  requireCustomerSession(req, res, () => {
    const c = findCustomerById((req as RequestWithCustomer).customerId);
    if (c && isBlocked(c.id)) { res.status(403).json({ code: "key_off", message: REVOKED_MSG }); return; }
    (req as any).aiUser = { id: c!.id, phone: c!.phone, keyId: null } satisfies AiUser;
    next();
  });
}

// ── Para el mayorista ──

/** Lo que el mayorista puede venderle a su cliente: paquetes de créditos —
 *  los precios de la tienda con su descuento de mayorista. */
export function keyOffer() {
  const s = storeConfig();
  const price = (soles: number) => Math.max(1, Math.round((soles - WHOLESALE_DISCOUNT) * 100) / 100);
  const packs = s.packs.map(p => ({ priceSoles: price(p.priceSoles), usd: p.usd }));
  return {
    available: isAiConfigured() && packs.length > 0,
    packs,
    fromSoles: packs.length ? Math.min(...packs.map(p => p.priceSoles)) : 0,
  };
}

export type KeyChoice = { pack: number };
export function parseChoice(body: any): KeyChoice {
  return { pack: Math.max(0, Math.floor(Number(body?.pack) || 0)) };
}

class KeyError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Cobra del saldo el paquete elegido y se lo da a la key (todo o nada). */
function chargeAndGrant(wholesalerId: number, k: AiKey, ref: string, choice: KeyChoice): number {
  const offer = keyOffer();
  if (!offer.available) throw new KeyError(409, "Manguito Pro no está disponible en este momento.");
  const p = offer.packs[choice.pack];
  if (!p) throw new KeyError(400, "Ese paquete de créditos ya no existe. Recarga la página.");
  const priceSoles = p.priceSoles, usd = p.usd;
  const cents = Math.round(priceSoles * 100);
  const d = applyWholesalerCreditChange(wholesalerId, -cents, "manguito_key", ref, "system");
  if (!d.ok) throw new KeyError(402, d.error === "Saldo insuficiente." ? `Saldo insuficiente: cuesta S/ ${priceSoles.toFixed(2)}. Recarga tu saldo.` : d.error);
  const orderName = `key-${k.id}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  createAiPurchase({ customerId: keyIdentity(k.id), orderName, kind: "credits", amountSoles: priceSoles.toFixed(2), usd });
  markAiPurchasePaid(orderName);
  setKeyMode(k.id, "credits");
  return d.newBalanceCents;
}

type KeyResult = { ok: true; key: ReturnType<typeof keyView>; balanceCents?: number } | { ok: false; status: number; message: string };

function run(fn: () => KeyResult): KeyResult {
  try { return fn(); }
  catch (err) {
    if (err instanceof KeyError) return { ok: false, status: err.status, message: err.message };
    throw err;
  }
}

const cleanLabel = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

export function buyKey(wholesalerId: number, label: unknown, choice: KeyChoice): KeyResult {
  if (hasRecentLedgerEntry(wholesalerId, "manguito_key", `mgkey:new:${wholesalerId}:`, 4)) {
    return { ok: false, status: 429, message: "Espera un momento: ya se está creando una key." };
  }
  return run(() => db.transaction(() => {
    const k = createKey(wholesalerId, cleanLabel(label));
    const balanceCents = chargeAndGrant(wholesalerId, k, `mgkey:new:${wholesalerId}:${k.id}`, choice);
    return { ok: true as const, key: keyView(getKey(k.id)!), balanceCents };
  })());
}

function ownKey(wholesalerId: number, id: number): AiKey {
  const k = getKey(id);
  if (!k || k.wholesalerId !== wholesalerId) throw new KeyError(404, "Esa key no existe.");
  return k;
}

export function renewKey(wholesalerId: number, id: number, body: unknown): KeyResult {
  return run(() => db.transaction(() => {
    const k = ownKey(wholesalerId, id);
    if (hasRecentLedgerEntry(wholesalerId, "manguito_key", `mgkey:renew:${k.id}:`, 4)) throw new KeyError(429, "Ya se renovó hace un momento.");
    const choice = parseChoice(body);
    const balanceCents = chargeAndGrant(wholesalerId, k, `mgkey:renew:${k.id}:${Date.now()}`, choice);
    if (k.status !== "active") setKeyStatus(k.id, "active");
    return { ok: true as const, key: keyView(getKey(k.id)!), balanceCents };
  })());
}

export function changeKey(wholesalerId: number, id: number): KeyResult {
  return run(() => { ownKey(wholesalerId, id); return { ok: true, key: keyView(rotateKey(id)!) }; });
}

export function setKeyActive(wholesalerId: number, id: number, active: boolean): KeyResult {
  return run(() => { ownKey(wholesalerId, id); setKeyStatus(id, active ? "active" : "off"); return { ok: true, key: keyView(getKey(id)!) }; });
}

export function renameKey(wholesalerId: number, id: number, label: unknown): KeyResult {
  return run(() => { ownKey(wholesalerId, id); setKeyLabel(id, cleanLabel(label)); return { ok: true, key: keyView(getKey(id)!) }; });
}

/** Lo que ve el mayorista de cada key (incluye la key para dársela a su cliente). */
export function keyView(k: AiKey) {
  const who = keyIdentity(k.id);
  const w = wallet(who);
  return {
    id: k.id, key: k.key, label: k.label, status: k.status, mode: k.mode, blocked: isBlocked(who),
    saleSoles: k.saleSoles, phoneTail: k.phone.slice(-3),
    credits: Math.round(Math.max(0, w.credits) * 100) / 100,
    conversations: countConversations(who), lastLoginAt: k.lastLoginAt, createdAt: k.createdAt,
  };
}

export function wholesalerKeys(wholesalerId: number) {
  return listKeys(wholesalerId).map(keyView);
}


// ── Para el dueño (panel › Configuración › Manguito Pro) ──
// Mismas keys y mismo login que las de mayoristas, con dueño = 0 (sin mayorista).
// No cobran saldo de nadie: la venta queda en el historial como compra de créditos.

function adminKey(id: number): AiKey {
  const k = getKey(id);
  if (!k || k.wholesalerId !== ADMIN_OWNER) throw new KeyError(404, "Esa key no existe.");
  return k;
}

/** Créditos y monto cobrado: de un paquete del catálogo (precio de tienda) o a mano. */
function adminAmounts(body: any): { usd: number; soles: string } {
  if (body?.pack !== undefined && body?.pack !== null && body?.pack !== "") {
    const p = storeConfig().packs[Math.floor(Number(body.pack))];
    if (!p) throw new KeyError(400, "Ese paquete de créditos ya no existe. Recarga la página.");
    return { usd: p.usd, soles: String(p.priceSoles) };
  }
  const usd = Math.round(Number(String(body?.usd ?? "").replace(",", ".")) * 100) / 100;
  if (!(usd > 0 && usd <= 1000)) throw new KeyError(400, "Pon el saldo (S/ 0.01 a 1000) o elige un paquete.");
  const raw = String(body?.soles ?? "").replace(",", ".").trim();
  const n = raw === "" ? 0 : Number(raw);
  if (!(n >= 0 && n <= 100000)) throw new KeyError(400, "El monto cobrado no es válido.");
  return { usd, soles: n.toFixed(2).replace(/\.00$/, "") };
}

function grantAdmin(k: AiKey, a: { usd: number; soles: string }): void {
  const orderName = `key-${k.id}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  createAiPurchase({ customerId: keyIdentity(k.id), orderName, kind: "credits", amountSoles: a.soles, usd: a.usd });
  markAiPurchasePaid(orderName);
  setKeyMode(k.id, "credits");
}

export function adminKeys() { return listAdminKeys().map(keyView); }

export function adminCreateKey(body: any): KeyResult {
  return run(() => db.transaction(() => {
    const a = adminAmounts(body);
    const phone = body?.phone ? normalizePeruPhone(String(body.phone)) : "";
    const k = createKey(ADMIN_OWNER, cleanLabel(body?.label));
    setKeyMeta(k.id, a.soles === "0" ? "" : a.soles, phone);
    grantAdmin(k, a);
    return { ok: true as const, key: keyView(getKey(k.id)!) };
  })());
}

export function adminRechargeKey(id: number, body: any): KeyResult {
  return run(() => db.transaction(() => {
    const k = adminKey(id);
    grantAdmin(k, adminAmounts(body));
    return { ok: true as const, key: keyView(getKey(id)!) };
  })());
}

export function adminRotateKey(id: number): KeyResult {
  return run(() => { adminKey(id); return { ok: true, key: keyView(rotateKey(id)!) }; });
}

/** Retirar/restaurar el acceso de una key (id > 0) o de un cliente por celular. */
export function setAccess(target: { keyId?: number | undefined; phone?: string | undefined }, allowed: boolean, zero = false): { ok: true } | { ok: false; status: number; message: string } {
  const ids: number[] = [];
  if (target.keyId) {
    const k = getKey(Number(target.keyId));
    if (!k) return { ok: false, status: 404, message: "Esa key no existe." };
    ids.push(keyIdentity(k.id));
  } else {
    const phone = normalizePeruPhone(String(target.phone || ""));
    const c = phone ? findCustomerByPhone(phone) : null;
    if (!c) return { ok: false, status: 404, message: "No hay un cliente con ese celular en la tienda." };
    ids.push(c.id);
    for (const k of keysByPhone(phone)) ids.push(keyIdentity(k.id));
  }
  db.transaction(() => {
    for (const id of ids) {
      setBlocked(id, !allowed);
      if (!allowed && zero) zeroWallet(id, "retiro");
    }
  })();
  return { ok: true };
}

/** Lista de accesos retirados, para el panel. */
export function revokedList() {
  return blockedIdentities().map(id => {
    if (id < 0) { const k = getKey(-id); return { id, keyId: -id, name: `🔑 ${k?.label || "Key #" + -id}` }; }
    const c = findCustomerById(id);
    return { id, phone: c?.phone || "", name: c?.phone || `Cliente #${id}` };
  });
}

/** Reembolso proporcional: cálculo (para mostrarlo antes de confirmar). customerId negativo = key. */
export function refundPreview(customerId: number): { ok: true; quote: RefundQuote } | { ok: false; status: number; message: string } {
  if (!Number.isInteger(customerId) || customerId === 0) return { ok: false, status: 400, message: "Cliente inválido." };
  if (customerId < 0 ? !getKey(-customerId) : !findCustomerById(customerId)) return { ok: false, status: 404, message: "Ese cliente ya no existe." };
  return { ok: true, quote: refundQuote(customerId) };
}

/** Confirma el reembolso: quita el acceso, deja el saldo en 0 y lo anota. El dinero lo devuelve el dueño por Yape. */
export function refundCustomer(customerId: number): { ok: true; quote: RefundQuote } | { ok: false; status: number; message: string } {
  const p = refundPreview(customerId);
  if (!p.ok) return p;
  const target = customerId < 0 ? { keyId: -customerId } : { phone: findCustomerById(customerId)!.phone };
  db.transaction(() => {
    const r = setAccess(target, false, false);
    if (!r.ok) throw new Error(r.message);
    zeroWallet(customerId, "reembolso");
    recordRefund(customerId, p.quote);
  })();
  return p;
}
