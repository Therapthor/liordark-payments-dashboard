import { db } from "./db";

// Qué plan lleva cada producto del pedido: el bot entrega con el nombre del
// pedido y acá se recuerda cuántos meses pagó. Un combo de 1 mes sin extras no
// se guarda (sigue como siempre).
db.exec(`
  CREATE TABLE IF NOT EXISTS combo_plan_items (
    order_name TEXT    NOT NULL,
    platform   TEXT    NOT NULL,
    months     INTEGER NOT NULL,
    extra      INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (order_name, platform)
  );
`);

/** ¿El pedido fue de varios meses o llevó extras? Entonces lo que pagó no es el precio de renovar 1 mes. */
export function isPlanCombo(orderName: string): boolean {
  return !!db.prepare(`SELECT 1 FROM combo_plan_items WHERE order_name = ? LIMIT 1`).get(orderName);
}
