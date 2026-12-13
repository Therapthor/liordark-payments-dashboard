import crypto, { randomInt } from "crypto";
import bcrypt from "bcryptjs";
import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env";
import { findCustomerById, isCustomerSuspended } from "../db/customer.repository";
import { isPhoneBlocked, customerSessionsValidAfter } from "../db/security.repository";
import { clientIp } from "./security.service";

// ─────────────────────────────────────────────────────────────
// SESIÓN DE CLIENTE (tienda web) — mismo patrón de token firmado que
// auth.service.ts (admin), pero acá el token lleva el customerId, porque
// hay muchas cuentas de cliente en vez de una sola contraseña compartida.
// ─────────────────────────────────────────────────────────────

export const CUSTOMER_SESSION_COOKIE = "ldp_customer_session";
/** Cookie del «dispositivo»: un id al azar que solo este navegador conoce. */
export const CUSTOMER_DEVICE_COOKIE = "ldp_dev";
const LEGACY_TTL_MS  = 30 * 24 * 60 * 60 * 1000; // sesiones antiguas (sin dispositivo): 30 días
const SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000; // sesión ligada a dispositivo y red: 180 días
const DEVICE_TTL_MS  = 400 * 24 * 60 * 60 * 1000; // lo máximo que aceptan los navegadores
const BCRYPT_ROUNDS  = 10;

function sign(payload: string): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(payload).digest("hex");
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{20,64}$/;
const deviceHash = (dev: string) => sign("dev|" + dev).slice(0, 16);

/**
 * «Red» del cliente: IPv4 → los 3 primeros números (/24); IPv6 → los 3 primeros
 * grupos (/48). Los datos móviles cambian de IP seguido pero casi siempre dentro
 * del mismo bloque, así que el bloque (y no la IP exacta) evita pedir el código
 * cada vez que el celular salta de una antena a otra.
 */
export function networkOf(ip: string): string {
  const v = String(ip || "").trim().replace(/^::ffff:/i, "").toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return v.split(".").slice(0, 3).join(".") + ".0/24";
  if (v.includes(":")) {
    const [head = "", tail = ""] = v.split("::");
    const h = head.split(":").filter(Boolean);
    const t = v.includes("::") ? tail.split(":").filter(Boolean) : [];
    const groups = v.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
    return groups.slice(0, 3).map(g => g.replace(/^0+(?=.)/, "")).join(":") + "::/48";
  }
  return "desconocida";
}
const networkHash = (ip: string) => sign("net|" + networkOf(ip)).slice(0, 16);

type Parsed = { id: number; expiry: number; issuedAt: number; dev: string | null; net: string | null };

/** Lee y comprueba la FIRMA y la vigencia (no el dispositivo ni la red). */
function parseToken(token: string | undefined): Parsed | null {
  if (!token) return null;
  const parts = token.split(".");
  let parsed: Parsed;
  if (parts[0] === "v2" && parts.length === 7) {
    const [, idStr, expStr, iatStr, dev, net, signature] = parts as string[];
    if (!safeEq(signature!, sign(`v2.${idStr}.${expStr}.${iatStr}.${dev}.${net}`))) return null;
    parsed = { id: Number(idStr), expiry: Number(expStr), issuedAt: Number(iatStr), dev: dev!, net: net! };
  } else if (parts.length === 3) { // formato anterior: vale hasta que venza
    const [idStr, expStr, signature] = parts as string[];
    if (!safeEq(signature!, sign(`customer.${idStr}.${expStr}`))) return null;
    parsed = { id: Number(idStr), expiry: Number(expStr), issuedAt: Number(expStr) - LEGACY_TTL_MS, dev: null, net: null };
  } else return null;
  if (!Number.isFinite(parsed.id) || !Number.isFinite(parsed.expiry) || parsed.expiry < Date.now()) return null;
  // Sesión cerrada desde el panel (reset de PIN) o por un ataque detectado.
  if (parsed.issuedAt < customerSessionsValidAfter(parsed.id)) return null;
  return parsed;
}

function requestIp(req: Request): string { return clientIp(req); }

/** Cliente de la sesión SOLO si es de este dispositivo y de esta red (o es una sesión anterior sin ligadura). */
export function customerIdFromRequest(req: Request): number | null {
  const t = parseToken(req.cookies?.[CUSTOMER_SESSION_COOKIE]);
  if (!t) return null;
  if (t.dev === null) return t.id;
  const dev = String(req.cookies?.[CUSTOMER_DEVICE_COOKIE] ?? "");
  if (!DEVICE_ID_RE.test(dev) || !safeEq(deviceHash(dev), t.dev)) return null;
  if (!safeEq(networkHash(requestIp(req)), t.net ?? "")) return null;
  return t.id;
}

