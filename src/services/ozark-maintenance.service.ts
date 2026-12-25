import { db } from "../db/db";
import { getAdminSetting, setAdminSetting } from "../db/security.repository";
import { getAccountCodeSource } from "../db/codes.repository";

// ─────────────────────────────────────────────────────────────
// OZARK EN MANTENIMIENTO (Configuración › Ozark). Mientras está activo:
//  · no se consulta nada en la página de Ozark;
//  · los enlaces y «Códigos» de sus cuentas muestran el aviso;
//  · sus cuentas quedan con la venta en pausa. Se recuerda cuáles se pausaron
//    aquí: al terminar vuelven a venderse solo esas (no las pausadas a mano).
// ─────────────────────────────────────────────────────────────

const KEY = "ozark_maintenance";
const KEY_IDS = "ozark_maintenance_paused";
const SOURCE = "ozark_sdnet"; // OZARK_ID (ozark.service importa codes-lookup: así no hay vuelta)

export const OZARK_MAINT_MESSAGE = "Los códigos de esta cuenta están en mantenimiento. Vuelve a intentar en un rato.";

export function ozarkInMaintenance(): boolean { return getAdminSetting(KEY) === "1"; }

export function accountInMaintenance(accountId: number): boolean {
  return ozarkInMaintenance() && getAccountCodeSource(accountId) === SOURCE;
}

/** Devuelve cuántas cuentas cambió de venta. Repetir el mismo estado no hace nada. */
export function setOzarkMaintenance(on: boolean): number {
  if (ozarkInMaintenance() === on) return 0;
  return db.transaction(() => {
    let n = 0;
    if (on) {
      const ids = (db.prepare(`SELECT id FROM access_accounts WHERE code_source = ? AND sale_paused = 0`).all(SOURCE) as { id: number }[]).map(r => r.id);
      for (const id of ids) n += db.prepare(`UPDATE access_accounts SET sale_paused = 1, updated_at = datetime('now') WHERE id = ?`).run(id).changes;
      setAdminSetting(KEY_IDS, JSON.stringify(ids));
    } else {
      let ids: unknown = [];
      try { ids = JSON.parse(getAdminSetting(KEY_IDS) || "[]"); } catch { /* lista ilegible: no se reactiva ninguna */ }
      for (const id of Array.isArray(ids) ? ids : []) n += db.prepare(`UPDATE access_accounts SET sale_paused = 0, updated_at = datetime('now') WHERE id = ? AND sale_paused = 1`).run(Number(id)).changes;
      setAdminSetting(KEY_IDS, "[]");
    }
    setAdminSetting(KEY, on ? "1" : "0");
    return n;
  })();
}
