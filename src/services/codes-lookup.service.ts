import { zoneOffsetMinutes } from "../utils/zone-names";
import axios from "axios";
import { createHash } from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import { env } from "../config/env";
import { laneFor, laneIsSlow } from "./codes-lanes";
import { rayzenMails, rayzenLogin, RayzenError } from "./rayzen-mail.service";
import { recentCodeMailFor, connectedMailBody, type ConnectedMail } from "./mail-connections.service";
import { mailIsFrom, newestPart, textHasAddress } from "./mail-rules";
import { db } from "../db/db";
import { OZARK_ID, lookupOzark, ozarkPlatformOf } from "./ozark.service";
import { FRAN_ID, franMails, franMarkViewed } from "./fran.service";
import { ozarkInMaintenance, OZARK_MAINT_MESSAGE } from "./ozark-maintenance.service";

// ─────────────────────────────────────────────────────────────
// CÓDIGOS — fuentes externas. El proveedor comparte páginas donde se
// consulta el último código que llegó a un correo (no tenemos acceso al
// correo en sí, solo a esta página). Cada "fuente" sabe cómo consultar
// una de esas páginas; access_accounts.code_source dice cuál usar para
// cada cuenta puntual (ver codes.repository.ts).
//
// Los códigos de 6 dígitos son más sensibles (cambio de datos de la
// cuenta) — por eso nunca se entregan al cliente acá, solo quedan
// disponibles para el admin (ver store.routes.ts / access.routes.ts).
// ─────────────────────────────────────────────────────────────

export type CodeLookupResult = {
  found: boolean;
  // "code" = dígitos (4 o 6); "link" = enlace de inicio de sesión.
  kind:  "code" | "link" | null;
  value: string | null;
  // Para "PallyStore con opciones": cuál sub-acción respondió
  // esto — algunas son sensibles aunque la cuenta esté configurada con
  // la fuente "normal" (ver CON_OPCIONES_ACTIONS / isSensitiveResult).
  sourceAction?: string;
  // Hora en que le llegó el correo al proveedor, tal como la muestra su
  // página (ej. "2026-11-02 23:04:51") — solo las fuentes que la dan.
  providerReceivedAt?: string;
  // Visor: el correo tal cual lo muestra el proveedor (HTML) y su asunto.
  // Nunca se manda al cliente sin pasar por sanitizeEmailHtml.
  emailHtml?: string;
  subject?: string;
  // Lo que dice la página del proveedor cuando no hay nada (ej. «Aún no
  // hay códigos recientes») — para saber QUÉ pasó, no solo que no hubo.
  providerMessage?: string;
  // La sesión con el proveedor había vencido y se volvió a entrar sola.
  relogged?: boolean;
  // El proveedor marca el correo como vencido (latinocol: «Caducado»).
  expired?: boolean;
  // Bandejas (Juanpa): el correo más NUEVO, sea del tipo que sea, cuando no
  // es el que se eligió para el cliente. El admin (panel, buscador,
  // vigilante) ve este; el cliente, el elegido (ver observedNow).
  adminNewest?: CodeLookupResult;
  // Panel: no llegó uno más nuevo y este es el mismo que ya se había
  // entregado/visto. Antes se respondía «no hay código» aunque estuviera en
  // la bandeja; ahora el admin lo ve, marcado «Ya entregado».
  repeated?: boolean;
  // Solo para el panel: hay que corregir algo en la cuenta (falta la clave o la
  // rechazaron); seguir esperando no sirve.
  fixNeeded?: string;
  // Fuentes que listan TODOS los correos recientes (latinocol): la lista
  // completa, para la bandeja del panel. ref = id del correo en el proveedor.
  items?: ListedEmail[];
  providerRef?: string;
};

export type ListedEmail = { ref: string; subject: string; receivedAt?: string; expired?: boolean };

// ─────────────────────────────────────────────────────────────
// ERRORES DEL PROVEEDOR — antes cualquier falla se tragaba y se veía como
// «todavía no llega». Ahora se distingue: sesión, error del proveedor
// (con el mensaje que muestra su página), red/tiempo agotado.
// ─────────────────────────────────────────────────────────────

export type ProviderProblemKind = "session" | "provider" | "network" | "timeout";

export class ProviderError extends Error {
  constructor(public kind: ProviderProblemKind, message: string, public permanent = false, public accountFix = false) { super(message); }
}

/** Cualquier error de una consulta → tipo + mensaje entendible. */
export function describeLookupError(err: any): { kind: ProviderProblemKind; message: string; permanent?: boolean; accountFix?: boolean } {
  if (err instanceof ProviderError) return { kind: err.kind, message: err.message, ...(err.accountFix ? { accountFix: true } : {}), ...(err.permanent ? { permanent: true } : {}) };
  const code = String(err?.code || "");
  const status = Number(err?.response?.status || 0);
  if (code === "ECONNABORTED" || code === "ETIMEDOUT" || /timeout/i.test(String(err?.message))) {
    return { kind: "timeout", message: "El proveedor no respondió a tiempo." };
  }
  if (status >= 500) return { kind: "provider", message: `La página del proveedor está caída (error ${status}).` };
  if (status === 403 || status === 429) return { kind: "provider", message: `El proveedor bloqueó la consulta (error ${status}).` };
  if (status) return { kind: "provider", message: `El proveedor respondió error ${status}.` };
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|socket hang up|EHOSTUNREACH/i.test(code + " " + err?.message)) {
    return { kind: "network", message: "No se pudo conectar con la página del proveedor." };
  }
  return { kind: "provider", message: String(err?.message || "Error desconocido del proveedor.").slice(0, 200) };
}

/** Texto visible de una página (sin etiquetas), recortado. */
function pageText(html: string, max = 200): string {
  return decodeHtmlEntities(String(html || "")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ").trim().slice(0, max);
}

/** Mensaje destacado de una página (alertas / errores), o null. */
function pageAlert(html: string): string | null {
  const m = String(html || "").match(/<(div|p|span|strong)\b[^>]*class\s*=\s*["'][^"']*\b(alert|error|danger|warning|mensaje|message|aviso)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i);
  const text = m ? pageText(m[3] ?? "", 200) : "";
  return text || null;
}

// ── Contexto de cada consulta (quién la pidió) + observador ──
// El «cerebro» (codes-brain.service.ts) se suscribe para registrar cada
// consulta, guardar lo que llega en la bandeja y medir la salud de cada
// fuente — sin que cada lugar que consulta tenga que acordarse.

export type LookupOrigin = "cliente" | "panel" | "busqueda" | "asistente" | "vigilante";
export type LookupContext = { origin: LookupOrigin; accountId?: number | null };
export type LookupEvent = {
  sourceId: string; email: string; ctx: LookupContext; ms: number;
  result?: CodeLookupResult; error?: { kind: ProviderProblemKind; message: string; permanent?: boolean };
};

const lookupContext = new AsyncLocalStorage<LookupContext>();
const lookupObservers: ((e: LookupEvent) => void)[] = [];

export function withLookupContext<T>(ctx: LookupContext, fn: () => Promise<T>): Promise<T> {
  return lookupContext.run(ctx, fn);
}

export function onLookup(fn: (e: LookupEvent) => void): void {
  lookupObservers.push(fn);
}

async function observed(sourceId: string, email: string, run: () => Promise<CodeLookupResult>, actionKey = ""): Promise<CodeLookupResult> {
  const ctx = lookupContext.getStore() ?? { origin: "panel" };
  // Fila del proveedor: una consulta a la vez (ver codes-lanes.ts).
  const key = `${sourceId}|${email.trim().toLowerCase()}|${actionKey}`;
  const priority = ctx.origin === "vigilante" || ctx.origin === "busqueda" ? 1 : 0;
  // La fila puede reusar una respuesta de hace segundos de OTRA consulta
  // (admin o cliente): se guarda cruda y cada uno elige lo suyo al final.
  const raw = await laneFor(sourceId).run(key, priority, () => observedNow(sourceId, email, run, ctx));
  return selectForOrigin(ctx, raw);
}

/** Admin (panel, buscador, vigilante): el correo más nuevo, sea cual sea.
 *  Cliente / asistente: solo el elegido para el cliente. */
function selectForOrigin(ctx: LookupContext, raw: CodeLookupResult): CodeLookupResult {
  const admin = ctx.origin === "panel" || ctx.origin === "busqueda" || ctx.origin === "vigilante";
  let r = raw;
  if (raw.adminNewest) {
    const { adminNewest, ...picked } = raw;
    r = admin ? adminNewest : picked;
  }
  const loginLink = loginLinkOf(r);
  return loginLink && loginLink !== r.value ? { ...r, value: loginLink } : r;
}

async function observedNow(sourceId: string, email: string, run: () => Promise<CodeLookupResult>, ctx: LookupContext): Promise<CodeLookupResult> {
  const started = Date.now();
  const notify = (e: Omit<LookupEvent, "sourceId" | "email" | "ctx" | "ms">) => {
    for (const fn of lookupObservers) {
      try { fn({ sourceId, email, ctx, ms: Date.now() - started, ...e }); } catch (err: any) { console.error("⚠️ observador de códigos:", err?.message); }
    }
  };
  try {
    const raw = await run();
    notify({ result: selectForOrigin(ctx, raw) });
    return raw;
  } catch (err) {
    notify({ error: describeLookupError(err) });
    throw err;
  }
}

const NOT_FOUND_MARKER = "Aún no hay códigos recientes";

/**
 * Página de resultado de codes.pally.digital (formato confirmado con una
 * respuesta real, nov-2026): "Consulta Satisfactoria", "Asunto: Netflix ·
 * Link Inicio Sesión", "Fecha de recepción: 04/11/2026 18:33", y el cuerpo
 * en .email-body-wrapper → .codigo-resumen con un botón
 * <a href='https://www.netflix.com/…'> "Iniciar sesión en Netflix" (el
 * href viene con &amp; — se decodifica, si no el enlace llega roto) o el
 * código en texto. null = la página no tiene ese formato (se usa el
 * extractor anterior de respaldo).
 */
/** El <div class="…cls…"> completo (con sus divs internos balanceados). */
function findDivByClass(html: string, cls: string): { start: number; end: number } | null {
  const open = new RegExp(`<div\\b[^>]*class\\s*=\\s*["'][^"']*\\b${cls}\\b[^"']*["'][^>]*>`, "i").exec(html);
  if (!open) return null;
  const tags = /<\/?div\b[^>]*>/gi;
  tags.lastIndex = open.index;
  let depth = 0;
  for (let t = tags.exec(html); t; t = tags.exec(html)) {
    if (t[0][1] === "/") {
      depth--;
      if (depth === 0) return { start: open.index, end: t.index + t[0].length };
    } else if (!t[0].endsWith("/>")) {
      depth++;
    }
  }
  return { start: open.index, end: html.length };
}

export function parsePallyResultPage(html: string, preferCode: boolean | "disney" | "spotify" = false): CodeLookupResult | null {
  // El recuadro del correo (la clase también aparece antes en el <style>
  // de la página: por eso se busca el <div> con esa clase, no el texto).
  const box = findDivByClass(html, "email-body-wrapper");
  if (!box) return null;
  const formStart = html.indexOf("<form", box.start);
  const end = formStart !== -1 && formStart < box.end ? formStart : box.end;
  const wrapper = html.slice(box.start, end);

  const received = html.match(/Fecha de recepci[oó]n:<\/strong>\s*([^<]+)/i)?.[1]?.trim();
  const subject  = html.match(/Asunto:<\/strong>\s*([^<]+)/i)?.[1]?.trim();
  const extra = {
    ...(received ? { providerReceivedAt: received } : {}),
    ...(subject ? { subject: decodeHtmlEntities(subject) } : {}),
    // Si Pally trae el correo original en un <iframe srcdoc>, se muestra su
    // contenido (el visor quita los iframes por seguridad).
    emailHtml: wrapper.replace(/<iframe\b[^>]*\ssrcdoc\s*=\s*"([^"]*)"[^>]*>(?:\s*<\/iframe>)?/gi,
      (_m, src: string) => `<div class="correo-original">${decodeHtmlEntities(src)}</div>`),
  };

  // Código: número de 4 a 8 dígitos en el texto del cuerpo (se quita la
  // explicación "código de 6 dígitos" que trae la página del enlace, y los
  // años tipo "© 2026"). Con preferCode (código de inicio de sesión de
  // Netflix) se busca ANTES que cualquier enlace: el correo del código
  // también trae enlaces (ayuda, etc.) y antes se devolvía el enlace.
  // El texto sale del correo ya decodificado (incluye el correo original
  // que Pally a veces trae incrustado en un <iframe srcdoc>, que antes se
  // perdía al quitar las etiquetas). Se prefiere el número que aparece
  // justo después de "código"/"code".
  const text = decodeHtmlEntities(extra.emailHtml.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/c[oó]digo de \d+ d[ií]gitos/gi, " ");
  const notYear = (d: string) => !/^(19|20)\d\d$/.test(d);
  const codes = [...text.matchAll(/(?<![\d/:.-])\d{4,8}(?![\d/:.-])/g)].map(m => m[0]).filter(notYear);
  const nearRaw = text.match(/(?:c[oó]digo|code)[^\d]{0,80}?(?<![\d/:.-])(\d{4,8})(?![\d/:.-])/i)?.[1];
  const near = nearRaw && notYear(nearRaw) ? nearRaw : undefined;
  // Disney+: el «código de acceso único» tiene 6 dígitos. Los enlaces del
  // correo (logo, ayuda, privacidad) y los números del pie (dirección,
  // código postal) nunca son lo que se entrega.
  if (preferCode === "disney") {
    const six = codes.find(d => d.length === 6);
    return six ? { found: true, kind: "code", value: six, ...extra } : { found: false, kind: null, value: null, ...extra };
  }
  // Spotify: su código de ingreso (6 dígitos por lo general) va antes que
  // cualquier enlace del correo (ayuda, logo…).
  if (preferCode === "spotify") {
    const sp = near ?? codes.find(d => d.length === 6) ?? codes[0];
    if (sp) return { found: true, kind: "code", value: sp, ...extra };
  }
  const code = preferCode === true
    ? (near && near.length === 4 ? near : (codes.find(d => d.length === 4) ?? near ?? codes[0]))
    : (near ?? codes[0]);
  if (preferCode === true && code) return { found: true, kind: "code", value: code, ...extra };

  // 1) Enlace: el primer <a href> del cuerpo que no sea del propio sitio.
  for (const m of wrapper.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1/gi)) {
    const href = decodeHtmlEntities(m[2] ?? "").trim();
    if (/^https?:\/\//i.test(href) && !/pally\.(digital|store)/i.test(href)) {
      return { found: true, kind: "link", value: href, ...extra };
    }
  }

  // 2) Código.
  if (code) return { found: true, kind: "code", value: code, ...extra };

  if (subject) console.warn("Pally: resultado sin enlace ni código reconocible — asunto:", subject);
  return { found: false, kind: null, value: null, ...extra };
}

// Código de acceso de Pally: solo vive en el servidor (nunca se manda al
// navegador). Se puede cambiar con PROVIDER_ACCESS_CODE en .env.production.
const PALLY_ACCESS_CODE = process.env.PROVIDER_ACCESS_CODE || "gustavo";

// Pally no contesta al toque: su página se queda esperando hasta que llega
// el correo (suele tardar 10–40 s) y recién ahí devuelve el código. Antes se
// cortaba a los 15 s y salía «no respondió» justo antes de que llegara. Se
// le da hasta 55 s (por debajo del minuto que nginx espera al panel).
const PALLY_TIMEOUT_MS = 55_000;

async function fetchFromPallyDigital(tipo: string, email: string, accessCode: string): Promise<CodeLookupResult> {
  const url = `https://codes.pally.digital/index.php?tipo=${encodeURIComponent(tipo)}`;
  const body = new URLSearchParams({
    plataforma: tipo,
    email,
    codigo: accessCode,
    accion_codigo: "codigo",
  });

  const res = await axios.post(url, body.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: PALLY_TIMEOUT_MS,
  });

  const html: string = String(res.data);
  if (html.includes(NOT_FOUND_MARKER)) {
    return { found: false, kind: null, value: null, providerMessage: NOT_FOUND_MARKER };
  }

  const parsed = parsePallyResultPage(html, tipo === "netflix" ? true : tipo === "disney" ? "disney" : false);
  if (parsed) return parsed;

  // Formato anterior: el código (o enlace) dentro del primer <strong>.
  const match = html.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
  const raw = match ? match[1].replace(/<[^>]+>/g, "").trim() : "";
  if (!raw) return pallyUnknownPage(html);

  const linkMatch = raw.match(/https?:\/\/\S+/i);
  if (linkMatch) return { found: true, kind: "link", value: linkMatch[0] };

  const digitsOnly = raw.replace(/\D/g, "");
  if (!digitsOnly) return { found: false, kind: null, value: null };

  return { found: true, kind: "code", value: digitsOnly };
}

// "PallyStore sin opciones" — primera fuente configurada (ver
// access_accounts.code_source = "netflix_sin_opciones").
function lookupNetflixSinOpciones(email: string): Promise<CodeLookupResult> {
  return fetchFromPallyDigital("netflix", email, PALLY_ACCESS_CODE);
}

// Disney+ — mismo sitio (tipo=disney), sin menú de opciones. A diferencia
// de Netflix, la página de Disney NO se queda esperando el correo: si
// todavía no llegó contesta al toque «Aún no hay códigos recientes», y el
// panel y el cliente cortaban a los ~3 s. Acá se espera igual que en
// Netflix: se vuelve a mirar cada 8 s hasta ~45 s (bajo el minuto que nginx
// le da al panel) y apenas llega el código, se entrega.
const PALLY_DISNEY_WAIT_MS = 45_000;
const PALLY_DISNEY_EVERY_MS = 8_000;

async function lookupDisneySinOpciones(email: string): Promise<CodeLookupResult> {
  const until = Date.now() + PALLY_DISNEY_WAIT_MS;
  for (;;) {
    const result = await fetchFromPallyDigital("disney", email, PALLY_ACCESS_CODE);
    if (result.found || Date.now() + PALLY_DISNEY_EVERY_MS >= until) return result;
    await new Promise(resolve => setTimeout(resolve, PALLY_DISNEY_EVERY_MS));
  }
}

// ─────────────────────────────────────────────────────────────
// Spotify por Pally — otro sitio (streaming.pally.store/ventas/codigos),
// misma plantilla y mismo código de acceso. Solo «Consultar código» (el
// código de ingreso); «Consultar contraseña» nunca. Con espera=1 la página
// contesta {"esperar":true} mientras el código no llegó (eso no gasta
// intentos: Pally cobra uno solo cuando entrega el código), así que se
// pregunta cada 5 s hasta ~45 s y apenas llega se entrega.
// ─────────────────────────────────────────────────────────────
const PALLY_STREAMING_URL = "https://streaming.pally.store/ventas/codigos";
const PALLY_NOT_NEW_RE = /No se encontr[oó] un c[oó]digo nuevo/i;
const PALLY_SPOTIFY_WAIT_MS = 45_000;
const PALLY_SPOTIFY_EVERY_MS = 5_000;

