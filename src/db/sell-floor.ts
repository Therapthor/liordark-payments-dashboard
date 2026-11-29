import { db } from "./db";
import { isBrainPlatform, isRotatePlatform, isSingleBrainPlatform, brainPlatforms, limaToday, addDays, daysBetweenISO } from "./brain-platforms";
import { getAdminSetting, setAdminSetting } from "./security.repository";

// ─────────────────────────────────────────────────────────────
// PISO DE VENTA — cuántos días tiene que tener todavía una cuenta con el
// proveedor para venderle un perfil a un cliente nuevo. UN solo piso por
// plataforma, usado en todos lados: tienda, bot, combos, mayoristas, los
// números de stock y el plan de stock del cerebro.
//
//  · Plataformas que venden mucho: 28 días. Las que venden poco: 25.
//    «Poco» = menos de 1 venta por día en promedio en los últimos 30 días
//    (brain_sales). Se recalcula cada noche (cerebro, 10 pm) y queda guardado.
//  · El dueño puede fijar un número por plataforma en el panel (Pagos ›
//    Renovaciones › Piso de venta); vacío = automático.
//  · ChatGPT / CapCut (rotativas), Spotify (cuenta individual) y las
//    plataformas que no son del cerebro NO usan este piso: siguen igual.
// ─────────────────────────────────────────────────────────────

export const FLOOR_BUSY_DAYS = 28;
export const FLOOR_QUIET_DAYS = 25;
export const BUSY_SALES_PER_DAY = 1;
export const FLOOR_OVERRIDE_MIN = 3;
export const FLOOR_OVERRIDE_MAX = 30;
const WINDOW_DAYS = 30;
const MIN_WINDOW_DAYS = 14;
const SNAPSHOT_MAX_AGE_MS = 36 * 3600e3;

const KEY_OVERRIDES = "brain_floor_overrides";
const KEY_AUTO = "brain_floor_auto";

export type FloorInfo = {
  platform: string;
  days: number;                 // el piso en uso
  source: "manual" | "auto";
  autoDays: number;             // lo que diría el modo automático
  salesPerDay: number;          // ventas por día (ventana usada)
  windowDays: number;
  override: number | null;
  reason: string;
};

const norm = (p: string) => String(p ?? "").trim().toUpperCase();

/** ¿Esta plataforma usa el piso de venta variable (28/25)? */
export function usesSellFloor(platform: string): boolean {
  return isBrainPlatform(platform) && !isRotatePlatform(platform) && !isSingleBrainPlatform(platform);
}

/** Días de piso con los que se vende/cuenta una plataforma (rotativas y
 *  Spotify: que la cuenta siga viva mañana; las que no son del cerebro: 28). */
export function saleFloorDays(platform: string): number {
  if (usesSellFloor(platform)) return sellFloorInfo(platform).days;
  return isBrainPlatform(platform) ? 1 : FLOOR_BUSY_DAYS;
}

export function saleFloorDate(platform: string): string {
  return addDays(limaToday(), saleFloorDays(platform));
}

/** Piso que usa el plan de stock de las 10 pm: las rotativas siguen contando con 28. */
export function planFloorDays(platform: string): number {
  return usesSellFloor(platform) ? sellFloorInfo(platform).days : FLOOR_BUSY_DAYS;
}

// ── Ventas por día ──

function windowDays(): number {
  const first = (db.prepare(`SELECT MIN(at) AS t FROM brain_sales`).get() as { t: string | null }).t;
  if (!first) return WINDOW_DAYS;
  const age = daysBetweenISO(first.slice(0, 10), limaToday());
  return Math.min(WINDOW_DAYS, Math.max(MIN_WINDOW_DAYS, age));
}

