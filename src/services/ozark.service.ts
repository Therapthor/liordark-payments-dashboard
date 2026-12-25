import axios from "axios";
import { createHash } from "crypto";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { db } from "../db/db";
import { ProviderError, type CodeLookupResult } from "./codes-lookup.service";

// ─────────────────────────────────────────────────────────────
// OZARK STREAMING — sdnetpanel, API oficial de códigos (dic-2026).
// Documentación: https://sdnetpanel.com/api/v1/openapi.json
//  · Clave de API personal en «x-api-key» (el dueño la crea en su panel de
//    Ozark › Mis claves de API, con el permiso serviceAccounts:useAssigned).
//  · GET  /codes/options → servicios, tipos de código y los correos que el
//    usuario tiene asignados. Se guarda 30 min en memoria.
//  · POST /codes/lookup {codeTypeId, email} → {code, kind, receivedAt, expiresAt}.
//    Sin código → 404 con «reason» (no-match, expired, no-rule-matched…).
//  · Límites: 1000 peticiones al día por clave y 20 búsquedas por minuto.
//    Un 429 deja de consultar hasta que pase la espera que indica.
// La clave se guarda en admin_settings (panel › Configuración › Ozark) y nunca
// vuelve al navegador. No se vigila nada: solo se consulta cuando un cliente
// (o el admin) pide un código. El cliente elige la opción; las de cambiar la
// contraseña o el correo de la cuenta nunca se ofrecen.
// ─────────────────────────────────────────────────────────────

export const OZARK_ID = "ozark_sdnet";
export const OZARK_LABEL = "Ozark Streaming — sdnetpanel (Netflix, Disney+, Max, Prime)";
/** El pedido busca de inmediato y luego cada 20 s, hasta 200 s en total. */
export const OZARK_EVERY_MS = 20_000;
export const OZARK_WINDOW_SECONDS = 200;
/** Solo cuenta un correo posterior al pedido (con este margen). */
export const OZARK_MARGIN_MS = 2 * 60_000;

const K_KEY = "ozark_api_key";
const TIMEOUT_MS = 20_000;
const SERVICES_TTL_MS = 30 * 60_000;
const MAX_PAUSE_MS = 10 * 60_000;

// ── Consumo de la clave (tope de Ozark: 1000 peticiones cada 24 h) ──
// Las búsquedas salen de una en una y separadas (codes-lanes: máx. ~18 por
// minuto, el tope es 20). Aquí se cuenta el día y, al pasar el 80 %, los
// reintentos van más espaciados para que alcance.
export const OZARK_DAILY_LIMIT = 1000;
const K_USAGE = "ozark_usage";

function usageByHour(): Record<string, number> {
  const from = Math.floor(Date.now() / 3600_000) - 23;
  try {
    return Object.fromEntries(Object.entries(JSON.parse(getAdminSetting(K_USAGE) || "{}") as Record<string, number>).filter(([h, n]) => Number(h) >= from && n > 0));
  } catch { return {}; }
}
function countRequest(): void {
  const usage = usageByHour(), hour = String(Math.floor(Date.now() / 3600_000));
  usage[hour] = (usage[hour] ?? 0) + 1;
  setAdminSetting(K_USAGE, JSON.stringify(usage));
}
/** Peticiones hechas a Ozark en las últimas 24 h. */
export function ozarkUsedToday(): number { return Object.values(usageByHour()).reduce((a, b) => a + b, 0); }
/** Cada cuánto se reintenta un pedido mientras el cliente espera. */
export function ozarkEveryMs(): number { return ozarkUsedToday() >= OZARK_DAILY_LIMIT * 0.8 ? 2 * OZARK_EVERY_MS : OZARK_EVERY_MS; }

/** Solo pruebas locales (OZARK_BASE_URL_TEST); en producción se ignora. */
function ozarkBase(): string {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.OZARK_BASE_URL_TEST ?? "").trim() : "";
  return (test || "https://sdnetpanel.com/api/v1").replace(/\/+$/, "");
}

// ── Clave (panel) ──

const apiKey = (): string => (getAdminSetting(K_KEY) ?? "").trim();
const keyHash = (): string => createHash("sha256").update("ozark|" + apiKey()).digest("hex").slice(0, 12);

export function ozarkStatus(): { configured: boolean; tail: string; used: number; limit: number } {
  const key = apiKey();
  return { configured: !!key, tail: key.slice(-4), used: ozarkUsedToday(), limit: OZARK_DAILY_LIMIT };
}