async function fetchFromPallyStreaming(tipo: string, email: string, accessCode: string): Promise<CodeLookupResult | "wait"> {
  const url = `${PALLY_STREAMING_URL}?tipo=${encodeURIComponent(tipo)}`;
  const body = new URLSearchParams({ plataforma: tipo, email, codigo: accessCode, accion_codigo: "codigo", espera: "1" });
  const res = await axios.post(url, body.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": JB_UA },
    timeout: 25_000, responseType: "text", transformResponse: r => r,
  });
  const raw = String(res.data ?? "");
  if (/^\s*[{[]/.test(raw)) {
    let json: any = null;
    try { json = JSON.parse(raw); } catch { /* no era JSON */ }
    if (json && json.esperar) return "wait";
    const msg = json && (json.mensaje || json.message || json.error);
    if (msg && PALLY_PROBLEM_RE.test(String(msg))) throw new ProviderError("provider", "Pally: " + String(msg));
    if (msg) return { found: false, kind: null, value: null, providerMessage: String(msg) };
  }
  if (raw.includes(NOT_FOUND_MARKER) || PALLY_NOT_NEW_RE.test(raw)) {
    return { found: false, kind: null, value: null, providerMessage: "Pally: todavía no llegó un código nuevo (últimos 15 min)." };
  }
  const parsed = parsePallyResultPage(raw, "spotify");
  if (parsed) return parsed;
  const strong = raw.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() ?? "";
  const digits = strong.replace(/\D/g, "");
  if (/^\d{4,8}$/.test(digits)) return { found: true, kind: "code", value: digits };
  return pallyUnknownPage(raw);
}

async function lookupSpotifySinOpciones(email: string): Promise<CodeLookupResult> {
  const until = Date.now() + PALLY_SPOTIFY_WAIT_MS;
  for (;;) {
    const result = await fetchFromPallyStreaming("spotify", email, PALLY_ACCESS_CODE);
    if (result !== "wait") return result;
    if (Date.now() + PALLY_SPOTIFY_EVERY_MS >= until) {
      return { found: false, kind: null, value: null, providerMessage: "Pally: todavía no llegó el código de Spotify." };
    }
    await new Promise(resolve => setTimeout(resolve, PALLY_SPOTIFY_EVERY_MS));
  }
}

// ─────────────────────────────────────────────────────────────
// "PallyStore con opciones" — mismo sitio, pero el correo acá hace que
// la página muestre un menú de botones ("¿Qué necesitas?") en vez de
// entregar un solo resultado. Cada botón manda su propio accion_codigo
// (tg_N, confirmado por orden de aparición en el menú — "Link
// Contraseña"/tg_3 se descartó porque nunca se usa) sobre el mismo
// correo+clave. Es UNA sola fuente (no una por sub-acción): al consultar
// se prueban todas en orden y se usa la primera que responda algo.
// Definir Hogar y Código 6 dígitos son sensibles — si la que respondió
// es una de esas, nunca se entrega al cliente (igual que ya pasa con los
// códigos de 6 dígitos de "sin opciones"), pero el admin sí las ve todas
// desde el mismo lugar.
//
// El HTML de "no encontrado" acá es distinto al de "sin opciones" (texto
// confirmado por captura real). El de encontrado todavía no se vio en
// vivo — el extractor de abajo es best-effort (busca un enlace, si no
// dígitos de 4-6 en una etiqueta destacada) y se afina en cuanto se vea
// fallar con un caso real.
// ─────────────────────────────────────────────────────────────

const NOT_FOUND_MARKERS_CON_OPCIONES = [
  "No llegó ningún código para este correo",
  "Aún no hay códigos recientes",
];

async function fetchFromPallyDigitalConOpciones(email: string, accessCode: string, accion: string): Promise<CodeLookupResult> {
  const url = `https://codes.pally.digital/index.php?tipo=netflix`;
  const body = new URLSearchParams({
    plataforma: "netflix",
    email,
    codigo: accessCode,
    accion_codigo: accion,
  });

  const res = await axios.post(url, body.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: PALLY_TIMEOUT_MS,
  });

  const html: string = String(res.data);
  const notFound = NOT_FOUND_MARKERS_CON_OPCIONES.find(marker => html.includes(marker));
  if (notFound) {
    return { found: false, kind: null, value: null, providerMessage: notFound };
  }

  const parsed = parsePallyResultPage(html, accion === "tg_4");
  if (parsed) return parsed;

  // 1) etiquetas de énfasis (<strong>/<b>) — mismo lugar que usa la
  // variante "sin opciones" para el valor real.
  const emphasisTexts = [...html.matchAll(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi)]
    .map(m => m[1].replace(/<[^>]+>/g, "").trim())
    .filter(Boolean);

  for (const text of emphasisTexts) {
    const link = text.match(/https?:\/\/\S+/i);
    if (link) return { found: true, kind: "link", value: link[0] };
    const digits = text.replace(/\D/g, "");
    if (digits.length >= 4 && digits.length <= 6) return { found: true, kind: "code", value: digits };
  }

  // 2) de respaldo: cualquier enlace visible en el cuerpo que no sea un
  // recurso propio de la página (CDN de bootstrap, íconos, etc.).
  const bodyHtml = (html.match(/<body[\s\S]*<\/body>/i)?.[0] ?? html)
    .replace(/<(script|style|link)[\s\S]*?(<\/\1>|\/?>)/gi, "");
  const bodyLink = bodyHtml.match(/https?:\/\/(?![^"'\s<>]*(?:pally\.digital|cdn\.|bootstrap))\S+/i);
  if (bodyLink) return { found: true, kind: "link", value: bodyLink[0].replace(/["'<>].*$/, "") };

  return pallyUnknownPage(html);
}

// Página de Pally sin código y sin el aviso de «no hay códigos»: puede ser
// un error suyo (clave de acceso, correo no autorizado, mantenimiento…).
// Si trae una alerta se reporta como error del proveedor con su texto.
const PALLY_PROBLEM_RE = /(incorrect|inv[aá]lid|no autoriz|no permitid|bloquead|suspendid|mantenimiento|error|denegad|expirad|vencid|no tiene acceso|l[ií]mite)/i;

function pallyUnknownPage(html: string): CodeLookupResult {
  const alert = pageAlert(html);
  if (alert && PALLY_PROBLEM_RE.test(alert)) throw new ProviderError("provider", "Pally: " + alert);
  return { found: false, kind: null, value: null, providerMessage: alert ?? "Pally no mostró ningún código." };
}

type ConOpcionesAction = { id: string; label: string; adminOnly: boolean; accion: string };

// Solo inicio de sesión: «Código Inicio Sesión» (tg_4) y «Link Inicio
// Sesión» (tg_6). Los demás botones de Pally (Definir Hogar, Código Hogar,
// Link Contraseña, Código 6 dígitos) no se consultan: si hace falta alguno,
// el admin lo busca a mano en la web.
const CON_OPCIONES_ACTIONS: ConOpcionesAction[] = [
  { id: "codigo_login", label: "Código Inicio Sesión", adminOnly: false, accion: "tg_4" },
  { id: "link_login", label: "Link Inicio Sesión", adminOnly: false, accion: "tg_6" },
];

// Cada consulta es UNA sola opción (Pally bloquea si se le piden varias
// seguidas). El buscador de pedidos alterna código y link por turnos.
// "inicio_sesion" era la opción combinada de antes: ahora es el código.
const LEGACY_COMBO_ID = "inicio_sesion";

/** Consulta normal de "con opciones": el código de inicio de sesión. */
function lookupNetflixConOpciones(email: string): Promise<CodeLookupResult> {
  return lookupConOpcionesAction(email, "codigo_login");
}

/** true si el resultado vino de una de las 3 sub-acciones sensibles de
 *  "con opciones" — nunca se entrega al cliente aunque la cuenta esté
 *  configurada con esta fuente (igual criterio que el de 6 dígitos de
 *  "sin opciones", ver store.routes.ts). */
export function isSensitiveResult(result: CodeLookupResult): boolean {
  if (!result.sourceAction) return false;
  return CON_OPCIONES_ACTIONS.find(a => a.id === result.sourceAction)?.adminOnly ?? false;
}

/** true si este resultado NO se le puede entregar al cliente: el de 6
 *  dígitos de Netflix "sin opciones" (cambio de datos de la cuenta) y las
 *  sub-acciones sensibles de "con opciones". Lo ve solo el admin. */
// Claude por correo conectado: al cliente solo el correo «Tu enlace seguro
// a Claude está aquí» (o el mismo en inglés); cualquier otro correo de
// Claude/Anthropic (recibos, cambios, avisos) va solo al admin.
const CLAUDE_LINK_SUBJECT_RE = /tu enlace seguro a claude|secure link to (log ?in to )?claude/i;
/** Correo de Claude que NO es el enlace de inicio de sesión: solo admin. */
export function isClaudeAdminOnlySubject(sourceId: string, subject: string): boolean {
  return sourceId === "correo_conectado" && /anthropic|claude/i.test(subject || "") && !CLAUDE_LINK_SUBJECT_RE.test(subject || "");
}
function isClaudeMailResult(r: CodeLookupResult): boolean {
  return /anthropic|claude/i.test(String(r.subject ?? "")) || /anthropic/i.test(String(r.emailHtml ?? "").slice(0, 20000));
}

const mailText = (r: CodeLookupResult) => String(r.subject ?? "") + "\n" + (r.emailHtml ? emailHtmlToText(r.emailHtml) : "");
const AMAZON_LOGIN_RE = /verific|\botp\b|one[- ]time|un solo uso|inici(ar|o de) sesi[oó]n|sign[- ]?in|log[- ]?in/i;
function isAmazonMailResult(r: CodeLookupResult): boolean {
  if (r.kind === "link" && /^https?:\/\/([\w-]+\.)*(amazon\.[a-z.]{2,6}|primevideo\.com)(\/|$)/i.test(r.value ?? "")) return true;
  return /\bamazon\b|prime ?video/i.test(mailText(r).slice(0, 2000));
}

export function isAdminOnlyResult(sourceId: string, result: CodeLookupResult): boolean {
  if (!result.found) return false;
  if (sourceId === "correo_conectado") {
    if (isClaudeMailResult(result)) return !CLAUDE_LINK_SUBJECT_RE.test(String(result.subject ?? ""));
    // Cambiar o recuperar contraseña, correo o teléfono: solo el admin, en cualquier plataforma.
    if (isAccountChangeResult(result)) return true;
    // Amazon / Prime Video: al cliente solo el código de 6 dígitos para entrar; ni enlaces ni otros avisos.
    if (isAmazonMailResult(result)) return !(result.kind === "code" && /^\d{6}$/.test(result.value ?? "") && AMAZON_LOGIN_RE.test(mailText(result)));
    return false;
  }
  // Netflix (Pally, José, Juanpa): al cliente se le entrega el código de
  // inicio de sesión de 4 dígitos, el link de inicio de sesión y el de
  // «Hogar». Los códigos de 6 dígitos y los cambios de datos, nunca.
  if (isLoginCodeOnlySource(sourceId)) return !isLoginCode(result) && !loginLinkOf(result) && !(deliversHousehold(sourceId) && householdLinkOf(result)) && !deliversSixDigit(sourceId, result);
  // Vegamig (Prime Video / Crunchyroll): su página es para clientes, todo
  // lo que llega se le entrega (decisión del negocio, nov-2026).
  if (deliversEverything(sourceId)) return false;
  // Disney+ por Pally y bandeja de Juanpa: solo el código de acceso único (6 dígitos).
  if (sourceId === "juanpa_disney" || sourceId === "disney_sin_opciones") return !isDisneyAccessCode(result);
  if (ADMIN_ONLY_SOURCES.includes(sourceId)) return true;
  // Prime Video y HBO Max por bandeja de Juanpa (y HBO Max de Rayzen): el código (o enlace) de
  // inicio de sesión, nunca los de cambio de datos (contraseña, correo, teléfono).
  if (sourceId === "juanpa_prime" || sourceId === "juanpa_hbo" || sourceId === RAYZEN_ID) return isAccountChangeResult(result) || (result.kind !== "code" && result.kind !== "link");
  const netflix6 = (sourceId === "netflix_sin_opciones" || sourceId === "joseb_netflix") && result.kind === "code" && result.value?.length === 6;
  return netflix6 || isSensitiveResult(result);
}

// Netflix por Pally y por José Streaming: solo inicio de sesión — el
// código de 4 dígitos o el link de inicio de sesión. Ni 6 dígitos, ni
// Hogar, ni cambios de cuenta. Disney+ y ChatGPT no entran acá.
const LOGIN_CODE_ONLY_SOURCES = ["netflix_sin_opciones", "netflix_con_opciones", "joseb_netflix", "juanpa_bandeja", "tioj_xrecm", "spotpre_bandeja", "frankorosu_netflix"];

/** Fuentes cuya página ya es para clientes: TODO lo que llega se entrega
 *  (también lo que parece cambio de datos). Hoy solo Vegamig. */
export function deliversEverything(sourceId: string | null): boolean {
  // Ozark: el cliente elige la opción (nunca «Restablecer contraseña»), se entrega lo que llegue.
  return sourceId === "vegamig_web" || sourceId === OZARK_ID;
}

// Fuentes de Netflix cuyos enlaces de «Hogar» (actualizar hogar / estoy de
// viaje del hogar) se le entregan al cliente (pedido del dueño, nov-2026).
const HOUSEHOLD_DELIVER_SOURCES = ["juanpa_bandeja", "netflix_sin_opciones", "netflix_con_opciones", "joseb_netflix", "tioj_xrecm", "spotpre_bandeja", "frankorosu_netflix"];
// Fuentes de Netflix que también entregan al cliente el código de 6 dígitos
// (verificación de inicio de sesión). Qwerty Store: pedido del dueño, dic-2026.
const SIX_DIGIT_DELIVER_SOURCES = ["spotpre_bandeja", "frankorosu_netflix"];
export function deliversSixDigit(sourceId: string | null, result: CodeLookupResult): boolean {
  return !!sourceId && SIX_DIGIT_DELIVER_SOURCES.includes(sourceId) && result.found && result.kind === "code" && /^\d{6}$/.test(result.value ?? "");
}
export function deliversHousehold(sourceId: string | null): boolean {
  return !!sourceId && HOUSEHOLD_DELIVER_SOURCES.includes(sourceId);
}

const HOUSEHOLD_RE = /hogar|household|update-primary-location/i;
/** El enlace de «Hogar» del resultado (por el asunto, el botón o la
 *  dirección), o null. Nunca uno de cambio de datos. */
export function householdLinkOf(result: CodeLookupResult): string | null {
  if (!result.found || result.kind !== "link" || !result.value) return null;
  if (CHANGE_LINK_RE.test(result.value)) return null;
  if (HOUSEHOLD_RE.test(String(result.subject || "")) || HOUSEHOLD_RE.test(result.value)) return result.value;
  for (const m of String(result.emailHtml || "").matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtmlEntities(m[2] ?? "").trim();
    const text = decodeHtmlEntities((m[3] ?? "").replace(/<[^>]+>/g, " "));
    if (href === result.value && HOUSEHOLD_RE.test(text)) return href;
  }
  return null;
}

export function isLoginCodeOnlySource(sourceId: string | null): boolean {
  return !!sourceId && LOGIN_CODE_ONLY_SOURCES.includes(sourceId);
}

export function isLoginCode(result: CodeLookupResult): boolean {
  return result.found && result.kind === "code" && /^\d{4}$/.test(result.value ?? "");
}

// Links de inicio de sesión de Netflix: «Iniciar sesión» (/ilum…) y
// «Estoy de viaje» (travel/verify). Hogar y cambios de cuenta NO.
const LOGIN_LINK_URL_RE = /netflix\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:ilum|login|signin|(?:account\/)?travel\/verify)\b/i;
const LOGIN_LINK_TEXT_RE = /inici(?:ar|a) sesi[oó]n|sign[- ]?in\b|acceso temporal|temporary access/i;
const NOT_LOGIN_LINK_RE = /update-primary-location|household|hogar|password|passwd|contrase|reset|recover|pally\.digital/i;

export function isLoginLinkUrl(url: string): boolean {
  return LOGIN_LINK_URL_RE.test(url) && !NOT_LOGIN_LINK_RE.test(url);
}

/** El link de inicio de sesión del resultado, o null. Si la fuente se quedó
 *  con otro enlace del correo (el logo, ayuda…), lo busca entre los botones. */
export function loginLinkOf(result: CodeLookupResult): string | null {
  if (!result.found || result.kind !== "link") return null;
  if (result.value && isLoginLinkUrl(result.value)) return result.value;
  for (const m of String(result.emailHtml || "").matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtmlEntities(m[2] ?? "").trim();
    if (!/^https?:\/\//i.test(href) || NOT_LOGIN_LINK_RE.test(href)) continue;
    const text = decodeHtmlEntities((m[3] ?? "").replace(/<[^>]+>/g, " "));
    if (isLoginLinkUrl(href) || LOGIN_LINK_TEXT_RE.test(text)) return href;
  }
  return null;
}

// Netflix «Aprueba la nueva solicitud de inicio de sesión» (cuando en una TV
// se pone el correo y se elige aprobar desde otro dispositivo): «Aprobar» es
// un link de inicio de sesión (/ilum?code=…) que vence en 15 min y sirve una
// vez; «Rechazar» va a /denysignin. Se entregan los dos como botones, con el
// dispositivo que pidió entrar (ej. «LG - Smart TV»).
export type LoginApproval = { approveUrl: string; denyUrl: string | null; device: string | null };

const APPROVAL_SUBJECT_RE = /solicitud de inicio de sesi[oó]n|sign-?in request|solicita[cç][aã]o de (login|acesso|in[ií]cio de sess[aã]o)/i;
const APPROVAL_TEXT_RE = /aprueba la (nueva )?solicitud de inicio de sesi[oó]n|approve (the |this )?(new )?sign-?in request|aprove a (nova )?solicita[cç][aã]o/i;
const DENY_URL_RE = /^https:\/\/(www\.)?netflix\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?denysignin\b/i;

export function loginApprovalOf(result: CodeLookupResult): LoginApproval | null {
  if (!result.found || result.kind !== "link") return null;
  const html = String(result.emailHtml || "");
  if (!html) return null;
  if (!APPROVAL_SUBJECT_RE.test(String(result.subject || "")) && !APPROVAL_TEXT_RE.test(emailHtmlToText(html))) return null;
  let approveUrl: string | null = null;
  let denyUrl: string | null = null;
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtmlEntities(m[2] ?? "").trim();
    if (!/^https:\/\/([a-z0-9-]+\.)*netflix\.com\//i.test(href)) continue;
    const label = decodeHtmlEntities((m[3] ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!denyUrl && (DENY_URL_RE.test(href) || /^(rechazar|deny|reject|recusar)$/i.test(label))) denyUrl = href;
    else if (!approveUrl && isLoginLinkUrl(href) && /^(aprobar|approve|aprovar)$/i.test(label)) approveUrl = href;
  }
  approveUrl = approveUrl ?? loginLinkOf(result);
  if (!approveUrl) return null;
  const rawDevice = html.match(/icon_[a-z_]+\.png[\s\S]{0,1500}?class="copy h3[^"]*"[^>]*>\s*([^<]{2,60}?)\s*<\/td>/i)?.[1] ?? "";
  const device = decodeHtmlEntities(rawDevice).replace(/\s+/g, " ").trim();
  return { approveUrl, denyUrl, device: device || null };
}

// Crunchyroll: correo con el enlace para confirmar el dispositivo / inicio de
// sesión (llega por Vegamig). Solo se reconoce si el enlace es el de
// confirmar: nunca el de rechazar, restablecer clave ni los de ayuda.
// Crunchyroll en español: «ESTO FUI YO»; en inglés: «THIS WAS ME» (el «NO» lo filtra CR_NOT_RE).
const CR_CONFIRM_RE = /(confirm|verif|activ|autoriz|authoriz|aprob|approve|dispositivo|device|inicio de sesi|sign-?in|log-?in|s[ií],? (fui|soy) yo|(esto|eso) fui yo|^\s*fui yo|yes,? (it|this)|(it|this) was me)/i;
const CR_NOT_RE = /(deny|deneg|rechaz|reject|no fui yo|not me|was not me|wasn.t me|unsubscribe|desuscrib|password|contrase|reset|recuper|forgot|help|ayuda|support|privacy|terms)/i;

export function crunchyrollConfirmLinkOf(result: CodeLookupResult): { url: string } | null {
  if (!result.found || result.kind !== "link" || !result.value || !/^https:\/\//i.test(result.value)) return null;
  const html = String(result.emailHtml || "");
  if (!html) return null;
  const subject = String(result.subject || "");
  const text = emailHtmlToText(html);
  if (!/crunchyroll/i.test(subject + " " + text + " " + result.value)) return null;
  let label = "";
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (decodeHtmlEntities(m[2] ?? "").trim() === result.value) { label = emailHtmlToText(m[3] ?? "").replace(/\s+/g, " ").trim(); break; }
  }
  if (CR_NOT_RE.test(label) || CR_NOT_RE.test(result.value) || CR_NOT_RE.test(subject)) return null;
  if (!CR_CONFIRM_RE.test(label) && !CR_CONFIRM_RE.test(result.value) && !CR_CONFIRM_RE.test(subject)) return null;
  return { url: result.value };
}

/** Por qué este correo NO se le entrega al cliente (null = sí se entrega).
 *  Una sola regla para el pedido con link y para la lista de 24 h. */
export function clientBlockReason(sourceId: string, result: CodeLookupResult): string | null {
  if (!deliversEverything(sourceId) && isAccountChangeResult(result)) {
    return "Llegó un correo de cambio de datos de la cuenta (no se entrega).";
  }
  if (isLoginCodeOnlySource(sourceId) && !isLoginCode(result) && !loginLinkOf(result) && !(deliversHousehold(sourceId) && householdLinkOf(result)) && !deliversSixDigit(sourceId, result)) {
    return "Llegó un correo que no es de inicio de sesión (no se entrega).";
  }
  if (isAdminOnlyResult(sourceId, result)) return "Llegó un código que solo ve el admin (6 dígitos / Hogar).";
  return null;
}

/** Búsqueda para el CLIENTE (asistente del chat): en Netflix por Pally
 *  "con opciones" consulta solo «Código Inicio Sesión» (4 dígitos) — no
 *  prueba las demás opciones, así se generan muchas menos consultas al
 *  proveedor. El resto de fuentes, igual que lookupCodeWithRetries. */
export function lookupCodeForClientWithRetries(
  sourceId: string, email: string, exclude: SeenCode | null = null
): Promise<CodeLookupResult> {
  if (sourceId === "netflix_con_opciones") {
    return lookupCodeActionWithRetries(sourceId, email, "codigo_login", exclude);
  }
  if (INBOX_LINK_SOURCES.includes(sourceId)) return lookupQuickPageWithRetries(sourceId, email, exclude);
  return lookupCodeWithRetries(sourceId, email, exclude);
}

/** Bandeja de Juanpa (responde en ~0,2 s): cada 5 s durante 1 minuto; si la
 *  página tarda o falla, cada 20 s (ver laneIsSlow en codes-lanes.ts). */
async function lookupQuickPageWithRetries(sourceId: string, email: string, exclude: SeenCode | null): Promise<CodeLookupResult> {
  const started = Date.now();
  for (;;) {
    let result: CodeLookupResult = { found: false, kind: null, value: null };
    try { result = await lookupCode(sourceId, email); } catch { /* se reintenta igual */ }
    if (result.found && !isSameCode(result, exclude)) return result;
    const wait = laneIsSlow(sourceId) ? 20_000 : 5_000;
    if (Date.now() - started + wait > 60_000) return { found: false, kind: null, value: null };
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/** Sub-acciones de una fuente, para que el admin elija puntualmente qué
 *  consultar (ej. "solo el código de 6 dígitos") en vez de probarlas
 *  todas a ciegas — null si la fuente no tiene sub-acciones. */
export function listSourceActions(sourceId: string | null): { id: string; label: string }[] | null {
  if (sourceId !== "netflix_con_opciones") return null;
  return [{ id: "codigo_login", label: "Código" }, { id: "link_login", label: "Link" }];
}

/** Consulta puntual de UNA sub-acción específica — para fuentes sin
 *  sub-acciones (actionId ausente o no aplica), cae a la consulta normal. */
export async function lookupCodeAction(sourceId: string, email: string, actionId?: string): Promise<CodeLookupResult> {
  if (sourceId === "netflix_con_opciones" && actionId) {
    const id = actionId === LEGACY_COMBO_ID ? "codigo_login" : actionId;
    return observed(sourceId, email, () => lookupConOpcionesAction(email, id), id);
  }
  // Ozark: la opción la elige el cliente; la plataforma sale de la cuenta que consulta.
  if (sourceId === OZARK_ID) {
    // En mantenimiento solo busca el admin, para probar antes de reactivar.
    if (ozarkInMaintenance() && lookupContext.getStore()?.origin !== "panel") throw new ProviderError("provider", OZARK_MAINT_MESSAGE);
    const platform = ozarkPlatformOf(lookupContext.getStore()?.accountId);
    return observed(sourceId, email, () => lookupOzark(email, platform, actionId || undefined), actionId || "");
  }
  return lookupCode(sourceId, email);
}

async function lookupConOpcionesAction(email: string, actionId: string): Promise<CodeLookupResult> {
  const action = CON_OPCIONES_ACTIONS.find(a => a.id === actionId);
  if (!action) return { found: false, kind: null, value: null };
  const result = withFallbackExtraction(await fetchFromPallyDigitalConOpciones(email, PALLY_ACCESS_CODE, action.accion));
  return result.found ? { ...result, sourceAction: action.id } : result;
}

// ─────────────────────────────────────────────────────────────
// "Streaming Market — página de códigos" (bot2.nexbolstore.com) — a
// diferencia de PallyStore pide iniciar sesión (cookie PHPSESSID). Flujo,
// igual al de su propia página: /visor/verificar responde
// {"encontrado":true|false}; si llegó, POST /visor/buscar redirige a
// /visor con el código y la hora de "Recibido" en el HTML. Por ahora
// solo ChatGPT (plataforma_id=1).
// ─────────────────────────────────────────────────────────────

const SM_BASE = "https://bot2.nexbolstore.com";
const SM_CHATGPT_PLATFORM_ID = "1";
const SM_NOT_FOUND: CodeLookupResult = { found: false, kind: null, value: null };

type SmLogin = { user: string; password: string };

// Una sesión (cookie) por usuario — cada usuario solo ve sus propios correos.
const smCookies = new Map<string, string>();
// La página guarda el último resultado en la sesión (buscar → visor), así
// que dos búsquedas a la vez con la misma sesión podrían cruzarse — se
// atienden de a una.
let smQueue: Promise<unknown> = Promise.resolve();

function smSessionCookie(setCookie: string[] | undefined): string | null {
  const raw = setCookie?.find(c => c.startsWith("PHPSESSID="));
  return raw ? raw.split(";")[0] : null;
}

async function smLogin(login: SmLogin): Promise<string> {
  const page = await axios.get(`${SM_BASE}/auth/login`, { timeout: 15_000, maxRedirects: 0, validateStatus: () => true });
  let cookie = smSessionCookie(page.headers["set-cookie"]);
  if (!cookie) throw new Error("Streaming Market no devolvió cookie de sesión.");

  const body = new URLSearchParams({ nombre_usuario: login.user, password: login.password });
  const res = await axios.post(`${SM_BASE}/auth/login`, body.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
    timeout: 15_000, maxRedirects: 0, validateStatus: () => true,
  });
  // Un login correcto redirige al visor; uno rechazado vuelve al login.
  const location = String(res.headers.location ?? "");
  if (res.status < 300 || res.status >= 400 || location.includes("/auth/login")) {
    throw new ProviderError("session", `Streaming Market rechazó el usuario ${login.user} (¿cambió la contraseña?).`);
  }
  cookie = smSessionCookie(res.headers["set-cookie"]) ?? cookie;
  return cookie;
}

function smParseVisor(html: string): CodeLookupResult {
  const code = html.match(/class="codigo mono">\s*([^<]+?)\s*</)?.[1];
  if (!code) return SM_NOT_FOUND;
  const received = html.match(/Recibido:<\/strong>\s*([^<]+?)\s*</)?.[1];
  const link = code.match(/https?:\/\/\S+/)?.[0];
  return {
    found: true,
    kind: link ? "link" : "code",
    value: link ?? code,
    ...(received ? { providerReceivedAt: received } : {}),
  };
}

async function smLookupOnce(email: string, login: SmLogin, allowRelogin: boolean): Promise<CodeLookupResult> {
  let cookie = smCookies.get(login.user);
  const relogged = !allowRelogin;
  if (!cookie) {
    cookie = await smLogin(login);
    smCookies.set(login.user, cookie);
  }
  const query = new URLSearchParams({ plataforma_id: SM_CHATGPT_PLATFORM_ID, correo_remitente: email });

  const check = await axios.get(`${SM_BASE}/visor/verificar?${query}`, {
    headers: { Cookie: cookie }, timeout: 15_000, maxRedirects: 0, validateStatus: () => true,
  });
  // Sesión vencida: el sitio redirige al login en vez de responder JSON.
  if (check.status !== 200 || typeof check.data !== "object" || check.data === null) {
    smCookies.delete(login.user);
    if (allowRelogin) return smLookupOnce(email, login, false);
    throw new ProviderError("session", "Streaming Market no aceptó la sesión ni después de volver a entrar.");
  }
  if (!check.data.encontrado) {
    return { ...SM_NOT_FOUND, providerMessage: "Streaming Market: aún no llegó ningún código a este correo.", ...(relogged ? { relogged } : {}) };
  }

  const res = await axios.post(`${SM_BASE}/visor/buscar`, query.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie }, timeout: 15_000,
  });
  const parsed = smParseVisor(String(res.data));
  return relogged ? { ...parsed, relogged } : parsed;
}

// Prueba con cada usuario configurado hasta que alguno tenga el correo —
// así no hace falta elegir a mano con qué usuario va cada cuenta.
async function smLookupAnyLogin(email: string): Promise<CodeLookupResult> {
  if (env.STREAMING_MARKET_LOGINS.length === 0) {
    throw new ProviderError("session", "No hay usuarios de Streaming Market configurados en el servidor.");
  }
  let lastNotFound: CodeLookupResult | null = null;
  let lastError: unknown = null;
  for (const login of env.STREAMING_MARKET_LOGINS) {
    try {
      const result = await smLookupOnce(email, login, true);
      if (result.found) return result;
      lastNotFound = result;
    } catch (err) {
      // Un usuario caído o rechazado no frena a los demás.
      lastError = err;
    }
  }
  if (!lastNotFound && lastError) throw lastError;
  return lastNotFound ?? SM_NOT_FOUND;
}

function lookupStreamingMarket(email: string): Promise<CodeLookupResult> {
  const run = smQueue.then(() => smLookupAnyLogin(email));
  smQueue = run.catch(() => undefined);
  return run;
}

// ── Vegamig (Prime Video / Crunchyroll) ──
// Página pública, sin usuario: se manda el correo (POST email_cliente) y
// devuelve la misma página con el último correo que le llegó, incrustado
// en un <iframe srcdoc="..."> (HTML escapado). Si no hay nada, no trae
// el recuadro "success-text". Del correo se saca el código (Amazon: "your
// verification code is: 123456") o, si no hay código, el enlace de
// confirmación (Crunchyroll: "confirmar correo").

const VG_URL = "https://vegamig.com/solicitud%20codigo/index.php";
const VG_NOT_FOUND: CodeLookupResult = { found: false, kind: null, value: null };

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'").replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function emailHtmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\b[^>]*>|<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    // Netflix rellena el correo con cientos de caracteres invisibles (͏ y
    // guiones suaves) entre «Ingresa este código» y el número: se quitan.
    .replace(/[\u034F\u00AD\u200B-\u200D\u2060\uFEFF]/g, "")
    .split("\n").map(l => l.replace(/[\s\u200a]+/g, " ").trim()).filter(Boolean).join("\n");
}

// Texto típico del botón que hay que tocar (Crunchyroll: confirmar correo
// / dispositivo). Si ninguno calza, se usa el primer enlace con forma de
// botón que no sea de los de abajo (ayuda, redes, darse de baja…).
const VG_CONFIRM_LINK = /(confirm|verif|activ|validar|validate|aprob|approve|autoriz|authoriz|s[ií],? (fui|soy) yo|it was me|this was me|yes,? it|continu|s[ií],? la envi[eé] yo|obtener c[oó]digo|get code|actualizar (tu )?hogar|update (your )?household|update-primary-location|travel\/verify)/i;
const VG_IGNORE_LINK = /(deny|deneg|no fui yo|not me|wasn.t me|unsubscribe|desuscrib|darte de baja|preferenc|privacy|privacidad|help|ayuda|support|soporte|centro de|reset|password|contrase|terms|t[eé]rminos|facebook|twitter|instagram|youtube|tiktok|discord|app store|google play|view in browser|ver en (el )?navegador)/i;
const VG_BUTTON_TAG = /(background|bgcolor|padding|border-radius|class="[^"]*(button|btn|cta)|role="button")/i;
// Años (ej. "© 2026") no son códigos.
const isYear = (d: string) => /^(19|20)\d\d$/.test(d);

export function parseVegamigPage(page: string): CodeLookupResult {
  if (!/class="success-text"/.test(page)) return VG_NOT_FOUND;
  const srcdoc = page.match(/srcdoc="([^"]*)"/)?.[1];
  if (!srcdoc) return VG_NOT_FOUND;

  const emailHtml = decodeHtmlEntities(srcdoc);
  const said = emailHtmlToText(emailHtml).match(/(?:When|Cu[aá]ndo|Fecha)\s*:\s*([^\n]+)/i)?.[1]?.trim();
  const at = parseProviderDate(said);
  const received = at ? at.toISOString() : said; // con zona clara: así se ordena y se sabe si es viejo
  // Lo que muestra esta página es para el cliente, sin restricciones.
  const r = extractCodeFromEmailHtml(emailHtml, received, { anyButtonFallback: true });
  return { ...r, emailHtml, ...(received && !r.providerReceivedAt ? { providerReceivedAt: received } : {}) };
}

/** Saca el código (o el enlace a tocar) de un correo en HTML — compartido
 *  por las fuentes que muestran el correo completo (Vegamig, José Streaming).
 *  anyButtonFallback: si no hay código ni botón "de confirmar", usar el
 *  primer botón del correo (sirve en Crunchyroll; en Netflix no, porque sus
 *  correos sin código traen "Ver todas las series" como botón). */
export function extractCodeFromEmailHtml(
  emailHtml: string, received: string | undefined, opts: { anyButtonFallback: boolean }
): CodeLookupResult {
  const text = emailHtmlToText(emailHtml);
  const extra = received ? { providerReceivedAt: received } : {};

  // FranKorosu entrega el código o el enlace ya separado (ver franBody): se usa tal cual.
  const exact = emailHtml.match(/<b data-exact-code="(\d{4,8})"/)?.[1];
  if (exact) return { found: true, kind: "code", value: exact, ...extra };
  const exactLink = emailHtml.match(/<a data-exact-link href="([^"]+)"/)?.[1];
  if (exactLink) return { found: true, kind: "link", value: decodeHtmlEntities(exactLink), ...extra };

  // 0) Netflix: el código va solo en una celda con letra grande y espaciada
  // (así no se confunde con el teléfono de ayuda «800 953 9947»).
  const netflixCell = emailHtml.match(/letter-spacing:\s*\d+px;[^>]*>\s*(\d{4,8})\s*</i)?.[1];
  if (netflixCell && !isYear(netflixCell)) return { found: true, kind: "code", value: netflixCell, ...extra };

  // 1) Código explícito ("your verification code is: 123456").
  const code = text.match(/(?:code|c[oó]digo)[^\d]{0,80}?\b(\d{4,8})\b/i)?.[1];
  if (code && !isYear(code)) return { found: true, kind: "code", value: code, ...extra };

  // 2) Botón / enlace de confirmar.
  const links = [...emailHtml.matchAll(/<a\b([^>]*)href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/gi)]
    .map(m => ({
      href:  decodeHtmlEntities(m[2] ?? ""),
      label: emailHtmlToText(m[4] ?? ""),
      isButton: VG_BUTTON_TAG.test((m[1] ?? "") + (m[3] ?? "")),
    }))
    .filter(l => /^https?:\/\//i.test(l.href) && !VG_IGNORE_LINK.test(l.label) && !VG_IGNORE_LINK.test(l.href));
  const confirm = links.find(l => VG_CONFIRM_LINK.test(l.label)) ?? links.find(l => VG_CONFIRM_LINK.test(l.href));
  if (confirm) return { found: true, kind: "link", value: confirm.href, ...extra };

  // 2b) Botón «Iniciar sesión» (Netflix manda a veces un link en vez de código).
  const signIn = links.find(l => isLoginLinkUrl(l.href)) ?? links.find(l => LOGIN_LINK_TEXT_RE.test(l.label) && !NOT_LOGIN_LINK_RE.test(l.href));
  if (signIn) return { found: true, kind: "link", value: signIn.href, ...extra };

  // 3) Número suelto en su propia caja (código sin la palabra "code").
  const loose = [...emailHtml.matchAll(/>\s*(\d{4,8})\s*</g)].map(m => m[1] ?? "").find(d => !isYear(d));
  if (loose) return { found: true, kind: "code", value: loose, ...extra };

  // 4) Cualquier otro botón (con texto) del correo.
  if (opts.anyButtonFallback) {
    const button = links.find(l => l.isButton && l.label);
    if (button) return { found: true, kind: "link", value: button.href, ...extra };
  }

  return VG_NOT_FOUND;
}

async function lookupVegamig(email: string): Promise<CodeLookupResult> {
  const res = await axios.post(VG_URL, new URLSearchParams({ email_cliente: email }).toString(), {
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      Referer: VG_URL,
    },
    timeout: 20_000,
    responseType: "text",
  });
  return parseVegamigPage(String(res.data));
}

// ── José Streaming (joseb.shop) — Netflix ──
// Pide usuario: POST auth_handler.php (username/password) deja la sesión en
// la cookie PHPSESSID; la búsqueda es POST search_handler.php (multipart:
// categoria_id=1 → Netflix, remitente=correo) y devuelve JSON
// { success, details: { subject, date }, html } con el último correo.
// Credenciales en .env.production: JOSEB_USER / JOSEB_PASSWORD.

// JOSEB_BASE_URL solo sirve para pruebas locales con un José falso.
const JB_BASE = process.env.JOSEB_BASE_URL || "https://joseb.shop";
const JB_NETFLIX_CATEGORY = "1";
const JB_DISNEY_CATEGORY  = "3"; // confirmado con una búsqueda real (nov-2026)
const JB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
let jbCookie: string | null = null;
let jbCookieAt = 0;
let jbQueue: Promise<unknown> = Promise.resolve();

// José corta la sesión cuando pasa un rato sin uso (es lo que pasa en su
// web si se deja abierta: «error, vuelve a iniciar sesión»). Antes solo se
// volvía a entrar si la respuesta NO era JSON — si José avisaba con un JSON
// de error, se tomaba como «no llegó» y el cliente esperaba para siempre.
// Ahora: se renueva la sesión antes de que venza y ante cualquier aviso de
// sesión, y su mensaje queda registrado tal cual.
const JB_SESSION_MAX_MS = 12 * 60 * 1000;
const JB_AUTH_RE = /(sesi[oó]n|session|login|inicia|autentic|autoriz|token|expir|vencid|acceso denegado|unauthori[sz]ed|forbidden|csrf)/i;
const JB_NOT_FOUND_RE = /(no se encontr|no hay|sin resultados|not found|ning[uú]n (correo|mensaje|resultado)|no existen|no tiene correos|no se hallaron)/i;

type JbResponse = { data: any; raw: string; status: number };

function jbMessage(r: JbResponse): string {
  const d = r.data;
  if (d && typeof d === "object") return String(d.message ?? d.error ?? d.msg ?? d.mensaje ?? "").trim();
  return pageText(r.raw, 160);
}

function jbSessionCookie(setCookie: string[] | string | undefined): string | null {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const m = list.map(c => c.match(/PHPSESSID=([^;]+)/)?.[1]).find(Boolean);
  return m ? `PHPSESSID=${m}; cookies_accepted=true` : null;
}

async function jbLogin(): Promise<string> {
  if (!env.JOSEB_USER || !env.JOSEB_PASSWORD) throw new Error("Faltan JOSEB_USER / JOSEB_PASSWORD en .env.production.");
  const page = await axios.get(`${JB_BASE}/index.php`, { headers: { "User-Agent": JB_UA }, timeout: 15_000, maxRedirects: 0, validateStatus: () => true });
  let cookie = jbSessionCookie(page.headers["set-cookie"]) ?? "cookies_accepted=true";
  const res = await axios.post(`${JB_BASE}/auth_handler.php`,
    new URLSearchParams({ username: env.JOSEB_USER, password: env.JOSEB_PASSWORD }).toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, "User-Agent": JB_UA, Referer: `${JB_BASE}/index.php` },
      timeout: 15_000, maxRedirects: 0, validateStatus: () => true,
    });
  cookie = jbSessionCookie(res.headers["set-cookie"]) ?? cookie;
  let loginData: any = null;
  try { loginData = typeof res.data === "string" ? JSON.parse(res.data) : res.data; } catch { /* página */ }
  if (loginData && typeof loginData === "object" && loginData.success === false) {
    throw new ProviderError("session", "José Streaming rechazó el usuario: " + String(loginData.message ?? loginData.error ?? "sin detalle"));
  }
  if (res.status >= 500) throw new ProviderError("provider", `José Streaming está caído (error ${res.status}).`);
  if (!cookie.includes("PHPSESSID")) throw new ProviderError("session", "José Streaming no devolvió sesión al entrar.");
  return cookie;
}

