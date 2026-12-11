import axios from "axios";
import { createHash } from "crypto";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { db } from "../db/db";
import {
  ProviderError, parseProviderDate, extractCodeFromEmailHtml, listedEmailResult, type CodeLookupResult,
} from "./codes-lookup.service";

// ─────────────────────────────────────────────────────────────
// OZARK STREAMING — sdnetpanel (Netflix, Disney+, Max y Prime Video).
// API: https://legacy-api.sdnetpanel.com/api
//  · POST /login {email, password} → token; luego «Authorization: Bearer».
//    Si una llamada responde 401 se vuelve a entrar una vez.
//  · GET /services → servicios y sus «funciones» (opciones): cada una con
//    asuntos de correo (subjects). Se guardan 10 min en memoria.
//  · POST /search-email/all {subjects, to} → correos; el primero es el más
//    nuevo {subject, from, date, body(HTML)}. Sin correo → 404.
// El correo y la clave se guardan en admin_settings (panel › Configuración ›
// Ozark) y nunca vuelven al navegador. No se vigila nada: solo se consulta
// cuando un cliente (o el admin) pide un código. El cliente elige la opción;
// «Restablecer contraseña» nunca se ofrece.
// ─────────────────────────────────────────────────────────────

export const OZARK_ID = "ozark_sdnet";
export const OZARK_LABEL = "Ozark Streaming — sdnetpanel (Netflix, Disney+, Max, Prime)";
/** El pedido busca de inmediato y luego cada 20 s, hasta 200 s en total. */
export const OZARK_EVERY_MS = 20_000;
export const OZARK_WINDOW_SECONDS = 200;
/** Solo cuenta un correo posterior al pedido (con este margen). */
export const OZARK_MARGIN_MS = 2 * 60_000;

const K_EMAIL = "ozark_email";
const K_PASS = "ozark_password";
const TIMEOUT_MS = 20_000;
const SERVICES_TTL_MS = 10 * 60_000;

/** Solo pruebas locales (OZARK_BASE_URL_TEST); en producción se ignora. */
function ozarkBase(): string {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.OZARK_BASE_URL_TEST ?? "").trim() : "";
  return (test || "https://legacy-api.sdnetpanel.com/api").replace(/\/+$/, "");
}

// ── Credenciales (panel) ──

function credentials(): { email: string; password: string } | null {
  const email = (getAdminSetting(K_EMAIL) ?? "").trim();
  const password = getAdminSetting(K_PASS) ?? "";
  return email && password ? { email, password } : null;
}

function credKey(): string {
  const c = credentials();
  return c ? createHash("sha256").update("ozark|" + c.email + "|" + c.password).digest("hex").slice(0, 12) : "";
}

export function ozarkStatus(): { configured: boolean } {
  return { configured: !!credentials() };
}

export function saveOzark(emailRaw: string, passwordRaw: string): { ok: true } | { ok: false; message: string } {
  const email = String(emailRaw ?? "").trim();
  const password = String(passwordRaw ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return { ok: false, message: "Escribe un correo válido." };
  if (!password || password.length > 200) return { ok: false, message: "Escribe la clave de Ozark." };
  setAdminSetting(K_EMAIL, email);
  setAdminSetting(K_PASS, password);
  resetOzarkCaches();
  return { ok: true };
}

export function deleteOzark(): void {
  setAdminSetting(K_EMAIL, "");
  setAdminSetting(K_PASS, "");
  resetOzarkCaches();
}

// ── Sesión ──

let tokenCache: { token: string; key: string } | null = null;
let loginInFlight: Promise<string> | null = null;
let servicesCache: { at: number; key: string; services: OzarkService[] } | null = null;

export function resetOzarkCaches(): void {
  tokenCache = null; loginInFlight = null; servicesCache = null;
}

const NOT_CONFIGURED = "Ozark todavía no está configurado: el administrador debe guardar el correo y la clave en Configuración › Ozark.";

/** Busca el token en la respuesta del login, sea cual sea su forma. */
export function findToken(data: unknown, depth = 0): string | null {
  if (typeof data === "string") return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(data.trim()) ? data.trim() : null;
  if (!data || typeof data !== "object" || depth > 3) return null;
  const o = data as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (/^(access_?token|token|jwt|bearer|auth_?token|api_?token)$/i.test(k) && typeof o[k] === "string" && (o[k] as string).trim()) return (o[k] as string).trim();
  }
  for (const k of Object.keys(o)) {
    const found = typeof o[k] === "object" ? findToken(o[k], depth + 1) : null;
    if (found) return found;
  }
  return null;
}

