import { db } from "../db/db";
import "../db/combo-plans.repository"; // crea la tabla
import { planFor, type PlanOption } from "./plans.service";

// ─────────────────────────────────────────────────────────────
// «ARMA TU COMBO» POR MESES (regla del dueño, dic-2026)
//  · Todo el combo dura lo mismo: 1, 3, 6 o 12 meses.
//  · 1 mes: 5 % con 2, 15 % con 3 o 4 y 20 % con 5 o más (con sus promos).
//  · 3 meses: 5 % con 2 y 10 % con 3 o más. 6 y 12 meses: 5 %.
//  · Extras: plan anual a precio normal. No suman para el descuento, tienen
//    su propia fecha y se renuevan aparte del combo.
//  · Sin descuento en los planes largos: los que dejan muy poco (Spotify,
//    Paramount+) y los que no tienen costo anotado.
// La tienda pinta lo mismo (js/app.js), pero el precio que vale es este.
// ─────────────────────────────────────────────────────────────

export const COMBO_MONTHS = [1, 3, 6, 12];
export const EXTRA_MONTHS = 12;
const NO_LONG_DISCOUNT_RE = /spotify|paramount|^\s*claude\b|movistar|adobe|apple\s*tv|\bviki\b|canva|gemini/i;

export function comboRate(count: number, months = 1): number {
  if (count < 2) return 0;
  if (months === 1) return count >= 5 ? 0.20 : count >= 3 ? 0.15 : 0.05;
  if (months === 3) return count >= 3 ? 0.10 : 0.05;
  return 0.05;
}

export function hasLongComboDiscount(platform: string): boolean {
  return !NO_LONG_DISCOUNT_RE.test(platform);
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Total de un combo. `monthly` = precio de 1 mes ya con su promo (solo se usa en combos de 1 mes). */
export function comboTotal(items: { platform: string; monthly: number }[], months: number, extras: string[]):
  { ok: true; total: number } | { ok: false; platform: string } {
  const rate = comboRate(items.length, months);
  let sum = 0;
  for (const it of items) {
    const price = months === 1 ? it.monthly : planFor(it.platform, months)?.price;
    if (!price || !(price > 0)) return { ok: false, platform: it.platform };
    sum += months > 1 && !hasLongComboDiscount(it.platform) ? price : price * (1 - rate);
  }
  for (const platform of extras) {
    const price = planFor(platform, EXTRA_MONTHS)?.price;
    if (!price || !(price > 0)) return { ok: false, platform };
    sum += price;
  }
  return { ok: true, total: r2(sum) };
}

/** Nombre del pedido (lo ven el cliente y el dueño): «Combo armado (3) · 3 meses + CANVA anual». */
export function comboLabel(count: number, months: number, extras: string[]): string {
  return `Combo armado (${count})` + (months > 1 ? ` · ${months === 12 ? "anual" : months + " meses"}` : "")
    + extras.map(e => ` + ${e} anual`).join("");
}

const up = (s: string): string => String(s ?? "").trim().toUpperCase();
const bare = (ref: string): string => String(ref ?? "").replace(/^combo:/, "");

export const saveComboPlan = db.transaction((orderName: string, platforms: string[], months: number, extras: string[]): void => {
  if (months === 1 && !extras.length) return;
  const ins = db.prepare(`INSERT OR REPLACE INTO combo_plan_items (order_name, platform, months, extra) VALUES (?, ?, ?, ?)`);
  for (const p of platforms) ins.run(orderName, up(p), months, 0);
  for (const p of extras) ins.run(orderName, up(p), EXTRA_MONTHS, 1);
});

/** El plan de un producto de ese pedido y con qué referencia queda la cuenta (los extras no son parte del combo). */
export function comboPlanItem(ref: string, platform: string): { plan: PlanOption; extra: boolean; orderRef: string } | null {
  if (!ref) return null;
  const r = db.prepare(`SELECT months, extra FROM combo_plan_items WHERE order_name = ? AND platform = ?`)
    .get(bare(ref), up(platform)) as { months: number; extra: number } | undefined;
  const plan = r ? planFor(platform, r.months) : null;
  return r && plan ? { plan, extra: !!r.extra, orderRef: r.extra ? bare(ref) : ref } : null;
}

/** Reglas para que la tienda pinte los mismos precios. */
export function comboNoDiscount(platforms: string[]): string[] {
  return platforms.filter(p => !hasLongComboDiscount(p));
}