async function jbSearch(email: string, cookie: string, category: string): Promise<JbResponse> {
  const boundary = "----LiordarkBoundary" + Math.random().toString(16).slice(2);
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="categoria_id"\r\n\r\n${category}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="remitente"\r\n\r\n${email}\r\n` +
    `--${boundary}--\r\n`;
  const res = await axios.post(`${JB_BASE}/search_handler.php`, body, {
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`, Cookie: cookie,
      "User-Agent": JB_UA, Referer: `${JB_BASE}/index.php`, Accept: "*/*",
    },
    timeout: 20_000, maxRedirects: 0, validateStatus: () => true, responseType: "text", transformResponse: r => r,
  });
  const raw = String(res.data ?? "");
  let data: any = null;   // null = no vino JSON (sesión vencida: HTML/redirección)
  try { data = JSON.parse(raw); } catch { /* página */ }
  if (data === null && res.status >= 500) throw new ProviderError("provider", `José Streaming está caído (error ${res.status}).`);
  return { data, raw, status: res.status };
}

/** Adjunta el correo completo de José (para el visor). */
function withEmail(result: CodeLookupResult, data: any): CodeLookupResult {
  const subject = typeof data?.details?.subject === "string" ? data.details.subject : undefined;
  const received = typeof data?.details?.date === "string" ? data.details.date : undefined;
  return {
    ...result,
    emailHtml: data.html,
    ...(subject ? { subject } : {}),
    ...(received && !result.providerReceivedAt ? { providerReceivedAt: received } : {}),
  };
}

