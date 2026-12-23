import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { editCredential, listCredentials } from "./manguito.service";
import { editMediaKey, listMediaKeys } from "./manguito-media.service";
import { editSupportCredential, listSupportCredentials } from "./support-ai.service";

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

type Key = { id: string; enabled: boolean; failKind?: string | null; failedAt?: number | null };
const MODELS: Record<BalProvider, string[]> = { claude: ["claude"], openai: ["gpt", "chatgpt", "dall", "sora", "whisper", "tts"], gemini: ["gemini", "imagen", "veo", "nano"] };

/** Claves de Claude: las de Manguito Pro y las de Soporte IA (salen del mismo saldo). */
const claudeKeys = () => [...listCredentials(), ...listSupportCredentials()];
/** Claves de cada proveedor (Claude = solo las oficiales, sin intermediario). */
function keysOf(p: BalProvider): Key[] {
  if (p === "claude") return claudeKeys().filter(k => !k.baseUrl && k.kind !== "authToken");
  return listMediaKeys().filter(k => k.provider === p);
}

/** Gasto medido del proveedor: sus claves de hoy y las que ya se borraron (por el modelo que usaron). */
function spend(p: BalProvider, where: string, arg?: number): number {
  const ids = keysOf(p).map(k => k.id);
  const known = [...claudeKeys().map(k => k.id), ...listMediaKeys().map(k => k.id)];
  const marks = (l: string[]) => l.map(() => "?").join(",") || "''";
  const cond = `(cred_id IN (${marks(ids)}) OR (cred_id NOT IN (${marks(known)}) AND (${MODELS[p].map(m => `model LIKE '${m}%'`).join(" OR ")}))) AND ${where}`;
  const args = [...ids, ...known, ...(arg === undefined ? [] : [arg])];
  return (db.prepare(`SELECT (SELECT COALESCE(SUM(cost_usd), 0) FROM ai_usage WHERE ${cond}) + (SELECT COALESCE(SUM(cost_usd), 0) FROM ai_support_usage WHERE ${cond}) AS t`).get(...args, ...args) as { t: number }).t;
}

function one(p: BalProvider, t?: Track) {
  const on = keysOf(p).filter(k => k.enabled);
  const empty = on.length > 0 && on.every(k => k.failKind === "billing" && !!k.failedAt); // el proveedor ya rechazó por falta de saldo
  const today = spend(p, `created_at >= datetime('now', '-5 hours', 'start of day', '+5 hours')`);
  const week = spend(p, `created_at >= datetime('now', '-7 days')`);
  if (!t) return { tracked: false, empty, low: empty, todayUsd: today, weekUsd: week };
  const used = spend(p, `created_at >= datetime(?, 'unixepoch')`, Math.floor(t.since / 1000));
  const left = t.baseUsd - used;
  const pct = t.baseUsd > 0 ? Math.max(0, Math.min(100, (left / t.baseUsd) * 100)) : 0;
  return {
    tracked: true, empty, low: empty || left < 2 || pct < 20, baseUsd: t.baseUsd, since: t.since, usedUsd: used, leftUsd: left,
    pct,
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
  // Recargó: las claves en pausa por falta de saldo vuelven a probarse ya, sin esperar 6 horas.
  if (base > 0) for (const k of keysOf(p)) if (k.failKind === "billing") {
    if (p !== "claude") editMediaKey(k.id, { resetPause: true });
    else if (listCredentials().some(c => c.id === k.id)) editCredential(k.id, { reset: true });
    else editSupportCredential(k.id, { reset: true });
  }
  return null;
}