async function doLogin(): Promise<string> {
  const creds = credentials();
  if (!creds) throw new ProviderError("session", NOT_CONFIGURED);
  const key = credKey();
  const res = await axios.post(ozarkBase() + "/login", { email: creds.email, password: creds.password }, {
    timeout: TIMEOUT_MS, validateStatus: () => true, headers: { Accept: "application/json" },
  });
  if (res.status === 400 || res.status === 401 || res.status === 404 || res.status === 422) {
    throw new ProviderError("session", "Ozark no aceptó el correo o la clave guardados. Revísalos en Configuración › Ozark.");
  }
  if (res.status === 403) throw new ProviderError("session", "Ozark dice que esta cuenta no tiene permiso para entrar.");
  if (res.status === 429) throw new ProviderError("provider", "Ozark bloqueó el inicio de sesión por demasiados intentos. Espera unos minutos.");
  if (res.status >= 500) throw new ProviderError("provider", `La página de Ozark está caída (error ${res.status}).`);
  if (res.status >= 300) throw new ProviderError("provider", `Ozark respondió error ${res.status} al iniciar sesión.`);
  const token = findToken(res.data);
  if (!token) throw new ProviderError("provider", "Ozark respondió al inicio de sesión, pero no entregó un token.");
  tokenCache = { token, key };
  return token;
}

async function ensureLogin(force = false): Promise<string> {
  if (!force && tokenCache && tokenCache.key === credKey()) return tokenCache.token;
  if (!loginInFlight) loginInFlight = doLogin().finally(() => { loginInFlight = null; });
  return loginInFlight;
}

async function api(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: any }> {
  let token = await ensureLogin();
  for (let attempt = 0; ; attempt++) {
    const res = await axios.request({
      method, url: ozarkBase() + path, data: body, timeout: TIMEOUT_MS, validateStatus: () => true,
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    });
    if (res.status === 401) {
      if (attempt === 0) { tokenCache = null; token = await ensureLogin(true); continue; }
      throw new ProviderError("session", "Ozark rechazó la sesión incluso después de volver a entrar.");
    }
    if (res.status === 403) throw new ProviderError("provider", "Ozark dice que tu usuario no tiene permiso para esta consulta.");
    if (res.status >= 500) throw new ProviderError("provider", `La página de Ozark está caída (error ${res.status}).`);
    return { status: res.status, data: res.data };
  }
}

// ── Servicios y opciones ──

type OzarkFn = { id: string; name: string; description: string; subjects: string[]; active: boolean; email: string };
type OzarkService = { id: string; name: string; fns: OzarkFn[] };
export type OzarkOption = { id: string; label: string; description: string };

const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

/** La primera lista de objetos que se encuentre (la respuesta puede venir en `data`, `services`…). */
function listOf(data: unknown, depth = 0): any[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object" || depth > 2) return [];
  const o = data as Record<string, unknown>;
  for (const k of ["data", "services", "servicios", "results", "items", "functions", "funciones", "features", "emails", "mails"]) {
    const l = listOf(o[k], depth + 1);
    if (l.length) return l;
  }
  return [];
}

function subjectsOf(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" && v.trim() ? [v] : [];
  return arr.map(x => (x && typeof x === "object" ? str((x as any).subject ?? (x as any).name ?? (x as any).title) : str(x))).filter(Boolean);
}

function toFn(raw: any): OzarkFn | null {
  if (!raw || typeof raw !== "object") return null;
  const name = str(raw.name ?? raw.title ?? raw.nombre);
  if (!name) return null;
  const status = str(raw.status ?? raw.estado).toLowerCase();
  const inactive = raw.active === false || raw.enabled === false || raw.activo === false
    || /^(0|false|inactive|inactivo|disabled|deshabilitado|off|suspended|suspendido|maintenance|mantenimiento)$/.test(status);
  const mail = str(raw.email ?? raw.correo);
  return {
    id: str(raw.id ?? raw.function_id), name, description: str(raw.description ?? raw.descripcion ?? raw.desc),
    subjects: subjectsOf(raw.subjects ?? raw.subject ?? raw.asuntos), active: !inactive, email: mail.includes("@") ? mail : "",
  };
}