/** JSON de search_handler → código/enlace. Exportado para pruebas. */
export function parseJosebResponse(data: any): CodeLookupResult {
  if (!data || data.success !== true || typeof data.html !== "string") return VG_NOT_FOUND;
  const received = typeof data.details?.date === "string" ? data.details.date : undefined;
  return withEmail(extractCodeFromEmailHtml(data.html, received, { anyButtonFallback: false }), data);
}

/**
 * Disney+ (categoría 3): el correo trae el "código de acceso único" de 6
 * dígitos en texto (el idioma varía — el de prueba vino en checo), sin
 * botón. Se toma el primer número de exactamente 6 dígitos del cuerpo
 * (la dirección/registro de Disney al pie tienen 4 u 8 dígitos).
 * Exportado para pruebas.
 */
export function parseJosebDisneyResponse(data: any): CodeLookupResult {
  if (!data || data.success !== true || typeof data.html !== "string") return VG_NOT_FOUND;
  const received = typeof data.details?.date === "string" ? data.details.date : undefined;
  const code = emailHtmlToText(data.html).match(/(?<![\d.,/-])\d{6}(?![\d.,/-])/)?.[0];
  if (!code) return withEmail(VG_NOT_FOUND, data);
  return withEmail({ found: true, kind: "code", value: code, ...(received ? { providerReceivedAt: received } : {}) }, data);
}

async function jbFreshLogin(): Promise<string> {
  jbCookie = await jbLogin();
  jbCookieAt = Date.now();
  return jbCookie;
}

/** Respuesta de búsqueda → el JSON de José, con dos marcas propias:
 *  __relogged (se renovó la sesión) y __notFoundMessage (su aviso de
 *  «no hay correos»). Lanza ProviderError si José da un error real. */
async function jbLookupOnce(email: string, category: string): Promise<any> {
  let relogged = false;
  if (!jbCookie || Date.now() - jbCookieAt > JB_SESSION_MAX_MS) await jbFreshLogin();
  let r = await jbSearch(email, jbCookie!, category);

  const looksLikeSession = (x: JbResponse) => {
    if (x.data === null) return true;
    if (x.data?.success === true) return false;
    const msg = jbMessage(x);
    if (msg && JB_NOT_FOUND_RE.test(msg)) return false;
    // Sin mensaje: solo si la sesión ya tiene unos minutos (recién entrado, se le cree).
    return msg ? JB_AUTH_RE.test(msg) : Date.now() - jbCookieAt > 2 * 60 * 1000;
  };
  if (looksLikeSession(r)) {
    await jbFreshLogin();
    relogged = true;
    r = await jbSearch(email, jbCookie!, category);
  }

  if (r.data === null) {
    throw new ProviderError("session", "José Streaming no aceptó la sesión ni después de volver a entrar" +
      (pageText(r.raw, 100) ? ": «" + pageText(r.raw, 100) + "»" : "."));
  }
  if (r.data.success !== true) {
    const msg = jbMessage(r);
    if (!msg || JB_NOT_FOUND_RE.test(msg)) {
      return { ...r.data, __notFoundMessage: msg ? "José Streaming: " + msg : "José Streaming: no hay correos recientes.", __relogged: relogged };
    }
    throw new ProviderError(JB_AUTH_RE.test(msg) ? "session" : "provider", "José Streaming: " + msg);
  }
  return { ...r.data, __relogged: relogged };
}

/** Agrega al resultado el aviso de José y si se renovó la sesión. */
function jbDecorate(result: CodeLookupResult, data: any): CodeLookupResult {
  return {
    ...result,
    ...(!result.found && data?.__notFoundMessage ? { providerMessage: data.__notFoundMessage } : {}),
    ...(data?.__relogged ? { relogged: true } : {}),
  };
}

// Las búsquedas se hacen de a una (misma sesión para Netflix y Disney+).
function jbQueued(email: string, category: string): Promise<any> {
  const run = jbQueue.then(() => jbLookupOnce(email, category));
  jbQueue = run.catch(() => undefined);
  return run;
}

async function lookupJosebNetflix(email: string): Promise<CodeLookupResult> {
  const data = await jbQueued(email, JB_NETFLIX_CATEGORY);
  return jbDecorate(parseJosebResponse(data), data);
}

async function lookupJosebDisney(email: string): Promise<CodeLookupResult> {
  const data = await jbQueued(email, JB_DISNEY_CATEGORY);
  return jbDecorate(parseJosebDisneyResponse(data), data);
}


// ─────────────────────────────────────────────────────────────
// GRALEXANDER (latinocol.com) — Netflix «Estoy de viaje». Páginas
// públicas (sin usuario): se escribe el correo y listan TODOS los correos
// recientes de esa dirección (se borran cada día a las 24:00). El correo
// trae el botón «Obtener código» (vence en 15 min) que muestra el código
// de acceso temporal.
//  · Outlook (joma.latinocol.com): POST index.php → tabla HTML con
//    Asunto / Fecha / Vence («Caducado») y el id del correo; el cuerpo en
//    index4_body_prueba.php?email=…&id=….
//  · Yurama (jomayaa.latinocol.com): POST search_emails.php (multipart) →
//    JSON { emails: [{ subject, time, number, account_index }], error };
//    el cuerpo en redirect_to_view_email.php?email_number=…&account_index=….
// ─────────────────────────────────────────────────────────────

const LC_OUTLOOK = "https://joma.latinocol.com";
const LC_YURAMA  = "https://jomayaa.latinocol.com";
const LC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const lcCookies = new Map<string, string>();

function lcHeaders(base: string, extra: Record<string, string> = {}): Record<string, string> {
  const cookie = lcCookies.get(base);
  return { "User-Agent": LC_UA, Referer: base + "/", ...(cookie ? { Cookie: cookie } : {}), ...extra };
}

function lcKeepCookie(base: string, setCookie: string[] | string | undefined): void {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const sid = list.map(c => c.match(/PHPSESSID=([^;]+)/)?.[1]).find(Boolean);
  if (sid) lcCookies.set(base, "PHPSESSID=" + sid);
}

function cellText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Tabla de joma.latinocol.com → correos (más nuevo primero). Exportado para pruebas. */
export function parseLatinocolOutlookList(html: string): ListedEmail[] {
  const items: ListedEmail[] = [];
  for (const row of String(html || "").matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const inner = row[1] ?? "";
    const ref = inner.match(/data-id\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!ref) continue;
    const cells = [...inner.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c => cellText(c[1] ?? ""));
    items.push({
      ref: decodeHtmlEntities(ref),
      subject: cells[0] ?? "",
      ...(cells[1] ? { receivedAt: cells[1] } : {}),
      expired: /caducad|vencid|expirad/i.test(cells[2] ?? ""),
    });
  }
  return sortNewestFirst(items);
}

function sortNewestFirst(items: ListedEmail[]): ListedEmail[] {
  return items
    .map((it, i) => ({ it, i, t: parseProviderDate(it.receivedAt)?.getTime() ?? null }))
    .sort((a, b) => (a.t !== null && b.t !== null ? b.t - a.t : a.i - b.i))
    .map(x => x.it);
}

/** El correo listado → código/enlace (el resultado lleva el correo completo). */
export function listedEmailResult(item: ListedEmail, emailHtml: string, items: ListedEmail[]): CodeLookupResult {
  const r = extractCodeFromEmailHtml(emailHtml, item.receivedAt, { anyButtonFallback: false });
  return {
    ...r,
    emailHtml,
    subject: item.subject,
    ...(item.receivedAt ? { providerReceivedAt: item.receivedAt } : {}),
    ...(item.expired ? { expired: true } : {}),
    providerRef: item.ref,
    items,
    ...(r.found ? {} : { providerMessage: `Llegó «${item.subject}», pero no trae código ni enlace.` }),
  };
}

