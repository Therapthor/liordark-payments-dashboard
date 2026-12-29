import axios, { type AxiosResponse } from "axios";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { db } from "../db/db";
import { ProviderError, describeLookupError } from "./codes-lookup.service";

// ─────────────────────────────────────────────────────────────
// FRANKOROSU STREAMING — «Netflix Pin Panel» (fran.linkngo.net).
// Panel PHP con usuario y contraseña permanentes: el formulario de entrada
// lleva una ficha oculta («token») que cambia en cada visita, y la sesión va
// en la cookie PHPSESSID. Usuario y contraseña se guardan en admin_settings
// (panel › Configuración › FranKorosu) y nunca vuelven al navegador.
//
// «Probar» entra, mira las pantallas y guarda su PLANO: etiquetas, formularios
// y rutas. Nunca guarda correos, códigos ni el texto de los mensajes.
// ─────────────────────────────────────────────────────────────

const K_USER = "fran_user", K_PASS = "fran_password", K_MAP = "fran_map", K_LAST = "fran_last";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const GAP_MS = 700, MAX_PAGES = 5, MAP_MAX = 60_000;

/** Solo pruebas locales (FRAN_BASE_URL_TEST); en producción se ignora. */
function franBase(): string {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.FRAN_BASE_URL_TEST ?? "").trim() : "";
  return (test || "https://fran.linkngo.net").replace(/\/+$/, "") + "/";
}
const creds = () => ({ user: (getAdminSetting(K_USER) ?? "").trim(), password: (getAdminSetting(K_PASS) ?? "").trim() }); // al copiar suele colarse un espacio

export function franStatus(): { configured: boolean; userTail: string } {
  const { user, password } = creds();
  return { configured: !!(user && password), userTail: user.slice(-3) };
}
export function saveFran(userRaw: string, passRaw: string): { ok: true } | { ok: false; message: string } {
  const user = userRaw.trim() || creds().user, password = passRaw.trim() || creds().password;
  if (!user || user.length > 120 || /\s/.test(user)) return { ok: false, message: "Escribe el usuario, sin espacios." };
  if (!password || password.length > 200) return { ok: false, message: "Escribe la contraseña." };
  setAdminSetting(K_USER, user); setAdminSetting(K_PASS, password);
  session = null;
  return { ok: true };
}
export function deleteFran(): void {
  for (const k of [K_USER, K_PASS, K_MAP, K_LAST]) setAdminSetting(k, "");
  session = null;
}

// ── Sesión ──
type Page = { url: string; status: number; html: string };
let session: { cookies: Map<string, string>; home: Page } | null = null;

/** Un pedido que sigue las redirecciones sin salir nunca del sitio y va guardando la cookie. */
async function visit(cookies: Map<string, string>, url: string, form?: URLSearchParams): Promise<Page> {
  let at = new URL(url, franBase()), body = form;
  for (let hop = 0; hop < 6; hop++) {
    if (at.origin !== new URL(franBase()).origin) throw new ProviderError("provider", "FranKorosu mandó a otra página.");
    const headers: Record<string, string> = { "User-Agent": UA, "Accept-Language": "es-PE,es;q=0.9", Referer: franBase() };
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
    const opts = { headers, timeout: 20_000, maxRedirects: 0, maxContentLength: 6_000_000, responseType: "text" as const, transformResponse: (d: any) => d, validateStatus: () => true };
    const res: AxiosResponse = body ? await axios.post(at.href, body.toString(), opts) : await axios.get(at.href, opts);
    for (const c of res.headers["set-cookie"] ?? []) {
      const m = c.match(/^([^=;\s]+)=([^;]*)/);
      if (m) cookies.set(m[1]!, m[2]!);
    }
    if (res.status === 429 || res.status === 403 || res.status >= 500) throw new ProviderError("provider", `FranKorosu no respondió bien (HTTP ${res.status}).`);
    const next = res.headers.location;
    if (res.status >= 300 && res.status < 400 && next) { at = new URL(String(next), at); body = undefined; continue; }
    return { url: at.href, status: res.status, html: String(res.data ?? "") };
  }
  throw new ProviderError("provider", "FranKorosu no deja de redirigir.");
}

