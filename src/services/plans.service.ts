import { db } from "../db/db";
import { listCatalogProducts, getCatalogProductByPlatform } from "../db/catalog.repository";
import { addDaysISO, limaTodayISO } from "./access.service";

// ─────────────────────────────────────────────────────────────
// PLANES POR MESES
//  · Activación manual (GEMINI AI PRO, CANVA PRO): cada compra es una cuenta
//    individual; el mayorista paga S/ 1 menos en cada plan.
//  · Perfiles / accesos compartidos (CRUNCHYROLL, NETFLIX, PRIME VIDEO, HBO,
//    PARAMOUNT, DISNEY PREMIUM CON ESPN, CHATGPT, CAPCUT):
//    el cliente tiene su propia fecha dentro de la cuenta (ver
//    services/brain.service.ts). El mayorista solo compra los planes con
//    `wholesale` (1 mes y, en Crunchyroll, el anual).
// EL PRECIO MANDA EN EL CATÁLOGO (Configuración › Catálogo): el plan de
// 1 mes vale lo que diga ahí, y los largos se ajustan solos manteniendo el
// mismo descuento, salvo que tengan un precio puesto a mano. Las tablas de
// abajo solo dicen qué planes hay y cuánto descuento lleva cada uno.
// wholesalePrice null = el precio mayorista del catálogo.
// ─────────────────────────────────────────────────────────────

export type PlanOption = {
  months: number; days: number; price: number; label: string;
  wholesalePrice: number | null; wholesale: boolean;
};

const WHOLESALE_DISCOUNT = 1;

function plan(months: number, price: number, wholesale: number | null | false = Math.round((price - WHOLESALE_DISCOUNT) * 100) / 100): PlanOption {
  return {
    months,
    days: months === 12 ? 365 : months * 30,
    price,
    wholesalePrice: wholesale === false ? null : wholesale,
    wholesale: wholesale !== false,
    label: months === 12 ? "Anual" : months === 1 ? "1 mes" : `${months} meses`,
  };
}