async function lcOutlookList(email: string): Promise<{ items: ListedEmail[]; html: string }> {
  const res = await axios.post(`${LC_OUTLOOK}/index.php`, new URLSearchParams({ email }).toString(), {
    headers: lcHeaders(LC_OUTLOOK, { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" }),
    timeout: 25_000, responseType: "text", transformResponse: r => r,
  });
  lcKeepCookie(LC_OUTLOOK, res.headers["set-cookie"]);
  const html = String(res.data ?? "");
  return { items: parseLatinocolOutlookList(html), html };
}

// Un correo ya llegado no cambia: su contenido se guarda en memoria (así el
// vigilante no lo vuelve a bajar cada 2 minutos).
const lcBodyCache = new Map<string, string>();
async function cachedBody(key: string, fetch: () => Promise<string>): Promise<string> {
  const hit = lcBodyCache.get(key);
  if (hit !== undefined) return hit;
  const body = await fetch();
  if (body.trim()) {
    lcBodyCache.set(key, body);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
  }
  return body;
}

async function lcOutlookBody(email: string, ref: string): Promise<string> {
  return cachedBody("outlook|" + email.toLowerCase() + "|" + ref, () => lcOutlookBodyFetch(email, ref));
}

async function lcOutlookBodyFetch(email: string, ref: string): Promise<string> {
  const res = await axios.get(`${LC_OUTLOOK}/index4_body_prueba.php`, {
    params: { email, id: ref }, headers: lcHeaders(LC_OUTLOOK), timeout: 25_000, responseType: "text", transformResponse: r => r,
  });
  lcKeepCookie(LC_OUTLOOK, res.headers["set-cookie"]);
  return String(res.data ?? "");
}

async function lookupLatinocolOutlook(email: string): Promise<CodeLookupResult> {
  const { items, html } = await lcOutlookList(email);
  if (!items.length) {
    const said = pageAlert(html) ?? pageText(html, 160);
    return { found: false, kind: null, value: null, items: [], providerMessage: said ? "Gralexander Outlook: " + said : "Gralexander Outlook: no llegó ningún correo hoy a esta dirección." };
  }
  const newest = items[0]!;
  return listedEmailResult(newest, await lcOutlookBody(email, newest.ref), items);
}

/** Respuesta JSON de jomayaa → correos (más nuevo primero). Exportado para pruebas. */
export function parseLatinocolYuramaList(data: any): ListedEmail[] {
  const list = Array.isArray(data?.emails) ? data.emails : [];
  const items: ListedEmail[] = list
    .filter((e: any) => e && e.number !== undefined && e.account_index !== undefined)
    .map((e: any) => ({
      ref: `${e.number}|${e.account_index}`,
      subject: decodeHtmlEntities(String(e.subject ?? "")).trim(),
      ...(e.time ? { receivedAt: String(e.time).trim() } : {}),
    }));
  // Sin fecha legible: el número de correo más alto es el más nuevo.
  const byNumber = [...items].sort((a, b) => Number(b.ref.split("|")[0]) - Number(a.ref.split("|")[0]));
  return items.some(i => parseProviderDate(i.receivedAt)) ? sortNewestFirst(items) : byNumber;
}

async function lcYuramaBody(ref: string, email = ""): Promise<string> {
  return cachedBody("yurama|" + email.toLowerCase() + "|" + ref, () => lcYuramaBodyFetch(ref));
}

async function lcYuramaBodyFetch(ref: string): Promise<string> {
  const [number, account] = ref.split("|");
  const res = await axios.get(`${LC_YURAMA}/redirect_to_view_email.php`, {
    params: { email_number: number, account_index: account }, headers: lcHeaders(LC_YURAMA), timeout: 25_000,
    responseType: "text", transformResponse: r => r,
  });
  lcKeepCookie(LC_YURAMA, res.headers["set-cookie"]);
  return String(res.data ?? "");
}

async function lookupLatinocolYurama(email: string): Promise<CodeLookupResult> {
  const boundary = "----LiordarkBoundary" + Math.random().toString(16).slice(2);
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="email"\r\n\r\n${email}\r\n--${boundary}--\r\n`;
  const res = await axios.post(`${LC_YURAMA}/search_emails.php`, body, {
    headers: lcHeaders(LC_YURAMA, { "Content-Type": `multipart/form-data; boundary=${boundary}`, Accept: "application/json, */*" }),
    timeout: 25_000, responseType: "text", transformResponse: r => r,
  });
  lcKeepCookie(LC_YURAMA, res.headers["set-cookie"]);
  const raw = String(res.data ?? "");
  let data: any = null;
  try { data = JSON.parse(raw); } catch { /* página */ }
  if (!data || typeof data !== "object") {
    throw new ProviderError("provider", "Gralexander Yurama respondió algo inesperado" + (pageText(raw, 100) ? ": «" + pageText(raw, 100) + "»" : "."));
  }
  const items = parseLatinocolYuramaList(data);
  if (!items.length) {
    const said = String(data.error ?? "").trim();
    return { found: false, kind: null, value: null, items: [], providerMessage: "Gralexander Yurama: " + (said || "no hay correos recientes.") };
  }
  const newest = items[0]!;
  return listedEmailResult(newest, await lcYuramaBody(newest.ref, email), items);
}

// ─────────────────────────────────────────────────────────────
// "Juanpa — bandeja" (mibalu.fun/buzon/<id>) — el proveedor da UN link de
// bandeja por cuenta (se pega en Accesos › Editar cuenta y NUNCA se le
// muestra al cliente: ahí también llegan los códigos de cambio de datos).
// La página trae TODOS los correos recientes de esa dirección con su
// contenido completo, en `let mail = [{subject, from, date, body}]`, el más
// nuevo primero: una sola consulta, sin pedir cada correo aparte.
// La hora viene en UTC (confirmado nov-2026: el último correo era de 8 min
// antes de la hora del servidor de ellos).
// ─────────────────────────────────────────────────────────────

const JP_UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";

export type JuanpaMail = { item: ListedEmail; body: string };

/** "11/11/2026 03:12:07" (UTC) → "2026-11-11T03:12:07Z". Si quedara en el
 *  futuro (el proveedor cambió de zona horaria), se corrige por horas. */
function juanpaDate(raw: string): string | undefined {
  const m = String(raw ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return undefined;
  let t = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  const ahead = t - Date.now();
  // Con el mismo margen: si su reloj va un minuto adelantado, no se le resta una hora de más.
  if (ahead > 5 * 60_000) t -= Math.ceil((ahead - 5 * 60_000) / 3_600_000) * 3_600_000;
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** El arreglo JSON que empieza en `start` (respeta textos con corchetes). */
function jsonArrayAt(s: string, start: number): string | null {
  if (s[start] !== "[") return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

/** La página guarda el asunto con «??» en vez de tildes: se toma el del
 *  propio correo (<title>) cuando lo trae, si no se repara lo común. */
function juanpaSubject(subject: string, body: string): string {
  const s = String(subject ?? "").trim();
  if (!s.includes("??")) return s;
  // Primero se reparan las palabras de siempre: el <title> de algunos
  // correos no sirve (Disney+ trae «MyDisney Email»).
  const repaired = s
    .replace(/([cC])\?\?digo/g, "$1ódigo").replace(/([sS])esi\?\?n/g, "$1esión").replace(/([vV])erificaci\?\?n/g, "$1erificación")
    .replace(/([iI])nformaci\?\?n/g, "$1nformación").replace(/([cC])ontrase\?\?a/g, "$1ontraseña").replace(/([aA])cci\?\?n/g, "$1cción")
    .replace(/\?\?nico/g, "único").replace(/\?\?ltimo/g, "último");
  if (!repaired.includes("??")) return repaired;
  const title = decodeHtmlEntities(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
  if (title && !title.includes("??") && title.length < 140) return title;
  return repaired;
}

/** Página de la bandeja → correos (más nuevo primero), o null si la página
 *  no es una bandeja (link vencido, error…). Exportado para pruebas.
 *  Lee los dos formatos: el viejo (`let mail = [...]`, con el correo
 *  completo) y el nuevo de nov-2026 (tarjetas con el código ya listo). */
export function parseJuanpaInbox(page: string, baseUrl?: string): JuanpaMail[] | null {
  const at = String(page || "").search(/let\s+mail\s*=\s*\[/);
  if (at < 0) return parseJuanpaCards(String(page || ""), baseUrl);
  const raw = jsonArrayAt(page, page.indexOf("[", at));
  if (!raw) return null;
  let list: any[];
  try { list = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const mails = list
    .filter(m => m && typeof m.body === "string")
    .map((m, i): JuanpaMail => {
      const body = String(m.body);
      const date = juanpaDate(String(m.date ?? ""));
      const subject = juanpaSubject(String(m.subject ?? ""), body);
      const ref = (date ?? "sin-fecha") + "#" + simpleHash(String(m.subject ?? "") + "|" + String(m.date ?? "") + "|" + body.length) + (date ? "" : "#" + i);
      return { item: { ref, subject, ...(date ? { receivedAt: date } : {}) }, body };
    });
  return mails
    .map((m, i) => ({ m, i, t: m.item.receivedAt ? Date.parse(m.item.receivedAt) : null }))
    .sort((a, b) => (a.t !== null && b.t !== null ? b.t - a.t : a.i - b.i))
    .map(x => x.m);
}

// ── Formato nuevo (nov-2026) ──
// La página ya no trae los correos: muestra «Códigos de tu cuenta» con una
// tarjeta <li> por código de las últimas 24 h. Cada tarjeta trae el tipo
// («Código de inicio de sesión»…), la hora en title="dd/mm/aaaa hh:mm" (hora
// del proveedor: UTC−4 al revisarlo) más «hace N minutos», el código ya
// extraído (o un enlace) y una línea con el asunto del correo.

/** «hace 1 minuto», «hace 19 horas», «hace unos segundos» → ms (o null). */
function juanpaAgoMs(raw: string): { ms: number; fine: boolean } | null {
  const t = decodeHtmlEntities(String(raw ?? "")).toLowerCase().replace(/\s+/g, " ").trim();
  if (/hace\s+(unos|pocos)?\s*segundos?|justo ahora|ahora mismo/.test(t)) return { ms: 0, fine: true };
  const m = t.match(/hace\s+(un|una|\d+)\s+(segundo|minuto|hora|d[ií]a)s?/);
  if (!m) return null;
  const n = m[1] === "un" || m[1] === "una" ? 1 : Number(m[1]);
  const unit = m[2]!.startsWith("seg") ? 1_000 : m[2]!.startsWith("min") ? 60_000 : m[2]!.startsWith("hor") ? 3_600_000 : 86_400_000;
  return { ms: n * unit, fine: unit <= 60_000 };
}

/** «15/11/2026 11:34» leído como si fuera UTC (luego se corrige la zona). */
function juanpaWallClock(raw: string): number | null {
  const m = String(raw ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
}

const JUANPA_HOUSEHOLD_RE = /hogar|household/i;
const JUANPA_LOGINISH_RE = /solicitud de inicio de sesi[oó]n|inici(?:a|ar) sesi[oó]n|acceso temporal|de viaje|sign-?in request|temporary access/i;

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Tarjetas del formato nuevo → «correos» (para que el resto del flujo —
 *  código vs. cambio de datos, bandeja del panel— siga igual), o null si la
 *  página no es una bandeja. Exportado para pruebas. */
export function parseJuanpaCards(page: string, baseUrl?: string): JuanpaMail[] | null {
  if (!/C(?:ó|o|&oacute;)digos de tu cuenta/i.test(page)) return null;
  const cards = [...page.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(m => m[1] ?? "");
  const now = Date.now();
  const parsed = cards.map(li => {
    const label = emailHtmlToText(li.match(/<span[^>]*font-semibold[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? "").trim();
    const timeTag = li.match(/<span[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/span>/i);
    const wall = juanpaWallClock(timeTag?.[1] ?? "");
    const ago = juanpaAgoMs(timeTag?.[2] ?? "");
    const code = emailHtmlToText(
      li.match(/<[a-z]+[^>]*\bid="codigo-[^"]*"[^>]*>([\s\S]*?)<\/[a-z]+>/i)?.[1]
      ?? li.match(/<span[^>]*font-mono[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ""
    ).replace(/\s+/g, "");
    // Desde nov-2026 los enlaces vienen relativos y firmados
    // (/codigos/enlace/<id>?expires=…&signature=…): se completan con el
    // dominio de la bandeja para que el cliente reciba un link que abra.
    const links = [...li.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map(m => ({ href: juanpaAbsUrl(decodeHtmlEntities(m[1] ?? "").trim(), baseUrl), label: emailHtmlToText(m[2] ?? "").trim() }))
      .filter((l): l is { href: string; label: string } => !!l.href);
    const line = emailHtmlToText(li.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "").trim();
    const subject = (line.replace(/\s*·\s*\d{1,2}\/\d{1,2}\/\d{4}.*$/, "").trim()) || label;
    return { label, wall, ago, code, links, subject, rawTime: timeTag?.[1] ?? "" };
  }).filter(c => c.code || c.links.length);

  // Zona horaria del proveedor: la que hace calzar la hora de la tarjeta con
  // «hace N minutos». Si ninguna lo dice con precisión, UTC−4 (lo visto).
  const ref = parsed.find(c => c.wall !== null && c.ago && c.ago.fine);
  const shiftH = ref ? Math.round((now - ref.ago!.ms - ref.wall!) / 3_600_000) : 4;

  const mails = parsed.map((c, i): JuanpaMail => {
    let t = c.wall !== null ? c.wall + shiftH * 3_600_000 : (c.ago ? now - c.ago.ms : null);
    if (t !== null && t - now > 5 * 60_000) t = c.ago ? now - c.ago.ms : now;
    const receivedAt = t !== null ? new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z") : undefined;
    // «Correo» armado con lo que muestra la tarjeta: el código va en una
    // celda espaciada (como en los correos de Netflix). Los enlaces vienen
    // como «Abrir enlace» hacia el proveedor (mibalu.fun/codigos/enlace/…),
    // sin pistas en la URL: el tipo se saca del asunto. «Nueva solicitud de
    // inicio de sesión» → «Iniciar sesión» (se entrega como «Aprobar»);
    // hogar → «Actualizar hogar» (nunca como inicio de sesión); otro → «Continuar».
    const linkLabel = JUANPA_HOUSEHOLD_RE.test(c.subject) ? "Actualizar hogar"
      : JUANPA_LOGINISH_RE.test(c.subject) ? "Iniciar sesión" : "Continuar";
    const body = `<html><head><title>${escHtml(c.subject)}</title></head><body>` +
      `<p>${escHtml(c.subject)}</p>` +
      (c.code ? `<p style="letter-spacing: 4px;">${escHtml(c.code)}</p>` : "") +
      c.links.map(l => `<p><a href="${escHtml(l.href)}">${linkLabel}</a></p>`).join("") +
      `</body></html>`;
    // Sin la firma del link (cambia en cada consulta): el mismo correo
    // conserva su identidad y no parece nuevo cada vez que se mira.
    const ref = (receivedAt ?? "sin-fecha") + "#" + simpleHash(c.label + "|" + c.subject + "|" + c.code + "|" + c.rawTime + "|" + c.links.map(l => codeValueKey(l.href)).join(",")) + (receivedAt ? "" : "#" + i);
    return { item: { ref, subject: c.subject, ...(receivedAt ? { receivedAt } : {}) }, body };
  });
  return mails
    .map((m, i) => ({ m, i, t: m.item.receivedAt ? Date.parse(m.item.receivedAt) : null }))
    .sort((a, b) => (a.t !== null && b.t !== null ? b.t - a.t : a.i - b.i))
    .map(x => x.m);
}

/** href de una tarjeta → URL https absoluta (relativa: con el dominio de la
 *  bandeja), o null si no es un link web. */
function juanpaAbsUrl(href: string, baseUrl?: string): string | null {
  if (!href || href.startsWith("#")) return null;
  let u: URL;
  try { u = baseUrl ? new URL(href, baseUrl) : new URL(href); } catch { return null; }
  return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
}

function simpleHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/** Link de bandeja válido (https, …/buzon/<id>, o mailreader.tech/read_code?uuid=<uuid>) o null. */
export function normalizeInboxUrl(raw: unknown): string | null {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const mr = mailreaderUuidOf(u);
  if (mr) return `${MR_SITE}/read_code?uuid=${mr}`;
  const sp = spotpreTokenOf(u);
  if (sp) return `${SP_SITE}/inbox/${sp}`;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname) || /^\d+(\.\d+){3}$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/buzon\/([A-Za-z0-9-]{8,80})\/?$/);
  if (!m) return null;
  return `https://${u.hostname.toLowerCase()}/buzon/${m[1]}`;
}

/** El link de bandeja guardado para ese correo (Accesos › Editar cuenta).
 *  Una cuenta puesta en la OTRA bandeja de Juanpa (Netflix ↔ Disney+) no
 *  cuenta: así el buscador del panel no lee un Disney+ como Netflix. */
function juanpaInboxUrl(email: string, sourceId: string): string | null {
  const row = db.prepare(`
    SELECT code_inbox_url AS url FROM access_accounts
    WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND code_inbox_url != ''
      AND (code_source IS NULL OR code_source = ? OR code_source NOT IN ('juanpa_bandeja', 'juanpa_disney', 'juanpa_prime', 'juanpa_hbo', 'mailreader_bandeja', 'spotpre_bandeja'))
    ORDER BY (code_source = ?) DESC, id DESC LIMIT 1
  `).get(email, sourceId, sourceId) as { url: string } | undefined;
  return row?.url ? normalizeInboxUrl(row.url) : null;
}

async function juanpaFetch(email: string, sourceId = "juanpa_bandeja"): Promise<JuanpaMail[]> {
  const url = juanpaInboxUrl(email, sourceId);
  if (!url) throw new ProviderError("provider", "Juanpa: falta pegar el link de la bandeja de esta cuenta (Accesos › Editar cuenta).", true);
  const res = await axios.get(url, {
    headers: { "User-Agent": JP_UA, Accept: "text/html,application/xhtml+xml" },
    // La bandeja arma la página leyendo el correo en ese momento: puede
    // tardar, sobre todo si se le piden muchas seguidas.
    timeout: 25_000, responseType: "text", transformResponse: r => r, validateStatus: () => true,
  });
  if (res.status === 404) throw new ProviderError("provider", "Juanpa: el link de la bandeja ya no existe (404). Pídele el nuevo al proveedor.", true);
  if (res.status >= 400) {
    const err: any = new ProviderError("provider", `Juanpa respondió con error ${res.status}.`);
    err.response = { status: res.status };
    throw err;
  }
  const page = String(res.data ?? "");
  const mails = parseJuanpaInbox(page, url);
  if (!mails) throw new ProviderError("provider", "Juanpa: la página de la bandeja cambió o el link ya no sirve" + (pageText(page, 80) ? ` («${pageText(page, 80)}»)` : "") + ".");
  // Ya vienen los correos completos: quedan en memoria para la bandeja.
  for (const m of mails) {
    lcBodyCache.set("juanpa|" + email.toLowerCase() + "|" + m.item.ref, m.body);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
  }
  return mails;
}

// ─────────────────────────────────────────────────────────────
// BANDEJA MAILREADER (mailreader.tech/read_code?uuid=<uuid>) — la usa el
// dueño para Kokoro (Adobe) y sirve para cualquier plataforma. La página
// pide los correos a su servicio: GET /api/read_code?uuid&folder&limit
// (asunto, vista previa, fecha, remitente) y /api/message?uuid&folder&id
// (el correo completo). Límite del servicio: ~25 consultas por minuto, así
// que la lista se guarda unos segundos. El link va solo en Accesos (nunca
// en el código).
// ─────────────────────────────────────────────────────────────
export const MAILREADER_ID = "mailreader_bandeja";
const MR_SITE = "https://www.mailreader.tech";
const MR_API = "https://mailreader-backend-himanshu-57d055153f77.herokuapp.com";
const MR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MR_LIST_TTL_MS = 20_000;
// Si mailreader bloquea (403 «blocked» / 429), no se le vuelve a consultar hasta que pase el bloqueo.
let mrBlockedUntil = 0;
const MR_FOLDERS = ["inbox", "junk"];
const mrListCache = new Map<string, { at: number; mails: JuanpaMail[] }>();

function mailreaderUuidOf(u: URL): string | null {
  if (!/^(www\.)?mailreader\.tech$/i.test(u.hostname) || !/^\/read_code\/?$/i.test(u.pathname)) return null;
  const id = String(u.searchParams.get("uuid") ?? "").trim().split("|")[0]!.trim();
  return MR_UUID_RE.test(id) ? id.toLowerCase() : null;
}

function mrSessionId(): string {
  return "s-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

/** GET al servicio de mailreader; si su servidor principal falla, por la web. */
async function mrGet(pathAndQuery: string): Promise<{ status: number; data: any }> {
  if (Date.now() < mrBlockedUntil) {
    const h = new Date(mrBlockedUntil).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    throw new ProviderError("provider", `Bandeja mailreader bloqueó las consultas por exceso; se vuelve a intentar desde el ${h}.`);
  }
  const sid = mrSessionId();
  const q = pathAndQuery + (pathAndQuery.includes("?") ? "&" : "?") + "session_id=" + encodeURIComponent(sid);
  const headers = { "User-Agent": JP_UA, Accept: "application/json", "Content-Type": "application/json", "X-Session-ID": sid, "X-Mailbox-Origin": "mailreader-frontend", Origin: MR_SITE, Referer: MR_SITE + "/" };
  let last: { status: number; data: any } = { status: 0, data: null };
  // Solo en pruebas locales: MAILREADER_BASE_URL_TEST (en producción se ignora).
  const test = process.env.NODE_ENV !== "production" ? String(process.env.MAILREADER_BASE_URL_TEST ?? "").trim().replace(/\/+$/, "") : "";
  for (const base of test ? [test] : [MR_API, MR_SITE]) {
    try {
      const res = await axios.get(base + q, { headers, timeout: 15_000, validateStatus: () => true, transformResponse: r => { try { return JSON.parse(r); } catch { return r; } } });
      last = { status: res.status, data: res.data };
      const txt = typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? "");
      if (res.status === 429 || (res.status === 403 && /block/i.test(txt))) {
        mrBlockedUntil = Date.now() + (/24\s*hours?/i.test(txt) ? 24 * 3600_000 : 15 * 60_000);
        console.error("⚠️ mailreader bloqueó las consultas hasta", new Date(mrBlockedUntil).toISOString());
        return last;
      }
      if (![502, 503, 504].includes(res.status)) return last;
    } catch { /* se prueba por la web */ }
  }
  if (!last.status) throw new ProviderError("network", "La bandeja (mailreader) no respondió.");
  return last;
}

function mrError(status: number, data: any): ProviderError {
  const msg = typeof data === "object" && data ? String(data.message || data.error || "") : "";
  if (status === 404 || /not.?found|invalid uuid/i.test(msg)) return new ProviderError("provider", "Bandeja mailreader: el link ya no existe o está mal (revisa el link en Accesos).", true);
  if (status === 429) return new ProviderError("provider", "Bandeja mailreader: muchas consultas seguidas, espera un minuto.");
  return new ProviderError("provider", `Bandeja mailreader respondió con error ${status}` + (msg ? ` («${msg.slice(0, 60)}»)` : "") + ".");
}

function mrBodyOf(data: any): string {
  const m = data && typeof data === "object" ? (data.message ?? data) : null;
  if (!m || typeof m !== "object") return "";
  const b = m.body;
  if (typeof b === "string") return b;
  if (b && typeof b === "object" && typeof b.content === "string") return b.content;
  return typeof m.html === "string" ? m.html : typeof m.bodyPreview === "string" ? m.bodyPreview : "";
}

/** Correos recientes de la bandeja (bandeja de entrada + spam), el más nuevo primero. */
async function mailreaderFetch(email: string, sourceId = MAILREADER_ID): Promise<JuanpaMail[]> {
  const url = juanpaInboxUrl(email, sourceId);
  const uuid = url ? mailreaderUuidOf(new URL(url)) : null;
  if (!uuid) throw new ProviderError("provider", "Bandeja mailreader: falta pegar el link de la bandeja de esta cuenta (Accesos › Editar cuenta).");
  const cached = mrListCache.get(uuid);
  if (cached && Date.now() - cached.at < MR_LIST_TTL_MS) return cached.mails;
  const startedAt = Date.now();
  const raw: { m: any; folder: string }[] = [];
  let firstError: ProviderError | null = null;
  for (const folder of MR_FOLDERS) {
    const r = await mrGet(`/api/read_code?uuid=${encodeURIComponent(uuid)}&folder=${folder}&limit=15`);
    if (r.status >= 400 || !r.data || typeof r.data !== "object") { if (folder === "inbox") firstError = mrError(r.status, r.data); continue; }
    if (r.data.error && !Array.isArray(r.data.messages)) { if (folder === "inbox") firstError = mrError(r.status || 400, r.data); continue; }
    for (const m of (Array.isArray(r.data.messages) ? r.data.messages : [])) if (m && typeof m === "object") raw.push({ m, folder });
  }
  if (!raw.length && firstError) throw firstError;
  raw.sort((a, b) => (Date.parse(b.m.receivedDateTime) || 0) - (Date.parse(a.m.receivedDateTime) || 0));
  const mails: JuanpaMail[] = [];
  let bodiesAsked = 0;
  for (const { m, folder } of raw.slice(0, 8)) {
    const id = String(m.id ?? "");
    const subject = String(m.subject ?? "").trim() || "(sin asunto)";
    const from = String(m.from?.emailAddress?.name ?? "") + " " + String(m.from?.emailAddress?.address ?? "");
    const key = "juanpa|" + email.toLowerCase() + "|" + id;
    let body = lcBodyCache.get(key);
    // Solo el más nuevo se baja completo (menos consultas: mailreader bloquea la IP si son muchas).
    if (body === undefined && id && bodiesAsked < 1) {
      bodiesAsked++;
      try {
        const r = await mrGet(`/api/message?uuid=${encodeURIComponent(uuid)}&folder=${folder}&id=${encodeURIComponent(id)}`);
        if (r.status < 400) body = mrBodyOf(r.data) || undefined;
      } catch { /* queda la vista previa */ }
      if (body !== undefined) {
        body = `<html><head><title>${escHtml(subject)}</title></head><body><p style="display:none">${escHtml(from)}</p>${body}</body></html>`;
        lcBodyCache.set(key, body);
        if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
      }
    }
    if (body === undefined) {
      body = `<html><head><title>${escHtml(subject)}</title></head><body><p style="display:none">${escHtml(from)}</p><p>${escHtml(String(m.bodyPreview ?? ""))}</p></body></html>`;
    }
    mails.push({ item: { ref: id || simpleHash(subject + "|" + m.receivedDateTime), subject, ...(m.receivedDateTime ? { receivedAt: String(m.receivedDateTime) } : {}) }, body });
  }
  mrListCache.set(uuid, { at: startedAt, mails });
  if (mrListCache.size > 200) mrListCache.delete(mrListCache.keys().next().value!);
  return mails;
}

/** Correos de la bandeja → el código/enlace más nuevo de la plataforma de la
 *  cuenta (si se sabe); si no, el más nuevo con código. Exportado para pruebas. */
export function mailreaderResult(mails: JuanpaMail[], platform?: string | null): CodeLookupResult {
  const hint = platformMailHint(platform);
  const own = hint ? mails.filter(m => hint.test(m.item.subject + " " + m.body.replace(/<[^>]+>/g, " "))) : mails;
  const pool = own.length ? own : mails;
  const items = mails.map(m => m.item);
  if (!pool.length) {
    return { found: false, kind: null, value: null, items, providerMessage: "Todavía no llegó ningún correo a la bandeja." };
  }
  const results = pool.slice(0, 4).map(m => withFallbackExtraction(listedEmailResult(m.item, m.body, items)));
  return results.find(r => r.found) ?? results[0]!;
}

async function lookupMailreader(email: string): Promise<CodeLookupResult> {
  return mailreaderResult(await mailreaderFetch(email), accountPlatform(lookupContext.getStore()?.accountId));
}

// ─────────────────────────────────────────────────────────────
// BANDEJA SPOTPRE (spotpre.com/inbox/<token>) — Qwerty Store (Netflix).
// SOLO cuando un cliente o el admin pide el código (nunca en un ciclo): cada
// consulta a /messages hace que el proveedor lea Gmail y bloquea la IP si se
// le consulta seguido. Mínimo 25 s entre consultas reales por link (dentro de
// ese tiempo se reutiliza el último resultado) y freno de 15 min si bloquea.
// El link va solo en Accesos (nunca en el código).
// ─────────────────────────────────────────────────────────────
export const SPOTPRE_ID = "spotpre_bandeja";
const SP_SITE = "https://spotpre.com";
const SP_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const SP_MIN_GAP_MS = 25_000;
let spBlockedUntil = 0;
const spListCache = new Map<string, { at: number; mails: JuanpaMail[] }>();

function spotpreTokenOf(u: URL): string | null {
  if (!/^(www\.)?spotpre\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/inbox\/([^/]+)\/?$/);
  return m && SP_TOKEN_RE.test(m[1]!) ? m[1]! : null;
}

/** Solo para pruebas. */
export function __spotpreResetForTests(): void { spBlockedUntil = 0; spListCache.clear(); }

function spError(status: number, data: any): ProviderError {
  const detail = data && typeof data === "object" ? String(data.detail ?? data.message ?? "") : "";
  if (/expir/i.test(detail)) return new ProviderError("provider", "Bandeja Qwerty Store: el link de la bandeja venció, pide uno nuevo y revísalo en Accesos.");
  if (status === 404 || (status === 403 && /no access/i.test(detail))) return new ProviderError("provider", "Bandeja Qwerty Store: el link de la bandeja ya no sirve, revísalo en Accesos.", true);
  return new ProviderError("provider", `Bandeja Qwerty Store respondió con error ${status}.`);
}

async function spotpreFetch(email: string): Promise<JuanpaMail[]> {
  const url = juanpaInboxUrl(email, SPOTPRE_ID);
  const token = url ? spotpreTokenOf(new URL(url)) : null;
  if (!token) throw new ProviderError("provider", "Bandeja Qwerty Store: falta pegar el link de la bandeja de esta cuenta (Accesos › Editar cuenta).");
  const cached = spListCache.get(token);
  if (cached && Date.now() - cached.at < SP_MIN_GAP_MS) return cached.mails;
  if (Date.now() < spBlockedUntil) {
    const h = new Date(spBlockedUntil).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    throw new ProviderError("provider", `Bandeja Qwerty Store bloqueó las consultas por exceso; se vuelve a intentar desde el ${h}.`);
  }
  // Solo en pruebas locales: SPOTPRE_BASE_URL_TEST (en producción se ignora).
  const test = process.env.NODE_ENV !== "production" ? String(process.env.SPOTPRE_BASE_URL_TEST ?? "").trim().replace(/\/+$/, "") : "";
  const base = test || SP_SITE;
  const startedAt = Date.now();
  let res;
  try {
    res = await axios.get(`${base}/api/inbox/${encodeURIComponent(token)}/messages`, {
      headers: { "User-Agent": JP_UA, Accept: "application/json", Referer: `${SP_SITE}/inbox/${token}` },
      timeout: 20_000, validateStatus: () => true,
      transformResponse: r => { try { return JSON.parse(r); } catch { return r; } },
    });
  } catch { throw new ProviderError("network", "La bandeja Qwerty Store no respondió."); }
  const detail = res.data && typeof res.data === "object" ? String((res.data as any).detail ?? "") : "";
  if (res.status === 429 || (res.status === 403 && !/no access/i.test(detail))) {
    spBlockedUntil = Date.now() + 15 * 60_000;
    console.error("⚠️ Qwerty Store (bandeja) bloqueó las consultas hasta", new Date(spBlockedUntil).toISOString());
    throw new ProviderError("provider", "Bandeja Qwerty Store: muchas consultas seguidas, se pausa 15 minutos.");
  }
  if (res.status >= 400) throw spError(res.status, res.data);
  const list = res.data && typeof res.data === "object" && Array.isArray((res.data as any).messages) ? (res.data as any).messages : null;
  if (!list) throw new ProviderError("provider", "Bandeja Qwerty Store: respuesta inesperada, revisa el link en Accesos.");
  const mails: JuanpaMail[] = [];
  for (const m of list.slice(0, 8)) {
    if (!m || typeof m !== "object") continue;
    const subject = String(m.subject ?? "").trim() || "(sin asunto)";
    const from = typeof m.from === "string" ? m.from : String(m.from?.name ?? "") + " " + String(m.from?.address ?? m.from?.email ?? "");
    const raw = String(m.body ?? m.html ?? m.text ?? "");
    const inner = /<[a-z][\s\S]*>/i.test(raw) ? raw : `<pre>${escHtml(raw)}</pre>`;
    const date = m.date ? String(m.date) : "";
    const ref = String(m.id ?? m.uid ?? "") || simpleHash(subject + "|" + date + "|" + raw.slice(0, 200));
    const body = `<html><head><title>${escHtml(subject)}</title></head><body><p style="display:none">${escHtml(from)}</p>${inner}</body></html>`;
    lcBodyCache.set("juanpa|" + email.toLowerCase() + "|" + ref, body);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
    mails.push({ item: { ref, subject, ...(date && !Number.isNaN(Date.parse(date)) ? { receivedAt: date } : {}) }, body });
  }
  spListCache.set(token, { at: startedAt, mails });
  if (spListCache.size > 200) spListCache.delete(spListCache.keys().next().value!);
  return mails;
}

async function lookupSpotpre(email: string): Promise<CodeLookupResult> {
  return mailreaderResult(await spotpreFetch(email), accountPlatform(lookupContext.getStore()?.accountId));
}

async function lookupJuanpaBandeja(email: string): Promise<CodeLookupResult> {
  return juanpaResult(await juanpaFetch(email, "juanpa_bandeja"));
}

// Juanpa — bandeja de Disney+: la misma página (mibalu.fun/buzon/<id>). Ahí
// llega el «código de acceso único» de MyDisney (6 dígitos, vence en 15
// min) con el que el cliente inicia sesión. Los números del pie (dirección,
// código postal) tienen 4–5 dígitos y nunca cuentan.
async function lookupJuanpaDisney(email: string): Promise<CodeLookupResult> {
  return juanpaDisneyResult(await juanpaFetch(email, "juanpa_disney"));
}

// Juanpa — bandeja de Prime Video: la misma página (un link por cuenta). Ahí
// llega el código de verificación de Amazon / Prime Video (6 dígitos) para
// iniciar sesión, o un enlace para aprobar el inicio de sesión.
async function lookupJuanpaPrime(email: string): Promise<CodeLookupResult> {
  return juanpaPrimeResult(await juanpaFetch(email, "juanpa_prime"));
}

// Juanpa — bandeja de HBO Max: al cliente (y al mayorista) el código o
// enlace de inicio de sesión más nuevo; los correos de cambio de datos
// (contraseña, correo, teléfono) nunca. El admin sigue viendo el correo más
// nuevo, sea lo que sea (pedido del dueño, dic-2026: antes era solo admin).
async function lookupJuanpaHbo(email: string): Promise<CodeLookupResult> {
  return juanpaHboResult(await juanpaFetch(email, "juanpa_hbo"));
}

/** Correos de la bandeja de HBO Max → el código o enlace de inicio de sesión
 *  más nuevo que no sea de cambio de datos; si no hay, el más nuevo (solo lo
 *  ve el panel, ver isAdminOnlyResult). Exportado para pruebas. */
export function juanpaHboResult(mails: JuanpaMail[]): CodeLookupResult {
  if (!mails.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "Juanpa: la bandeja está vacía (todavía no llegó ningún correo)." };
  }
  const items = mails.map(m => m.item);
  const results = mails.map(m => listedEmailResult(m.item, m.body, items));
  return withAdminNewest(results.find(r => r.found && (r.kind === "code" || r.kind === "link") && !isAccountChangeResult(r)) ?? results[0]!, results[0]!);
}

// Rayzen — HBO Max: buzones en su hosting (ver rayzen-mail.service.ts).
// El correo y la clave de cada buzón van en
// access_accounts.code_source_secret. Entrega lo mismo que Juanpa HBO: al
// cliente, el código o enlace de inicio de sesión; los cambios de datos, nunca.
export const RAYZEN_ID = "rayzen_hbo";
/** Fuentes donde cada cuenta lleva la CLAVE que da el proveedor. */
export const KEY_SOURCES: string[] = ["tioj_xrecm", RAYZEN_ID];

async function rayzenFetch(email: string): Promise<JuanpaMail[]> {
  const row = db.prepare(`
    SELECT code_source_secret AS s FROM access_accounts
    WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND code_source = ? AND code_source_secret != ''
    ORDER BY id DESC LIMIT 1
  `).get(email, RAYZEN_ID) as { s: string } | undefined;
  if (!row) throw new ProviderError("provider", "Rayzen: falta la clave del buzón de esta cuenta (Accesos › Editar cuenta).", true, true);
  const { mailbox, pass } = rayzenLogin(email, row.s);
  let mails;
  try { mails = await rayzenMails(mailbox, pass); }
  catch (err) {
    if (err instanceof RayzenError) throw new ProviderError(err.kind === "auth" ? "session" : "network", err.message, false, err.kind === "auth");
    throw err;
  }
  // Un buzón que sirve a varias cuentas: cada una ve solo los correos que la nombran.
  const others = (db.prepare(`SELECT DISTINCT LOWER(TRIM(email)) AS e, code_source_secret AS s FROM access_accounts
    WHERE code_source = ? AND code_source_secret != '' AND LOWER(TRIM(email)) <> LOWER(TRIM(?))`).all(RAYZEN_ID, email) as { e: string; s: string }[])
    .filter(o => rayzenLogin(o.e, o.s).mailbox === mailbox).map(o => o.e);
  const mine = !others.length ? mails : mails.filter(m => textHasAddress(m.about, email)
    && !(email.trim().toLowerCase() === mailbox && others.some(o => textHasAddress(m.about, o))));
  return mine.map(m => {
    lcBodyCache.set("juanpa|" + email.toLowerCase() + "|" + m.ref, m.html);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
    return { item: { ref: m.ref, subject: m.subject, receivedAt: m.receivedAt }, body: m.html };
  });
}

async function lookupRayzen(email: string): Promise<CodeLookupResult> {
  const mails = await rayzenFetch(email);
  if (!mails.length) return { found: false, kind: null, value: null, items: [], providerMessage: "Rayzen: todavía no llegó ningún correo de HBO Max a este buzón (últimos 7 días)." };
  return juanpaHboResult(mails);
}

/** Fuentes que ve SOLO el admin: el cliente no las tiene en «Códigos», ni el
 *  mayorista, ni el asistente, ni por link compartido. (Hoy ninguna.) */
export const ADMIN_ONLY_SOURCES: string[] = [];

/** Correos de la bandeja de Prime Video → el código o enlace más nuevo que
 *  no sea de cambio de datos; si no hay, el más nuevo (solo lo ve el panel,
 *  ver isAdminOnlyResult). Exportado para pruebas. */
export function juanpaPrimeResult(mails: JuanpaMail[]): CodeLookupResult {
  if (!mails.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "Juanpa: la bandeja está vacía (todavía no llegó ningún correo)." };
  }
  const items = mails.map(m => m.item);
  const results = mails.map(m => listedEmailResult(m.item, m.body, items));
  return withAdminNewest(results.find(r => r.found && (r.kind === "code" || r.kind === "link") && !isAccountChangeResult(r)) ?? results[0]!, results[0]!);
}

