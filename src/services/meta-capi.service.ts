import axios from "axios";
import crypto from "crypto";
import type { Request } from "express";
import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { clientIp, isPublicIp } from "./security.service";

// ─────────────────────────────────────────────────────────────
// ANUNCIOS DE META (Facebook / Instagram): píxel + API de Conversiones.
//
// Al crear un pedido en la tienda se anota (meta_orders) con un event_id al
// azar y los datos TÉCNICOS de la visita (IP, navegador, cookies _fbp/_fbc).
// Un barrido cada 10 s envía el Purchase cuando el pago queda confirmado; el
// píxel del navegador usa el MISMO event_id y Meta cuenta una sola venta.
// Nunca se manda celular, correo, nombre ni el nombre del pedido (lleva el
// celular). El token solo vive en el servidor: nunca se devuelve ni se registra.
// ─────────────────────────────────────────────────────────────

const KEY = "meta_cfg";
const SITE_URL = "https://liordark.com/";
const GRAPH = "https://graph.facebook.com/v21.0/";
const RETRY_MS = [2_000, 8_000];
const SWEEP_MS = 10_000;

export type MetaConfig = { enabled: boolean; pixelId: string; token: string; testCode: string };

export function metaConfig(): MetaConfig {
  let c: any = {};
  try { c = JSON.parse(getAdminSetting(KEY) || "{}") || {}; } catch { /* ajuste ilegible: apagado */ }
  return { enabled: !!c.enabled, pixelId: String(c.pixelId || ""), token: String(c.token || ""), testCode: String(c.testCode || "") };
}

/** Lo que puede ver el panel: del token, solo los últimos 4 caracteres. */
export function metaStatus() {
  const c = metaConfig();
  return { enabled: c.enabled, pixelId: c.pixelId, testCode: c.testCode, hasToken: !!c.token, tokenTail: c.token.slice(-4) };
}

export function saveMetaConfig(b: any): { ok: true } | { ok: false; message: string } {
  const prev = metaConfig();
  const pixelId = String(b?.pixelId ?? prev.pixelId).trim();
  const newToken = String(b?.token ?? "").trim();
  const testCode = String(b?.testCode ?? prev.testCode).trim();
  const enabled = b?.enabled === undefined ? prev.enabled : b.enabled === true;
  if (pixelId && !/^\d{8,20}$/.test(pixelId)) return { ok: false, message: "El ID del píxel son solo números (cópialo del Administrador de eventos)." };
  if (newToken && !/^[A-Za-z0-9_-]{30,600}$/.test(newToken)) return { ok: false, message: "Ese token no parece de la API de Conversiones: cópialo completo." };
  if (testCode && !/^[A-Za-z0-9_-]{3,40}$/.test(testCode)) return { ok: false, message: "El código de prueba no es válido (ej. TEST12345)." };
  if (enabled && !pixelId) return { ok: false, message: "Para activarlo falta el ID del píxel." };
  const token = b?.removeToken === true ? "" : newToken || prev.token;
  setAdminSetting(KEY, JSON.stringify({ enabled, pixelId, token, testCode }));
  return { ok: true };
}

