// ─────────────────────────────────────────────────────────────
// APROBAR SOLO CON NAVEGADOR (Netflix / Crunchyroll)
//
// La página de «Aprobar» de Netflix se arma con JavaScript: abrir el enlace
// con una simple petición HTTP NO aprueba nada. Aquí se abre en un Chromium
// sin ventana (puppeteer), como lo haría el cliente: si aparece el botón
// «Aprobar / Confirmar / Sí, fui yo» se toca, y solo cuenta como aprobado si
// la página termina diciendo «¡Todo listo!» (o equivalente).
//
// Seguridad: solo navega (documentos) a los hosts permitidos que le pasa
// auto-approve.service; nunca toca «Rechazar»; no guarda ni registra el
// enlace; un navegador a la vez y se cierra al terminar.
// ─────────────────────────────────────────────────────────────

import fs from "fs";
import os from "os";
import path from "path";

export type BrowserOutcome = { ran: false; why: string } | { ran: true; detail: string };

/** Texto de la página final que confirma la aprobación. */
export const SUCCESS_RE = /(todo listo|ya puedes disfrutar|you'?re all set|all set|enjoy netflix|inicio de sesi[oó]n aprobado|sign-?in approved|approved|aprobad[oa]|confirmad[oa]|verificad[oa]|confirmed|verified|dispositivo (autorizado|vinculado)|device (authorized|linked|activated)|listo para ver|gracias por (confirmar|verificar|avisarnos|tu confirmaci[oó]n)|thanks?( you)? for (confirming|verifying|letting us know|your confirmation)|hemos confirmado|we('ve| have) confirmed|con [ée]xito|exitosamente|successfully)/i;
const APPROVE_RE = /^(s[ií],?\s*)?(aprobar|approve|aprovar|confirmar|confirm|continuar|continue|autorizar|authorize|allow|permitir|aceptar|accept|s[ií],? (fui|soy) yo|yes,? (it was|this was) me|(esto |eso )?fui yo|(it|this) was me|verificar|verify|activar|activate)\b/i;
const DENY_RE = /(rechaz|deny|reject|recus|no fui|not me|was not me|wasn.?t me|cancel|no,? gracias|no soy|cerrar sesi)/i;
const ERROR_RE = /(expir|venci[oó]|ya no es v[aá]lid|no longer valid|algo sali[oó] mal|something went wrong|enlace (inv[aá]lido|caducado)|link (is )?(invalid|expired))/i;
const LOGIN_RE = /(inicia sesi[oó]n|sign in to|log ?in to|contrase[ñn]a|password)/i;

let busy: Promise<unknown> = Promise.resolve();

async function loadPuppeteer(): Promise<any | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("puppeteer");
    return mod?.default ?? mod;
  } catch { return null; }
}

async function bodyText(page: any): Promise<string> {
  // El código corre dentro de la página (por eso «globalThis» y no tipos del DOM).
  try { return String(await page.evaluate(() => (((globalThis as any).document?.body?.innerText) || "").replace(/\s+/g, " ").slice(0, 4000))); } catch { return ""; }
}

/** Espera (hasta «ms») a que la página diga «listo» o «error», o —si se
 *  pide— a que aparezca un botón de aprobar. Devuelve el texto visible. */
async function settle(page: any, ms = 8_000, stopOnButton = true): Promise<string> {
  const until = Date.now() + ms;
  let text = "";
  for (;;) {
    await new Promise(r => setTimeout(r, 1_000));
    text = await bodyText(page);
    if (SUCCESS_RE.test(text) || ERROR_RE.test(text)) return text;
    if (stopOnButton && text && await hasApproveButton(page)) return text;
    if (Date.now() >= until) return text;
  }
}

