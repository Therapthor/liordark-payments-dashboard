// ─────────────────────────────────────────────────────────────
// VENTANA DE PAGO YAPE — cuánto vale un monto exacto reservado.
// El bot reserva cada monto 5 min (YAPE_RESERVATION_WINDOW_MS en el bot);
// pasado ese tiempo ya no empareja pagos solo. Acá se calcula, desde la
// hora de creación guardada por el panel, cuánto le queda — la tienda lo
// muestra en vivo y, al llegar a 0, pasa a «Pago cancelado por tiempo de
// espera» con botón de reiniciar. Se manda SIEMPRE tiempo restante
// (relativo) para no depender del reloj del celular del cliente.
// ─────────────────────────────────────────────────────────────

export const YAPE_PAY_WINDOW_MS = 5 * 60 * 1000;

/** «YYYY-MM-DD HH:MM:SS» (UTC, formato de SQLite) → milisegundos. NaN si no se entiende. */
export function sqlUtcToMs(sql: string): number {
  return new Date(String(sql || "").replace(" ", "T") + "Z").getTime();
}

/** Milisegundos que le quedan al monto reservado en `createdAtSql` (nunca negativo). */
export function payWindowLeftMs(createdAtSql: string): number {
  const t = sqlUtcToMs(createdAtSql);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.round(t + YAPE_PAY_WINDOW_MS - Date.now()));
}