/** ID del píxel para la tienda (null si está apagado). */
export function metaPixelId(): string | null {
  const c = metaConfig();
  return c.enabled && c.pixelId ? c.pixelId : null;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS meta_orders (
    order_name  TEXT    PRIMARY KEY,
    event_id    TEXT    NOT NULL,
    amount      REAL    NOT NULL,
    content_ids TEXT    NOT NULL DEFAULT '[]',
    ua          TEXT    NOT NULL DEFAULT '',
    ip          TEXT    NOT NULL DEFAULT '',
    fbp         TEXT    NOT NULL DEFAULT '',
    fbc         TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'pending',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

const fbCookie = (v: unknown) => (typeof v === "string" && /^fb\.\d\.\d{6,16}\.[A-Za-z0-9._-]{1,500}$/.test(v) ? v : "");

/**
 * Anota un pedido de la tienda que se pagará por Yape. Devuelve lo que el
 * navegador necesita para su propio Purchase (undefined si Meta está apagado).
 * Nunca lanza: la publicidad no puede romper una venta.
 */
export function trackMetaOrder(req: Request, orderName: string, amount: unknown, contentIds: string[]): { eventId: string; contentIds: string[] } | undefined {
  try {
    const c = metaConfig();
    const value = Number(String(amount ?? "").replace(",", "."));
    if (!c.enabled || !c.pixelId || !orderName || !(value > 0)) return undefined;
    const eventId = "pay-" + crypto.randomUUID();
    const ids = contentIds.map(s => String(s).trim().toUpperCase()).filter(Boolean);
    if (c.token) {
      const ip = clientIp(req);
      db.prepare(`INSERT OR IGNORE INTO meta_orders (order_name, event_id, amount, content_ids, ua, ip, fbp, fbc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(orderName, eventId, value, JSON.stringify(ids), String(req.headers["user-agent"] ?? "").slice(0, 500),
          ip && isPublicIp(ip) ? ip : "", fbCookie(req.cookies?._fbp), fbCookie(req.cookies?._fbc));
    }
    return { eventId, contentIds: ids };
  } catch (err: any) {
    console.error("Meta: no se pudo anotar el pedido:", err?.message);
    return undefined;
  }
}

/** Un envío a Meta. El token va en el cuerpo, nunca en la URL; del error solo sale el código. */
async function postEvent(c: MetaConfig, event: Record<string, unknown>): Promise<{ ok: boolean; code: string; retry: boolean }> {
  try {
    await axios.post(GRAPH + c.pixelId + "/events",
      { data: [event], access_token: c.token, ...(c.testCode ? { test_event_code: c.testCode } : {}) },
      { timeout: 10_000 });
    return { ok: true, code: "200", retry: false };
  } catch (err: any) {
    const status = Number(err?.response?.status) || 0;
    return { ok: false, code: status ? String(status) : String(err?.code || "sin respuesta"), retry: !status || status >= 500 || status === 429 };
  }
}

type MetaRow = { order_name: string; event_id: string; amount: number; content_ids: string; ua: string; ip: string; fbp: string; fbc: string; created_at: string };

export function purchaseEvent(r: MetaRow, nowMs = Date.now()): Record<string, unknown> {
  let ids: string[] = [];
  try { ids = JSON.parse(r.content_ids); } catch { /* sin productos */ }
  return {
    event_name: "Purchase",
    event_time: Math.floor(nowMs / 1000),
    event_id: r.event_id,
    event_source_url: SITE_URL,
    action_source: "website",
    user_data: {
      ...(r.ua ? { client_user_agent: r.ua } : {}),
      ...(r.ip ? { client_ip_address: r.ip } : {}),
      ...(r.fbp ? { fbp: r.fbp } : {}),
      ...(r.fbc ? { fbc: r.fbc } : {}),
    },
    custom_data: { value: r.amount, currency: "PEN", content_ids: ids, content_type: "product" },
  };
}

async function sendPurchase(r: MetaRow): Promise<void> {
  const event = purchaseEvent(r);
  let result = { ok: false, code: "sin configurar", retry: false };
  for (let i = 0; i <= RETRY_MS.length; i++) {
    const c = metaConfig();
    if (!c.enabled || !c.pixelId || !c.token) break;
    result = await postEvent(c, event);
    if (result.ok || !result.retry || i === RETRY_MS.length) break;
    await new Promise(done => setTimeout(done, RETRY_MS[i]));
  }
  // Enviado o descartado: la IP, el navegador y las cookies ya no se guardan.
  db.prepare(`UPDATE meta_orders SET status = ?, ua = '', ip = '', fbp = '', fbc = '' WHERE order_name = ?`)
    .run(result.ok ? "sent" : "failed", r.order_name);
  if (result.ok) console.log("Meta Purchase OK");
  else console.warn("Meta Purchase falló (" + result.code + ")");
}

/** Envía los pedidos anotados cuyo pago ya está confirmado (una sola vez cada uno). */
export async function sweepMetaOrders(): Promise<void> {
  db.prepare(`DELETE FROM meta_orders WHERE created_at < datetime('now', '-2 days')`).run();
  const rows = db.prepare(`
    SELECT * FROM meta_orders m WHERE m.status = 'pending' AND (
      EXISTS (SELECT 1 FROM payments p WHERE p.order_name = m.order_name AND p.status = 'matched')
      OR EXISTS (SELECT 1 FROM pending_orders_log l WHERE l.order_name = m.order_name AND l.payment_confirmed = 1)
      OR EXISTS (SELECT 1 FROM renewals_log r WHERE r.order_name = m.order_name AND r.status = 'Confirmado')
    )`).all() as MetaRow[];
  const claim = db.prepare(`UPDATE meta_orders SET status = 'sending' WHERE order_name = ? AND status = 'pending'`);
  await Promise.all(rows.filter(r => claim.run(r.order_name).changes === 1).map(sendPurchase));
}

export function startMetaCapi(): void {
  db.prepare(`UPDATE meta_orders SET status = 'pending' WHERE status = 'sending'`).run(); // reinicio a medias
  setInterval(() => { sweepMetaOrders().catch((err: any) => console.error("Meta:", err?.message)); }, SWEEP_MS).unref();
}

/** Botón «Enviar evento de prueba»: exige el código de prueba para no ensuciar los datos reales. */
export async function sendMetaTest(req: Request): Promise<{ ok: true } | { ok: false; message: string }> {
  const c = metaConfig();
  if (!c.pixelId || !c.token) return { ok: false, message: "Guarda primero el ID del píxel y el token." };
  if (!c.testCode) return { ok: false, message: "Pega el código de prueba (Administrador de eventos › Probar eventos) y guarda." };
  const ip = clientIp(req);
  const r = await postEvent(c, {
    event_name: "PageView",
    event_time: Math.floor(Date.now() / 1000),
    event_id: "test-" + crypto.randomUUID(),
    event_source_url: SITE_URL,
    action_source: "website",
    user_data: {
      client_user_agent: String(req.headers["user-agent"] ?? "panel").slice(0, 500),
      ...(ip && isPublicIp(ip) ? { client_ip_address: ip } : {}),
    },
  });
  return r.ok ? { ok: true } : { ok: false, message: "Meta no aceptó el envío (código " + r.code + "). Revisa el ID y el token." };
}