function fnsInside(service: any): OzarkFn[] {
  for (const k of ["functions", "funciones", "features", "options", "opciones", "items", "children"]) {
    if (Array.isArray(service?.[k])) return service[k].map(toFn).filter(Boolean) as OzarkFn[];
  }
  for (const v of Object.values(service ?? {})) {
    if (Array.isArray(v) && v.some(x => x && typeof x === "object" && "subjects" in x)) return v.map(toFn).filter(Boolean) as OzarkFn[];
  }
  return [];
}

async function loadServices(): Promise<OzarkService[]> {
  const res = await api("GET", "/services");
  if (res.status >= 300) throw new ProviderError("provider", `Ozark respondió error ${res.status} al pedir los servicios.`);
  const services: OzarkService[] = [];
  for (const raw of listOf(res.data)) {
    const name = str(raw?.name ?? raw?.title ?? raw?.nombre);
    if (!name) continue;
    const id = str(raw.id ?? raw.service_id ?? raw.slug);
    let fns = fnsInside(raw);
    // Un usuario «Revendedor» ya recibe las opciones dentro de cada servicio;
    // /services/:id/functions es solo para su administrador (responde 403).
    // Solo se intenta si el servicio no trajo la lista, y un error ahí no
    // tumba la consulta: ese servicio queda sin opciones.
    const hasList = ["functions", "funciones", "features", "options", "opciones"].some(k => Array.isArray(raw?.[k]));
    if (!fns.length && id && !hasList) {
      try {
        const r2 = await api("GET", `/services/${encodeURIComponent(id)}/functions`);
        if (r2.status < 300) fns = listOf(r2.data).map(toFn).filter(Boolean) as OzarkFn[];
      } catch { /* sin permiso para esa ruta: el servicio queda sin opciones */ }
    }
    services.push({ id, name, fns });
  }
  if (!services.length) throw new ProviderError("provider", "Ozark no devolvió ningún servicio para este usuario.");
  return services;
}

async function getServices(force = false): Promise<OzarkService[]> {
  const key = credKey();
  if (!force && servicesCache && servicesCache.key === key && Date.now() - servicesCache.at < SERVICES_TTL_MS) return servicesCache.services;
  const services = await loadServices();
  servicesCache = { at: Date.now(), key, services };
  return services;
}

type PlatformKey = "netflix" | "disney" | "max" | "prime";
const SERVICE_RE: Record<PlatformKey, RegExp> = { netflix: /netflix/i, disney: /disney/i, max: /\bmax\b|hbo/i, prime: /prime|amazon/i };

export function ozarkPlatformKey(platform: string | null | undefined): PlatformKey | null {
  const p = String(platform ?? "");
  if (/netflix/i.test(p)) return "netflix";
  if (/disney/i.test(p)) return "disney";
  if (/hbo|\bmax\b/i.test(p)) return "max";
  if (/prime|amazon/i.test(p)) return "prime";
  return null;
}

/** «Restablecer contraseña» nunca se le ofrece al cliente. */
export function isResetFn(fn: { name: string; description: string }): boolean {
  return /restablec|contrase[nñ]a|password|reset/i.test(fn.name)
    || /restablec|\breset\b|(cambiar|recuperar|olvid\w*)\s+(la\s+|tu\s+)?contrase[nñ]a/i.test(fn.description);
}

function slug(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "opcion";
}

/** Opciones del cliente para una plataforma: las funciones del servicio, sin restablecer, con un id estable. */
async function fnsForPlatform(platform: string | null | undefined): Promise<(OzarkFn & { optionId: string })[]> {
  const key = ozarkPlatformKey(platform);
  if (!key) throw new ProviderError("provider", "Ozark no atiende esta plataforma (solo Netflix, Disney+, Max y Prime Video).");
  const service = (await getServices()).find(s => SERVICE_RE[key].test(s.name));
  if (!service) throw new ProviderError("provider", "Tu usuario de Ozark no tiene este servicio.");
  const seen = new Map<string, number>();
  return service.fns.filter(f => f.active && !isResetFn(f)).map(f => {
    const base = slug(f.name);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...f, optionId: n > 1 ? `${base}-${n}` : base };
  });
}

