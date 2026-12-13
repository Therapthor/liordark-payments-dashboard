import { db } from "./db";

// «Avísame cuando haya stock»: una suscripción por cliente y plataforma.
// Activa = notified_at NULL. Tras el aviso queda marcada; si el cliente la
// vuelve a activar, se reinicia (y pasa al final de la fila).

export const MAX_ACTIVE_STOCK_ALERTS = 20;

const norm = (p: string) => String(p || "").trim().toUpperCase();

export function listActiveStockAlerts(customerId: number): string[] {
  return (db.prepare(`SELECT platform FROM stock_alerts WHERE customer_id = ? AND notified_at IS NULL ORDER BY id`)
    .all(customerId) as { platform: string }[]).map(r => r.platform);
}

export function countActiveStockAlerts(customerId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM stock_alerts WHERE customer_id = ? AND notified_at IS NULL`).get(customerId) as { n: number }).n;
}

/** "ok" (activada o ya lo estaba) o "limit" (ya tiene el máximo). */
export function addStockAlert(customerId: number, platform: string): "ok" | "limit" {
  const p = norm(platform);
  const cur = db.prepare(`SELECT notified_at FROM stock_alerts WHERE customer_id = ? AND platform = ?`).get(customerId, p) as { notified_at: string | null } | undefined;
  if (cur && cur.notified_at === null) return "ok";
  if (countActiveStockAlerts(customerId) >= MAX_ACTIVE_STOCK_ALERTS) return "limit";
  if (cur) db.prepare(`UPDATE stock_alerts SET notified_at = NULL, created_at = datetime('now') WHERE customer_id = ? AND platform = ?`).run(customerId, p);
  else db.prepare(`INSERT INTO stock_alerts (customer_id, platform) VALUES (?, ?)`).run(customerId, p);
  return "ok";
}

export function removeStockAlert(customerId: number, platform: string): void {
  db.prepare(`DELETE FROM stock_alerts WHERE customer_id = ? AND platform = ? AND notified_at IS NULL`).run(customerId, norm(platform));
}

/** Plataformas con al menos un cliente esperando. */
export function platformsWithPendingAlerts(): string[] {
  return (db.prepare(`SELECT DISTINCT platform FROM stock_alerts WHERE notified_at IS NULL`).all() as { platform: string }[]).map(r => r.platform);
}

/** Clientes esperando una plataforma, los más antiguos primero. */
export function pendingAlertsFor(platform: string): { id: number; customerId: number }[] {
  return (db.prepare(`SELECT id, customer_id AS customerId FROM stock_alerts WHERE platform = ? AND notified_at IS NULL ORDER BY created_at, id`)
    .all(norm(platform)) as { id: number; customerId: number }[]);
}

/** Marca avisado; false si ya lo estaba (evita duplicados). */
export function markStockAlertNotified(id: number): boolean {
  return db.prepare(`UPDATE stock_alerts SET notified_at = datetime('now') WHERE id = ? AND notified_at IS NULL`).run(id).changes > 0;
}

/** Cuántos clientes esperan, por plataforma (solo números, para el panel). */
export function pendingAlertCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of db.prepare(`SELECT platform, COUNT(*) AS n FROM stock_alerts WHERE notified_at IS NULL GROUP BY platform`).all() as { platform: string; n: number }[]) out[r.platform] = r.n;
  return out;
}