/** Código de acceso único de Disney+ (6 dígitos). */
export function isDisneyAccessCode(result: CodeLookupResult): boolean {
  return result.found && result.kind === "code" && /^\d{6}$/.test(result.value ?? "");
}

/** Correos de la bandeja de Disney+ → el código de acceso más nuevo que no
 *  sea de cambio de datos; si no hay, el correo más nuevo (lo ve el panel,
 *  al cliente no se le entrega: ver isAdminOnlyResult). Exportado para pruebas. */
export function juanpaDisneyResult(mails: JuanpaMail[]): CodeLookupResult {
  if (!mails.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "Juanpa: la bandeja está vacía (todavía no llegó ningún correo)." };
  }
  const items = mails.map(m => m.item);
  const results = mails.map(m => listedEmailResult(m.item, m.body, items));
  return withAdminNewest(results.find(r => isDisneyAccessCode(r) && !isAccountChangeResult(r)) ?? results[0]!, results[0]!);
}

// ─────────────────────────────────────────────────────────────
// TÍO J — code.xrecm.es (Netflix). Su sistema autoriza consultar su API con
// la clave que da a cada cuenta (guardada en access_accounts.code_source_secret,
// solo en el servidor: nunca sale al navegador, a logs ni a la tienda).
//   POST /api/client/emails      { email, code, platform }       → lista (7 días)
//   POST /api/client/email-body  { email, code, platform, uid }  → el correo (HTML)
// Se comporta como la bandeja de Juanpa (Netflix) para el cliente.
// La forma exacta de la respuesta no se conoce: el lector es tolerante.
// ─────────────────────────────────────────────────────────────
export const TIOJ_ID = "tioj_xrecm";
const TIOJ_PLATFORM = "NETFLIX";
// Cada consulta equivale a tocar «Actualizar» en su web: ella lee el buzón
// y tarda 5-8 s. Se vuelve a «actualizar» como mucho cada ~8 s por cuenta
// (medido desde que empieza la consulta).
const TIOJ_MIN_GAP_MS = 8_000;
const TIOJ_TIMEOUT_MS = 25_000;        // su «Actualizar» tarda 5-8 s; margen por si va lenta
const TIOJ_RETRY_ATTEMPTS = 10;        // ~90 s actualizando hasta que llegue el código nuevo
const TIOJ_RETRY_DELAY_MS = 2_000;
const TIOJ_RATE_BLOCK_MS = 5 * 60_000; // «Demasiados intentos»: no insistir
const TIOJ_BAD_KEY_BLOCK_MS = 10 * 60_000;
const TIOJ_MAX_BODIES = 4;

/** Dirección base. Solo en pruebas locales se puede cambiar (TIOJ_BASE_URL_TEST); en producción se ignora. */
function tiojBase(): string {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.TIOJ_BASE_URL_TEST ?? "").trim() : "";
  return (test || "https://code.xrecm.es").replace(/\/+$/, "");
}

const tiojListCache = new Map<string, { at: number; keyId: string; mails: JuanpaMail[] }>();
const tiojBlocked = new Map<string, { until: number; keyId: string; message: string; status: number }>();

function tiojKeyId(secret: string): string {
  return createHash("sha256").update("tioj|" + secret).digest("hex").slice(0, 12);
}

/** La clave guardada para ese correo (cuenta con esta fuente). */
function tiojSecretFor(email: string): string | null {
  const row = db.prepare(`
    SELECT code_source_secret AS s FROM access_accounts
    WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND code_source = ? AND code_source_secret != ''
    ORDER BY id DESC LIMIT 1
  `).get(email, TIOJ_ID) as { s: string } | undefined;
  return row?.s || null;
}

function tiojError(kind: ProviderProblemKind, message: string, status = 0): ProviderError {
  const err: any = new ProviderError(kind, message);
  if (status) err.response = { status };
  return err;
}

function tiojMessageOf(data: unknown): string {
  if (typeof data === "string") return data.slice(0, 200);
  if (data && typeof data === "object") {
    for (const k of ["message", "error", "msg", "detail", "mensaje"]) {
      const v = (data as any)[k];
      if (typeof v === "string") return v.slice(0, 200);
    }
  }
  return "";
}

/** Una llamada a la API de Tío J. Nunca deja la clave en mensajes de error. */
async function tiojPost(path: string, body: Record<string, unknown>): Promise<unknown> {
  let res;
  try {
    res = await axios.post(tiojBase() + path, body, {
      headers: { "User-Agent": JP_UA, Accept: "application/json, text/plain, */*", "Content-Type": "application/json" },
      timeout: TIOJ_TIMEOUT_MS, validateStatus: () => true, maxRedirects: 2,
      transformResponse: r => { try { return JSON.parse(r); } catch { return r; } },
    });
  } catch (e: any) {
    const code = String(e?.code ?? "");
    const timeout = code === "ECONNABORTED" || code === "ETIMEDOUT" || /timeout/i.test(String(e?.message));
    throw tiojError(timeout ? "timeout" : "network", "La página de Tío J no respondió.");
  }
  const text = tiojMessageOf(res.data);
  if (res.status === 429 || /demasiados intentos|too many/i.test(text)) {
    throw tiojError("provider", "Tío J pide esperar unos minutos.", 429);
  }
  if (res.status === 401 || res.status === 403 || /credenciales incorrectas|invalid credentials/i.test(text)) {
    throw tiojError("session", "Clave incorrecta (revisa la clave de Tío J).");
  }
  if (res.status >= 500) throw tiojError("provider", `La página de Tío J no respondió (error ${res.status}).`);
  if (res.status >= 400) throw tiojError("provider", `Tío J respondió con error ${res.status}.`);
  return res.data;
}

// ── Lector tolerante de la respuesta ──

function tiojPick(o: any, names: string[]): unknown {
  if (!o || typeof o !== "object") return undefined;
  const low = new Map(Object.keys(o).map(k => [k.toLowerCase(), k] as const));
  for (const n of names) { const k = low.get(n.toLowerCase()); if (k !== undefined && o[k] != null && o[k] !== "") return o[k]; }
  return undefined;
}

function tiojText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(tiojText).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const direct = tiojPick(v, ["text", "address", "email", "name", "value"]);
    return direct !== undefined ? tiojText(direct) : "";
  }
  return "";
}

const TIOJ_MAIL_KEYS = ["uid", "id", "subject", "asunto", "from", "remitente", "date", "fecha"];
function looksLikeMailArray(a: unknown): a is any[] {
  return Array.isArray(a) && a.length > 0 && a.every(x => x && typeof x === "object" && !Array.isArray(x))
    && a.some(x => TIOJ_MAIL_KEYS.some(k => Object.keys(x).some(kk => kk.toLowerCase() === k)));
}

/** Busca (hasta 4 niveles) un arreglo de objetos que parezcan correos. */
export function tiojFindMailArray(data: unknown, depth = 0): any[] | null {
  if (looksLikeMailArray(data)) return data;
  if (Array.isArray(data) && data.length === 0) return [];
  if (!data || typeof data !== "object" || depth > 4) return null;
  const obj = data as Record<string, unknown>;
  const first = ["emails", "mails", "messages", "mensajes", "correos", "results", "items", "data", "result"];
  const keys = [...first.filter(k => k in obj), ...Object.keys(obj).filter(k => !first.includes(k))];
  for (const k of keys) {
    const v = obj[k];
    if (Array.isArray(v) && v.length === 0) return [];
    const found = tiojFindMailArray(v, depth + 1);
    if (found) return found;
  }
  return null;
}

function tiojDate(v: unknown): string | undefined {
  if (v == null || v === "") return undefined;
  if (typeof v === "number" || (typeof v === "string" && /^\d{9,13}$/.test(v.trim()))) {
    let n = Number(v);
    if (n < 1e11) n *= 1000; // segundos → ms
    const d = new Date(n);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) { const d = new Date(s); if (!Number.isNaN(d.getTime())) return d.toISOString().replace(/\.\d{3}Z$/, "Z"); }
  return s; // otro formato: parseProviderDate lo intenta después
}

type TiojRaw = { uid: string; subject: string; from: string; date?: string; html: string };

export function tiojParseList(data: unknown): TiojRaw[] | null {
  const arr = tiojFindMailArray(data);
  if (!arr) return null;
  const out: TiojRaw[] = [];
  for (const m of arr) {
    const uidRaw = tiojPick(m, ["uid", "id", "messageId", "message_id"]);
    const uid = uidRaw == null ? "" : String(uidRaw).slice(0, 200);
    const subject = tiojText(tiojPick(m, ["subject", "asunto", "title"])).replace(/\s+/g, " ").trim().slice(0, 300);
    const from = tiojText(tiojPick(m, ["from", "remitente", "sender"])).slice(0, 300);
    const date = tiojDate(tiojPick(m, ["date", "fecha", "receivedAt", "received_at", "created_at", "createdAt", "timestamp", "time"]));
    const html = tiojText(tiojPick(m, ["html", "body", "content", "contenido"]));
    if (!uid && !subject && !html) continue;
    out.push({ uid: uid || "x" + out.length + "-" + createHash("sha1").update(subject + (date ?? "")).digest("hex").slice(0, 8), subject, from, ...(date ? { date } : {}), html });
  }
  return out;
}

/** El HTML del correo, venga como texto o dentro de un objeto. */
export function tiojBodyOf(data: unknown, depth = 0): string {
  if (typeof data === "string") return data;
  if (!data || typeof data !== "object" || depth > 3) return "";
  for (const k of ["html", "body", "content", "contenido", "message", "data", "email", "text"]) {
    const v = tiojPick(data, [k]);
    if (typeof v === "string" && v.trim()) return v;
    if (v && typeof v === "object") { const inner = tiojBodyOf(v, depth + 1); if (inner) return inner; }
  }
  return "";
}

/** Los correos de Netflix de la cuenta, con su contenido (el más nuevo primero). */
async function tiojFetch(email: string): Promise<JuanpaMail[]> {
  const secret = tiojSecretFor(email);
  if (!secret) throw new ProviderError("provider", "Tío J: falta la clave de esta cuenta (Accesos › Editar cuenta › Clave de Tío J).");
  const ek = email.trim().toLowerCase();
  const keyId = tiojKeyId(secret);
  const block = tiojBlocked.get(ek);
  if (block && block.keyId === keyId && block.until > Date.now()) throw tiojError("provider", block.message, 0);
  const cached = tiojListCache.get(ek);
  if (cached && cached.keyId === keyId && Date.now() - cached.at < TIOJ_MIN_GAP_MS) return cached.mails;

  const creds = { email: email.trim(), code: secret, platform: TIOJ_PLATFORM };
  const startedAt = Date.now();
  let raw: TiojRaw[] | null;
  try {
    const data = await tiojPost("/api/client/emails", creds);
    raw = tiojParseList(data);
  } catch (e: any) {
    if (e?.response?.status === 429) tiojBlocked.set(ek, { until: Date.now() + TIOJ_RATE_BLOCK_MS, keyId, message: "Tío J pide esperar unos minutos.", status: 429 });
    else if (e instanceof ProviderError && e.kind === "session") tiojBlocked.set(ek, { until: Date.now() + TIOJ_BAD_KEY_BLOCK_MS, keyId, message: e.message, status: 401 });
    throw e;
  }
  if (!raw) throw new ProviderError("provider", "Tío J: la respuesta cambió de forma (el panel no la reconoce). Avísale a soporte.");
  tiojBlocked.delete(ek);

  // Solo Netflix (si el correo trae remitente/asunto); más nuevo primero cuando todas las fechas se entienden.
  let rel = raw.filter(m => !(m.from || m.subject) || /netflix/i.test(m.from + " " + m.subject));
  const times = rel.map(m => parseProviderDate(m.date)?.getTime());
  if (rel.length > 1 && times.every(t => typeof t === "number" && !Number.isNaN(t))) {
    rel = rel.map((m, i) => ({ m, t: times[i]! })).sort((a, b) => b.t - a.t).map(x => x.m);
  }
  const mails: JuanpaMail[] = [];
  let bodiesAsked = 0;
  for (const m of rel.slice(0, 8)) {
    const key = "juanpa|" + ek + "|" + m.uid;
    let body = lcBodyCache.get(key);
    if (body === undefined && m.html.length > 200) body = m.html;
    if (body === undefined && bodiesAsked < TIOJ_MAX_BODIES) {
      bodiesAsked++;
      body = tiojBodyOf(await tiojPost("/api/client/email-body", { ...creds, uid: m.uid }));
    }
    if (body === undefined || !body.trim()) continue;
    lcBodyCache.set(key, body);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
    mails.push({ item: { ref: m.uid, subject: m.subject || "(sin asunto)", ...(m.date ? { receivedAt: m.date } : {}) }, body });
  }
  tiojListCache.set(ek, { at: startedAt, keyId, mails });
  if (tiojListCache.size > 300) tiojListCache.delete(tiojListCache.keys().next().value!);
  return mails;
}