export function saveOzark(keyRaw: string): { ok: true } | { ok: false; message: string } {
  const key = String(keyRaw ?? "").trim();
  if (key.startsWith("sys_")) return { ok: false, message: "Esa es una clave de sistema. Crea una personal en Ozark › Mis claves de API." };
  if (!/^[\x21-\x7e]{16,300}$/.test(key) || key.includes("@")) return { ok: false, message: "Pega la clave de API completa, sin espacios (no es tu correo ni tu contraseña)." };
  if (key !== apiKey()) setAdminSetting(K_USAGE, "{}"); // el tope es por clave
  setAdminSetting(K_KEY, key);
  // La página antigua entraba con correo y contraseña: ya no hacen falta.
  setAdminSetting("ozark_email", "");
  setAdminSetting("ozark_password", "");
  resetOzarkCaches();
  return { ok: true };
}

export function deleteOzark(): void {
  setAdminSetting(K_KEY, "");
  resetOzarkCaches();
}

// ── Llamadas ──

let servicesCache: { at: number; key: string; services: OzarkService[] } | null = null;
let servicesInFlight: Promise<OzarkService[]> | null = null;
let pausedUntil = 0;

export function resetOzarkCaches(): void {
  servicesCache = null; servicesInFlight = null; pausedUntil = 0;
}

const REASONS: Record<string, string> = {
  "personal-key-required": "La clave de Ozark es de sistema: hace falta una personal.",
  "permission-denied": "La clave de Ozark no tiene el permiso de cuentas asignadas. Crea otra con ese permiso.",
  "not-assigned": "Esta cuenta no figura entre tus cuentas activas en Ozark. Pídele a Ozark que te la asigne.",
  "role-denied": "Tu usuario de Ozark no puede consultar códigos de este servicio.",
  "mailbox-error": "Ozark no pudo entrar al buzón de esta cuenta.",
  "mailbox-unavailable": "Ozark no tiene un buzón disponible para esta cuenta.",
};

async function api(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: any; reason: string }> {
  const key = apiKey();
  if (!key) throw new ProviderError("session", "Ozark todavía no está configurado: falta la clave de API en Configuración › Ozark.");
  if (Date.now() < pausedUntil) throw new ProviderError("provider", "Ozark pidió esperar: se llegó al límite de consultas. Se reintenta solo en unos minutos.");
  countRequest();
  const res = await axios.request({
    method, url: ozarkBase() + path, data: body, timeout: TIMEOUT_MS, validateStatus: () => true, maxRedirects: 0,
    headers: { "x-api-key": key, Accept: "application/json" },
  });
  const reason = typeof res.data?.reason === "string" ? res.data.reason : "";
  if (res.status === 429) {
    const wait = Number(res.headers["retry-after"]);
    pausedUntil = Date.now() + Math.min(MAX_PAUSE_MS, Math.max(5, Number.isFinite(wait) ? wait : 60) * 1000);
    throw new ProviderError("provider", reason === "rate-limited"
      ? "Ozark pidió esperar: demasiadas búsquedas en un minuto."
      : "Se llegó al límite de consultas de la clave de Ozark (1000 al día si no lo cambiaron).");
  }
  if (res.status === 401) throw new ProviderError("session", "Ozark no aceptó la clave de API: está mal copiada, vencida, apagada o sin permiso. Revísala en Configuración › Ozark.");
  if (res.status === 403) throw new ProviderError("provider", REASONS[reason] ?? "Ozark no permitió la consulta (las claves de API pueden estar apagadas en su panel).");
  if (REASONS[reason]) throw new ProviderError("provider", REASONS[reason]!);
  if (res.status >= 500) throw new ProviderError("provider", `La página de Ozark está caída (error ${res.status}).`);
  if (res.status !== 404 && (res.status >= 300 || !res.data || typeof res.data !== "object")) {
    throw new ProviderError("provider", `Ozark respondió algo que no se entiende (${res.status}).`);
  }
  return { status: res.status, data: res.data, reason };
}

// ── Servicios y opciones ──

type OzarkType = { id: string; name: string };
type OzarkService = { id: string; name: string; types: OzarkType[]; emails: string[] };
export type OzarkOption = { id: string; label: string; description: string };

const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