function salesRate(platform: string): { perDay: number; window: number } {
  const window = windowDays();
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM brain_sales WHERE platform = ? AND at >= datetime('now', ?)`)
    .get(norm(platform), `-${window} days`) as { n: number }).n;
  return { perDay: n / window, window };
}

function autoFromRate(perDay: number): number {
  return perDay >= BUSY_SALES_PER_DAY ? FLOOR_BUSY_DAYS : FLOOR_QUIET_DAYS;
}

// ── Ajustes guardados (con un cache corto: se pregunta en cada venta/conteo) ──

type AutoSnap = Record<string, { days: number; perDay: number; window: number; at: string }>;
let cache: { at: number; overrides: Record<string, number>; auto: AutoSnap } | null = null;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = getAdminSetting(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

function settings() {
  if (cache && Date.now() - cache.at < 15_000) return cache;
  cache = { at: Date.now(), overrides: readJson<Record<string, number>>(KEY_OVERRIDES, {}), auto: readJson<AutoSnap>(KEY_AUTO, {}) };
  return cache;
}

export function invalidateFloorCache(): void { cache = null; }

/** Recalcula y guarda el piso automático de cada plataforma (cada noche, en el cerebro). */
export function refreshAutoFloors(): AutoSnap {
  const snap: AutoSnap = {};
  const at = new Date().toISOString();
  for (const platform of brainPlatforms()) {
    if (!usesSellFloor(platform)) continue;
    const r = salesRate(platform);
    snap[norm(platform)] = { days: autoFromRate(r.perDay), perDay: Math.round(r.perDay * 100) / 100, window: r.window, at };
  }
  setAdminSetting(KEY_AUTO, JSON.stringify(snap));
  invalidateFloorCache();
  return snap;
}

export function sellFloorInfo(platform: string): FloorInfo {
  const p = norm(platform);
  const s = settings();
  const live = salesRate(p);
  const snap = s.auto[p];
  const fresh = snap && Date.now() - Date.parse(snap.at) < SNAPSHOT_MAX_AGE_MS;
  const autoDays = fresh ? snap!.days : autoFromRate(live.perDay);
  const perDay = fresh ? snap!.perDay : Math.round(live.perDay * 100) / 100;
  const window = fresh ? snap!.window : live.window;
  const ov = s.overrides[p];
  const override = Number.isInteger(ov) && ov! >= FLOOR_OVERRIDE_MIN && ov! <= FLOOR_OVERRIDE_MAX ? ov! : null;
  const rateTxt = `${perDay.toString().replace(".", ",")} ventas por día en los últimos ${window} días`;
  const autoReason = autoDays === FLOOR_BUSY_DAYS
    ? `vende mucho (${rateTxt}) → ${FLOOR_BUSY_DAYS} días`
    : `vende poco (${rateTxt}, menos de ${BUSY_SALES_PER_DAY} por día) → ${FLOOR_QUIET_DAYS} días`;
  return {
    platform: p, days: override ?? autoDays, source: override != null ? "manual" : "auto", autoDays, salesPerDay: perDay, windowDays: window,
    override, reason: override != null ? `Fijado a mano: ${override} días (automático sería ${autoDays}: ${autoReason})` : `Automático: ${autoReason}`,
  };
}

/** Pone (o quita, con null) el piso a mano de una plataforma. */
export function setFloorOverride(platform: string, days: number | null): { ok: true } | { ok: false; message: string } {
  const p = norm(platform);
  if (!usesSellFloor(p)) return { ok: false, message: "Esta plataforma no usa piso de venta (ChatGPT, CapCut, Spotify y las de activación a mano siguen igual)." };
  const map = { ...readJson<Record<string, number>>(KEY_OVERRIDES, {}) };
  if (days === null) delete map[p];
  else {
    if (!Number.isInteger(days) || days < FLOOR_OVERRIDE_MIN || days > FLOOR_OVERRIDE_MAX) {
      return { ok: false, message: `El piso va de ${FLOOR_OVERRIDE_MIN} a ${FLOOR_OVERRIDE_MAX} días (o vacío para automático).` };
    }
    map[p] = days;
  }
  setAdminSetting(KEY_OVERRIDES, JSON.stringify(map));
  invalidateFloorCache();
  return { ok: true };
}

/** Todas las plataformas con piso variable, para el panel. */
export function listFloorInfos(): FloorInfo[] {
  return [...brainPlatforms()].filter(usesSellFloor).sort().map(sellFloorInfo);
}
