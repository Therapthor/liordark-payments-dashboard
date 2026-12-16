import { limaToday, addDays, daysBetweenISO } from "./brain-platforms";
import { saleFloorDays } from "./sell-floor";

// ─────────────────────────────────────────────────────────────
// «MEJOR HUECO» — a qué cuenta se mueve (o se le da reemplazo a) un cliente
// que YA existía. El cliente conserva SIEMPRE su fecha; la cuenta destino se
// elige para no gastar perfiles VENDIBLES (los de una cuenta con el piso de
// venta o más días, aunque ya tenga otros clientes):
//   1) cuenta que ya no se vende (menos días que el piso) y cubre la fecha del
//      cliente → la que menos sobra;
//   2) cuenta EN USO que no se vende y no cubre → la que más dura (se renueva
//      por sus otros clientes; en plataformas del cerebro, este lo mueve si no);
//   3) cuenta vendible ya en uso → la que menos días tenga;
//   4) cuenta vendible sin usar (nueva) → la que menos días tenga;
//   5) el resto (sin usar, por vencer y no cubre).
// Las ventas NUEVAS no usan esto (siguen con pickFreeProfile).
// ─────────────────────────────────────────────────────────────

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
  if (!isNew && covers) return { tier: 1, sortKey: Math.max(0, excess ?? BIG), covers, isNew, excessDays: excess };
  if (!isNew && c.inUse) return { tier: 2, sortKey: -provDays, covers, isNew, excessDays: excess };
  if (isNew && c.inUse) return { tier: 3, sortKey: provDays, covers, isNew, excessDays: excess };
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