/** Nombres claros para el cliente (el de Ozark se deja si no coincide con ninguno). */
const FRIENDLY_NAMES: [RegExp, string][] = [
  [/c[oó]digo de acceso temporal/i, "Código de acceso temporal (código hogar)"],
  [/nueva solicitud de inicio/i, "Nueva solicitud (enlace de inicio de sesión)"],
  [/c[oó]digo de verificaci[oó]n de inicio/i, "Código de verificación de inicio de sesión (6 dígitos)"],
];
function friendlyName(name: string): string {
  return FRIENDLY_NAMES.find(([re]) => re.test(name))?.[1] ?? name;
}

export async function ozarkOptionsFor(platform: string | null | undefined): Promise<OzarkOption[]> {
  const fns = await fnsForPlatform(platform);
  if (!fns.length) throw new ProviderError("provider", "Ozark no tiene opciones disponibles para esta plataforma por ahora.");
  return fns.map(f => ({ id: f.optionId, label: friendlyName(f.name), description: f.description.replace(/\s+/g, " ").slice(0, 140) }));
}

/** ¿Es una opción válida (y no «restablecer») para esa plataforma? */
export async function ozarkOptionValid(platform: string | null | undefined, optionId: string): Promise<boolean> {
  try { return (await fnsForPlatform(platform)).some(f => f.optionId === optionId); } catch { return false; }
}

export async function ozarkTestConnection(): Promise<{ services: number; options: number; detail: { name: string; options: number }[] }> {
  resetOzarkCaches();
  await ensureLogin(true);
  const services = await getServices(true);
  const detail = services.map(s => ({ name: s.name, options: s.fns.filter(f => f.active && !isResetFn(f)).length }));
  return { services: services.length, options: detail.reduce((n, d) => n + d.options, 0), detail };
}

// ── Búsqueda del correo ──

const NOT_FOUND: CodeLookupResult = { found: false, kind: null, value: null };

/** Una consulta puntual: el correo más nuevo de esa opción (el que haya, sin filtrar por fecha;
 *  quien pidió el código decide si es posterior a su pedido). */
export async function lookupOzark(email: string, platform: string | null, optionId: string | undefined): Promise<CodeLookupResult> {
  if (!optionId) {
    return { ...NOT_FOUND, providerMessage: "Las cuentas de Ozark necesitan que se elija una opción: se pide desde «Códigos» en la tienda." };
  }
  const fn = (await fnsForPlatform(platform)).find(f => f.optionId === optionId);
  if (!fn) return { ...NOT_FOUND, providerMessage: "Esa opción ya no está disponible en Ozark." };
  if (!fn.subjects.length) return { ...NOT_FOUND, providerMessage: "Esa opción de Ozark no trae asuntos para buscar." };

  const res = await api("POST", "/search-email/all", { subjects: fn.subjects, to: fn.email || email });
  if (res.status === 404) return NOT_FOUND;
  if (res.status >= 300) throw new ProviderError("provider", `Ozark respondió error ${res.status} al buscar el correo.`);
  const mails = listOf(res.data).filter(m => m && typeof m === "object");
  if (!mails.length) return NOT_FOUND;

  // «data[0]» es el más nuevo; si todas las fechas se entienden, se confirma por fecha.
  const dated = mails.map((m, i) => ({ m, i, t: parseProviderDate(str(m.date))?.getTime() ?? null }));
  const newest = dated.every(d => d.t !== null) ? [...dated].sort((a, b) => b.t! - a.t! || a.i - b.i)[0]! : dated[0]!;
  const mail = newest.m;
  const date = str(mail.date);
  const subject = str(mail.subject);
  if (newest.t === null) {
    return { ...NOT_FOUND, providerMessage: "Llegó un correo de Ozark, pero sin una fecha que se pueda leer; no se entrega para no mostrar uno viejo." };
  }
  const html = typeof mail.body === "string" ? mail.body : typeof mail.html === "string" ? mail.html : "";
  const item = { ref: createHash("sha1").update(subject + "|" + date).digest("hex").slice(0, 16), subject, receivedAt: date };
  return listedEmailResult(item, html, [item]);
}

export function ozarkPlatformOf(accountId: number | null | undefined): string | null {
  if (!accountId) return null;
  const row = db.prepare(`SELECT platform FROM access_accounts WHERE id = ?`).get(accountId) as { platform: string } | undefined;
  return row?.platform ?? null;
}
