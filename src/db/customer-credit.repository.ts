import { db, ensureColumn } from "./db";

// ─────────────────────────────────────────────────────────────
// SALDO A FAVOR DEL CLIENTE (tienda liordark.com).
//   · customer_credit_ledger: movimientos (+ suma / − uso). Saldo = suma por
//     los últimos 9 dígitos del celular. Nunca negativo.
//   · prorrateos: bajas de cuenta con reembolso proporcional (siempre como saldo).
//   · customer_credit_holds: reserva del saldo mientras el cliente paga su orden
//     (cuenta como «en uso» solo 15 minutos; al confirmarse el pago pasa a 'uso').
// ─────────────────────────────────────────────────────────────

db.exec(`
CREATE TABLE IF NOT EXISTS customer_credit_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  phone       TEXT NOT NULL,
  amount      REAL NOT NULL,
  kind        TEXT NOT NULL,
  order_name  TEXT,
  prorrateo_id INTEGER,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_phone ON customer_credit_ledger(phone);
CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_uso ON customer_credit_ledger(order_name) WHERE kind = 'uso';
CREATE TABLE IF NOT EXISTS prorrateos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  phone         TEXT NOT NULL,
  platform      TEXT NOT NULL,
  account_email TEXT NOT NULL DEFAULT '',
  profile_name  TEXT NOT NULL DEFAULT '',
  expires_at    TEXT,
  days_left     INTEGER NOT NULL DEFAULT 0,
  price_base    REAL NOT NULL DEFAULT 0,
  period_days   INTEGER NOT NULL DEFAULT 30,
  amount        REAL NOT NULL DEFAULT 0,
  reason        TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  wa_sent_at    TEXT
);
CREATE TABLE IF NOT EXISTS customer_credit_holds (
  order_name TEXT PRIMARY KEY,
  phone      TEXT NOT NULL,
  amount     REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Prorrateo de perfiles de mayorista: el saldo va al mayorista (wholesaler_credit_ledger).
ensureColumn("prorrateos", "wholesaler_id", "wholesaler_id INTEGER");
ensureColumn("prorrateos", "client_suffix", "client_suffix TEXT NOT NULL DEFAULT ''"); // últimos 3 dígitos del cliente final
ensureColumn("prorrateos", "batch_id", "batch_id TEXT"); // prorrateo masivo por plataforma («Plataforma retirada»)
db.exec(`CREATE TABLE IF NOT EXISTS prorrateo_batches (
  batch_id   TEXT PRIMARY KEY,
  platform   TEXT NOT NULL,
  result     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

db.exec(`
CREATE TABLE IF NOT EXISTS credit_reviews (
  order_name TEXT PRIMARY KEY,
  phone      TEXT NOT NULL,
  platform   TEXT NOT NULL DEFAULT '',
  amount     REAL NOT NULL,
  status     TEXT NOT NULL DEFAULT 'review',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at TEXT
);
`);

const HOLD_MINUTES = 15;
const r2 = (n: number) => Math.round(n * 100) / 100;
export const last9 = (phone: string): string => String(phone ?? "").replace(/\D/g, "").slice(-9);

export type Prorrateo = {
  id: number; phone: string; platform: string; accountEmail: string; profileName: string;
  expiresAt: string | null; daysLeft: number; priceBase: number; periodDays: number;
  amount: number; reason: string; createdAt: string; waSentAt: string | null;
  wholesalerId: number | null; clientSuffix: string; batchId: string | null;
};

function mapProrrateo(r: any): Prorrateo {
  return {
    id: r.id, phone: r.phone, platform: r.platform, accountEmail: r.account_email, profileName: r.profile_name,
    expiresAt: r.expires_at, daysLeft: r.days_left, priceBase: r.price_base, periodDays: r.period_days,
    amount: r.amount, reason: r.reason, createdAt: r.created_at, waSentAt: r.wa_sent_at,
    wholesalerId: r.wholesaler_id ?? null, clientSuffix: r.client_suffix ?? "", batchId: r.batch_id ?? null,
  };
}

/** Saldo del cliente (suma del ledger), nunca negativo. */
export function creditBalance(phone: string): number {
  const d = last9(phone);
  if (!d) return 0;
  const row = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM customer_credit_ledger WHERE substr(phone, -9) = ?`).get(d) as { s: number };
  return Math.max(0, r2(row.s));
}

function activeHolds(phone: string): number {
  const d = last9(phone);
  if (!d) return 0;
  const row = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS s FROM customer_credit_holds
    WHERE substr(phone, -9) = ? AND created_at > datetime('now', '-${HOLD_MINUTES} minutes')
  `).get(d) as { s: number };
  return row.s;
}

/** Saldo que el cliente puede usar ahora: saldo − reservas vigentes. */
export function availableCredit(phone: string): number {
  return Math.max(0, r2(creditBalance(phone) - activeHolds(phone)));
}

export function addCreditMovement(phone: string, amount: number, kind: "prorrateo" | "uso" | "ajuste", opts: { orderName?: string; prorrateoId?: number; note?: string } = {}): void {
  db.prepare(`INSERT INTO customer_credit_ledger (phone, amount, kind, order_name, prorrateo_id, note) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(phone.replace(/\D/g, ""), r2(amount), kind, opts.orderName ?? null, opts.prorrateoId ?? null, opts.note ?? "");
}

/** Ajuste manual: puede ser negativo, pero el saldo nunca queda bajo 0. */
export function adjustCredit(phone: string, amount: number, note: string): number {
  const run = db.transaction(() => {
    const bal = creditBalance(phone);
    if (bal + amount < -0.001) throw new Error("El saldo no puede quedar negativo (saldo actual S/ " + bal.toFixed(2) + ").");
    addCreditMovement(phone, amount, "ajuste", { note });
    return creditBalance(phone);
  });
  return run();
}

/** Libera las reservas de pedidos de este cliente aún sin pagar (se llama al
 *  iniciar un pedido nuevo). Las ya pagadas no tienen reserva (pasan a 'uso'). */
export function releaseCustomerHolds(phone: string): number {
  const d = last9(phone);
  if (!d) return 0;
  // No se borran: se «envejecen» para que dejen de apartar saldo, pero si ese
  // pedido viejo igual se paga, settleHold todavía descuenta lo que corresponda.
  return db.prepare(`UPDATE customer_credit_holds SET created_at = datetime('now', '-1 day') WHERE substr(phone, -9) = ? AND created_at > datetime('now', '-1 day')`).run(d).changes;
}

/** Reserva `amount` del saldo para una orden (la que se está pagando). */
export function holdCredit(orderName: string, phone: string, amount: number): void {
  if (!orderName || amount <= 0) return;
  db.prepare(`INSERT OR REPLACE INTO customer_credit_holds (order_name, phone, amount) VALUES (?, ?, ?)`)
    .run(orderName, phone.replace(/\D/g, ""), r2(amount));
}

/** Pago confirmado: la reserva pasa a movimiento 'uso' (negativo) y se borra. Idempotente. */
export function settleHold(orderName: string): boolean {
  if (!orderName) return false;
  const run = db.transaction(() => {
    const h = db.prepare(`SELECT phone, amount FROM customer_credit_holds WHERE order_name = ?`).get(orderName) as { phone: string; amount: number } | undefined;
    if (!h) return false;
    db.prepare(`DELETE FROM customer_credit_holds WHERE order_name = ?`).run(orderName);
    const used = Math.min(h.amount, creditBalance(h.phone));
    if (used > 0) addCreditMovement(h.phone, -used, "uso", { orderName, note: "Descuento en compra" });
    return used > 0;
  });
  return run();
}

/** Compra pagada entera con saldo: descuenta de una vez (movimiento 'uso' ligado a la
 *  orden). Atómico e idempotente: el índice único por orden impide gastar dos veces y
 *  el saldo se revisa dentro de la misma transacción. Devuelve false si ya estaba
 *  descontada o no alcanza. */
export function debitCreditForOrder(phone: string, orderName: string, amount: number): "ok" | "dup" | "insufficient" {
  const run = db.transaction((): "ok" | "dup" | "insufficient" => {
    if (db.prepare(`SELECT 1 FROM customer_credit_ledger WHERE order_name = ? AND kind = 'uso'`).get(orderName)) return "dup";
    if (creditBalance(phone) + 0.001 < amount) return "insufficient";
    addCreditMovement(phone, -amount, "uso", { orderName, note: "Compra pagada con saldo" });
    db.prepare(`DELETE FROM customer_credit_holds WHERE order_name = ?`).run(orderName);
    return "ok";
  });
  return run();
}

/** Devuelve el saldo de una compra pagada con saldo que no se pudo entregar. Una sola vez. */
export function refundCreditForOrder(orderName: string, note = "Devolución: la compra no se pudo entregar"): number {
  const run = db.transaction(() => {
    const used = db.prepare(`SELECT phone, amount FROM customer_credit_ledger WHERE order_name = ? AND kind = 'uso' AND note = 'Compra pagada con saldo'`).get(orderName) as { phone: string; amount: number } | undefined;
    if (!used) return 0;
    if (db.prepare(`SELECT 1 FROM customer_credit_ledger WHERE order_name = ? AND kind = 'ajuste' AND note LIKE 'Devolución%'`).get(orderName)) return 0;
    const back = r2(-used.amount);
    addCreditMovement(used.phone, back, "ajuste", { orderName, note });
    return back;
  });
  return run();
}

/** Usos del saldo y devoluciones recientes (historial del panel), el más nuevo primero. */
export function listCreditUses(limit = 200): { id: number; phone: string; amount: number; kind: string; orderName: string; note: string; createdAt: string }[] {
  return (db.prepare(`
    SELECT id, phone, amount, kind, COALESCE(order_name,'') AS orderName, note, created_at AS createdAt
    FROM customer_credit_ledger WHERE kind = 'uso' OR (kind = 'ajuste' AND order_name IS NOT NULL)
    ORDER BY id DESC LIMIT ?
  `).all(limit) as any[]);
}

/** Compras pagadas con saldo de un día (fecha Lima), para el historial de ventas. */
export function listCreditUsesForDate(date: string): { phone: string; amount: number; orderName: string; note: string; createdAt: string }[] {
  return (db.prepare(`
    SELECT phone, -amount AS amount, COALESCE(order_name,'') AS orderName, note, created_at AS createdAt
    FROM customer_credit_ledger
    WHERE kind = 'uso' AND amount < 0 AND date(created_at, '-5 hours') = ?
    ORDER BY id DESC
  `).all(date) as any[]);
}

/** Barrido: convierte las reservas cuya orden ya está pagada y borra las de más de 2 días sin pago. */
export function settlePaidHolds(): number {
  const holds = db.prepare(`SELECT order_name FROM customer_credit_holds`).all() as { order_name: string }[];
  let n = 0;
  for (const h of holds) {
    const paid = !!db.prepare(`
      SELECT 1 WHERE EXISTS (SELECT 1 FROM payments WHERE order_name = ? AND status = 'matched')
        OR EXISTS (SELECT 1 FROM pending_orders_log WHERE order_name = ? AND payment_confirmed = 1)
    `).get(h.order_name, h.order_name);
    if (paid && settleHold(h.order_name)) n++;
  }
  db.prepare(`DELETE FROM customer_credit_holds WHERE created_at < datetime('now', '-2 days')`).run();
  return n;
}

export function insertProrrateo(p: Omit<Prorrateo, "id" | "createdAt" | "waSentAt" | "wholesalerId" | "clientSuffix" | "batchId"> & { wholesalerId?: number | null; clientSuffix?: string; batchId?: string | null }): number {
  const info = db.prepare(`
    INSERT INTO prorrateos (phone, platform, account_email, profile_name, expires_at, days_left, price_base, period_days, amount, reason, wholesaler_id, client_suffix, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(p.phone, p.platform, p.accountEmail, p.profileName, p.expiresAt, p.daysLeft, p.priceBase, p.periodDays, p.amount, p.reason, p.wholesalerId ?? null, p.clientSuffix ?? "", p.batchId ?? null);
  return Number(info.lastInsertRowid);
}

export function getProrrateo(id: number): Prorrateo | null {
  const r = db.prepare(`SELECT * FROM prorrateos WHERE id = ?`).get(id);
  return r ? mapProrrateo(r) : null;
}

export function listProrrateos(limit = 200): Prorrateo[] {
  return (db.prepare(`SELECT * FROM prorrateos ORDER BY id DESC LIMIT ?`).all(limit) as any[]).map(mapProrrateo);
}

export function markProrrateoWaSent(id: number): void {
  db.prepare(`UPDATE prorrateos SET wa_sent_at = COALESCE(wa_sent_at, datetime('now')) WHERE id = ?`).run(id);
}

// ── Pagos con saldo que el bot no confirmó («por revisar») ──
// status: review (esperando el barrido) · manual (el dueño decide) · ok · refunded
export type CreditReview = { orderName: string; phone: string; platform: string; amount: number; status: string; createdAt: string };

export function markCreditReview(orderName: string, phone: string, platform: string, amount: number): void {
  db.prepare(`INSERT OR IGNORE INTO credit_reviews (order_name, phone, platform, amount) VALUES (?, ?, ?, ?)`).run(orderName, phone, platform, r2(amount));
}
export function setCreditReviewStatus(orderName: string, status: "review" | "manual" | "ok" | "refunded"): boolean {
  return db.prepare(`UPDATE credit_reviews SET status = ?, checked_at = datetime('now') WHERE order_name = ? AND status IN ('review','manual')`).run(status, orderName).changes > 0;
}
export function listCreditReviews(statuses: string[], olderThanMinutes = 0): CreditReview[] {
  const q = statuses.map(() => "?").join(",");
  return (db.prepare(`SELECT order_name AS orderName, phone, platform, amount, status, created_at AS createdAt FROM credit_reviews
    WHERE status IN (${q}) AND created_at <= datetime('now', '-${Math.max(0, Math.floor(olderThanMinutes))} minutes') ORDER BY created_at`).all(...statuses) as CreditReview[]);
}

export function getProrrateoBatch(batchId: string): { platform: string; result: string } | null {
  return (db.prepare(`SELECT platform, result FROM prorrateo_batches WHERE batch_id = ?`).get(batchId) as any) ?? null;
}
export function saveProrrateoBatch(batchId: string, platform: string, result: unknown): void {
  db.prepare(`INSERT INTO prorrateo_batches (batch_id, platform, result) VALUES (?, ?, ?)`).run(batchId, platform, JSON.stringify(result));
}

/** Resumen del saldo de clientes de la tienda y de mayoristas por prorrateo (indicadores del panel). */
export function creditSummary(): { delivered: number; used: number; pending: number } {
  const g = (sql: string) => (db.prepare(sql).get() as { s: number }).s || 0;
  const manual = g(`SELECT COALESCE(SUM(amount),0) AS s FROM customer_credit_ledger WHERE kind = 'ajuste' AND order_name IS NULL AND amount > 0`);
  const tienda = g(`SELECT COALESCE(SUM(amount),0) AS s FROM customer_credit_ledger WHERE kind = 'prorrateo'`);
  const mayor = g(`SELECT COALESCE(SUM(amount),0) AS s FROM prorrateos WHERE wholesaler_id IS NOT NULL`);
  const used = g(`SELECT COALESCE(-SUM(amount),0) AS s FROM customer_credit_ledger WHERE kind = 'uso' OR (kind = 'ajuste' AND order_name IS NOT NULL)`);
  const pending = g(`SELECT COALESCE(SUM(CASE WHEN t > 0 THEN t ELSE 0 END),0) AS s FROM (SELECT SUM(amount) AS t FROM customer_credit_ledger GROUP BY substr(phone, -9))`);
  return { delivered: r2(manual + tienda + mayor), used: r2(used), pending: r2(pending) };
}

/** Clientes con saldo a favor (listado «Por cliente»), el mayor primero. */
export function listCreditBalances(limit = 100): { phone: string; balance: number }[] {
  return (db.prepare(`
    SELECT MAX(phone) AS phone, ROUND(SUM(amount), 2) AS balance FROM customer_credit_ledger
    GROUP BY substr(phone, -9) HAVING SUM(amount) > 0.004 ORDER BY balance DESC LIMIT ?
  `).all(limit) as any[]);
}