async function hasApproveButton(page: any): Promise<boolean> {
  try {
    const labels: string[] = await page.$$eval("button, a, input[type=submit], [role=button]",
      (els: any[]) => els.map(el => (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
    return labels.some(l => l && l.length <= 40 && !DENY_RE.test(l) && APPROVE_RE.test(l));
  } catch { return false; }
}

/** Pista corta de qué dijo la página (para ajustar el reconocimiento), sin
 *  correos ni números. Nunca el enlace. */
function hint(text: string): string {
  const t = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "…@…").replace(/\d{3,}/g, "#").slice(0, 70).trim();
  return t ? ` «${t}»` : "";
}

/** Toca el botón de aprobar visible (nunca el de rechazar). Devuelve si tocó algo. */
async function clickApprove(page: any): Promise<boolean> {
  const handles = await page.$$("button, a, input[type=submit], [role=button]");
  for (const h of handles) {
    let label = "";
    try {
      label = String(await h.evaluate((el: any) => (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
      const visible = await h.evaluate((el: any) => { const r = el.getBoundingClientRect(); const s = (globalThis as any).getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; });
      if (!visible) continue;
    } catch { continue; }
    if (!label || label.length > 40 || DENY_RE.test(label) || !APPROVE_RE.test(label)) continue;
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 20_000 }).catch(() => null),
      h.click().catch(() => null),
    ]);
    return true;
  }
  return false;
}

async function attempt(url: string, allowDoc: (u: string) => boolean): Promise<BrowserOutcome> {
  const puppeteer = await loadPuppeteer();
  if (!puppeteer) return { ran: false, why: "sin_puppeteer" };
  let browser: any = null;
  // Perfil nuevo y vacío en cada aprobación (sin cookies, caché ni sesión de
  // la anterior); se borra entero al terminar (ver «finally»).
  let profileDir = "";
  try { profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "aprobar-solo-")); } catch { profileDir = ""; }
  try {
    browser = await puppeteer.launch({
      headless: true,
      ...(profileDir ? { userDataDir: profileDir } : {}),
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-first-run", "--no-zygote", "--lang=es-PE"],
      ...(process.env.AUTO_APPROVE_CHROME ? { executablePath: process.env.AUTO_APPROVE_CHROME } : {}),
    });
  } catch {
    removeProfile(profileDir);
    return { ran: false, why: "sin_navegador" };
  }
  try {
    const page = await browser.newPage();
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36");
    await page.setExtraHTTPHeaders({ "Accept-Language": "es-PE,es;q=0.9,en;q=0.6" });
    await page.setViewport({ width: 1200, height: 900 });
    await page.setRequestInterception(true);
    let blocked = false;
    page.on("request", (req: any) => {
      const u = String(req.url());
      const isDoc = req.isNavigationRequest() && req.frame() === page.mainFrame();
      if (isDoc && !allowDoc(u)) { blocked = true; req.abort().catch(() => {}); return; }
      if (!/^https?:|^data:|^blob:/i.test(u)) { req.abort().catch(() => {}); return; }
      req.continue().catch(() => {});
    });
    await page.goto(url, { waitUntil: "networkidle2", timeout: 35_000 }).catch(() => null);
    if (blocked) return { ran: true, detail: "dominio_no_permitido" };
    // Páginas armadas con JavaScript (Crunchyroll): esperar hasta 8 s a que
    // digan «listo», «error» o muestren el botón.
    let text = await settle(page);
    if (SUCCESS_RE.test(text)) return { ran: true, detail: "ok" };
    if (ERROR_RE.test(text)) return { ran: true, detail: "pagina_dice_error" };
    const clicked = await clickApprove(page);
    if (clicked) {
      text = await settle(page, 6_000, false);
      if (blocked) return { ran: true, detail: "dominio_no_permitido" };
      if (SUCCESS_RE.test(text)) return { ran: true, detail: "ok" };
      if (ERROR_RE.test(text)) return { ran: true, detail: "pagina_dice_error" };
      return { ran: true, detail: "toco_sin_confirmacion" + hint(text) };
    }
    if (LOGIN_RE.test(text) && (await page.$("input[type=password]"))) return { ran: true, detail: "pide_sesion" };
    return { ran: true, detail: text ? "sin_boton_ni_confirmacion" + hint(text) : "pagina_vacia" };
  } catch {
    return { ran: true, detail: "error_navegador" };
  } finally {
    try { await browser?.close(); } catch { /* ya cerrado */ }
    removeProfile(profileDir);
  }
}

/** Borra la carpeta temporal del perfil (caché, cookies, historial). Solo
 *  carpetas creadas aquí: dentro de la carpeta temporal y con nuestro prefijo. */
function removeProfile(dir: string): void {
  if (!dir) return;
  const tmp = path.resolve(os.tmpdir());
  const abs = path.resolve(dir);
  if (path.dirname(abs) !== tmp || !path.basename(abs).startsWith("aprobar-solo-")) return;
  try { fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3 }); } catch { /* se limpia en el próximo arranque */ }
}

/** Al arrancar: borra perfiles que hayan quedado de un corte (reinicio a mitad). */
export function cleanLeftoverProfiles(): void {
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (name.startsWith("aprobar-solo-")) removeProfile(path.join(os.tmpdir(), name));
    }
  } catch { /* sin carpeta temporal */ }
}
cleanLeftoverProfiles();

/** Uno a la vez (el servidor tiene poca memoria). */
export function approveWithBrowser(url: string, allowDoc: (u: string) => boolean): Promise<BrowserOutcome> {
  const run = busy.then(() => attempt(url, allowDoc));
  busy = run.catch(() => {});
  return run;
}
