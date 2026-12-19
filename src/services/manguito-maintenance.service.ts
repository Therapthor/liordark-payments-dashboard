import type { Request, Response, NextFunction } from "express";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";

// Manguito Pro en mantenimiento: la página muestra un aviso y la API no atiende.
// El dueño lo prende/apaga en el panel › Configuración › Manguito Pro.
const KEY = "ai_maintenance";

// Primera vez (dic-2026): el dueño pidió ponerlo en mantenimiento ya.
try { if (getAdminSetting(KEY) === null) setAdminSetting(KEY, "1"); } catch { /* no crítico */ }

export function manguitoInMaintenance(): boolean {
  try { return getAdminSetting(KEY) === "1"; } catch { return false; }
}
export function setManguitoMaintenance(on: boolean): void { setAdminSetting(KEY, on ? "1" : "0"); }

export const MAINTENANCE_MESSAGE = "Manguito Pro está en mantenimiento. Vuelve en un rato: tus conversaciones y tu saldo están guardados.";

export function manguitoMaintenanceGate(_req: Request, res: Response, next: NextFunction): void {
  if (!manguitoInMaintenance()) { next(); return; }
  res.status(503).json({ code: "maintenance", message: MAINTENANCE_MESSAGE });
}