const attr = (tag: string, name: string): string => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return unent(m?.[1] ?? m?.[2] ?? m?.[3] ?? "");
};
const unent = (s: string) => s.replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const isLoginPage = (html: string) => /<input[^>]*type=["']?password/i.test(html) && /name=["']?username/i.test(html);

async function login(): Promise<{ cookies: Map<string, string>; home: Page }> {
  const { user, password } = creds();
  if (!user || !password) throw new ProviderError("session", "Falta el usuario y la contraseña de FranKorosu (Configuración › FranKorosu).");
  const cookies = new Map<string, string>();
  const first = await visit(cookies, franBase());
  const token = attr(first.html.match(/<input[^>]*name=["']?token["']?[^>]*>/i)?.[0] ?? "", "value");
  if (!isLoginPage(first.html)) throw new ProviderError("provider", "La página de FranKorosu cambió su forma de entrar.");
  let home = await visit(cookies, "index.php", new URLSearchParams({ username: user, password, token, login: "" }));
  // Hay páginas que entran y te mandan a otra con un programita, no con una redirección normal.
  const jump = home.html.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']|http-equiv=["']?refresh["']?[^>]*url=([^"'>\s]+)/i);
  if (jump) home = await visit(cookies, new URL(unent(jump[1] ?? jump[2] ?? jump[3]!), home.url).href);
  if (isLoginPage(home.html)) home = await visit(cookies, franBase()); // ¿ya quedó adentro?
  if (isLoginPage(home.html)) throw new ProviderError("session", "FranKorosu rechazó el usuario o la contraseña. Revísalos y guárdalos de nuevo.");
  return { cookies, home };
}

// ── Plano de una pantalla ──
const DANGER = /salir|logout|log-out|signout|cerrar|elimin|borrar|delete|remove|quitar|cambi|change|reset|password|contrase|clave|perfil|profile|editar|edit|guardar|save|nuevo|crear|create|add|agregar|import|usuario|user/i;
const WANTED = /correo|mail|buz[oó]n|inbox|bandeja|pin|c[oó]digo|code|busca|search|consult|netflix|mensaje|message|panel|inicio|index|home|dash|hogar|cuenta/i;

const WORD = /^[a-z][a-z_-]{0,24}$/i; // «?p=correos»: es una pantalla, no un dato

/** Tapa todo lo que pudiera ser un dato: correos, números largos y claves. */
const hide = (s: string) => s
  .replace(/[^\s"'<>=:,;()]+(@|%40)[^\s"'<>,;()]+/g, "‹correo›")
  .replace(/\b[A-Za-z0-9_\-]{24,}\b/g, "‹clave›")
  .replace(/\d{4,}/g, "‹núm›");

function mapOf(html: string): string {
  const own = creds().user;
  const out: string[] = [];
  let depthText = "";
  const scripts: string[] = [];
  const src = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_, a: string, code: string) => {
    const from = attr(" " + a, "src");
    // Un texto largo dentro del programa podría ser un correo: solo se anota su largo.
    const short = code.trim().replace(/"(?:[^"\\\n]|\\.){100,}"|'(?:[^'\\\n]|\\.){100,}'/g, x => `"‹texto ${x.length}›"`);
    scripts.push(from ? `[script ${from}]` : `[script en línea]\n${short.slice(0, 9000)}`);
    return "";
  });
  // El correo incrustado puede ser enorme: solo se anota cuánto mide.
  const slim = src.replace(/\ssrcdoc\s*=\s*("[^"]*"|'[^']*')/gi, (_, v: string) => ` srcdoc="‹correo en HTML de ${v.length} letras›"`);
  for (const m of slim.matchAll(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/gi)) {
    if (m[4] !== undefined) {
      const t = m[4].replace(/\s+/g, " ").trim();
      if (!t) continue;
      // Solo se lee lo que es letrero (botones, títulos, encabezados, opciones); lo demás, su largo.
      out.push(/^(th|label|button|option|h\d|title|legend)$/.test(depthText) && t.length <= 60 ? hide(t) : `‹texto ${t.length}›`);
      continue;
    }
    const tag = m[2]!.toLowerCase();
    if (m[1]) { depthText = ""; if (/^(form|table|tr|select|iframe|a|button)$/.test(tag)) out.push(`</${tag}>`); continue; }
    depthText = tag;
    if (/^(br|hr|span|b|i|strong|small|font|center|meta|link|path|svg|html|head|body)$/.test(tag)) continue;
    const keep: string[] = [];
    for (const n of ["id", "name", "type", "method", "action", "href", "class", "for", "placeholder", "onclick", "onsubmit", "data-id", "data-url", "data-target", "srcdoc", "src", "value"]) {
      const v = attr(m[3] || "", n);
      if (!v) continue;
      if (n === "value") { keep.push(/^(button|option)$/.test(tag) || /submit|button/i.test(attr(m[3] || "", "type")) ? `value="${hide(v).slice(0, 40)}"` : `value=‹${v.length}›`); continue; }
      if (/^(href|src|action|data-url)$/.test(n)) {
        // De una dirección, solo la ruta y los nombres de sus datos; de otro sitio, solo el dominio.
        try { const u = new URL(v, franBase()); keep.push(`${n}="${u.origin === new URL(franBase()).origin ? hide(u.pathname) + ([...u.searchParams.keys()].length ? "?" + [...u.searchParams].map(([k, x]) => k + (WORD.test(x) ? "=" + x : "")).join("&") : "") : u.host}"`); } catch { /* nada */ }
        continue;
      }
      keep.push(`${n}="${hide(v).slice(0, 160)}"`);
    }
    out.push(`<${tag}${keep.length ? " " + keep.join(" ") : ""}>`);
  }
  // Filas repetidas (una por correo): se dejan las primeras.
  const lines: string[] = []; const seen = new Map<string, number>();
  for (const l of out) { const n = (seen.get(l) ?? 0) + 1; seen.set(l, n); if (n <= 14) lines.push(l); }
  let text = lines.join(" ") + "\n" + hide(scripts.join("\n"));
  if (own) text = text.split(own).join("‹usuario›");
  return text.slice(0, 22_000);
}

/** El formulario para buscar un correo: un solo campo de texto y nada que cambie datos. */
function searchForm(page: Page): { action: string; method: string; field: string; data: URLSearchParams } | null {
  for (const f of page.html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const inside = f[2]!, action = attr(" " + f[1], "action") || page.url;
    const inputs = [...inside.matchAll(/<input\b[^>]*>/gi)].map(x => x[0]);
    const texts = inputs.filter(x => /^(|text|email|search)$/i.test(attr(x, "type")) && attr(x, "name"));
    if (texts.length !== 1 || inputs.some(x => /password|file/i.test(attr(x, "type"))) || /<textarea/i.test(inside)) continue;
    const button = inside.match(/<button\b[^>]*>[\s\S]*?<\/button>|<input\b[^>]*type=["']?submit[^>]*>/i)?.[0] ?? "";
    if (DANGER.test(action.replace(/^.*\//, "")) || DANGER.test(button.replace(/class="[^"]*"/g, ""))) continue;
    const data = new URLSearchParams();
    for (const x of inputs) if (/hidden/i.test(attr(x, "type")) && attr(x, "name")) data.set(attr(x, "name"), attr(x, "value"));
    for (const s of inside.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
      const values = [...s[2]!.matchAll(/<option\b[^>]*>/gi)].map(o => attr(o[0], "value")).filter(Boolean);
      const name = attr(" " + s[1], "name");
      if (name && values[0]) data.set(name, values[0]);
    }
    if (attr(button, "name")) data.set(attr(button, "name"), attr(button, "value"));
    return { action: new URL(action, page.url).href, method: (attr(" " + f[1], "method") || "get").toLowerCase(), field: attr(texts[0]!, "name"), data };
  }
  return null;
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Entra, mira las pantallas y guarda su plano. `email`: una cuenta del proveedor, para ver cómo muestra sus correos. */
export async function franExplore(emailRaw: string): Promise<{ pages: number; searched: boolean; hasMail: boolean }> {
  const last = (ok: boolean, message: string) => setAdminSetting(K_LAST, JSON.stringify({ at: new Date().toISOString(), ok, message }));
  try { const out = await explore(emailRaw); last(true, `páginas ${out.pages}, buscó ${out.searched}, correo visible ${out.hasMail}`); return out; }
  catch (err) { last(false, describeLookupError(err).message.slice(0, 200)); throw err; }
}

/** Si hay usuario guardado y aún no se conoce la página, el servidor la mira solo (un solo intento). */
export function franExploreIfNeeded(): void {
  if (!franStatus().configured || getAdminSetting(K_MAP) || getAdminSetting("fran_auto") === "1") return;
  setAdminSetting("fran_auto", "1"); // un solo intento: no insistir con una contraseña mala
  const row = db.prepare("SELECT email FROM access_accounts WHERE lower(coalesce(provider, '')) LIKE '%fran%' AND upper(platform) LIKE '%NETFLIX%' ORDER BY id DESC LIMIT 1").get() as { email?: string } | undefined;
  void franExplore(row?.email ?? "").catch(() => undefined);
}

async function explore(emailRaw: string): Promise<{ pages: number; searched: boolean; hasMail: boolean }> {
  const email = emailRaw.trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ProviderError("provider", "Ese correo de prueba no está bien escrito.");
  session = await login();
  const { cookies, home } = session;
  const map: { name: string; map: string }[] = [{ name: "inicio " + hide(new URL(home.url).pathname), map: mapOf(home.html) }];
  const pages: Page[] = [home];

  // Enlaces del menú que parecen de correos o códigos (nunca salir, borrar o cambiar algo).
  const links = new Map<string, string>();
  for (const a of home.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const label = a[2]!.replace(/<[^>]+>/g, " ").trim();
    let u: URL; try { u = new URL(attr(" " + a[1], "href"), home.url); } catch { continue; }
    if (u.origin !== new URL(franBase()).origin || [...u.searchParams.values()].some(x => !WORD.test(x)) || u.hash || u.href === home.url) continue;
    if (DANGER.test(u.pathname + u.search + " " + label) || !WANTED.test(u.pathname + u.search + " " + label)) continue;
    links.set(u.href, label);
  }
  for (const href of [...links.keys()].slice(0, MAX_PAGES)) {
    await wait(GAP_MS);
    const p = await visit(cookies, href).catch(() => null);
    if (p && !isLoginPage(p.html)) { pages.push(p); map.push({ name: "página " + hide(new URL(p.url).pathname), map: mapOf(p.html) }); }
  }

  let searched = false, hasMail = false;
  const holds = (h: string) => !!email && h.toLowerCase().includes(email);
  if (email) {
    hasMail = pages.some(p => holds(p.html));
    for (const p of pages) {
      const f = searchForm(p);
      if (!f) continue;
      await wait(GAP_MS);
      f.data.set(f.field, email);
      const r = await (f.method === "post" ? visit(cookies, f.action, f.data) : visit(cookies, f.action.split("?")[0] + "?" + f.data.toString())).catch(() => null);
      if (!r) { map.push({ name: "la búsqueda falló", map: "" }); break; }
      searched = true; hasMail = hasMail || holds(r.html);
      map.push({ name: `búsqueda en ${hide(new URL(p.url).pathname)} (campo ${f.field})`, map: mapOf(r.html) });
      break;
    }
  }
  // Los programas propios de la página (no los de adorno): ahí suele estar cómo pide los correos.
  const js = new Set<string>();
  for (const p of pages) for (const s of p.html.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)) {
    try { const u = new URL(s[1]!, p.url); if (u.origin === new URL(franBase()).origin && !/vendor|jquery|bootstrap|bundle|\.min\./i.test(u.pathname)) js.add(u.href); } catch { /* nada */ }
  }
  for (const href of [...js].slice(0, 4)) {
    await wait(GAP_MS);
    const p = await visit(cookies, href).catch(() => null);
    if (p) map.push({ name: "programa " + new URL(p.url).pathname, map: hide(p.html).slice(0, 9000) });
  }
  let text = JSON.stringify({ at: new Date().toISOString(), map });
  while (text.length > MAP_MAX && map.length > 1) { map.pop(); text = JSON.stringify({ at: new Date().toISOString(), map }); }
  setAdminSetting(K_MAP, email ? text.split(email).join("‹correo›").split(email.split("@")[0]!).join("‹correo›") : text);
  return { pages: pages.length, searched, hasMail };
}
