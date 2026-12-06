import { approveWithBrowser, SUCCESS_RE } from "./auto-approve-browser.service";
import crypto from "crypto";
import axios from "axios";
import { db } from "../db/db";
import { loginApprovalOf, crunchyrollConfirmLinkOf, parseProviderDate, type CodeLookupResult } from "./codes-lookup.service";
import { createSystemIncident } from "../db/support-tickets.repository";
import { emitDashboardEvent } from "../utils/live-events.util";

// ─────────────────────────────────────────────────────────────
// APROBAR SOLO — los «aprobados» de Netflix («Aprueba la solicitud de inicio
// de sesión») y los enlaces de confirmar de Crunchyroll se confirman en el
// servidor apenas aparecen, sin que el cliente o el admin toquen «Aprobar».
//
//  · Solo se abren enlaces de netflix.com y crunchyroll.com (y subdominios),
//    por https, y cada salto de redirección se vuelve a revisar contra esa
//    lista. Nunca se abre «Rechazar».
//  · Una sola vez por enlace: se guarda su HASH (nunca el enlace) en
//    auto_approvals con el resultado.
//  · Si falla, el botón de siempre sigue ahí como respaldo.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS auto_approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    link_hash TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL,
    account_id INTEGER,
    source_id TEXT NOT NULL DEFAULT '',
    ok INTEGER,               -- NULL = en curso, 1 = confirmado, 0 = falló
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_auto_approvals_created ON auto_approvals (created_at);
  CREATE TABLE IF NOT EXISTS auto_approve_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

export type AutoPlatform = "netflix" | "crunchyroll";
export type AutoStatus = "ok" | "fail";

// ── Interruptores del panel (encendidos por defecto) ──

export function autoApproveSettings(): Record<AutoPlatform, boolean> {
  const get = (k: AutoPlatform) => {
    const r = db.prepare(`SELECT value FROM auto_approve_settings WHERE key = ?`).get(k) as { value: string } | undefined;
    return r ? r.value === "1" : true;
  };
  return { netflix: get("netflix"), crunchyroll: get("crunchyroll") };
}