async function loadServices(): Promise<OzarkService[]> {
  const res = await api("GET", "/codes/options");
  const list = Array.isArray(res.data?.services) ? res.data.services : null;
  if (res.status !== 200 || !list) throw new ProviderError("provider", `Ozark no entregó la lista de opciones (${res.status}).`);
  const services: OzarkService[] = list.map((s: any) => ({
    id: str(s?.id), name: str(s?.name),
    types: (Array.isArray(s?.codeTypes) ? s.codeTypes : []).map((t: any) => ({ id: str(t?.id), name: str(t?.name) })).filter((t: OzarkType) => t.id && t.name),
    emails: (Array.isArray(s?.emails) ? s.emails : []).map((e: unknown) => str(e).toLowerCase()).filter(Boolean),
  })).filter((s: OzarkService) => s.name);
  if (!services.length) throw new ProviderError("provider", "La clave funciona, pero Ozark no te muestra ningún servicio (no tienes cuentas asignadas activas).");
  return services;
}

/** Con la lista guardada vencida y Ozark fallando, se sigue usando la última buena. */
async function getServices(force = false): Promise<OzarkService[]> {
  const key = keyHash();
  const cached = servicesCache?.key === key ? servicesCache : null;
  if (!force && cached && Date.now() - cached.at < SERVICES_TTL_MS) return cached.services;
  if (!servicesInFlight) {
    servicesInFlight = loadServices()
      .then(services => { servicesCache = { at: Date.now(), key, services }; return services; })
      .finally(() => { servicesInFlight = null; });
  }
  try { return await servicesInFlight; } catch (err) {
    if (!force && cached && !(err instanceof ProviderError && err.kind === "session")) return cached.services;
    throw err;
  }
}

type PlatformKey = "netflix" | "disney" | "max" | "prime";
const SERVICE_RE: Record<PlatformKey, RegExp> = { netflix: /netflix/i, disney: /disney/i, max: /\bmax\b|hbo/i, prime: /prime|amazon/i };

export function ozarkPlatformKey(platform: string | null | undefined): PlatformKey | null {
  const p = String(platform ?? "");
  return (Object.keys(SERVICE_RE) as PlatformKey[]).find(k => SERVICE_RE[k].test(p)) ?? null;
}

/** Cambiar la contraseña o el correo de la cuenta nunca se le ofrece al cliente. */
export function isAccountChangeType(name: string): boolean {
  return /restablec|contrase[nñ]a|password|\breset|(verificaci[oó]n|confirmaci[oó]n|verificar|confirmar|cambi\w+)\s+(de(l)?\s+|el\s+|tu\s+)?(e-?mail|correo)/i.test(name);
}

function slug(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "opcion";
}

/** Opciones del cliente para una plataforma: los tipos de código del servicio, sin los de cambiar la cuenta. */
async function typesForPlatform(platform: string | null | undefined): Promise<(OzarkType & { optionId: string })[]> {
  const key = ozarkPlatformKey(platform);
  if (!key) throw new ProviderError("provider", "Ozark no atiende esta plataforma (solo Netflix, Disney+, Max y Prime Video).");
  const service = (await getServices()).find(s => SERVICE_RE[key].test(s.name));
  if (!service) throw new ProviderError("provider", "Tu usuario de Ozark no tiene este servicio.");
  const seen = new Map<string, number>();
  return service.types.filter(t => !isAccountChangeType(t.name)).map(t => {
    const base = slug(t.name);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...t, optionId: n > 1 ? `${base}-${n}` : base };
  });
}

/** Nombre y ayuda claros para el cliente (lo que no coincide queda como lo llama Ozark). */
const FRIENDLY: [RegExp, string, string][] = [
  [/acceso temporal/i, "Código temporal (estoy fuera del hogar)", "4 dígitos para ver en un equipo fuera del hogar."],
  [/hogar|household/i, "Actualizar el hogar de la TV", "Enlace para confirmar el hogar Netflix del televisor."],
  [/6 d[ií]gitos/i, "Código de 6 dígitos", "Cuando la pantalla te pide 6 dígitos."],
  [/aprobaci[oó]n|solicitud/i, "Aprobar el ingreso de mi equipo", "Cuando la TV espera que aprueben el inicio de sesión."],
  [/c[oó]digo de inicio de sesi[oó]n/i, "Código para iniciar sesión", "4 dígitos para entrar sin contraseña."],
];

export async function ozarkOptionsFor(platform: string | null | undefined): Promise<OzarkOption[]> {
  const types = await typesForPlatform(platform);
  if (!types.length) throw new ProviderError("provider", "Ozark no tiene opciones disponibles para esta plataforma por ahora.");
  return types.map(t => {
    const f = FRIENDLY.find(([re]) => re.test(t.name));
    return { id: t.optionId, label: f?.[1] ?? t.name, description: f?.[2] ?? "" };
  });
}

