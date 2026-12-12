import { db } from "../db/db";
import { listPlatforms } from "../db/access.repository";
import { listCatalogProducts } from "../db/catalog.repository";
import { plansFor } from "./plans.service";
import { getAdminSetting } from "../db/security.repository";

// ─────────────────────────────────────────────────────────────
// PROMOCIONES — precio rebajado SOLO para el plan de 1 mes en la tienda
// (liordark.com): compra suelta y dentro de un combo armado. Nunca en
// 3/6/12 meses, renovaciones, mayoristas ni bot de WhatsApp. El servidor
// calcula el precio al crear el pedido; el navegador nunca lo decide.
// ─────────────────────────────────────────────────────────────

// campaign = usa el tiempo único de la campaña; stock = exclusiva hasta agotar ESTE stock; directo = lo maneja la sección Directos.
export type PromoMode = "campaign" | "stock" | "directo";
type Row = { platform: string; promo_price: number; mode: PromoMode; ends_at: string | null; enabled: number; ended_at: string | null; stock_total: number; stock_sold: number };
export type PromoStatus = "activa" | "pausada" | "terminada";
export type PromoView = {
  platform: string; title: string; basePrice: number; promoPrice: number;
  mode: PromoMode; endsAt: string | null; enabled: boolean; status: PromoStatus; remainingMs: number | null;
  stockTotal: number; stockSold: number;
};

const key = (p: string) => p.trim().toUpperCase();

function manual(platform: string): boolean { return /canva|gemini|youtube/i.test(platform); }

/** Stock vendible por plataforma (mismo cálculo que la tienda y el bot). */
function stockMap(): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of listPlatforms()) m.set(key(s.platform), s.sellableCount);
  return m;
}

