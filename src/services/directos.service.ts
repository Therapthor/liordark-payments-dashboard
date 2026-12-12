import crypto from "crypto";
import fs from "fs";
import http from "http";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { listCatalogProducts } from "../db/catalog.repository";
import { monthlyBasePrice, setLivePromos, liveActive } from "./promos.service";
import { env } from "../config/env";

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

export function getLiveConfig() {
  return {
    active: liveActive(),
    title: getAdminSetting(K_TITLE) ?? "Directo de Manguitope",
    description: getAdminSetting(K_DESC) ?? "",
    bannerUrl: getAdminSetting(K_BANNER) ?? "",
    items: liveItems(),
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
  setAdminSetting(K_TITLE, title);
  setAdminSetting(K_DESC, clip(body?.description, 300));
  setAdminSetting(K_BANNER, banner);
  setAdminSetting(K_ITEMS, JSON.stringify(items));
  setLivePromos(items.filter(i => i.price > 0).map(i => ({ platform: i.platform, promoPrice: i.price })));
  return { ok: true };
}

export function setLiveActive(on: boolean): void {
  setAdminSetting("live_active", on ? "1" : "0");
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

/** kind "u" = cliente de la tienda; "a" = vista previa del admin (id 0). */
export function issueViewerToken(kind: "u" | "a", customerId: number, now = Date.now()): { token: string; expiresAt: number } {
  const exp = now + TOKEN_TTL_MS;
  const payload = `v1.${kind}.${kind === "a" ? 0 : customerId}.${exp}`;
  return { token: `${payload}.${sign(payload)}`, expiresAt: exp };
}
export function verifyViewerToken(token: string, now = Date.now()): { kind: "u" | "a"; customerId: number } | null {
  const m = /^(v1)\.([ua])\.(\d{1,12})\.(\d{10,15})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
  if (!m) return null;
  const payload = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
  if (!safeEq(sign(payload), m[5]!)) return null;
  if (Number(m[4]) < now) return null;
  const kind = m[2] as "u" | "a";
  // Un token de cliente solo vale con el directo activo; el de admin, siempre.
  if (kind === "u" && !liveActive()) return null;
  return { kind, customerId: Number(m[3]) };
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
