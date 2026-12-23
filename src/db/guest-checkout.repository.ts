import crypto from "crypto";
import { db } from "./db";

// ─────────────────────────────────────────────────────────────
// «COMPRA EN 1 PASO» (liordark.com, sin cuenta, solo con correo)
//
// Cada pedido hecho sin sesión deja una fila acá. El navegador recibe un
// identificador público (gid) y un secreto (token) — nunca el nombre del
// pedido (lleva el celular del cliente). Con gid + token consulta si ya
// pagó y recibe SOLO la cuenta de ESE pedido. Guardamos el token como
// hash y la IP también como hash (solo sirve para el límite de pedidos).
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS guest_checkouts (
    id          TEXT    PRIMARY KEY,
    token_hash  TEXT    NOT NULL,
    order_name  TEXT    NOT NULL,
    customer_id INTEGER NOT NULL,
    created_new INTEGER NOT NULL DEFAULT 0,
    email       TEXT    NOT NULL DEFAULT '',
    ip_hash     TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_guest_checkouts_ip    ON guest_checkouts (ip_hash, created_at);
  CREATE INDEX IF NOT EXISTS idx_guest_checkouts_email ON guest_checkouts (email, created_at);
`);

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const hashIp = (ip: string) => sha("guest-ip:" + ip).slice(0, 32);

export type GuestCheckout = { id: string; orderName: string; customerId: number; createdNew: boolean; email: string; createdAt: string };

export function createGuestCheckout(o: { orderName: string; customerId: number; createdNew: boolean; email: string; ip: string }): { gid: string; token: string } {
  const gid = crypto.randomBytes(12).toString("base64url");
  const token = crypto.randomBytes(24).toString("base64url");
  db.prepare(`INSERT INTO guest_checkouts (id, token_hash, order_name, customer_id, created_new, email, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(gid, sha(token), o.orderName, o.customerId, o.createdNew ? 1 : 0, o.email.toLowerCase(), hashIp(o.ip));
  return { gid, token };
}

/** El pedido de ese gid, solo si el token coincide (comparación en tiempo constante). */
export function findGuestCheckout(gid: string, token: string): GuestCheckout | null {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(gid) || !/^[A-Za-z0-9_-]{8,128}$/.test(token)) return null;
  const r = db.prepare(`SELECT * FROM guest_checkouts WHERE id = ?`).get(gid) as any;
  if (!r) return null;
  const a = Buffer.from(String(r.token_hash)), b = Buffer.from(sha(token));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { id: r.id, orderName: r.order_name, customerId: r.customer_id, createdNew: !!r.created_new, email: r.email, createdAt: r.created_at };
}

const UNPAID = `NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_name = g.order_name AND p.status = 'matched')
  AND NOT EXISTS (SELECT 1 FROM pending_orders_log l WHERE l.order_name = g.order_name AND l.payment_confirmed = 1)
  AND NOT EXISTS (SELECT 1 FROM ai_purchases a WHERE a.order_name = g.order_name AND a.status = 'paid')`; // Manguito Pro

/** Pedidos SIN pagar de esa IP o de ese correo en la última hora (límite anti-spam). */
export function countUnpaidGuestOrders(ip: string, email: string): { byIp: number; byEmail: number } {
  const q = (col: string, val: string) => (db.prepare(
    `SELECT COUNT(*) AS n FROM guest_checkouts g WHERE g.${col} = ? AND g.created_at >= datetime('now','-1 hour') AND ${UNPAID}`
  ).get(val) as { n: number }).n;
  return { byIp: q("ip_hash", hashIp(ip)), byEmail: q("email", email.toLowerCase()) };
}