const GEMINI_PLANS: PlanOption[] = [plan(1, 6), plan(3, 15), plan(6, 25), plan(12, 49.9)];
const CANVA_PLANS:  PlanOption[] = [plan(1, 5), plan(3, 10), plan(6, 15), plan(12, 25)];
// Perfiles: 1 mes al mismo precio de siempre; los paquetes salen más baratos por mes.
const CRUNCHYROLL_PLANS: PlanOption[] = [plan(1, 4, 3), plan(3, 8, false), plan(6, 14, false), plan(12, 25, 20)];
const NETFLIX_PLANS:     PlanOption[] = [plan(1, 16, null), plan(3, 45, false), plan(6, 85, false), plan(12, 160, false)];
const CHATGPT_PLANS:     PlanOption[] = [plan(1, 15, null), plan(3, 40, false), plan(6, 75, false), plan(12, 140, false)];
const CAPCUT_PLANS:      PlanOption[] = [plan(1, 15, null), plan(3, 40, false), plan(6, 75, false), plan(12, 140, false)];
const PRIME_PLANS:       PlanOption[] = [plan(1, 4, null), plan(3, 10, false), plan(6, 18, false), plan(12, 32, false)];
const HBO_PLANS:         PlanOption[] = [plan(1, 4, null), plan(3, 10, false), plan(6, 18, false), plan(12, 32, false)];
const PARAMOUNT_PLANS:   PlanOption[] = [plan(1, 5, null), plan(3, 13, false), plan(6, 24, false), plan(12, 48, false)];
// Disney Premium con ESPN (8 USDT la cuenta de 5 perfiles): 3 meses a S/ 35
// (pedido del dueño); 6 y 12 con el mismo escalón de descuento.
const DISNEY_ESPN_PLANS: PlanOption[] = [plan(1, 15, null), plan(3, 35, false), plan(6, 65, false), plan(12, 120, false)];
// Disney+ Plus (3.8 USDT la cuenta de 5): mismo escalón que Prime/HBO (−17/−25/−33 %).
const DISNEY_PLUS_PLANS: PlanOption[] = [plan(1, 10, null), plan(3, 25, false), plan(6, 45, false), plan(12, 80, false)];
// VIX (1 USDT al mes la cuenta de 5 perfiles): −17 / −28 / −33 % por mes.
// Todos los planes dejan ganancia desde 2 clientes por cuenta.
const VIX_PLANS:         PlanOption[] = [plan(1, 3, null), plan(3, 7.5, false), plan(6, 13, false), plan(12, 24, false)];
// Spotify (2 USDT la cuenta individual, se paga mes a mes): margen chico,
// descuentos chicos (−8/−12/−17 %).
const SPOTIFY_PLANS:     PlanOption[] = [plan(1, 12, null), plan(3, 33, false), plan(6, 63, false), plan(12, 120, false)];
// Adobe (1 dispositivo, 7 USDT al mes la cuenta): solo 1 y 3 meses. Los de 6 y
// 12 se retiraron (ene-2027, pedido del dueño): el anual se vendía a pérdida.
const ADOBE_PLANS:       PlanOption[] = [plan(1, 25, null), plan(3, 65, false)];
// dic-2026: todo lo activo tiene hasta 12 meses (menos Adobe). Donde no hay costo anotado, el
// anual nunca baja por mes del precio mayorista (Claude 16, Apple TV 4, Movistar 20, Viki 2).
const CLAUDE_PLANS:      PlanOption[] = [plan(1, 20, null), plan(3, 55, false), plan(6, 105, false), plan(12, 200, false)];
const APPLE_TV_PLANS:    PlanOption[] = [plan(1, 6, null), plan(3, 16, false), plan(6, 30, false), plan(12, 54, false)];
const MOVISTAR_PLANS:    PlanOption[] = [plan(1, 25, null), plan(3, 70, false), plan(6, 135, false), plan(12, 250, false)];
const VIKI_PLANS:        PlanOption[] = [plan(1, 5, null), plan(3, 13, false), plan(6, 24, false), plan(12, 45, false)];

function basePlansFor(platform: string | null | undefined): PlanOption[] | null {
  const p = String(platform ?? "");
  if (/gemini/i.test(p)) return GEMINI_PLANS;
  if (/canva/i.test(p))  return CANVA_PLANS;
  if (/crunchyroll/i.test(p)) return CRUNCHYROLL_PLANS;
  if (/netflix/i.test(p))     return NETFLIX_PLANS;
  if (/chatgpt/i.test(p))     return CHATGPT_PLANS;
  if (/capcut/i.test(p))      return CAPCUT_PLANS;
  if (/amazon/i.test(p))      return PRIME_PLANS;
  if (/hbo/i.test(p))         return HBO_PLANS;
  if (/paramount/i.test(p))   return PARAMOUNT_PLANS;
  if (/disney/i.test(p) && /espn|premi/i.test(p)) return DISNEY_ESPN_PLANS;
  if (/disney/i.test(p))      return DISNEY_PLUS_PLANS;
  if (/spotify/i.test(p))     return SPOTIFY_PLANS;
  if (/adobe/i.test(p))       return ADOBE_PLANS;
  if (/\bvix\b/i.test(p))     return VIX_PLANS;
  if (/^\s*claude\b/i.test(p)) return CLAUDE_PLANS;
  if (/apple\s*tv/i.test(p))   return APPLE_TV_PLANS;
  if (/movistar/i.test(p))     return MOVISTAR_PLANS;
  if (/\bviki\b/i.test(p))    return VIKI_PLANS;
  return null;
}

const num = (v: unknown): number => { const n = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0; };

/** Precio automático de un plan largo: mismo descuento de la tabla, al medio sol. */
function scaled(base: PlanOption, baseMonthly: number, monthly: number): number {
  return monthly === baseMonthly ? base.price : Math.max(0.5, Math.round((base.price * monthly / baseMonthly) * 2) / 2);
}

