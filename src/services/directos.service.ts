import crypto from "crypto";
import fs from "fs";
import http from "http";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { db } from "../db/db";
import { listCatalogProducts } from "../db/catalog.repository";
import { monthlyBasePrice, setLivePromos, liveActive } from "./promos.service";
import { env } from "../config/env";
import axios from "axios";
import { findCustomerById } from "../db/customer.repository";
import { normalizePeruPhone, isInternalPhone } from "../utils/phone.util";
import { createCustomerNotification } from "../db/customer-notifications.repository";

// ─────────────────────────────────────────────────────────────
// DIRECTOS — transmisión en vivo desde OBS (MediaMTX en el mismo servidor).
//  · Ajustes en admin_settings: live_active ('1'/'0'), live_title, live_desc,
//    live_banner, live_key (clave de transmisión) y live_items (productos).
//  · MediaMTX solo escucha en 127.0.0.1 (API, WHIP/WHEP, HLS); al exterior
//    solo salen sus puertos de medios. Toda la autenticación la decide
//    decideAuth() (MediaMTX la llama por HTTP local).
//  · Quien mira necesita un token firmado (HMAC) de vida corta, ligado al
//    cliente, y solo se da con el directo activo (o vista previa del admin).
// ─────────────────────────────────────────────────────────────

const K_TITLE = "live_title", K_DESC = "live_desc", K_BANNER = "live_banner", K_KEY = "live_key", K_ITEMS = "live_items";
export const LIVE_PATH = "live";
const MTX_API = "127.0.0.1";
const MTX_API_PORT = 9997;
export const TOKEN_TTL_MS = 5 * 60_000;

// ── Ingreso prioritario (pase de por vida, pago único) ──
// Quien paga queda habilitado para todos los directos futuros: la marca es una compra
// pagada en live_pass_orders ligada a su cuenta. Solo la confirmación del bot (clave
// interna) la marca; el precio lo calcula siempre el servidor (ajuste live_pass_price).
db.exec(`
  CREATE TABLE IF NOT EXISTS live_pass_orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    order_name  TEXT    NOT NULL UNIQUE,
    amount      TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'pending',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    paid_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_live_pass_customer ON live_pass_orders(customer_id, status);
`);
export const LIVE_PASS_COURSE_ID = "directo-pase";
export const LIVE_PASS_LABEL = "Ingreso prioritario para directo";
const K_PASS_PRICE = "live_pass_price";
export function livePassPrice(): number {
  const raw = getAdminSetting(K_PASS_PRICE);
  if (raw === null || raw === undefined || String(raw).trim() === "") return 3;
  const n = Number(raw);
  // 0 = entrada libre (no se cobra el ingreso prioritario).
  return n === 0 ? 0 : n > 0 && n <= 500 ? Math.round(n * 100) / 100 : 3;
}
export function hasLivePass(customerId: number): boolean {
  if (!(customerId > 0)) return false;
  return !!db.prepare(`SELECT 1 FROM live_pass_orders WHERE customer_id = ? AND status = 'paid' LIMIT 1`).get(customerId);
}
export function livePassCount(): number {
  return Number((db.prepare(`SELECT COUNT(DISTINCT customer_id) AS n FROM live_pass_orders WHERE status = 'paid'`).get() as { n: number }).n) || 0;
}
export async function startLivePass(customer: { id: number; phone: string }):
  Promise<{ ok: true; orderName: string; amount: string } | { ok: false; status: number; message: string }> {
  if (hasLivePass(customer.id)) return { ok: false, status: 409, message: "Ya tienes el ingreso prioritario." };
  if (!liveActive()) return { ok: false, status: 409, message: "El directo no está activo." };
  const price = livePassPrice();
  if (price === 0) return { ok: false, status: 409, message: "El ingreso al directo es libre: no hay que pagar." };
  try {
    const r = await axios.post(
      env.BOT_BASE_URL + "/api/web-orders",
      { phone: normalizePeruPhone(customer.phone), ...(isInternalPhone(customer.phone) ? { emailOnly: true } : {}), course: { courseId: LIVE_PASS_COURSE_ID, price, label: LIVE_PASS_LABEL + " (pago único)" } },
      { headers: { "x-dashboard-key": env.DASHBOARD_API_KEY }, timeout: 15_000 },
    );
    const { orderName, amount } = r.data as { orderName: string; amount: string };
    if (!orderName) throw new Error("sin pedido");
    db.prepare(`INSERT OR IGNORE INTO live_pass_orders (customer_id, order_name, amount) VALUES (?, ?, ?)`).run(customer.id, orderName, String(amount ?? price));
    return { ok: true, orderName, amount: String(amount) };
  } catch (err: any) {
    return { ok: false, status: err?.response?.status || 502, message: err?.response?.data?.message || "No se pudo crear el pago. Intenta de nuevo." };
  }
}
export function livePassOrderStatus(customerId: number, orderName: string): { found: boolean; paid: boolean } {
  const r = db.prepare(`SELECT customer_id, status FROM live_pass_orders WHERE order_name = ?`).get(orderName) as { customer_id: number; status: string } | undefined;
  if (!r || r.customer_id !== customerId) return { found: false, paid: false };
  return { found: true, paid: r.status === "paid" };
}
/** El bot confirmó el Yape. null si el pedido no es de un ingreso prioritario. */
export function onLivePassPaid(orderName: string, amount?: string): { ok: boolean; alreadyPaid: boolean } | null {
  const r = db.prepare(`SELECT id, customer_id, status FROM live_pass_orders WHERE order_name = ?`).get(orderName) as { id: number; customer_id: number; status: string } | undefined;
  if (!r) return null;
  if (r.status === "paid") return { ok: true, alreadyPaid: true };
  db.prepare(`UPDATE live_pass_orders SET status = 'paid', paid_at = datetime('now'), amount = COALESCE(?, amount) WHERE id = ?`).run(amount ?? null, r.id);
  try {
    const c = findCustomerById(r.customer_id);
    if (c?.phone) createCustomerNotification(c.phone, "manguito", "DIRECTO", "", "✅ ¡Pago recibido! Ya tienes el ingreso prioritario: entras a todos los directos de Manguitope 🎥");
  } catch { /* el aviso no es crítico */ }
  return { ok: true, alreadyPaid: false };
}

