import type { NextFunction, Request, Response } from "express";
import { listPlatforms } from "../db/access.repository";
import { emitDashboardEvent } from "../utils/live-events.util";

// STOCK EN VIVO: cada pocos segundos se mira cuántos perfiles vendibles
// tiene cada plataforma. Si algo cambió (venta del bot, cuenta nueva,
// asignación, cuenta borrada…), se avisa a las pestañas del panel por el
// stream en vivo y la lista «Sin stock» se actualiza sola, sin recargar.
// Lo que entra por la web (subir cuentas, ventas, borrar…) avisa al instante
// (stockWriteWatch); la vuelta de cada 4 s queda para lo demás (corridas, etc.).
const WATCH_MS = 4_000;
let last = "";
let timer: NodeJS.Timeout | null = null;

function signature(): string {
  return listPlatforms()
    .map(p => `${p.platform}:${p.sellableCount}`)
    .sort()
    .join("|");
}

export function checkStockNow(): void {
  try {
    const sig = signature();
    if (sig !== last) {
      const first = last === "";
      last = sig;
      if (!first) emitDashboardEvent({ type: "stock_changed" });
    }
  } catch (err: any) {
    console.error("⚠️ stock en vivo:", err?.message);
  }
}

let soon: NodeJS.Timeout | null = null;
const STOCK_WRITE_RE = /^\/api\/(access|stock|catalog|orders|store|wholesalers?)(\/|$)/;

/** Apenas termina una petición que pudo cambiar el stock, se revisa y se avisa
 *  (varias seguidas se juntan en una sola revisión). */
export function stockWriteWatch(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== "GET" && req.method !== "HEAD" && STOCK_WRITE_RE.test(req.originalUrl.split("?")[0]!)) {
    res.once("finish", () => {
      if (res.statusCode >= 400 || soon || !timer) return;
      soon = setTimeout(() => { soon = null; checkStockNow(); }, 60);
      soon.unref?.();
    });
  }
  next();
}

export function startStockWatch(): void {
  if (timer) return;
  checkStockNow();
  timer = setInterval(checkStockNow, WATCH_MS);
  timer.unref?.();
}