/** Precio normal del plan de 1 mes. */
export function monthlyBasePrice(platform: string): number | null {
  const plans = plansFor(platform);
  if (plans && plans[0]) return plans[0].price;
  const prod = listCatalogProducts(true).find(p => key(p.platform) === key(platform));
  if (!prod) return null;
  const n = parseFloat(String(prod.price).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export function promosEnabled(): boolean {
  const r = db.prepare(`SELECT value FROM promos_settings WHERE key = 'enabled'`).get() as { value: string } | undefined;
  return (r?.value ?? "1") !== "0";
}
export function setPromosEnabled(on: boolean): void {
  db.prepare(`INSERT INTO promos_settings (key, value) VALUES ('enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(on ? "1" : "0");
}

// ── Hora de fin de la campaña: UN solo tiempo para todas las promos «con el tiempo de la campaña» ──
export function campaignEndsAt(): string | null {
  const r = db.prepare(`SELECT value FROM promos_settings WHERE key = 'campaign_ends_at'`).get() as { value: string } | undefined;
  return r?.value || null;
}
function campaignLive(now = Date.now()): boolean {
  const e = campaignEndsAt();
  return !!e && Date.parse(e) > now;
}
export function setCampaign(input: { mode: unknown; until?: unknown }): { ok: true } | { ok: false; message: string } {
  let iso: string | null;
  if (input.mode === "today") iso = endOfTodayLima();
  else iso = limaLocalToISO(String(input.until ?? ""));
  if (!iso || Date.parse(iso) <= Date.now() + 60_000) return { ok: false, message: "Elige una fecha y hora futura (hora de Lima)." };
  db.prepare(`INSERT INTO promos_settings (key, value) VALUES ('campaign_ends_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(iso);
  return { ok: true };
}
/** Termina la campaña ahora (las promos de tiempo vuelven al precio normal). */
export function endCampaignNow(): void {
  db.prepare(`INSERT INTO promos_settings (key, value) VALUES ('campaign_ends_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(new Date().toISOString());
}

/** Migración (una vez): las promos «hasta fecha» / «hoy» pasan al tiempo único de la campaña. */
function migrateToCampaign(): void {
  const old = db.prepare(`SELECT ends_at, ended_at FROM promos WHERE mode IN ('until', 'today')`).all() as { ends_at: string | null; ended_at: string | null }[];
  if (!old.length) return;
  if (!campaignEndsAt()) {
    const ends = old.filter(r => !r.ended_at && r.ends_at).map(r => r.ends_at as string).sort();
    if (ends.length) db.prepare(`INSERT INTO promos_settings (key, value) VALUES ('campaign_ends_at', ?)`).run(ends[ends.length - 1]);
  }
  db.prepare(`UPDATE promos SET mode = 'campaign', ends_at = NULL WHERE mode IN ('until', 'today')`).run();
}
migrateToCampaign();

/** Marca como terminadas las exclusivas de stock agotadas (idempotente). Las de campaña terminan solas con la hora. */
function sweep(now = Date.now()): Row[] {
  const rows = db.prepare(`SELECT * FROM promos`).all() as Row[];
  const end = db.prepare(`UPDATE promos SET ended_at = ? WHERE platform = ? AND ended_at IS NULL`);
  for (const r of rows) {
    if (r.ended_at) continue;
    // «Hasta agotar ESTE stock»: termina al venderse las unidades que había al activarla (aunque luego se cargue más).
    if (r.mode === "stock" && r.stock_sold >= r.stock_total) { end.run(new Date(now).toISOString(), r.platform); r.ended_at = new Date(now).toISOString(); }
  }
  return rows;
}

function viewOf(r: Row, now: number): PromoView {
  const prod = listCatalogProducts().find(p => key(p.platform) === key(r.platform));
  const camp = r.mode === "campaign" ? campaignEndsAt() : null;
  const status: PromoStatus = r.ended_at || (r.mode === "campaign" && !campaignLive(now)) ? "terminada" : r.enabled ? "activa" : "pausada";
  return {
    platform: r.platform, title: prod?.title || r.platform, basePrice: monthlyBasePrice(r.platform) ?? 0,
    promoPrice: r.promo_price, mode: r.mode, endsAt: camp, enabled: !!r.enabled, status,
    remainingMs: status !== "terminada" && camp ? Math.max(0, Date.parse(camp) - now) : null,
    stockTotal: r.stock_total, stockSold: Math.min(r.stock_sold, r.stock_total),
  };
}

export function listPromoViews(): PromoView[] {
  const now = Date.now();
  return sweep(now).map(r => viewOf(r, now)).sort((a, b) => a.platform.localeCompare(b.platform));
}

/** Promos que se están aplicando AHORA (general encendido + individual activa). */
export function activePromoMap(): Map<string, PromoView> {
  const m = new Map<string, PromoView>();
  if (!promosEnabled()) return m;
  const now = Date.now();
  for (const r of sweep(now)) {
    const v = viewOf(r, now);
    if (v.status !== "activa") continue;
    // Defensa: si el precio normal bajó por debajo de la promo, no hay promo.
    if (!(v.promoPrice > 0 && v.promoPrice < v.basePrice)) continue;
    m.set(key(r.platform), v);
  }
  // Promos de directo: solo con el directo encendido (admin_settings live_active = '1'; sin ajuste = apagado).
  if (liveActive()) {
    for (const l of listLivePromos()) {
      const base = monthlyBasePrice(l.platform);
      if (base === null || !(l.promoPrice > 0 && l.promoPrice < base)) continue;
      const cur = m.get(key(l.platform));
      if (cur && cur.promoPrice <= l.promoPrice) continue;
      const prod = listCatalogProducts().find(p => key(p.platform) === key(l.platform));
      m.set(key(l.platform), {
        platform: l.platform, title: prod?.title || l.platform, basePrice: base, promoPrice: l.promoPrice,
        mode: "directo", endsAt: null, enabled: true, status: "activa", remainingMs: null, stockTotal: 0, stockSold: 0,
      });
    }
  }
  return m;
}

export function liveActive(): boolean { return getAdminSetting("live_active") === "1"; }

/** Reemplaza TODAS las promos de directo (las que cambia la sección Directos). */
export function setLivePromos(items: { platform: string; promoPrice: number }[]): void {
  const ins = db.prepare(`INSERT INTO promos_live (platform, promo_price) VALUES (?, ?) ON CONFLICT(platform) DO UPDATE SET promo_price = excluded.promo_price`);
  db.transaction(() => {
    db.prepare(`DELETE FROM promos_live`).run();
    for (const it of items) {
      const price = Math.round(Number(it.promoPrice) * 100) / 100;
      const plat = String(it.platform ?? "").trim();
      if (plat && Number.isFinite(price) && price > 0) ins.run(plat, price);
    }
  })();
}
export function listLivePromos(): { platform: string; promoPrice: number }[] {
  return (db.prepare(`SELECT platform, promo_price AS promoPrice FROM promos_live ORDER BY platform`).all() as { platform: string; promoPrice: number }[]);
}

/** Precio de 1 mes que debe cobrarse hoy en la tienda (promo si hay, normal si no). */
export function storeMonthlyPrice(platform: string): { price: number; promo: boolean } | null {
  const base = monthlyBasePrice(platform);
  if (base === null) return null;
  const p = activePromoMap().get(key(platform));
  return p ? { price: p.promoPrice, promo: true } : { price: base, promo: false };
}

// ── Hora de Lima (UTC-5, sin horario de verano) ──
export function endOfTodayLima(now = Date.now()): string {
  const lima = new Date(now - 5 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${lima}T23:59:59-05:00`).toISOString();
}
export function limaLocalToISO(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const t = Date.parse(local + ":00-05:00");
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function savePromo(input: { platform: string; promoPrice: unknown; mode: unknown }): { ok: true } | { ok: false; message: string } {
  const platform = String(input.platform ?? "").trim();
  const prod = listCatalogProducts().find(p => key(p.platform) === key(platform));
  if (!prod) return { ok: false, message: "Producto no encontrado." };
  const base = monthlyBasePrice(prod.platform);
  const price = Math.round(Number(String(input.promoPrice).replace(",", ".")) * 100) / 100;
  if (base === null || !Number.isFinite(price) || price <= 0) return { ok: false, message: "Escribe un precio de promo válido." };
  if (price >= base) return { ok: false, message: `El precio de promo debe ser menor al normal (S/ ${base.toFixed(2)}).` };
  const mode = String(input.mode) as PromoMode;
  let stockTotal = 0;
  if (mode === "campaign") {
    if (!campaignLive()) return { ok: false, message: "Primero define la hora de fin de la campaña (arriba)." };
  } else if (mode === "stock") {
    if (manual(prod.platform)) return { ok: false, message: "Este producto no maneja stock: elige «con el tiempo de la campaña»." };
    stockTotal = stockMap().get(key(prod.platform)) ?? 0;
    if (stockTotal <= 0) return { ok: false, message: "Ahora no hay stock vendible de este producto." };
  } else {
    return { ok: false, message: "Elige cómo termina la promo." };
  }
  db.prepare(`
    INSERT INTO promos (platform, promo_price, mode, ends_at, enabled, ended_at, stock_total, stock_sold) VALUES (?, ?, ?, ?, 1, NULL, ?, 0)
    ON CONFLICT(platform) DO UPDATE SET promo_price = excluded.promo_price, mode = excluded.mode,
      ends_at = excluded.ends_at, enabled = 1, ended_at = NULL, stock_total = excluded.stock_total, stock_sold = 0, created_at = datetime('now')
  `).run(prod.platform, price, mode, null, stockTotal);
  return { ok: true };
}

export function setPromoEnabled(platform: string, on: boolean): boolean {
  return db.prepare(`UPDATE promos SET enabled = ? WHERE platform = ? COLLATE NOCASE AND ended_at IS NULL`).run(on ? 1 : 0, platform).changes > 0;
}
export function endPromoNow(platform: string): boolean {
  return db.prepare(`UPDATE promos SET ended_at = ? WHERE platform = ? COLLATE NOCASE AND ended_at IS NULL`).run(new Date().toISOString(), platform).changes > 0;
}
export function deletePromo(platform: string): void {
  db.prepare(`DELETE FROM promos WHERE platform = ? COLLATE NOCASE`).run(platform);
}

/** Una venta de la tienda (cualquier plan o combo) gasta una unidad del stock de las promos «hasta agotar este stock». */
export function recordStoreSale(items: { platform: string; qty?: number }[]): void {
  const up = db.prepare(`UPDATE promos SET stock_sold = stock_sold + ? WHERE platform = ? COLLATE NOCASE AND mode = 'stock' AND ended_at IS NULL`);
  for (const it of items) up.run(Math.max(1, Math.floor(it.qty ?? 1)), it.platform);
}