/** Planes de la plataforma con los precios del catálogo. auto=true: sin los puestos a mano. */
export function plansFor(platform: string | null | undefined, opts: { auto?: boolean; monthly?: number } = {}): PlanOption[] | null {
  const base = basePlansFor(platform);
  if (!base) return null;
  const prod = getCatalogProductByPlatform(String(platform)) ?? listCatalogProducts(true).find(p => basePlansFor(p.platform) === base) ?? null;
  const first = base[0]!;
  const monthly = opts.monthly || num(prod?.price) || first.price;
  return base.map(b => {
    if (b.months === 1) return { ...b, price: monthly, wholesalePrice: b.wholesalePrice === null ? null : num(prod?.wholesalePrice) || b.wholesalePrice };
    const price = (!opts.auto && prod?.planPrices[String(b.months)]) || scaled(b, first.price, monthly);
    // El mayorista paga la misma diferencia de siempre (S/ 1 menos; Crunchyroll anual, S/ 5 menos).
    const wholesalePrice = b.wholesalePrice === null ? null : Math.max(0.5, Math.round((price - (b.price - b.wholesalePrice)) * 100) / 100);
    return { ...b, price, wholesalePrice };
  });
}

/** Planes que puede comprar un mayorista, con su precio ya resuelto
 *  (null en el plan = el precio mayorista del catálogo). */
export function wholesalePlansFor(platform: string, catalogWholesalePrice: string | number | null | undefined):
  (PlanOption & { wholesalePrice: number })[] | null {
  const plans = plansFor(platform);
  if (!plans) return null;
  const fallback = Number(catalogWholesalePrice ?? 0);
  return plans
    .filter(p => p.wholesale)
    .map(p => ({ ...p, wholesalePrice: p.wholesalePrice ?? fallback }))
    .filter(p => Number.isFinite(p.wholesalePrice) && p.wholesalePrice > 0);
}

/** El plan elegido; si la plataforma no tiene planes o los meses no existen, null. */
export function planFor(platform: string, months: unknown): PlanOption | null {
  const plans = plansFor(platform);
  if (!plans) return null;
  return plans.find(p => p.months === Number(months)) ?? null;
}

export function planExpiresAt(p: PlanOption): string {
  return addDaysISO(limaTodayISO(), p.days);
}

/** Igual que el resto del catálogo: "6", "15", "25" — con céntimos solo si los hay ("49.90"). */
export function money(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

// Con planes, el título no lleva la duración ("Canva Pro Anual" → "Canva Pro"):
// la elige el cliente. Los PRECIOS no se tocan: son los que puso el dueño.
export function cleanPlanCatalogTitles(): void {
  for (const r of listCatalogProducts(true)) {
    if (!basePlansFor(r.platform)) continue;
    const title = r.title.replace(/\s+anual\s*$/i, "").trim();
    if (title && title !== r.title) db.prepare(`UPDATE catalog_products SET title = ? WHERE id = ?`).run(title, r.id);
  }
}

// Pedidos web pagados por Yape: el bot avisa con el orderName y acá se
// recuerda qué plan eligió el cliente al crear el pedido.
db.exec(`
  CREATE TABLE IF NOT EXISTS plan_orders (
    order_name TEXT PRIMARY KEY,
    platform   TEXT    NOT NULL,
    months     INTEGER NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

export function savePlanOrder(orderName: string, platform: string, months: number): void {
  db.prepare(`INSERT OR REPLACE INTO plan_orders (order_name, platform, months) VALUES (?, ?, ?)`).run(orderName, platform, months);
}

export function findPlanOrder(orderName: string): { platform: string; months: number } | null {
  const r = db.prepare(`SELECT platform, months FROM plan_orders WHERE order_name = ?`).get(orderName) as any;
  return r ? { platform: r.platform, months: r.months } : null;
}

export function cleanOldPlanOrders(): void {
  db.prepare(`DELETE FROM plan_orders WHERE created_at < datetime('now', '-60 days')`).run();
}
