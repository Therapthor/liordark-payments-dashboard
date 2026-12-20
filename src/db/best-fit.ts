import { limaToday, addDays, daysBetweenISO } from "./brain-platforms";
import { saleFloorDays } from "./sell-floor";

// ─────────────────────────────────────────────────────────────
// «MEJOR HUECO» — a qué cuenta se mueve (o se le da reemplazo a) un cliente
// que YA existía. El cliente conserva SIEMPRE su fecha. Desde dic-2026 ya no
// se cambia PIN ni contraseña al liberar, así que el cliente podría seguir
// entrando hasta que venza la cuenta con el proveedor: la cuenta destino debe
// vencer CON su fecha (máximo 2 días de más), nunca regalarle días.
//   1) cuenta que cubre su fecha con 0–2 días de más → la que menos sobra
//      (a igual, la que ya está en uso);
//   2) cuenta que vence ANTES que su fecha (en uso primero) → la que más dura
//      (el cerebro lo vuelve a mover antes de que venza: no gana días);
//   3) cuenta que cubre pero le sobran más de 2 días → la que menos sobra
//      (último recurso, para no dejarlo sin servicio);
// Las ventas NUEVAS no usan esto (siguen con pickFreeProfile).
// ─────────────────────────────────────────────────────────────

/** Días de más que se toleran entre la fecha del cliente y el vencimiento de la cuenta. */
export const MAX_EXTRA_DAYS = 2;

export type FitCand = { accountId: number; providerDate: string | null; inUse: boolean; renewing?: boolean };
export type FitInfo = { tier: 1 | 2 | 3 | 4 | 5; sortKey: number; covers: boolean; isNew: boolean; excessDays: number | null };

const BIG = 100000;

/** Clasifica una cuenta candidata para un cliente que termina el `clientDate`. */
export function fitInfo(platform: string, c: FitCand, clientDate: string | null, today = limaToday()): FitInfo {
  const floorDate = addDays(today, saleFloorDays(platform));
  const covers = !c.providerDate || !clientDate || c.providerDate >= clientDate || !!c.renewing;
  // Vendible: sus perfiles libres aún se pueden vender como nuevos.
  const isNew = !c.providerDate || c.providerDate >= floorDate;
  // Días que le sobran a la cuenta sobre la fecha del cliente (renovándose: cuenta desde su siguiente ciclo).
  const effective = c.providerDate
    ? (c.renewing && clientDate && c.providerDate < clientDate ? addDays(c.providerDate, 30) : c.providerDate)
    : null;
  const excess = effective ? daysBetweenISO(clientDate ?? today, effective) : null;
  const provDays = c.providerDate ? daysBetweenISO(today, c.providerDate) : BIG;
  const extra = Math.max(0, excess ?? BIG);
  if (covers && extra <= MAX_EXTRA_DAYS) return { tier: 1, sortKey: extra * 2 + (c.inUse ? 0 : 1), covers, isNew, excessDays: excess };
  if (!covers) return { tier: 2, sortKey: -provDays * 2 + (c.inUse ? 0 : 1), covers, isNew, excessDays: excess };
  return { tier: 3, sortKey: extra * 2 + (c.inUse ? 0 : 1), covers, isNew, excessDays: excess };
}

/** Ordena de mejor a peor (estable por id). */
export function rankBestFit<T extends FitCand>(platform: string, list: T[], clientDate: string | null, today = limaToday()): (T & { fit: FitInfo })[] {
  return list.map(c => ({ ...c, fit: fitInfo(platform, c, clientDate, today) }))
    .sort((a, b) => a.fit.tier - b.fit.tier || a.fit.sortKey - b.fit.sortKey || a.accountId - b.accountId);
}

export function pickBestFit<T extends FitCand>(platform: string, list: T[], clientDate: string | null, today = limaToday()): T | null {
  return rankBestFit(platform, list, clientDate, today)[0] ?? null;
}
