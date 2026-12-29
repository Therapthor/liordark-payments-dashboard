import axios, { type AxiosResponse } from "axios";
import { createHash } from "crypto";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { ProviderError, describeLookupError, parseProviderDate } from "./codes-lookup.service";

// ─────────────────────────────────────────────────────────────
// FRANKOROSU STREAMING — «Netflix Pin Panel» (fran.linkngo.net). Solo Netflix.
//  · Entrada: formulario con usuario, contraseña y una ficha oculta («token»)
//    que cambia en cada visita; la sesión va en la cookie PHPSESSID.
//  · Correos: POST functions.php {action: see_email, email, pin} →
//    {message, emails: [{received_date, subject, country, ref, body}]}, donde
//    «body» es, en base64, el código (4 a 6 dígitos) o el enlace del correo.
//  · Al ver un correo, su página anota «log_view»: aquí se hace igual.
// Usuario, contraseña y PIN se guardan en admin_settings (panel › Configuración
// › FranKorosu) y nunca vuelven al navegador. No se vigila nada: solo se
// consulta cuando un cliente o el admin pide un código.
// ─────────────────────────────────────────────────────────────

export const FRAN_ID = "frankorosu_netflix";
const K_USER = "fran_user", K_PASS = "fran_password", K_PIN = "fran_pin", K_LAST = "fran_last", K_ZONE = "fran_zone";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const REUSE_MS = 4_000, BAD_LOGIN_MS = 10 * 60_000, MAX_MAILS = 20;

/** Solo pruebas locales (FRAN_BASE_URL_TEST); en producción se ignora. */
function franBase(): string {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.FRAN_BASE_URL_TEST ?? "").trim() : "";
  return (test || "https://fran.linkngo.net").replace(/\/+$/, "") + "/";
}
const creds = () => ({ user: (getAdminSetting(K_USER) ?? "").trim(), password: (getAdminSetting(K_PASS) ?? "").trim(), pin: (getAdminSetting(K_PIN) ?? "").trim() }); // al copiar suele colarse un espacio

export function franStatus(): { configured: boolean; userTail: string; hasPin: boolean } {
  const { user, password, pin } = creds();
  return { configured: !!(user && password), userTail: user.slice(-3), hasPin: !!pin };
}
export function saveFran(userRaw: string, passRaw: string, pinRaw = ""): { ok: true } | { ok: false; message: string } {
  const user = userRaw.trim() || creds().user, password = passRaw.trim() || creds().password;
  if (!user || user.length > 120 || /\s/.test(user)) return { ok: false, message: "Escribe el usuario, sin espacios." };
  if (!password || password.length > 200) return { ok: false, message: "Escribe la contraseña." };
  const pin = pinRaw.trim();
  if (pin && !/^\d{1,12}$/.test(pin)) return { ok: false, message: "El PIN lleva solo números." };
  setAdminSetting(K_USER, user); setAdminSetting(K_PASS, password);
  if (pin) setAdminSetting(K_PIN, pin);
  reset();
  return { ok: true };
}
export function deleteFran(): void {
  for (const k of [K_USER, K_PASS, K_PIN, K_LAST]) setAdminSetting(k, "");
  reset();
}

// ── Sesión ──
type Page = { url: string; status: number; html: string };
type Session = Map<string, string>;
let session: Promise<Session> | null = null;
let badLogin: { until: number; error: ProviderError } | null = null;
const cache = new Map<string, { at: number; mails: FranMail[] }>();
const logged = new Set<string>(), known = new Map<string, { at: number; refs: Set<string> }>();
function reset(): void { session = null; badLogin = null; cache.clear(); }