export function saveAutoApproveSettings(input: Partial<Record<AutoPlatform, unknown>>): Record<AutoPlatform, boolean> {
  for (const k of ["netflix", "crunchyroll"] as AutoPlatform[]) {
    if (input[k] === undefined) continue;
    db.prepare(`INSERT INTO auto_approve_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(k, input[k] ? "1" : "0");
  }
  return autoApproveSettings();
}

// ── Lista blanca de dominios ──

const ALLOWED_DOMAINS = ["netflix.com", "crunchyroll.com"];

// Solo para pruebas: AUTO_APPROVE_TEST_HOSTS="127.0.0.1" admite ESOS hosts
// exactos (por http) con un servidor falso local. Se ignora en producción.
function testHosts(): string[] {
  if (process.env.NODE_ENV === "production") return [];
  return String(process.env.AUTO_APPROVE_TEST_HOSTS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}

export function isAllowedAutoUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (testHosts().includes(host)) return u.protocol === "http:" || u.protocol === "https:";
  if (u.protocol !== "https:") return false;
  if (u.port && u.port !== "443") return false;
  return ALLOWED_DOMAINS.some(d => host === d || host.endsWith("." + d));
}

/** Hosts de bandeja (p. ej. la de Juanpa): sus enlaces vienen firmados
 *  (/codigos/enlace/<id>?expires=…&signature=…) y redirigen a Netflix. Solo
 *  se admiten como PUENTE: el host del link de bandeja guardado en ESA cuenta. */
function allowedHop(raw: string, extra: Set<string>): boolean {
  if (isAllowedAutoUrl(raw)) return true;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password || !extra.has(u.hostname.toLowerCase())) return false;
  if (u.port && u.port !== "443" && !testHosts().length) return false;
  return u.protocol === "https:" || (testHosts().length > 0 && u.protocol === "http:");
}

function inboxHostOf(_accountId: number | null): Set<string> {
  // Los hosts de los links de bandeja configurados en Accesos (son pocos:
  // uno por proveedor). Un link de otra web nunca entra.
  const out = new Set<string>();
  try {
    const rows = db.prepare(`SELECT DISTINCT code_inbox_url AS u FROM access_accounts WHERE COALESCE(code_inbox_url, '') <> ''`).all() as { u: string }[];
    for (const r of rows) { try { out.add(new URL(r.u).hostname.toLowerCase()); } catch { /* inválido */ } }
  } catch { /* sin columna */ }
  return out;
}

// ── Qué enlace se aprueba solo ──

const MAX_MAIL_AGE_MS = 20 * 60 * 1000; // el enlace de Netflix vence a los 15 min

export type AutoTarget = { platform: AutoPlatform; url: string; also: string[] };

/** El enlace que se aprobaría solo en este resultado (o null). */
export function autoTargetOf(result: CodeLookupResult | null | undefined): AutoTarget | null {
  if (!result || !result.found || result.kind !== "link" || result.expired) return null;
  const when = parseProviderDate(result.providerReceivedAt);
  if (when && !Number.isNaN(when.getTime()) && Date.now() - when.getTime() > MAX_MAIL_AGE_MS) return null;
  const nf = loginApprovalOf(result);
  if (nf) return { platform: "netflix", url: nf.approveUrl, also: result.value && result.value !== nf.approveUrl ? [result.value] : [] };
  const cr = crunchyrollConfirmLinkOf(result);
  if (cr) return { platform: "crunchyroll", url: cr.url, also: [] };
  return null;
}

// ── Estado guardado ──

// La firma y el vencimiento del link de bandeja cambian en cada consulta: no
// cuentan para saber si es el mismo enlace (si no, se reintentaría siempre).
function stableKey(url: string): string {
  try {
    const u = new URL(url.trim());
    for (const k of ["expires", "signature", "sig", "ts"]) u.searchParams.delete(k);
    return u.toString();
  } catch { return url.trim(); }
}
const hashOf = (url: string) => crypto.createHash("sha256").update(stableKey(url)).digest("hex");

/** Resultado ya guardado para un enlace: «ok», «fail» o null (no hay / en curso). */
export function autoStatusOfUrl(url: string | null | undefined): AutoStatus | null {
  if (!url) return null;
  const r = db.prepare(`SELECT ok FROM auto_approvals WHERE link_hash = ?`).get(hashOf(url)) as { ok: number | null } | undefined;
  if (!r || r.ok === null) return null;
  return r.ok ? "ok" : "fail";
}

// ── Abrir el enlace ──

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_HOPS = 8;
const APPROVE_LABEL = /(aprob|approve|aprovar|confirm|s[ií],? ?(fui|soy|la envi[eé]) yo|yes,? ?(it|this)|it was me|fui yo|continu|autoriz|authoriz|allow|permitir|acept|accept)/i;
const DENY_LABEL = /(rechaz|deny|reject|recus|no fui|not me|wasn.?t me|cancel|no,? gracias|no soy)/i;
const PAGE_ERROR = /(expir|venci|ya no es v[aá]lid|no longer valid|something went wrong|algo sali[oó] mal|enlace (inv[aá]lido|caducado)|invalid (link|code)|link (is )?(invalid|expired))/i;

class StepError extends Error {}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
const textOf = (h: string) => decodeEntities(h.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : null;
}

type Jar = Map<string, string>;
type Page = { status: number; url: string; html: string };

async function step(url: string, jar: Jar, method: "GET" | "POST", body?: string, extra: Set<string> = new Set()): Promise<Page> {
  let current = url;
  let m = method;
  let data = body;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!allowedHop(current, extra)) throw new StepError("dominio_no_permitido");
    const res = await axios.request({
      url: current, method: m, data, maxRedirects: 0, validateStatus: () => true, timeout: 15_000,
      responseType: "text", maxContentLength: 2_000_000, transformResponse: x => x,
      headers: {
        "User-Agent": UA, Accept: "text/html,application/xhtml+xml",
        ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(m === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
    });
    for (const c of (res.headers["set-cookie"] as string[] | undefined) ?? []) {
      const kv = c.split(";")[0] ?? "";
      const i = kv.indexOf("=");
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    const loc = res.headers["location"];
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(String(loc), current).toString();
      if (res.status !== 307 && res.status !== 308) { m = "GET"; data = undefined; }
      continue;
    }
    return { status: res.status, url: current, html: typeof res.data === "string" ? res.data : String(res.data ?? "") };
  }
  throw new StepError("demasiadas_redirecciones");
}

type FormPick = { action: string; method: "GET" | "POST"; fields: [string, string][] };

/** El formulario de la página que trae un botón «Aprobar/Confirmar» (nunca
 *  el de rechazar), con sus campos ocultos y el botón elegido. */
function pickApproveForm(html: string, pageUrl: string): FormPick | null {
  for (const fm of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const open = fm[1] ?? "";
    const inner = fm[2] ?? "";
    const fields: [string, string][] = [];
    let chosen: [string, string] | null | undefined;
    for (const im of inner.matchAll(/<input\b[^>]*>/gi)) {
      const tag = im[0];
      const type = (attr(tag, "type") || "text").toLowerCase();
      const name = attr(tag, "name");
      const value = attr(tag, "value") ?? "";
      if (type === "submit" || type === "image" || type === "button") {
        const label = value || attr(tag, "alt") || "";
        if (chosen === undefined && APPROVE_LABEL.test(label) && !DENY_LABEL.test(label)) chosen = name ? [name, value] : null;
        continue;
      }
      if (!name || type === "checkbox" || type === "radio" || type === "file" || type === "password") continue;
      fields.push([name, value]);
    }
    for (const bm of inner.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const type = (attr(bm[1] ?? "", "type") || "submit").toLowerCase();
      if (type !== "submit") continue;
      const label = textOf(bm[2] ?? "") || attr(bm[1] ?? "", "aria-label") || "";
      if (chosen === undefined && APPROVE_LABEL.test(label) && !DENY_LABEL.test(label)) {
        const name = attr(bm[1] ?? "", "name");
        chosen = name ? [name, attr(bm[1] ?? "", "value") ?? ""] : null;
      }
    }
    if (chosen === undefined) continue;
    if (chosen) fields.push(chosen);
    const method = (attr(open, "method") || "GET").toUpperCase() === "POST" ? "POST" : "GET";
    const action = new URL(attr(open, "action") || pageUrl, pageUrl).toString();
    return { action, method, fields };
  }
  return null;
}

function hasPendingApproveControl(html: string): boolean {
  if (pickApproveForm(html, "http://x.invalid/")) return true;
  for (const am of html.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/gi)) {
    const label = textOf(am[1] ?? "");
    if (label && label.length < 40 && /^(aprobar|approve|aprovar|confirmar|confirm|s[ií],? fui yo|yes,? it was me)/i.test(label)) return true;
  }
  return false;
}

/** Abre el enlace como lo haría el cliente: redirecciones, formulario de
 *  confirmación si lo hay, y revisa que la página final no diga «vencido». */
/** Página puente de la bandeja (no redirigió con 3xx): el enlace a Netflix /
 *  Crunchyroll que trae (meta refresh, location en JS o el único botón). */
function bridgeTarget(html: string, pageUrl: string): string | null {
  const cands: string[] = [];
  const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>]+)/i);
  if (meta?.[1]) cands.push(meta[1]);
  for (const m of html.matchAll(/(?:location(?:\.href)?|location\.replace\(|location\.assign\()\s*=?\s*["']([^"']+)["']/gi)) cands.push(m[1] ?? "");
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) cands.push(m[1] ?? "");
  for (const c of cands) {
    try { const abs = new URL(decodeEntities(c.trim()), pageUrl).toString(); if (isAllowedAutoUrl(abs)) return abs; } catch { /* sigue */ }
  }
  return null;
}

async function openAndConfirm(url: string, extra: Set<string> = new Set()): Promise<string> {
  // 1) Navegador real (la página de Netflix aprueba con JavaScript).
  const br = await approveWithBrowser(url, u => allowedHop(u, extra));
  if (br.ran) return br.detail;
  // 2) Sin navegador en el servidor: petición simple, y SOLO cuenta como
  //    aprobado si la página final lo confirma («¡Todo listo!»…).
  return openAndConfirmHttp(url, extra);
}

async function openAndConfirmHttp(url: string, extra: Set<string> = new Set()): Promise<string> {
  const jar: Jar = new Map();
  let page = await step(url, jar, "GET", undefined, extra);
  let sent = false;
  if (page.status >= 400) return `http_${page.status}`;
  // Se quedó en la bandeja (puente sin redirección): seguir su enlace.
  for (let i = 0; i < 2 && !isAllowedAutoUrl(page.url); i++) {
    const next = bridgeTarget(page.html, page.url);
    if (!next) return "puente_sin_enlace";
    page = await step(next, jar, "GET", undefined, extra);
    if (page.status >= 400) return `http_${page.status}`;
  }
  const form = pickApproveForm(page.html, page.url);
  if (form) {
    sent = true;
    if (!isAllowedAutoUrl(form.action)) return "formulario_dominio_no_permitido";
    const qs = new URLSearchParams(form.fields).toString();
    page = form.method === "POST"
      ? await step(form.action, jar, "POST", qs)
      : await step(form.action + (form.action.includes("?") ? "&" : "?") + qs, jar, "GET");
    if (page.status >= 400) return `http_${page.status}_tras_formulario`;
  }
  if (/type\s*=\s*["']?password/i.test(page.html) || /name\s*=\s*["']?userLoginId/i.test(page.html)) return "pide_sesion";
  if (PAGE_ERROR.test(textOf(page.html))) return "pagina_dice_error";
  if (hasPendingApproveControl(page.html)) return sent ? "sigue_pidiendo_confirmar" : "boton_sin_formulario";
  // Antes se daba por aprobado si no había botón: falso «aprobado» cuando
  // la página se arma con JavaScript. Ahora tiene que decirlo.
  return SUCCESS_RE.test(textOf(page.html)) ? "ok" : "sin_confirmacion";
}

// ── Orquestación ──

const inFlight = new Map<string, Promise<AutoStatus | null>>();
const FAIL_STREAK = 3;

function recordFailure(platform: AutoPlatform): void {
  const last = db.prepare(`SELECT ok FROM auto_approvals WHERE ok IS NOT NULL AND detail <> 'alias' AND created_at > datetime('now', '-6 hours') ORDER BY id DESC LIMIT ?`)
    .all(FAIL_STREAK) as { ok: number }[];
  if (last.length >= FAIL_STREAK && last.every(r => r.ok === 0)) {
    try {
      createSystemIncident(
        "Aprobación automática de códigos fallando",
        `Los últimos ${FAIL_STREAK} avisos de aprobar/confirmar (Netflix / Crunchyroll) no se pudieron confirmar solos (último: ${platform}). ` +
        "El botón «Aprobar» sigue funcionando a mano. Revisa Códigos › Actividad o apaga «Aprobar solo» en Códigos mientras tanto.",
        "CÓDIGOS",
      );
    } catch { /* el aviso es opcional */ }
  }
}

async function run(target: AutoTarget, accountId: number | null, sourceId: string): Promise<AutoStatus | null> {
  const hash = hashOf(target.url);
  const claim = db.prepare(`INSERT OR IGNORE INTO auto_approvals (link_hash, platform, account_id, source_id) VALUES (?, ?, ?, ?)`)
    .run(hash, target.platform, accountId, sourceId);
  if (!claim.changes) return autoStatusOfUrl(target.url); // ya se intentó (una sola vez por enlace)

  let detail = "ok";
  try {
    const extra = inboxHostOf(accountId);
    if (!allowedHop(target.url, extra)) detail = "dominio_no_permitido";
    else detail = await openAndConfirm(target.url, extra);
  } catch (err: any) {
    detail = err instanceof StepError ? err.message : (err?.code ? `red_${String(err.code).slice(0, 20)}` : "error_de_red");
  }
  const ok = detail === "ok";
  db.prepare(`UPDATE auto_approvals SET ok = ?, detail = ?, finished_at = datetime('now') WHERE link_hash = ?`).run(ok ? 1 : 0, detail, hash);
  for (const alias of target.also) {
    db.prepare(`INSERT OR IGNORE INTO auto_approvals (link_hash, platform, account_id, source_id, ok, detail, finished_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`)
      .run(hashOf(alias), target.platform, accountId, sourceId, ok ? 1 : 0, "alias");
  }
  // Sin el enlace: solo plataforma, cuenta y motivo.
  console.log(`${ok ? "✅" : "⚠️"} aprobar solo [${target.platform}] cuenta ${accountId ?? "-"}: ${detail}`);
  if (!ok) recordFailure(target.platform);
  try { emitDashboardEvent({ type: "code_inbox_refresh" }); } catch { /* sin pestañas abiertas */ }
  return ok ? "ok" : "fail";
}

/** Aprueba solo el enlace de este resultado (si corresponde y está encendido).
 *  Devuelve «ok» si quedó confirmado, «fail» si falló, null si no aplica. */
export function autoApproveResult(
  result: CodeLookupResult | null | undefined, ctx: { accountId?: number | null; sourceId?: string } = {},
): Promise<AutoStatus | null> {
  try {
    const target = autoTargetOf(result);
    return target ? autoApproveTarget(target, ctx) : Promise.resolve(null);
  } catch {
    return Promise.resolve(null);
  }
}

export function autoApproveTarget(target: AutoTarget, ctx: { accountId?: number | null; sourceId?: string } = {}): Promise<AutoStatus | null> {
  if (!autoApproveSettings()[target.platform]) return Promise.resolve(autoStatusOfUrl(target.url));
  const done = autoStatusOfUrl(target.url);
  if (done) return Promise.resolve(done);
  const key = hashOf(target.url);
  let p = inFlight.get(key);
  if (!p) {
    p = run(target, ctx.accountId ?? null, ctx.sourceId ?? "")
      .catch((): AutoStatus => "fail")
      .finally(() => { inFlight.delete(key); });
    inFlight.set(key, p);
  }
  return p;
}

/** Para el panel: cuántos se confirmaron / fallaron en las últimas 24 h. */
export function autoApproveSummary(): { ok: number; fail: number } {
  const rows = db.prepare(`SELECT ok, COUNT(*) AS n FROM auto_approvals WHERE ok IS NOT NULL AND detail <> 'alias' AND created_at > datetime('now', '-1 day') GROUP BY ok`)
    .all() as { ok: number; n: number }[];
  return { ok: rows.find(r => r.ok === 1)?.n ?? 0, fail: rows.find(r => r.ok === 0)?.n ?? 0 };
}

// Limpieza: los registros se guardan 30 días.
export function cleanAutoApprovals(): void {
  db.prepare(`DELETE FROM auto_approvals WHERE created_at < datetime('now', '-30 days')`).run();
}