export type LiveItem = { platform: string; price: number };

// ── Ajustes ──

function parseItems(raw: string | null): LiveItem[] | null {
  if (raw === null) return null;
  try {
    const a = JSON.parse(raw);
    if (!Array.isArray(a)) return null;
    return a.map(x => ({ platform: String(x?.platform ?? "").trim(), price: Number(x?.price) || 0 })).filter(x => x.platform);
  } catch { return null; }
}

/** Productos del directo; si el dueño no eligió nada todavía, Disney Premium con ESPN y Paramount (si existen en el catálogo). */
export function liveItems(): LiveItem[] {
  const saved = parseItems(getAdminSetting(K_ITEMS));
  if (saved) return saved;
  const prods = listCatalogProducts(true);
  const find = (re: RegExp) => prods.find(p => re.test(`${p.platform} ${p.title}`));
  const out: LiveItem[] = [];
  const disney = find(/DISNEY.*ESPN|ESPN.*DISNEY/i) ?? find(/DISNEY/i);
  const para = find(/PARAMOUNT/i);
  if (disney) out.push({ platform: disney.platform, price: 0 });
  if (para && para.platform !== disney?.platform) out.push({ platform: para.platform, price: 0 });
  return out;
}

// ── Modo: «off» (apagado) · «test» (solo admin y links de prueba) · «all» (para todos) ──
export type LiveMode = "off" | "test" | "all";
export function liveMode(): LiveMode {
  const m = getAdminSetting("live_mode");
  if (m === "off" || m === "test" || m === "all") return m;
  return liveActive() ? "all" : "off";
}
/** live_active = '1' SOLO en «all»: de ahí cuelgan el banner, los tokens de clientes y los precios de directo. */
export function setLiveMode(m: LiveMode): void {
  if (m === "all" && liveMode() !== "all") setAdminSetting("live_since", String(Date.now())); // identifica «este directo» (aviso por correo, uno por directo)
  setAdminSetting("live_mode", m);
  setAdminSetting("live_active", m === "all" ? "1" : "0");
}