/** Un pedido que sigue las redirecciones sin salir nunca del sitio y va guardando la cookie. */
async function visit(cookies: Session, url: string, form?: URLSearchParams, ajax = false): Promise<Page> {
  let at = new URL(url, franBase()), body = form;
  for (let hop = 0; hop < 6; hop++) {
    if (at.origin !== new URL(franBase()).origin) throw new ProviderError("provider", "FranKorosu mandó a otra página.");
    const headers: Record<string, string> = { "User-Agent": UA, "Accept-Language": "es-PE,es;q=0.9", Referer: franBase() };
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    // Sus botones piden los correos así (jQuery): algunas páginas solo responden bien de esta forma.
    if (ajax) Object.assign(headers, { "X-Requested-With": "XMLHttpRequest", Accept: "*/*", Origin: franBase().slice(0, -1), Referer: franBase() + "dashboard.php" });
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

async function login(): Promise<Session> {
  const { user, password } = creds();
  if (!user || !password) throw new ProviderError("session", "Falta el usuario y la contraseña de FranKorosu (Configuración › FranKorosu).");
  const cookies: Session = new Map();
  const first = await visit(cookies, franBase());
  const token = attr(first.html.match(/<input[^>]*name=["']?token["']?[^>]*>/i)?.[0] ?? "", "value");
  if (!isLoginPage(first.html)) throw new ProviderError("provider", "La página de FranKorosu cambió su forma de entrar.");
  let home = await visit(cookies, "index.php", new URLSearchParams({ username: user, password, token, login: "" }));
  // Hay páginas que entran y te mandan a otra con un programita, no con una redirección normal.
  const jump = home.html.length < 3000 && home.html.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']|http-equiv=["']?refresh["']?[^>]*url=([^"'>\s]+)/i);
  if (jump) home = await visit(cookies, new URL(unent(jump[1] ?? jump[2] ?? jump[3]!), home.url).href);
  if (isLoginPage(home.html)) home = await visit(cookies, franBase()); // ¿ya quedó adentro?
  if (isLoginPage(home.html)) {
    // Con una contraseña mala no se insiste (podrían bloquear el usuario): 10 min o hasta guardar otra.
    const error = new ProviderError("session", "FranKorosu rechazó el usuario o la contraseña. Revísalos y guárdalos de nuevo.", false, true);
    badLogin = { until: Date.now() + BAD_LOGIN_MS, error };
    throw error;
  }
  return cookies;
}

/** La sesión abierta; si hay varias consultas a la vez, todas esperan la misma entrada. */
function open(): Promise<Session> {
  if (badLogin && badLogin.until > Date.now()) return Promise.reject(badLogin.error);
  if (!session) {
    const s: Promise<Session> = login();
    session = s;
    s.catch(() => { if (session === s) session = null; });
  }
  return session;
}

/** Un pedido a functions.php; si la sesión venció, vuelve a entrar una sola vez. */
async function ask(fields: Record<string, string>): Promise<any> {
  for (let turn = 0; ; turn++) {
    const mine = open();
    const page = await visit(await mine, "functions.php", new URLSearchParams(fields), true);
    try { const data = JSON.parse(page.html); if (data && typeof data === "object") return data; } catch { /* no es la respuesta esperada */ }
    if (session === mine) session = null;
    if (turn) throw new ProviderError(isLoginPage(page.html) ? "session" : "provider", "FranKorosu no respondió como siempre, ni después de volver a entrar.");
  }
}

// ── Correos ──
export type FranMail = { ref: string; subject: string; receivedAt?: string; body: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const NETFLIX_URL = /^https:\/\/([a-z0-9-]+\.)*netflix\.com\//i;

/** El contenido (código o enlace) → un correo sencillo, para que lo lean las mismas reglas que a los demás. */
export function franBody(raw: string, subject: string): string {
  let text = "";
  try { text = Buffer.from(String(raw ?? ""), "base64").toString("utf8").trim(); } catch { /* vacío */ }
  const title = `<h2>${esc(subject)}</h2>`;
  if (/^\d{4,8}$/.test(text)) return `${title}<p>Tu código:</p><p><b data-exact-code="${text}" style="font-size:32px;letter-spacing:6px">${text}</b></p>`;
  const url = text.match(/https?:\/\/[^\s"'<>]+/i)?.[0] ?? "";
  if (!NETFLIX_URL.test(url)) return `${title}<p>${esc(text.slice(0, 2000))}</p>`; // de otro sitio: solo se lee, no es un botón
  const label = /travel\/verify/i.test(url) ? "Obtener código temporal"
    : /update-primary-location|household/i.test(url) ? "Actualizar Hogar"
    : /denysignin/i.test(url) ? "Rechazar" : /netflix\.com\/([a-z]{2}(-[a-z]{2})?\/)?(ilum|login|signin)/i.test(url) ? "Iniciar sesión" : "Abrir enlace";
  return `${title}<p><a data-exact-link href="${esc(url)}" style="display:inline-block;padding:12px 22px;background:#e50914;color:#fff;border-radius:4px;text-decoration:none">${label}</a></p>`;
}

const zone = (): number => Number(getAdminSetting(K_ZONE) || 0) || 0; // horas que su reloj va por delante del de Perú
const HOUR = 3_600_000;

/** Su página no dice en qué zona horaria está: se deduce sola. Un correo «del futuro», o uno que
 *  apareció entre dos consultas seguidas, muestra cuántas horas de diferencia tiene su reloj. */
function learnZone(email: string, rows: { ref: string; naive: number | null }[]): void {
  const now = Date.now(), before = known.get(email);
  known.set(email, { at: now, refs: new Set(rows.map(r => r.ref)) });
  if (known.size > 300) known.delete(known.keys().next().value!);
  const fresh = before && now - before.at < 90_000 ? rows.filter(r => r.naive !== null && !before.refs.has(r.ref)).sort((a, b) => b.naive! - a.naive!)[0] : undefined;
  let hours = zone();
  if (fresh) hours = Math.round((fresh.naive! - now) / HOUR);
  else for (const r of rows) if (r.naive !== null && r.naive - hours * HOUR > now + 3 * 60_000) hours = Math.ceil((r.naive - now - 3 * 60_000) / HOUR);
  if (Math.abs(hours) <= 14 && hours !== zone()) setAdminSetting(K_ZONE, String(hours));
}

let lastAnswer = { message: "", keys: "", mail: "" };

/** Todos los correos que su página muestra de esa cuenta, el más nuevo primero. */
export async function franMails(emailRaw: string): Promise<FranMail[]> {
  const email = emailRaw.trim().toLowerCase();
  const hit = cache.get(email);
  if (hit && Date.now() - hit.at < REUSE_MS) return hit.mails;
  const data = await ask({ action: "see_email", email, pin: creds().pin });
  const message = String(data.message ?? "").replace(/<[^>]+>/g, " ").replace(/[^\s"'<>]+@[^\s"'<>]+/g, "ese correo").replace(/\s+/g, " ").trim().slice(0, 160);
  lastAnswer = { message, keys: Object.keys(data).join(","), mail: Array.isArray(data.emails) && data.emails[0] ? Object.keys(data.emails[0]).join(",") : "" };
  // Una lista vacía con un aviso distinto al de siempre (ej. PIN incorrecto) es un problema, no «no hay correos».
  if (!Array.isArray(data.emails) || (!data.emails.length && message && !/obtenidos correctamente|ning[uú]n (e-?mail|correo)|no hay/i.test(message))) {
    if (/no existe/i.test(message)) throw new ProviderError("provider", "FranKorosu no tiene este correo en su página: revisa que esté bien escrito.", false, true);
    if (/\bpin\b/i.test(message)) throw new ProviderError("provider", `FranKorosu pide un PIN válido («${message}»). Ponlo en Configuración › FranKorosu.`, false, true);
    throw new ProviderError("provider", message ? `FranKorosu: «${message}»` : "FranKorosu no devolvió la lista de correos.");
  }
  const rows = (data.emails as any[]).slice(0, 200).map((m, i) => {
    const subject = String(m?.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || "(sin asunto)", date = String(m?.received_date ?? "").trim(), body = String(m?.body ?? "");
    const ref = String(m?.ref ?? "").slice(0, 200) || createHash("sha256").update(date + "|" + subject + "|" + body).digest("hex").slice(0, 24);
    return { i, ref, subject, date, body, naive: parseProviderDate(date)?.getTime() ?? null };
  });
  // Solo los relojes sin zona se corrigen: si la fecha ya la trae, está bien.
  const plain = (d: string) => /^[\d/:. -]+$/.test(d.replace(/T/, " "));
  learnZone(email, rows.filter(r => plain(r.date)));
  const shift = zone() * HOUR;
  const mails = rows.map(r => ({ r, t: r.naive === null ? null : r.naive - (plain(r.date) ? shift : 0) }))
    .sort((a, b) => (a.t !== null && b.t !== null ? b.t - a.t : 0) || a.r.i - b.r.i).slice(0, MAX_MAILS)
    .map(({ r, t }) => ({ ref: r.ref, subject: r.subject, ...(t !== null ? { receivedAt: new Date(t).toISOString() } : {}), body: franBody(r.body, r.subject) }));
  cache.set(email, { at: Date.now(), mails });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return mails;
}

/** Igual que su botón «Ver Email»: anota una vez que ese correo se vio. */
export function franMarkViewed(ref: string, subject: string, value: string, isCode: boolean): void {
  if (logged.has(ref)) return;
  logged.add(ref);
  if (logged.size > 2000) logged.delete(logged.values().next().value!);
  // Sin esperar respuesta: si falla, el código igual se entrega.
  void open().then(s => visit(s, "functions.php", new URLSearchParams({ action: "log_view", ref, kind: isCode ? "CODIGO" : "ENLACE", content: value.slice(0, 600), subject }), true)).catch(() => undefined);
}

/** Botón «Probar»: entra y, si se dio un correo, cuenta lo que llega. Solo guarda totales. */
export async function franTest(emailRaw: string): Promise<{ total: number | null; codes: number; links: number; other: number; hasPin: boolean }> {
  const email = emailRaw.trim();
  const last = (ok: boolean, message: string) => setAdminSetting(K_LAST, JSON.stringify({ at: new Date().toISOString(), ok, message }));
  lastAnswer = { message: "", keys: "", mail: "" };
  try {
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ProviderError("provider", "Ese correo de prueba no está bien escrito.");
    session = null; cache.clear();
    await open();
    if (!email) { last(true, "entró, sin correo de prueba"); return { total: null, codes: 0, links: 0, other: 0, hasPin: !!creds().pin }; }
    const mails = await franMails(email);
    const codes = mails.filter(m => m.body.includes("data-exact-code")).length, links = mails.filter(m => m.body.includes("data-exact-link")).length;
    const out = { total: mails.length, codes, links, other: mails.length - codes - links, hasPin: !!creds().pin };
    last(true, `aviso «${lastAnswer.message}» campos ${lastAnswer.keys} / ${lastAnswer.mail} · correos ${out.total}, códigos ${codes}, enlaces ${links}, otros ${out.other}, con fecha ${mails.filter(m => m.receivedAt).length}, zona ${zone()}`);
    return out;
  } catch (err) { last(false, `${describeLookupError(err).message.slice(0, 200)} · campos ${lastAnswer.keys}`); throw err; }
}

