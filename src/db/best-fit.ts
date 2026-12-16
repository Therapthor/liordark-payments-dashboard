import { isBrainPlatform, limaToday, addDays, daysBetweenISO } from "./brain-platforms";
import { saleFloorDays } from "./sell-floor";

// ─────────────────────────────────────────────────────────────
// «MEJOR HUECO» — a qué cuenta se mueve (o se le da reemplazo a) un cliente
// que YA existía. El cliente conserva SIEMPRE su fecha; la cuenta destino se
// elige para que no se pierdan cuentas nuevas:
//   1) cuenta EN USO que cubre la fecha del cliente → la que menos sobra;
//   2) cuenta que ya no se vende como nueva (menos días que el piso de venta)
//      y cubre la fecha → la que menos sobra;
//   3) (plataformas del cerebro) ninguna cubre → cuenta en uso que más dura
//      (el cerebro lo vuelve a mover antes de que venza);
//   4) solo al final, una cuenta nueva vendible → la que menos días tenga.
// Las ventas NUEVAS no usan esto (siguen con pickFreeProfile).
// ─────────────────────────────────────────────────────────────

export type FitCand = { accountId: number; providerDate: string | null; inUse: boolean; renewing?: boolean };
export type FitInfo = { tier: 1 | 2 | 3 | 4 | 5; sortKey: number; covers: boolean; isNew: boolean; excessDays: number | null };

const BIG = 100000;

/** Clasifica una cuenta candidata para un cliente que termina el `clientDate`. */
export function fitInfo(platform: string, c: FitCand, clientDate: string | null, today = limaToday()): FitInfo {
  const floorDate = addDays(today, saleFloorDays(platform));
  const covers = !c.providerDate || !clientDate || c.providerDate >= clientDate || !!c.renewing;
  const isNew = !c.inUse && (!c.providerDate || c.providerDate >= floorDate || !!c.renewing);
  // Días que le sobran a la cuenta sobre la fecha del cliente (renovándose: cuenta desde su siguiente ciclo).
  const effective = c.providerDate
    ? (c.renewing && clientDate && c.providerDate < clientDate ? addDays(c.providerDate, 30) : c.providerDate)
    : null;
  const excess = effective ? daysBetweenISO(clientDate ?? today, effective) : null;
  const provDays = c.providerDate ? daysBetweenISO(today, c.providerDate) : BIG;
  const brain = isBrainPlatform(platform);
  if (c.inUse && covers) return { tier: 1, sortKey: Math.max(0, excess ?? BIG), covers, isNew, excessDays: excess };
  if (!c.inUse && !isNew && covers) return { tier: 2, sortKey: Math.max(0, excess ?? BIG), covers, isNew, excessDays: excess };
  if (brain && c.inUse && !covers) return { tier: 3, sortKey: -provDays, covers, isNew, excessDays: excess };
  if (isNew) return { tier: 4, sortKey: provDays, covers, isNew, excessDays: excess };
  return { tier: 5, sortKey: -provDays, covers, isNew, excessDays: excess };
}

/** Ordena de mejor a peor (estable por id). */
export function rankBestFit<T extends FitCand>(platform: string, list: T[], clientDate: string | null, today = limaToday()): (T & { fit: FitInfo })[] {
  return list.map(c => ({ ...c, fit: fitInfo(platform, c, clientDate, today) }))
    .sort((a, b) => a.fit.tier - b.fit.tier || a.fit.sortKey - b.fit.sortKey || a.accountId - b.accountId);
}

export function pickBestFit<T extends FitCand>(platform: string, list: T[], clientDate: string | null, today = limaToday()): T | null {
  return rankBestFit(platform, list, clientDate, today)[0] ?? null;
}