export function getLiveConfig() {
  return {
    mode: liveMode(),
    active: liveActive(),
    title: getAdminSetting(K_TITLE) ?? "Directo de Manguitope",
    description: getAdminSetting(K_DESC) ?? "",
    bannerUrl: getAdminSetting(K_BANNER) ?? "",
    items: liveItems(),
    passPrice: livePassPrice(),
    passCount: livePassCount(),
    maxViewers: maxViewers(),
  };
}

const clip = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

export function saveLiveConfig(body: any): { ok: true } | { ok: false; message: string } {
  const title = clip(body?.title, 80);
  if (!title) return { ok: false, message: "Escribe un título." };
  const banner = clip(body?.bannerUrl, 300);
  if (banner && !/^(\/media\/[A-Za-z0-9_\-./]+|https:\/\/[^\s"'<>]+)$/.test(banner)) return { ok: false, message: "La imagen no es válida." };
  const catalog = listCatalogProducts(true);
  const items: LiveItem[] = [];
  for (const raw of Array.isArray(body?.items) ? body.items.slice(0, 12) : []) {
    const platform = clip(raw?.platform, 120);
    const prod = catalog.find(p => p.platform === platform);
    if (!prod) return { ok: false, message: "Un producto elegido ya no existe en el catálogo." };
    if (items.some(i => i.platform === platform)) continue;
    const price = Math.round((Number(raw?.price) || 0) * 100) / 100;
    if (price) {
      const base = monthlyBasePrice(platform);
      if (base === null || !(price > 0 && price < base)) return { ok: false, message: `El precio de directo de «${prod.title}» debe ser menor al normal (S/ ${base ?? "?"}).` };
    }
    items.push({ platform, price });
  }
  if (body?.passPrice !== undefined) {
    const pp = Math.round((Number(String(body.passPrice).replace(",", ".")) || 0) * 100) / 100;
    if (!(pp === 0 || (pp >= 0.5 && pp <= 500))) return { ok: false, message: "El precio del ingreso prioritario debe ser 0 (entrada libre) o entre S/ 0.50 y S/ 500." };
    setAdminSetting(K_PASS_PRICE, String(pp));
  }
  setAdminSetting(K_TITLE, title);
  setAdminSetting(K_DESC, clip(body?.description, 300));
  setAdminSetting(K_BANNER, banner);
  setAdminSetting(K_ITEMS, JSON.stringify(items));
  setLivePromos(items.filter(i => i.price > 0).map(i => ({ platform: i.platform, promoPrice: i.price })));
  return { ok: true };
}


/** Clave de transmisión (la ve solo el admin logueado). Se crea sola la primera vez. */
export function streamKey(): string {
  const k = getAdminSetting(K_KEY);
  if (k && k.length >= 24) return k;
  return regenerateKey();
}
export function regenerateKey(): string {
  const k = crypto.randomBytes(24).toString("base64url");
  setAdminSetting(K_KEY, k);
  return k;
}

function safeEq(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}
export function keyMatches(candidate: string): boolean {
  const k = getAdminSetting(K_KEY);
  if (!k || k.length < 24 || !candidate) return false;
  return safeEq(candidate, k);
}

// ── Bloqueo por intentos fallidos de publicar (5 en 10 min por IP) ──

const FAIL_MAX = 5, FAIL_WINDOW_MS = 10 * 60_000;
const fails = new Map<string, number[]>();
function recent(ip: string, now: number): number[] {
  const arr = (fails.get(ip) ?? []).filter(t => now - t < FAIL_WINDOW_MS);
  if (arr.length) fails.set(ip, arr); else fails.delete(ip);
  return arr;
}
export function publishBlocked(ip: string): boolean { return !!ip && recent(ip, Date.now()).length >= FAIL_MAX; }
export function recordPublishFail(ip: string): void {
  if (!ip || isLoopback(ip)) return;
  const now = Date.now();
  const arr = recent(ip, now); arr.push(now); fails.set(ip, arr);
  if (fails.size > 5000) fails.clear();
}
export function isLoopback(ip: string): boolean { return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1"; }

// ── Tokens de espectador: v1.<u|a>.<clienteId>.<vence>.<firma> ──

function tokenKey(): Buffer { return crypto.createHash("sha256").update("live-view|" + env.SESSION_SECRET).digest(); }
function sign(payload: string): string { return crypto.createHmac("sha256", tokenKey()).update(payload).digest("base64url"); }

/** kind "u" = cliente de la tienda; "a" = vista previa del admin (id 0); "g" = link de prueba (id del link). */
export function issueViewerToken(kind: "u" | "a", customerId: number, now = Date.now()): { token: string; expiresAt: number } {
  const exp = now + TOKEN_TTL_MS;
  const payload = `v1.${kind}.${kind === "a" ? 0 : customerId}.${exp}`;
  return { token: `${payload}.${sign(payload)}`, expiresAt: exp };
}
export function verifyViewerToken(token: string, now = Date.now()): { kind: "u" | "a" | "g"; customerId: number } | null {
  const m = /^(v1)\.([uag])\.(\d{1,12})\.(\d{10,15})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
  if (!m) return null;
  const kind = m[2] as "u" | "a" | "g";
  const payload = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
  if (!safeEq(sign(kind === "g" ? payload + "|" + linksVersion() : payload), m[5]!)) return null;
  if (Number(m[4]) < now) return null;
  // Un token de cliente solo vale con el directo para todos; el de admin, siempre.
  if (kind === "u" && !liveActive()) return null;
  // Link de prueba: vale con el directo en test o para todos, sin anular y dentro de sus 30 min.
  if (kind === "g" && !guestSessionOk(Number(m[3]), now)) return null;
  return { kind, customerId: Number(m[3]) };
}

// ── Links de prueba (ver sin cuenta) ──

export const LINK_OPEN_MS = 2 * 60_000;      // para abrirlo
export const LINK_VIEW_MS = 30 * 60_000;     // mirando, como máximo
const LINKS_PER_HOUR = 10;
function linksVersion(): string { return getAdminSetting("live_links_ver") ?? "0"; }
function linkSig(id: number, rand: string): string {
  return crypto.createHmac("sha256", tokenKey()).update(`live-link|${linksVersion()}|${id}.${rand}`).digest("base64url");
}
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function guestSessionOk(linkId: number, now = Date.now()): boolean {
  if (liveMode() === "off") return false;
  const r = db.prepare(`SELECT used_at, revoked FROM live_links WHERE id = ?`).get(linkId) as { used_at: number | null; revoked: number } | undefined;
  return !!r && !r.revoked && r.used_at !== null && now < r.used_at + LINK_VIEW_MS;
}

/** Crea un link: devuelve el token UNA vez (en la base solo queda su hash). */
export function createLink(): { ok: true; token: string; id: number; expiresAt: number } | { ok: false; message: string } {
  const now = Date.now();
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM live_links WHERE created_at > ?`).get(now - 3600_000) as { n: number }).n;
  if (n >= LINKS_PER_HOUR) return { ok: false, message: "Ya generaste 10 links en la última hora. Espera un poco." };
  db.prepare(`DELETE FROM live_links WHERE created_at < ?`).run(now - 2 * 86400_000);
  const rand = crypto.randomBytes(16).toString("base64url");
  const exp = now + LINK_OPEN_MS;
  const id = Number(db.prepare(`INSERT INTO live_links (token_hash, created_at, expires_at) VALUES ('', ?, ?)`).run(now, exp).lastInsertRowid);
  const token = `${id}.${rand}.${linkSig(id, rand)}`;
  db.prepare(`UPDATE live_links SET token_hash = ? WHERE id = ?`).run(sha(token), id);
  return { ok: true, token, id, expiresAt: exp };
}

export function linkState(id: number, now = Date.now()): { state: "pending" | "used" | "expired" | "revoked"; expiresAt: number } | null {
  const r = db.prepare(`SELECT expires_at, used_at, revoked FROM live_links WHERE id = ?`).get(id) as { expires_at: number; used_at: number | null; revoked: number } | undefined;
  if (!r) return null;
  const state = r.revoked ? "revoked" : r.used_at !== null ? "used" : now >= r.expires_at ? "expired" : "pending";
  return { state, expiresAt: r.expires_at };
}

/** Anula todos los links y sus sesiones (cambia la versión de la firma). */
export function revokeAllLinks(): void {
  db.prepare(`UPDATE live_links SET revoked = 1`).run();
  setAdminSetting("live_links_ver", crypto.randomBytes(8).toString("hex"));
}

/** Abre el link (un solo uso). Devuelve el id del link, o null si no vale. */
export function openLink(token: string, now = Date.now()): number | null {
  const m = /^(\d{1,9})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
  if (!m || liveMode() === "off") return null;
  const id = Number(m[1]);
  if (!safeEq(linkSig(id, m[2]!), m[3]!)) return null;
  const r = db.prepare(`SELECT token_hash, expires_at, used_at, revoked FROM live_links WHERE id = ?`).get(id) as { token_hash: string; expires_at: number; used_at: number | null; revoked: number } | undefined;
  if (!r || r.revoked || r.used_at !== null || now >= r.expires_at || !safeEq(sha(token), r.token_hash)) return null;
  const ch = db.prepare(`UPDATE live_links SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked = 0`).run(now, id).changes;
  return ch === 1 ? id : null;
}

/** Token de lectura del link: 5 min, renovable, nunca pasa de los 30 min desde que se abrió. */
export function issueGuestToken(linkId: number, now = Date.now()): { token: string; expiresAt: number } | null {
  const r = db.prepare(`SELECT used_at FROM live_links WHERE id = ?`).get(linkId) as { used_at: number | null } | undefined;
  if (!r || r.used_at === null || !guestSessionOk(linkId, now)) return null;
  const exp = Math.min(now + TOKEN_TTL_MS, r.used_at + LINK_VIEW_MS);
  const payload = `v1.g.${linkId}.${exp}`;
  return { token: `${payload}.${sign(payload + "|" + linksVersion())}`, expiresAt: exp };
}

// Intentos fallidos de abrir links (por IP)
const openFails = new Map<string, number[]>();
export function openBlocked(ip: string): boolean {
  const now = Date.now(); const a = (openFails.get(ip) ?? []).filter(t => now - t < 600_000);
  if (a.length) openFails.set(ip, a); else openFails.delete(ip);
  return a.length >= 15;
}
export function recordOpenFail(ip: string): void {
  const a = openFails.get(ip) ?? []; a.push(Date.now()); openFails.set(ip, a);
  if (openFails.size > 5000) openFails.clear();
}

// ── Autenticación para MediaMTX (POST local) ──

let secretCache: { v: string; at: number } | null = null;
/** Secreto del enlace interno: lo crea el deploy en un archivo (solo root). Sin archivo, todo se rechaza. */
export function authSecret(): string {
  const now = Date.now();
  if (secretCache && now - secretCache.at < 60_000) return secretCache.v;
  let v = "";
  try { v = fs.readFileSync(process.env.LIVE_AUTH_SECRET_FILE || "/opt/liordark-directos/auth.secret", "utf8").trim(); } catch { /* sin servidor de video */ }
  secretCache = { v, at: now };
  return v;
}
export function authSecretOk(given: string): boolean {
  const s = authSecret();
  return s.length >= 32 && safeEq(String(given), s);
}

function queryParam(q: unknown, name: string): string {
  try { return new URLSearchParams(String(q ?? "")).get(name) ?? ""; } catch { return ""; }
}

export function decideAuth(b: any): boolean {
  const action = String(b?.action ?? "");
  const proto = String(b?.protocol ?? "");
  const ip = String(b?.ip ?? "");
  if (String(b?.path ?? "") !== LIVE_PATH) return false;
  const pass = String(b?.password || b?.token || queryParam(b?.query, "pass") || queryParam(b?.query, "token") || "");
  if (action === "publish") {
    if (proto !== "webrtc" && proto !== "rtmp") return false;
    if (publishBlocked(ip)) return false;
    if (keyMatches(pass)) return true;
    recordPublishFail(ip);
    return false;
  }
  if (action === "read") {
    if (proto !== "webrtc" && proto !== "hls") return false;
    return !!verifyViewerToken(pass);
  }
  return false;
}

// ── Estado de MediaMTX (API solo local) ──

let statusCache: { at: number; v: { onAir: boolean; viewers: number } } | null = null;
export function mediaStatus(): Promise<{ onAir: boolean; viewers: number }> {
  const now = Date.now();
  if (statusCache && now - statusCache.at < 3000) return Promise.resolve(statusCache.v);
  return new Promise(resolve => {
    const done = (v: { onAir: boolean; viewers: number }) => { statusCache = { at: Date.now(), v }; resolve(v); };
    const req = http.get({ host: MTX_API, port: MTX_API_PORT, path: `/v3/paths/get/${LIVE_PATH}`, timeout: 2000 }, res => {
      let data = "";
      res.on("data", c => { if (data.length < 65536) data += c; });
      res.on("end", () => {
        try {
          const j = JSON.parse(data);
          done({ onAir: !!j.ready, viewers: Array.isArray(j.readers) ? j.readers.length : 0 });
        } catch { done({ onAir: false, viewers: 0 }); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done({ onAir: false, viewers: 0 }));
  });
}

// ── Reacciones (lista cerrada, en memoria) ──

export const REACTIONS = ["😂", "🔥", "❤️", "👏"] as const;
let seq = 0;
const ring: { seq: number; e: string }[] = [];
const lastByUser = new Map<number, number[]>();

export function addReaction(customerId: number, emoji: string): boolean | "limit" {
  if (!REACTIONS.includes(emoji as any)) return false;
  const now = Date.now();
  const arr = (lastByUser.get(customerId) ?? []).filter(t => now - t < 60_000);
  if (arr.length && now - arr[arr.length - 1]! < 700) return "limit";
  if (arr.length >= 40) return "limit";
  arr.push(now); lastByUser.set(customerId, arr);
  if (lastByUser.size > 5000) lastByUser.clear();
  ring.push({ seq: ++seq, e: emoji });
  if (ring.length > 120) ring.shift();
  return true;
}
export function reactionsSince(since: number): { seq: number; items: { seq: number; e: string }[] } {
  return { seq, items: ring.filter(r => r.seq > since).slice(-40) };
}

// ── Datos para la pantalla del directo ──

export function liveProductsView() {
  const prods = listCatalogProducts(true);
  return liveItems().map(it => {
    const p = prods.find(x => x.platform === it.platform);
    if (!p) return null;
    const base = monthlyBasePrice(it.platform);
    const live = it.price > 0 && base !== null && it.price < base ? it.price : null;
    return { platform: p.platform, title: p.title, imageUrl: p.imageUrl, price: base, livePrice: live };
  }).filter(Boolean);
}


// ── Tope de espectadores a la vez ──
// Registro en memoria: clave («u:cliente» o «g:link») → última renovación. Activo si renovó hace < 4 min.
// Quien ya está dentro siempre renueva; solo un NUEVO puede toparse con «Directo lleno». El admin no cuenta.
const SLOT_MS = 4 * 60_000;
const slots = new Map<string, number>();
function sweepSlots(now: number): void { for (const [k, t] of slots) if (now - t >= SLOT_MS) slots.delete(k); }
export function maxViewers(): number {
  const n = parseInt(getAdminSetting("live_max_viewers") ?? "", 10);
  return n >= 1 && n <= 1000 ? n : 25;
}
export function setMaxViewers(n: number): boolean {
  if (!Number.isInteger(n) || n < 1 || n > 1000) return false;
  setAdminSetting("live_max_viewers", String(n));
  return true;
}
export function viewersNow(): number { sweepSlots(Date.now()); return slots.size; }
export function slotsFull(): boolean { return viewersNow() >= maxViewers(); }
/** true = tiene lugar (ya lo tenía, entra uno libre, o `inside` = ya estaba mirando). */
export function claimSlot(key: string, inside = false): boolean {
  const now = Date.now(); sweepSlots(now);
  if (!slots.has(key) && !inside && slots.size >= maxViewers()) return false;
  slots.set(key, now);
  return true;
}
export function releaseSlot(key: string): void { slots.delete(key); }