/** Correos de Tío J → lo que se entrega (igual que la bandeja de Juanpa). Exportado para pruebas. */
export function tiojResult(mails: JuanpaMail[]): CodeLookupResult {
  if (!mails.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "Tío J: todavía no llegó ningún correo de Netflix (últimos 7 días)." };
  }
  return juanpaResult(mails);
}

async function lookupTioJ(email: string): Promise<CodeLookupResult> {
  return tiojResult(await tiojFetch(email));
}

// ── Diagnóstico (solo admin): la FORMA de la respuesta, nunca los valores ──

const SHAPE_MAX_DEPTH = 6;
function shapeKey(k: string): string { return /@|^\d{3,}$|\s|^.{41,}$/.test(k) ? "<clave variable>" : k; }
export function describeShape(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (typeof v === "string") return { type: "string", length: v.length, ...(/<\w+[^>]*>/.test(v) ? { looksLikeHtml: true, links: (v.match(/<a\b/gi) ?? []).length } : {}) };
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  if (depth >= SHAPE_MAX_DEPTH) return "…";
  if (Array.isArray(v)) {
    const merged: Record<string, unknown> = {};
    for (const el of v.slice(0, 20)) {
      const d = describeShape(el, depth + 1);
      if (d && typeof d === "object" && (d as any).type === "object") Object.assign(merged, (d as any).fields);
    }
    const first = v[0];
    return { type: "array", length: v.length, element: first !== null && typeof first === "object" && !Array.isArray(first) ? { type: "object", fields: merged } : v.length ? describeShape(first, depth + 1) : "vacío" };
  }
  if (typeof v === "object") {
    const fields: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as object).slice(0, 40)) fields[shapeKey(k)] = describeShape(val, depth + 1);
    return { type: "object", fields };
  }
  return typeof v;
}

/** Llama a Tío J con la clave guardada de la cuenta y devuelve SOLO la estructura. */
export async function tiojShape(accountId: number): Promise<Record<string, unknown>> {
  const row = db.prepare(`SELECT email, code_source AS src FROM access_accounts WHERE id = ?`).get(accountId) as { email: string; src: string | null } | undefined;
  if (!row) throw new ProviderError("provider", "Cuenta no encontrada.");
  if (row.src !== TIOJ_ID) throw new ProviderError("provider", "Esta cuenta no usa la fuente Tío J.");
  const secret = tiojSecretFor(row.email);
  if (!secret) throw new ProviderError("provider", "Tío J: falta la clave de esta cuenta.");
  const ek = row.email.trim().toLowerCase();
  const keyId = tiojKeyId(secret);
  const block = tiojBlocked.get(ek);
  if (block && block.keyId === keyId && block.until > Date.now()) throw tiojError("provider", block.message);
  const last = tiojListCache.get(ek);
  if (last && Date.now() - last.at < TIOJ_MIN_GAP_MS) throw tiojError("provider", "Espera unos segundos: Tío J se consulta cada ~8 s por cuenta.");
  tiojListCache.set(ek, { at: Date.now(), keyId, mails: last?.mails ?? [] });
  const creds = { email: row.email.trim(), code: secret, platform: TIOJ_PLATFORM };
  const listData = await tiojPost("/api/client/emails", creds);
  const out: Record<string, unknown> = { lista: describeShape(listData) };
  const arr = tiojFindMailArray(listData);
  out.parserReconoceCorreos = !!arr;
  out.parserCantidad = arr ? arr.length : 0;
  const first = arr && tiojParseList(listData)?.[0];
  if (first && first.uid && !first.uid.startsWith("x")) {
    out.cuerpo = describeShape(await tiojPost("/api/client/email-body", { ...creds, uid: first.uid }));
  }
  return out;
}

/** El elegido para el cliente + el más nuevo de todos para el admin (si son distintos). */
function withAdminNewest(picked: CodeLookupResult, newest: CodeLookupResult): CodeLookupResult {
  return newest === picked ? picked : { ...picked, adminNewest: newest };
}

/** Correos de la bandeja → lo que se entrega. Exportado para pruebas. */
export function juanpaResult(mails: JuanpaMail[]): CodeLookupResult {
  if (!mails.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "Juanpa: la bandeja está vacía (todavía no llegó ningún correo)." };
  }
  const items = mails.map(m => m.item);
  const results = mails.map(m => listedEmailResult(m.item, m.body, items));
  // El más nuevo que sea de inicio de sesión (código de 4 dígitos o link);
  // si no hay ninguno, el más nuevo (para que el panel lo vea).
  const login = results.find(r => !isAccountChangeResult(r) && (isLoginCode(r) || !!loginLinkOf(r) || !!householdLinkOf(r)));
  return withAdminNewest(login ?? results[0]!, results[0]!);
}

/** FranKorosu: todos los correos que muestra su página para esa cuenta. */
async function franFetch(email: string): Promise<JuanpaMail[]> {
  return (await franMails(email)).map(m => {
    lcBodyCache.set("juanpa|" + email.trim().toLowerCase() + "|" + m.ref, m.body);
    if (lcBodyCache.size > 400) lcBodyCache.delete(lcBodyCache.keys().next().value!);
    return { item: { ref: m.ref, subject: m.subject, ...(m.receivedAt ? { receivedAt: m.receivedAt } : {}) }, body: m.body };
  });
}
async function lookupFran(email: string): Promise<CodeLookupResult> {
  const mails = await franFetch(email);
  if (!mails.length) return { found: false, kind: null, value: null, items: [], providerMessage: "FranKorosu: todavía no llegó ningún correo a esta cuenta." };
  const items = mails.map(m => m.item);
  const results = mails.map(m => listedEmailResult(m.item, m.body, items));
  // Al cliente, el más nuevo que le corresponde; el admin ve el más nuevo de todos.
  const r = withAdminNewest(results.find(x => x.found && !clientBlockReason(FRAN_ID, x)) ?? results[0]!, results[0]!);
  if (r.found && r.value && r.providerRef) franMarkViewed(r.providerRef, r.subject ?? "", r.value, r.kind === "code");
  return r;
}

// De quién es cada correo según la plataforma (remitente o asunto). Así,
// si un mismo correo se usa en ADOBE y en CLAUDE, cada una ve solo lo suyo.
const PLATFORM_MAIL_HINTS: [string, RegExp][] = [
  ["CLAUDE", /anthropic|claude/i], ["CHATGPT", /openai|chatgpt/i], ["ADOBE", /adobe/i],
  ["NETFLIX", /netflix/i], ["DISNEY", /disney/i], ["SPOTIFY", /spotify/i], ["CRUNCHYROLL", /crunchyroll/i],
  ["AMAZON", /amazon|prime ?video/i], ["PRIME", /amazon|prime ?video/i], ["HBO", /\bhbo\b|\bmax\b/i],
  ["CANVA", /canva/i], ["CAPCUT", /capcut/i], ["YOUTUBE", /youtube|google/i], ["GEMINI", /gemini|google/i],
  ["PARAMOUNT", /paramount/i], ["VIX", /\bvix\b/i], ["APPLE", /apple/i], ["DUOLINGO", /duolingo/i],
];
export function platformMailHint(platform: string | null | undefined): RegExp | null {
  const p = String(platform ?? "").toUpperCase();
  if (!p.trim()) return null;
  const known = PLATFORM_MAIL_HINTS.find(([name]) => p.includes(name));
  if (known) return known[1];
  const word = p.match(/[A-Z]{3,}/)?.[0];
  return word ? new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
}

/** Plataformas que usan este correo con «Correo conectado». */
function connectedPlatforms(email: string): string[] {
  return (db.prepare(`
    SELECT DISTINCT UPPER(TRIM(platform)) AS p FROM access_accounts
    WHERE codes_enabled = 1 AND code_source = 'correo_conectado' AND LOWER(TRIM(email)) = LOWER(TRIM(?))
  `).all(email) as { p: string }[]).map(r => r.p);
}

/** Solo los correos que de verdad mandó alguna de esas plataformas (ver mail-rules.ts). */
async function onlyFrom(platforms: string[], mails: ConnectedMail[]): Promise<ConnectedMail[]> {
  const rules = platforms.map(p => ({ p, hint: platformMailHint(p) })).filter((r): r is { p: string; hint: RegExp } => !!r.hint);
  if (!rules.length) return mails;
  const out: ConnectedMail[] = [];
  for (const m of mails) {
    // Outlook no trae el cuerpo: al reenviado a mano se le mira el asunto.
    const html = m.text !== undefined ? await connectedMailBody(m.ref) : "";
    if (rules.some(r => mailIsFrom(r.p, r.hint, m, html))) out.push(m);
  }
  return out;
}

/** Cuerpo de un correo conectado; si trae varios encadenados, solo el más reciente de esa cuenta. */
const connectedKey = (email: string, ref: string) => "mail|" + email.trim().toLowerCase() + "|" + ref;
function connectedBody(email: string, ref: string): Promise<string> {
  return cachedBody(connectedKey(email, ref), async () => newestPart(await connectedMailBody(ref), email,
    part => extractCodeFromEmailHtml(part, undefined, { anyButtonFallback: false }).found));
}

function accountPlatform(accountId: number | null | undefined): string | null {
  if (!accountId) return null;
  const row = db.prepare(`SELECT platform FROM access_accounts WHERE id = ?`).get(accountId) as { platform: string } | undefined;
  return row?.platform ?? null;
}

// Correo conectado (Configuración › Correos): buzones propios de Outlook /
// Gmail. El más nuevo de código o inicio de sesión de las últimas horas.
// Solo los que mandó la plataforma de esa cuenta: a este buzón también se
// reenvían correos ajenos y nunca se muestran. Sin plataforma (buscador del
// panel): los de las plataformas que usan ese correo.
async function lookupConnectedMail(email: string, platform?: string | null): Promise<CodeLookupResult> {
  const origin = lookupContext.getStore()?.origin;
  const { mails: all, connected, errors } = await recentCodeMailFor(email, origin === "cliente" || origin === "panel" || origin === "asistente");
  if (!connected) {
    return { found: false, kind: null, value: null, items: [], providerMessage: "No hay ningún correo conectado (Configuración › Correos)." };
  }
  const mails = await onlyFrom(platform ? [platform] : connectedPlatforms(email), all);
  if (platform && !mails.length && all.length) {
    return { found: false, kind: null, value: null, items: [], providerMessage: `Todavía no llegó ningún correo de ${platform} a ${email} (últimas 3 horas).` };
  }
  if (!mails.length) {
    if (errors.length) throw new ProviderError("provider", "Correo conectado: " + errors[0]);
    return { found: false, kind: null, value: null, items: [], providerMessage: `Todavía no llegó ningún correo de código a ${email} (últimas 3 horas).` };
  }
  const items: ListedEmail[] = mails.map(m => ({ ref: m.ref, subject: m.subject, receivedAt: m.receivedAt }));
  // Los más nuevos (hasta 6) con su contenido: el admin ve el más nuevo; el
  // cliente, el más nuevo que le corresponde (ej. Claude: solo «Tu enlace
  // seguro…»). Quedan en memoria para la fila de correos del panel.
  const results: CodeLookupResult[] = [];
  for (const item of items.slice(0, 6)) {
    const body = await connectedBody(email, item.ref);
    results.push(withFallbackExtraction(listedEmailResult(item, body, items)));
  }
  const newest = results[0]!;
  const forClient = results.find(r => r.found && !isAdminOnlyResult("correo_conectado", r));
  if (forClient) return withAdminNewest(forClient, newest);
  if (!newest.found || !isAdminOnlyResult("correo_conectado", newest)) return newest;
  return withAdminNewest({
    found: false, kind: null, value: null, items, ...(newest.subject ? { subject: newest.subject } : {}),
    providerMessage: platform ? `Todavía no llegó un correo de inicio de sesión de ${platform} (últimas 3 horas).` : "Todavía no llegó un correo de inicio de sesión (últimas 3 horas).",
  }, newest);
}

/** Cuerpo de UN correo de la lista (para la bandeja: los demás correos
 *  recientes de la misma dirección, no solo el más nuevo). */
export async function fetchListedEmail(sourceId: string, email: string, item: ListedEmail): Promise<CodeLookupResult | null> {
  if (sourceId === "correo_conectado") {
    return withFallbackExtraction(listedEmailResult(item, await connectedBody(email, item.ref), []));
  }
  if (sourceId === "latinocol_outlook") return listedEmailResult(item, await lcOutlookBody(email, item.ref), []);
  if (sourceId === "latinocol_yurama") return listedEmailResult(item, await lcYuramaBody(item.ref, email), []);
  if (KEY_SOURCES.includes(sourceId)) {
    const key = "juanpa|" + email.toLowerCase() + "|" + item.ref;
    let body = lcBodyCache.get(key);
    if (body === undefined) body = (await (sourceId === RAYZEN_ID ? rayzenFetch(email) : tiojFetch(email))).find(m => m.item.ref === item.ref)?.body;
    return body === undefined ? null : listedEmailResult(item, body, []);
  }
  if (sourceId === FRAN_ID) {
    const body = lcBodyCache.get("juanpa|" + email.toLowerCase() + "|" + item.ref) ?? (await franFetch(email)).find(m => m.item.ref === item.ref)?.body;
    return body === undefined ? null : listedEmailResult(item, body, []);
  }
  if (INBOX_LINK_SOURCES.includes(sourceId)) {
    const key = "juanpa|" + email.toLowerCase() + "|" + item.ref;
    let body = lcBodyCache.get(key);
    if (body === undefined) body = (await (sourceId === MAILREADER_ID ? mailreaderFetch(email) : sourceId === SPOTPRE_ID ? spotpreFetch(email) : juanpaFetch(email, sourceId))).find(m => m.item.ref === item.ref)?.body;
    return body === undefined ? null : listedEmailResult(item, body, []);
  }
  return null;
}

/** Panel (solo admin): los últimos `n` correos de la bandeja, el más nuevo
 *  primero, con lo que trae cada uno — para verlos en fila, no solo el
 *  elegido. Solo bandejas con link (Juanpa): sus correos ya están en memoria
 *  desde la consulta, no se vuelve a pedir nada al proveedor. */