/** ¿Es una opción válida (y no de cambiar la cuenta) para esa plataforma? */
export async function ozarkOptionValid(platform: string | null | undefined, optionId: string): Promise<boolean> {
  try { return (await typesForPlatform(platform)).some(t => t.optionId === optionId); } catch { return false; }
}

/** «Probar conexión»: opciones que ve la clave y cuáles de nuestras cuentas con esta fuente no están asignadas en Ozark. */
export async function ozarkTestConnection(): Promise<{
  detail: { name: string; options: string[] }[]; accounts: number; missing: { platform: string; email: string }[]; anyEmail: boolean;
}> {
  resetOzarkCaches();
  const services = await getServices(true);
  const mine = db.prepare(`SELECT platform, email FROM access_accounts WHERE code_source = ? ORDER BY platform, email`).all(OZARK_ID) as { platform: string; email: string }[];
  // Sin ningún correo en la lista, Ozark deja consultar cualquiera (así lo dice su documentación).
  const anyEmail = services.every(s => !s.emails.length);
  const missing = anyEmail ? [] : mine.filter(a => {
    const key = ozarkPlatformKey(a.platform);
    return !key || !services.some(s => SERVICE_RE[key].test(s.name) && s.emails.includes(a.email.trim().toLowerCase()));
  });
  return {
    detail: services.map(s => ({ name: s.name, options: s.types.filter(t => !isAccountChangeType(t.name)).map(t => t.name) })),
    accounts: mine.length, missing, anyEmail,
  };
}

// ── Búsqueda del código ──

const NOT_FOUND: CodeLookupResult = { found: false, kind: null, value: null };
const EMPTY_REASONS: Record<string, string> = {
  "no-match": "Todavía no llegó ningún correo de esa opción.",
  "expired": "El último código ya venció. Hay que pedir uno nuevo.",
  "no-rule-matched": "Llegó un correo, pero no trae código.",
  "recipient-mismatch": "El último correo del buzón era de otra cuenta.",
};

/** Una consulta puntual: el código más nuevo de esa opción (quien lo pidió
 *  decide si es posterior a su pedido). */
export async function lookupOzark(email: string, platform: string | null, optionId: string | undefined): Promise<CodeLookupResult> {
  if (!optionId) {
    return { ...NOT_FOUND, providerMessage: "Las cuentas de Ozark necesitan que se elija una opción: se pide desde «Códigos» en la tienda." };
  }
  const type = (await typesForPlatform(platform)).find(t => t.optionId === optionId);
  if (!type) return { ...NOT_FOUND, providerMessage: "Esa opción ya no está disponible en Ozark." };

  const res = await api("POST", "/codes/lookup", { codeTypeId: type.id, email: email.trim().toLowerCase() });
  if (res.status === 404) {
    if (res.reason === "code-type-not-found") servicesCache = null; // cambiaron las opciones: se vuelven a leer
    return { ...NOT_FOUND, providerMessage: EMPTY_REASONS[res.reason] ?? "Ozark no tiene un código para esa opción." };
  }
  const value = str(res.data.code), receivedAt = str(res.data.receivedAt);
  const link = res.data.kind === "url";
  if (!value || !Number.isFinite(Date.parse(receivedAt))) throw new ProviderError("provider", "Ozark respondió sin código o sin fecha.");
  // Por si Ozark clasifica mal un correo: un enlace de contraseña no se entrega.
  if (link && (!/^https:\/\//i.test(value) || /password|loginhelp|\breset/i.test(value))) {
    return { ...NOT_FOUND, providerMessage: "Ozark devolvió un enlace que no es para entrar (no se entrega)." };
  }
  return {
    found: true, kind: link ? "link" : "code", value, subject: type.name,
    providerReceivedAt: new Date(receivedAt).toISOString(),
    providerRef: createHash("sha1").update(type.id + "|" + receivedAt + "|" + value).digest("hex").slice(0, 16),
    ...(Date.parse(str(res.data.expiresAt)) < Date.now() ? { expired: true } : {}),
  };
}

export function ozarkPlatformOf(accountId: number | null | undefined): string | null {
  if (!accountId) return null;
  const row = db.prepare(`SELECT platform FROM access_accounts WHERE id = ?`).get(accountId) as { platform: string } | undefined;
  return row?.platform ?? null;
}
