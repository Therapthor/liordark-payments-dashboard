import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { listCredentials } from "./manguito.service";
import { listMediaKeys } from "./manguito-media.service";

// ─────────────────────────────────────────────────────────────
// Saldo ESTIMADO de cada conexión de IA. Anthropic, OpenAI y Google no dan el saldo
// por API con una clave normal: el dueño anota cuánto tiene y el sistema resta el
// gasto real medido (ai_usage.cost_usd) desde esa fecha. Sin claves ni datos sensibles.
// ─────────────────────────────────────────────────────────────

const KEY = "ai_balance_track";
export type BalProvider = "claude" | "openai" | "gemini";
const PROVIDERS: BalProvider[] = ["claude", "openai", "gemini"];
type Track = { baseUsd: number; since: number }; // since = ms (época)

function load(): Partial<Record<BalProvider, Track>> {
  try {
    const o = JSON.parse(getAdminSetting(KEY) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch { return {}; }
}

/** Ids de las claves de cada proveedor (Claude = solo las oficiales, sin intermediario). */
function credIds(p: BalProvider): string[] {
  if (p === "claude") return listCredentials().filter(k => !k.baseUrl && k.kind !== "authToken").map(k => k.id);
  return listMediaKeys().filter(k => k.provider === p).map(k => k.id);
}

function spend(ids: string[], where: string, arg?: string | number): number {
  if (!ids.length) return 0;
  const q = `SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage WHERE cred_id IN (${ids.map(() => "?").join(",")}) AND ${where}`;
  return (db.prepare(q).get(...ids, ...(arg === undefined ? [] : [arg])) as { t: number }).t;
}

function one(p: BalProvider, t?: Track) {
  const ids = credIds(p);
  const today = spend(ids, `created_at >= datetime('now', '-5 hours', 'start of day', '+5 hours')`);
  const week = spend(ids, `created_at >= datetime('now', '-7 days')`);
  if (!t) return { tracked: false, todayUsd: today, weekUsd: week };
  const used = spend(ids, `created_at >= datetime(?, 'unixepoch')`, Math.floor(t.since / 1000));
  const left = t.baseUsd - used;
  return {
    tracked: true, baseUsd: t.baseUsd, since: t.since, usedUsd: used, leftUsd: left,
    pct: t.baseUsd > 0 ? Math.max(0, Math.min(100, (left / t.baseUsd) * 100)) : 0,
    todayUsd: today, weekUsd: week,
  };
}

export function balanceView() {
  const all = load();
  return Object.fromEntries(PROVIDERS.map(p => [p, one(p, all[p])]));
}

/** «Anotar recarga»: suma lo recargado al saldo estimado de hoy, o (si da el saldo que ve) lo ajusta a ese valor. */
export function noteRecharge(provider: string, body: any): string | null {
  if (!PROVIDERS.includes(provider as BalProvider)) return "Proveedor desconocido.";
  const p = provider as BalProvider;
  const num = (v: any) => (v === "" || v === null || v === undefined ? null : Number(String(v).replace(",", ".")));
  const add = num(body?.rechargeUsd), seen = num(body?.seenUsd);
  if (add !== null && (!Number.isFinite(add) || add < 0 || add > 100000)) return "Escribe cuánto recargaste en dólares (por ejemplo 20).";
  if (seen !== null && (!Number.isFinite(seen) || seen < 0 || seen > 100000)) return "El saldo que ves debe ser un número en dólares.";
  if (add === null && seen === null) return "Escribe cuánto recargaste en US$.";
  const all = load();
  const cur = one(p, all[p]);
  const est = cur.tracked ? Math.max(0, cur.leftUsd as number) : 0;
  const base = seen !== null ? seen : est + (add ?? 0);
  all[p] = { baseUsd: Math.round(base * 100) / 100, since: Date.now() };
  setAdminSetting(KEY, JSON.stringify(all));
  return null;
}