export type RecentMail = {
  subject: string; kind: "code" | "link" | null; value: string | null; receivedIso: string | null;
  adminOnly: boolean; current: boolean;
};
export function recentInboxMails(sourceId: string, email: string, result: CodeLookupResult, n = 4): RecentMail[] {
  const connected = sourceId === "correo_conectado";
  if ((!INBOX_LINK_SOURCES.includes(sourceId) && !KEY_SOURCES.includes(sourceId) && !connected && sourceId !== FRAN_ID) || !result.items?.length) return [];
  return result.items.slice(0, n).map(item => {
    const body = lcBodyCache.get(connected ? connectedKey(email, item.ref) : "juanpa|" + email.toLowerCase() + "|" + item.ref);
    const r = body !== undefined ? listedEmailResult(item, body, []) : null;
    const approval = r ? loginApprovalOf(r) : null;
    const value = r && r.found ? (approval?.approveUrl ?? loginLinkOf(r) ?? r.value) : null;
    const when = parseProviderDate(item.receivedAt);
    return {
      subject: item.subject,
      kind: r && r.found ? (approval || /^https?:\/\//i.test(value ?? "") ? "link" : r.kind) : null,
      value,
      receivedIso: when && !Number.isNaN(when.getTime()) ? when.toISOString() : null,
      adminOnly: (!!r && r.found && (isAdminOnlyResult(sourceId, r) || (!deliversEverything(sourceId) && isAccountChangeResult(r))))
        || isClaudeAdminOnlySubject(sourceId, item.subject),
      current: item.ref === result.providerRef,
    };
  });
}

/** Fuentes que leen la bandeja privada del proveedor: cada cuenta lleva su link. */
export const INBOX_LINK_SOURCES = ["juanpa_bandeja", "juanpa_disney", "juanpa_prime", "juanpa_hbo", "mailreader_bandeja", "spotpre_bandeja"];

/** Fuentes que listan todos los correos recientes (las vigila el panel solo). */
export const LIST_SOURCES = ["latinocol_outlook", "latinocol_yurama", "juanpa_bandeja", "juanpa_disney", "juanpa_prime", "juanpa_hbo", "tioj_xrecm", "rayzen_hbo", "correo_conectado", "mailreader_bandeja", "spotpre_bandeja", "frankorosu_netflix"];

type Source = { label: string; lookup: (email: string) => Promise<CodeLookupResult> };

const SOURCES: Record<string, Source> = {
  netflix_sin_opciones: { label: "PallyStore sin opciones (Netflix)", lookup: lookupNetflixSinOpciones },
  netflix_con_opciones: { label: "PallyStore con opciones (Netflix)", lookup: lookupNetflixConOpciones },
  disney_sin_opciones:  { label: "PallyStore sin opciones (Disney+)", lookup: lookupDisneySinOpciones },
  spotify_sin_opciones: { label: "PallyStore sin opciones (Spotify)", lookup: lookupSpotifySinOpciones },
  streaming_market_web: { label: "Streaming Market — página de códigos", lookup: lookupStreamingMarket },
  vegamig_web:          { label: "Vegamig — Prime Video / Crunchyroll", lookup: lookupVegamig },
  joseb_netflix:        { label: "José Streaming — Netflix", lookup: lookupJosebNetflix },
  joseb_disney:         { label: "José Streaming — Disney+", lookup: lookupJosebDisney },
  latinocol_outlook:    { label: "Gralexander Outlook — Netflix", lookup: lookupLatinocolOutlook },
  latinocol_yurama:     { label: "Gralexander Yurama — Netflix", lookup: lookupLatinocolYurama },
  juanpa_bandeja:       { label: "Juanpa — bandeja (Netflix)", lookup: lookupJuanpaBandeja },
  juanpa_disney:        { label: "Juanpa — bandeja (Disney+)", lookup: lookupJuanpaDisney },
  juanpa_prime:         { label: "Juanpa — bandeja (Prime Video)", lookup: lookupJuanpaPrime },
  juanpa_hbo:           { label: "Juanpa — bandeja (HBO Max)", lookup: lookupJuanpaHbo },
  tioj_xrecm:           { label: "Tío J — code.xrecm.es (Netflix)", lookup: lookupTioJ },
  rayzen_hbo:           { label: "Rayzen — buzón (HBO Max)", lookup: lookupRayzen },
  frankorosu_netflix:   { label: "FranKorosu Streaming — página de códigos (Netflix)", lookup: lookupFran },
  mailreader_bandeja:   { label: "Bandeja mailreader.tech (Kokoro — Adobe y otras)", lookup: lookupMailreader },
  spotpre_bandeja:      { label: "Bandeja Qwerty Store (spotpre.com — Netflix)", lookup: lookupSpotpre },
  correo_conectado:     { label: "Correo conectado (Outlook / Gmail)", lookup: lookupConnectedMail },
  // Sin opción elegida no consulta nada (ver lookupCodeAction): la opción la pide el cliente.
  ozark_sdnet:          { label: "Ozark Streaming — sdnetpanel (Netflix, Disney+, Max, Prime)", lookup: (email: string) => lookupOzark(email, null, undefined) },
};

// 2FA por TOTP — no consulta ninguna página: el código sale de la clave
// guardada en access_accounts.totp_secret (ver utils/totp.util.ts). Va en
// el mismo desplegable que las fuentes de arriba, pero no tiene lookup
// por correo, por eso no vive en SOURCES.
export const TOTP_SOURCE_ID = "streaming_market_2fa";
const TOTP_SOURCE_LABEL = "Streaming Market — código 2FA";

export function listCodeSources(): { id: string; label: string }[] {
  return [
    ...Object.entries(SOURCES).map(([id, s]) => ({ id, label: s.label })),
    { id: TOTP_SOURCE_ID, label: TOTP_SOURCE_LABEL },
  ];
}

export function codeSourceLabel(sourceId: string | null): string {
  if (!sourceId) return "";
  if (sourceId === TOTP_SOURCE_ID) return TOTP_SOURCE_LABEL;
  return SOURCES[sourceId]?.label || sourceId;
}

/** Una sola consulta puntual, sin reintentos — para el botón admin "Consultar ahora". */
export async function lookupCode(sourceId: string, email: string): Promise<CodeLookupResult> {
  const source = SOURCES[sourceId];
  if (!source) return { found: false, kind: null, value: null };
  // Correo conectado: cada plataforma ve solo sus correos (un mismo correo
  // puede estar en ADOBE y en CLAUDE). La fila de consultas va por plataforma.
  if (sourceId === "correo_conectado") {
    const platform = accountPlatform(lookupContext.getStore()?.accountId);
    return observed(sourceId, email, async () => withFallbackExtraction(await lookupConnectedMail(email, platform)),
      platform ? "plataforma:" + platform.trim().toUpperCase() : "");
  }
  // Disney por Pally ya busca su código de 6 dígitos: el lector genérico
  // podía tomar un número del pie (dirección, código postal).
  if (sourceId === "disney_sin_opciones" || sourceId === "spotify_sin_opciones") return observed(sourceId, email, () => source.lookup(email));
  return observed(sourceId, email, async () => withFallbackExtraction(await source.lookup(email)));
}

/** Fuentes que se miran seguido (cada 4 s, hasta 1 minuto) mientras alguien espera el código. */
export const QUICK_RETRY_SOURCES = ["juanpa_bandeja", "juanpa_disney", "juanpa_prime", "juanpa_hbo", "rayzen_hbo", "correo_conectado"];

/** Si la fuente trajo el correo pero su lector no reconoció nada, se
 *  intenta con el lector genérico (código junto a "código"/"code", botón
 *  de confirmar o número en su propia caja). Los filtros de qué se le
 *  entrega al cliente se aplican después, igual que siempre. */
function withFallbackExtraction(result: CodeLookupResult): CodeLookupResult {
  if (result.found || !result.emailHtml) return result;
  const generic = extractCodeFromEmailHtml(result.emailHtml, result.providerReceivedAt, { anyButtonFallback: false });
  return generic.found ? { ...result, ...generic, emailHtml: result.emailHtml } : result;
}

/**
 * Buscador libre del admin (Códigos): prueba el correo en TODAS las
 * fuentes configuradas, sin que haga falta elegir plataforma — un
 * intento por fuente, sin reintentos, se queda con la primera que
 * encuentre algo.
 */
export async function lookupAnySource(
  email: string
): Promise<{ sourceId: string; label: string; result: CodeLookupResult } | null> {
  for (const [id, source] of Object.entries(SOURCES)) {
    if (id === OZARK_ID) continue; // necesita una opción elegida
    let result: CodeLookupResult;
    try {
      result = await lookupCode(id, email);
    } catch {
      continue;
    }
    if (result.found) return { sourceId: id, label: source.label, result };
  }
  return null;
}

/**
 * El correo puede tardar hasta ~1 minuto en aparecer en la página del
 * proveedor (confirmado con Disney+) — reintenta espaciado antes de darse
 * por vencido, en vez de un solo intento que casi siempre sale vacío.
 * Aplica tanto al cliente como al admin (ver lookupCodeActionWithRetries
 * / lookupAnySourceWithRetries más abajo).
 */
const RETRY_ATTEMPTS = 6;
const RETRY_DELAY_MS = 12000; // 5 esperas de 12s ≈ 60s en total

// ── Códigos repetidos ──
// Streaming Market muestra siempre el ÚLTIMO código que llegó, aunque ya
// se haya entregado — "Consultar" de nuevo devolvía el mismo, que ya se
// sabe que no sirve. Para esas fuentes, un código igual al último ya
// entregado (mismo valor y misma hora de "Recibido") cuenta como "todavía
// no llegó uno nuevo" y se sigue esperando.
export type SeenCode = { value: string; providerReceivedAt?: string };

export function skipsRepeatedCodes(sourceId: string | null): boolean {
  return sourceId === "streaming_market_web" || sourceId === "vegamig_web" || sourceId === "joseb_netflix" || sourceId === "joseb_disney"
    || sourceId === "netflix_con_opciones" || sourceId === "netflix_sin_opciones" || sourceId === "disney_sin_opciones" || sourceId === "spotify_sin_opciones"
    || sourceId === "latinocol_outlook" || sourceId === "latinocol_yurama" || INBOX_LINK_SOURCES.includes(sourceId ?? "") || KEY_SOURCES.includes(sourceId ?? "")
    || sourceId === "correo_conectado" || sourceId === FRAN_ID;
}

/** Clave para comparar códigos/links entre consultas. Los links firmados
 *  (…?expires=…&signature=…, como los de Juanpa desde nov-2026) cambian la
 *  firma en cada consulta aunque sean el mismo correo: se comparan sin ella. */
export function codeValueKey(value: string | null | undefined): string {
  const v = String(value ?? "").trim();
  if (!/^https?:\/\//i.test(v) || !/[?&](signature|expires)=/i.test(v)) return v;
  try {
    const u = new URL(v);
    u.searchParams.delete("signature");
    u.searchParams.delete("expires");
    return u.toString();
  } catch { return v; }
}

export function sameCodeValue(a: string | null | undefined, b: string | null | undefined): boolean {
  return codeValueKey(a) === codeValueKey(b);
}

function isSameCode(result: CodeLookupResult, seen: SeenCode | null): boolean {
  if (!seen || !result.found || !sameCodeValue(result.value, seen.value)) return false;
  return !result.providerReceivedAt || !seen.providerReceivedAt || result.providerReceivedAt === seen.providerReceivedAt;
}

const NOT_FOUND: CodeLookupResult = { found: false, kind: null, value: null };

/** ¿El correo llegó hace más de 10 min? (los códigos duran eso). Al buscar uno
 *  recién pedido, ese es el de antes: se sigue esperando el nuevo. */
const OLD_RESULT_MS = 10 * 60_000;
export function isOldResult(r: CodeLookupResult, now = Date.now()): boolean {
  const at = r.found ? parseProviderDate(r.providerReceivedAt) : null;
  return !!at && at.getTime() < now - OLD_RESULT_MS;
}

async function retryUntilNewCode(
  attemptLookup: () => Promise<CodeLookupResult>,
  exclude: SeenCode | null,
  attempts: number,
  delayMs: number,
  skipOld = false
): Promise<CodeLookupResult> {
  const started = Date.now();
  let fixNeeded = "";
  let lastRepeat: CodeLookupResult | null = null, lastOld: CodeLookupResult | null = null;
  for (let i = 0; i < attempts; i++) {
    let result = NOT_FOUND;
    try {
      result = await attemptLookup();
      fixNeeded = "";
    } catch (err) { // se reintenta igual
      if (err instanceof ProviderError && err.accountFix) fixNeeded = err.message;
    }
    if (result.found && !isSameCode(result, exclude)) {
      if (!skipOld || !isOldResult(result, started)) return result;
      lastOld = result;
    } else if (result.found) lastRepeat = result;
    if (i < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  // No llegó uno nuevo: se muestra el último que hay (ya entregado), no «nada».
  return lastOld ?? (lastRepeat ? { ...lastRepeat, repeated: true } : fixNeeded ? { ...NOT_FOUND, fixNeeded } : NOT_FOUND);
}

/** `exclude`: último código ya entregado — si vuelve a salir el mismo, se
 *  sigue esperando uno nuevo (solo se pasa para skipsRepeatedCodes). */
export async function lookupCodeWithRetries(
  sourceId: string,
  email: string,
  exclude: SeenCode | null = null,
  attempts = RETRY_ATTEMPTS,
  delayMs = RETRY_DELAY_MS
): Promise<CodeLookupResult> {
  if (sourceId === TIOJ_ID && attempts === RETRY_ATTEMPTS && delayMs === RETRY_DELAY_MS) {
    attempts = TIOJ_RETRY_ATTEMPTS; delayMs = TIOJ_RETRY_DELAY_MS;
  }
  return retryUntilNewCode(() => lookupCode(sourceId, email), exclude, attempts, delayMs, sourceId === "vegamig_web");
}

/** Igual que lookupCodeWithRetries, pero para una sub-acción puntual
 *  (botón "Consultar" del admin cuando la fuente tiene sub-acciones). */
export async function lookupCodeActionWithRetries(
  sourceId: string,
  email: string,
  actionId?: string,
  exclude: SeenCode | null = null,
  attempts = RETRY_ATTEMPTS,
  delayMs = RETRY_DELAY_MS
): Promise<CodeLookupResult> {
  if (sourceId === TIOJ_ID && attempts === RETRY_ATTEMPTS && delayMs === RETRY_DELAY_MS) {
    attempts = TIOJ_RETRY_ATTEMPTS; delayMs = TIOJ_RETRY_DELAY_MS;
  }
  // Ozark es un proveedor externo: una sola consulta (el pedido del cliente ya espera hasta 200 s).
  if (sourceId === OZARK_ID) attempts = 1;
  return retryUntilNewCode(() => lookupCodeAction(sourceId, email, actionId), exclude, attempts, delayMs);
}

/** Igual que lookupAnySource, pero reintenta antes de darse por vencido
 *  (buscador libre del admin). `exclude` solo aplica a las fuentes que
 *  saltan códigos repetidos. */
export async function lookupAnySourceWithRetries(
  email: string,
  exclude: SeenCode | null = null,
  attempts = RETRY_ATTEMPTS,
  delayMs = RETRY_DELAY_MS
): Promise<{ sourceId: string; label: string; result: CodeLookupResult } | null> {
  let lastRepeat: { sourceId: string; label: string; result: CodeLookupResult } | null = null;
  for (let i = 0; i < attempts; i++) {
    const found = await lookupAnySource(email);
    if (found && !(skipsRepeatedCodes(found.sourceId) && isSameCode(found.result, exclude))) return found;
    if (found) lastRepeat = found;
    if (i < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return lastRepeat ? { ...lastRepeat, result: { ...lastRepeat.result, repeated: true } } : null;
}


// ─────────────────────────────────────────────────────────────
// VISOR DE CÓDIGOS — el correo tal cual llegó (ver code-viewer.routes.ts)
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// AL CLIENTE, SOLO INICIO DE SESIÓN — nunca un código o enlace para
// cambiar la contraseña, el correo o el teléfono de la cuenta (con eso
// cualquiera se la roba). Se mira el asunto y lo que dice el correo ANTES
// del código: el pie de los correos de inicio de sesión suele decir «si no
// fuiste tú, cambia tu contraseña» y eso no cuenta. Varios idiomas (Disney+
// a veces llega en otro). Ante la duda, no se muestra (lo ve el admin).
// ─────────────────────────────────────────────────────────────

const CHANGE_PURPOSE_RE = new RegExp([
  // contraseña (es/en/pt/fr/de/nl/pl/cs/it)
  "contrase[nñ]a", "password", "passwort", "senha", "mot de passe", "wachtwoord", "has[lł]o", "hesl[oa]", "parola d",
  // restablecer / recuperar
  "restablec", "reestablec", "\\breset", "recupera", "recover", "redefin", "r[ée]initialis", "zur[üu]cksetz", "obnov",
  // cambio de correo / teléfono / datos de la cuenta
  // [\wáéíóú]: «cambió», «actualizó» (\w sola no toma las tildes)
  "(cambi|actualiz|modific)[\\wáéíóú]* (de |tu |el |la |su )?(direcci[oó]n de )?(correo|e-?mail|email|tel[eé]fono|n[uú]mero de (tel[eé]fono|celular|m[oó]vil))",
  "(change|update|modify|edit)\\w* (your |the |of )?(account )?(new )?(e-?mail|email address|phone|mobile)",
  "(e-?mail|email|phone) (address )?(change|update)",
  "(nuevo|nueva|new) (correo|e-?mail|email|direcci[oó]n|address|n[uú]mero|phone)",
  "(alterar|trocar|mudar) (o |seu |sua )?(e-?mail|telefone|senha)",
  "zm[eě]n", // checo: změna / změnit
  "(datos|informaci[oó]n) de (tu |la |su )?cuenta", "account (details|information|settings)",
].join("|"), "i");

// Frases que solo traen los correos de cambio, estén donde estén.
const CHANGE_ANYWHERE_RE = /(asistencia (de|con) (la |tu )?contrase[nñ]a|password assistance|restablecimiento de (la |tu )?contrase[nñ]a|password reset (request|code)|(c[oó]digo|code|passcode)[^.\n]{0,60}\b(para|to) (cambiar|actualizar|restablecer|modificar|change|update|reset|modify|verify your new)|cambio de (correo|e-?mail|contrase[nñ]a|tel[eé]fono)|(email|password|phone) change request)/i;

// Enlaces de cambio/recuperación (por la dirección).
const CHANGE_LINK_RE = /(reset|password|passwd|contrase|senha|forgot|recover|recupera|change[-_]?email|email[-_]?change|update[-_]?email|account\/(security|settings|edit))/i;

// «Contraseña de un solo uso» / «one-time password» = código de acceso, no
// cambio de contraseña: se quita antes de mirar.
const OTP_PHRASES_RE = /one[- ]time pass(word|code)|contrase[nñ]a (de un solo uso|[uú]nica|temporal de acceso)|senha (de uso [uú]nico|tempor[aá]ria)|\botp\b/gi;

// «No se requiere contraseña» (encabezado de los links de inicio de sesión y
// de las solicitudes para aprobar una TV de Netflix): tampoco es un cambio
// de contraseña. Antes esa frase hacía descartar el correo como «cambio de
// datos» y al cliente le llegaba el código viejo.
// Igual «Alguien que conoce tu contraseña intenta iniciar sesión» (código de Amazon para entrar).
const NO_PASSWORD_RE = /(?:alguien|una persona|someone|anyone|a person)\s+(?:que\s+|who\s+|that\s+)?(?:conoce|sabe|tiene|knows|has)\s+(?:tu|su|your)\s+(?:contrase[nñ]a|password)|no se (requiere|necesita) (tu |una |ninguna )?contrase[nñ]a|sin (necesidad de )?(usar |poner )?(tu |una )?contrase[nñ]a|no (necesitas|requieres|hace falta) (tu |una |ninguna )?contrase[nñ]a|no password (is )?(needed|required)|without (a |your |any )?password|n[aã]o (é )?(necess[aá]ri[ao]|precisa)[^.]{0,20}senha/gi;

/** true = el correo es para cambiar/recuperar datos de la cuenta (o el
 *  enlace lleva a eso): al cliente nunca se le muestra. */
export function isAccountChangeResult(result: CodeLookupResult): boolean {
  if (!result.found) return false;
  if (result.kind === "link" && result.value && CHANGE_LINK_RE.test(result.value)) return true;
  const subject = String(result.subject || "").replace(OTP_PHRASES_RE, " ").replace(NO_PASSWORD_RE, " ");
  const text = result.emailHtml ? emailHtmlToText(result.emailHtml).replace(OTP_PHRASES_RE, " ").replace(NO_PASSWORD_RE, " ") : "";
  if (!subject && !text) return false; // la fuente solo da el código (ej. Streaming Market)
  if (CHANGE_ANYWHERE_RE.test(subject) || CHANGE_ANYWHERE_RE.test(text)) return true;
  const at = result.kind === "code" && result.value ? text.indexOf(result.value) : -1;
  const before = at >= 0 ? text.slice(0, at) : text.slice(0, 600);
  return CHANGE_PURPOSE_RE.test(subject) || CHANGE_PURPOSE_RE.test(before);
}

/**
 * Limpia el HTML del correo para mostrarlo dentro de un <iframe sandbox>:
 * sin scripts, sin formularios ni manejadores on*. forClient=true además
 * desactiva todos los enlaces (los enlaces de Netflix los maneja un asesor).
 */
export function sanitizeEmailHtml(html: string, forClient: boolean): string {
  let out = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<(iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[\s\S]*?>/gi, "")
    .replace(/<\/(iframe|object|embed|form|button|textarea|select)>/gi, "")
    .replace(/\s(on\w+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(["']?)\s*javascript:[^"'\s>]*\2/gi, "");
  if (forClient) {
    out = out
      .replace(/<a\b[^>]*>/gi, '<span style="color:inherit;text-decoration:none">')
      .replace(/<\/a>/gi, "</span>");
  }
  // Sin forzar fondo ni color: hay correos oscuros (Netflix: fondo negro
  // por bgcolor, letras blancas) y un fondo blanco los dejaba en blanco.
  const head = '<meta charset="utf-8"><style>body{margin:0}img{max-width:100%;height:auto}</style>' +
    (forClient ? "" : '<base target="_blank">');
  // Si el correo es un documento completo, lo de arriba va dentro de su
  // <head> (antes del <!DOCTYPE> lo pondría en modo raro).
  if (/<head\b[^>]*>/i.test(out)) return out.replace(/<head\b[^>]*>/i, m => m + head);
  return head + out;
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MONTHS_ES: Record<string, number> = { ene: 0, abr: 3, ago: 7, set: 8, dic: 11 }; // los demás se escriben igual

/**
 * Hora de llegada del correo tal como la da cada proveedor → Date.
 * "Thu, 5 Nov 2026 00:28:02 +0000" (José), "04/11/2026 18:33" (Pally,
 * hora de Lima), "2026-11-02 23:04:51" (Streaming Market, hora de Lima).
 */
export function parseProviderDate(raw: string | undefined | null): Date | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const dmyAmpm = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?$/i);
  if (dmyAmpm) {
    const [, d, m, y, hh, mm, ss, ap] = dmyAmpm;
    let h = Number(hh) % 12;
    if (/p/i.test(ap ?? "")) h += 12;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), h + 5, Number(mm), Number(ss ?? 0)));
  }
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (dmy) {
    const [, d, m, y, hh, mm, ss] = dmy;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh) + 5, Number(mm), Number(ss ?? 0)));
  }
  const ampm = s.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?$/i)
    ?? null;
  if (ampm) {
    const [, y, m, d, hh, mm, ss, ap] = ampm;
    let h = Number(hh) % 12;
    if (/p/i.test(ap ?? "")) h += 12;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), h + 5, Number(mm), Number(ss ?? 0)));
  }
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (ymd) {
    const [, y, m, d, hh, mm, ss] = ymd;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh) + 5, Number(mm), Number(ss ?? 0)));
  }
  // Amazon: «Dec 26, 2026 08:19 PM Peru Standard Time» (mes, día, año y el nombre de la zona).
  const named = s.match(/^([a-záéíóú]{3})[a-záéíóú]*\.?\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m\.?)?\s+([a-záéíóúñ][a-záéíóúñ .'()-]+)$/i)
    ?? s.match(/^()(\d{1,2})\s+(?:de\s+)?([a-záéíóú]{3})[a-záéíóú]*\.?\s+(?:de\s+)?(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m\.?)?\s+([a-záéíóúñ][a-záéíóúñ .'()-]+)$/i);
  if (named) {
    const dmy = named[1] === "";
    const [mon, d, y, hh, mm, ss, ap, zone] = dmy ? [named[3], named[2], ...named.slice(4)] : named.slice(1);
    const month = MONTHS[String(mon).toLowerCase()] ?? MONTHS_ES[String(mon).toLowerCase()];
    const offset = zoneOffsetMinutes(String(zone));
    if (month === undefined || offset === null) return null;
    const h = ap ? (Number(hh) % 12) + (/p/i.test(ap) ? 12 : 0) : Number(hh);
    return new Date(Date.UTC(Number(y), month, Number(d), h, Number(mm) - offset, Number(ss ?? 0)));
  }
  if (/[a-z]{3}/i.test(s) && !(s.toLowerCase().slice(0, 3) in MONTHS) && Number.isNaN(Date.parse(s))) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}