/** Solo para mirar el directo: misma sesión firmada y MISMO dispositivo, aunque haya
 *  cambiado de red (Wi-Fi ↔ datos). Nada de compras ni datos de cuenta con esto. */
export function sameDeviceCustomerId(req: Request): number | null {
  const t = parseToken(req.cookies?.[CUSTOMER_SESSION_COOKIE]);
  if (!t) return null;
  if (t.dev === null) return t.id;
  const dev = String(req.cookies?.[CUSTOMER_DEVICE_COOKIE] ?? "");
  if (!DEVICE_ID_RE.test(dev) || !safeEq(deviceHash(dev), t.dev)) return null;
  return t.id;
}

export function requireCustomerSameDevice(req: Request, res: Response, next: NextFunction): void {
  const customerId = sameDeviceCustomerId(req);
  const customer = customerId ? findCustomerById(customerId) : null;
  if (!customerId || !customer) { res.status(401).json({ message: "Necesitás iniciar sesión." }); return; }
  if (isCustomerSuspended(customer) || isPhoneBlocked(customer.phone)) { res.status(403).json({ message: "Tu cuenta no puede ver el directo ahora." }); return; }
  (req as RequestWithCustomer).customerId = customerId;
  next();
}

/** Sesión con firma válida pero de OTRO dispositivo/red: sirve para «Confirma que eres tú». */
export function staleSessionCustomerId(req: Request): number | null {
  const t = parseToken(req.cookies?.[CUSTOMER_SESSION_COOKIE]);
  if (!t || t.dev === null || customerIdFromRequest(req) !== null) return null;
  return t.id;
}

/** Abre la sesión: cookie larga ligada a este dispositivo (cookie propia) y a su red. */
export function issueCustomerSession(req: Request, res: Response, customerId: number): void {
  let dev = String(req.cookies?.[CUSTOMER_DEVICE_COOKIE] ?? "");
  const secure = env.NODE_ENV === "production";
  if (!DEVICE_ID_RE.test(dev)) dev = crypto.randomBytes(24).toString("base64url");
  res.cookie(CUSTOMER_DEVICE_COOKIE, dev, { httpOnly: true, secure, sameSite: "lax", maxAge: DEVICE_TTL_MS });
  const now = Date.now();
  const expiry = now + SESSION_TTL_MS;
  const body = `v2.${customerId}.${expiry}.${now}.${deviceHash(dev)}.${networkHash(requestIp(req))}`;
  res.cookie(CUSTOMER_SESSION_COOKIE, `${body}.${sign(body)}`, { httpOnly: true, secure, sameSite: "lax", expires: new Date(expiry) });
}

/** Devuelve el customerId si la sesión de esta petición es válida, o null. */
export function verifyCustomerSessionToken(req: Request): number | null {
  return customerIdFromRequest(req);
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

// Sin 0/O/1/I/l para que no se confundan al transcribirla desde la pantalla.
// La usan "Comprar sin cuenta" y el reset de contraseña del panel admin.
const GENERATED_PASSWORD_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generatePassword(): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += GENERATED_PASSWORD_CHARS[randomInt(GENERATED_PASSWORD_CHARS.length)];
  return out;
}

export async function checkPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

// Middleware para las rutas públicas de la tienda (catálogo/checkout/
// dashboard) que necesitan saber quién es el cliente logueado.
export type RequestWithCustomer = Request & { customerId: number };

export function requireCustomerSession(req: Request, res: Response, next: NextFunction): void {
  const customerId = customerIdFromRequest(req);
  if (!customerId) {
    res.status(401).json({ message: "Necesitás iniciar sesión." });
    return;
  }

  // Se chequea acá (no solo en /login) para que una suspensión corte
  // también una sesión que ya estaba abierta, no solo los logins nuevos.
  const customer = findCustomerById(customerId);
  if (!customer) {
    res.status(401).json({ message: "Necesitás iniciar sesión." });
    return;
  }
  if (isCustomerSuspended(customer)) {
    res.clearCookie(CUSTOMER_SESSION_COOKIE);
    res.status(403).json({ message: "Tu cuenta está suspendida temporalmente. Contáctanos si es un error." });
    return;
  }
  if (isPhoneBlocked(customer.phone)) {
    res.clearCookie(CUSTOMER_SESSION_COOKIE);
    res.status(403).json({ message: "Este número fue bloqueado por seguridad." });
    return;
  }

  (req as RequestWithCustomer).customerId = customerId;
  next();
}
