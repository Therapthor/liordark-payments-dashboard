import crypto from "crypto";
import { db } from "./db";
import { env } from "../config/env";

// ─────────────────────────────────────────────────────────────
// «PEDIR QUE ME DESBLOQUEEN» — pedidos de clientes bloqueados que el dueño
// aprueba o rechaza a mano desde el panel. De la IP solo se guarda un hash.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS login_unlock_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    phone      TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    ip_hash    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_unlock_requests_phone ON login_unlock_requests(phone, status);
  CREATE INDEX IF NOT EXISTS idx_unlock_requests_ip    ON login_unlock_requests(ip_hash, created_at);
`);

export type UnlockRequest = { id: number; phone: string; note: string; status: "pending" | "approved" | "rejected"; createdAt: string; decidedAt: string | null };

const last9 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-9);
export const unlockIpHash = (ip: string) => crypto.createHmac("sha256", env.SESSION_SECRET).update("unlockip|" + (ip || "?")).digest("hex").slice(0, 32);

function map(r: any): UnlockRequest {
  return { id: r.id, phone: r.phone, note: r.note, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at };
}

export function hasPendingUnlockRequest(phone: string): boolean {
  return !!db.prepare(`SELECT 1 FROM login_unlock_requests WHERE phone = ? AND status = 'pending'`).get(last9(phone));
}

export function countUnlockRequestsFromIp(ipHash: string, hours = 24): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM login_unlock_requests WHERE ip_hash = ? AND created_at > datetime('now', ?)`)
    .get(ipHash, `-${hours} hours`) as { n: number }).n;
}

export function createUnlockRequest(phone: string, note: string, ipHash: string): number {
  return Number(db.prepare(`INSERT INTO login_unlock_requests (phone, note, ip_hash) VALUES (?, ?, ?)`).run(last9(phone), note, ipHash).lastInsertRowid);
}

export function listUnlockRequests(pendingOnly: boolean, limit = 200): UnlockRequest[] {
  const rows = pendingOnly
    ? db.prepare(`SELECT * FROM login_unlock_requests WHERE status = 'pending' ORDER BY id DESC LIMIT ?`).all(limit)
    : db.prepare(`SELECT * FROM login_unlock_requests ORDER BY id DESC LIMIT ?`).all(limit);
  return (rows as any[]).map(map);
}

export function getUnlockRequest(id: number): UnlockRequest | null {
  const r = db.prepare(`SELECT * FROM login_unlock_requests WHERE id = ?`).get(id);
  return r ? map(r) : null;
}

/** Pasa de pendiente a aprobado/rechazado (una sola vez). */
export function decideUnlockRequest(id: number, status: "approved" | "rejected"): boolean {
  return db.prepare(`UPDATE login_unlock_requests SET status = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending'`).run(status, id).changes === 1;
}

export function cleanOldUnlockRequests(): void {
  db.prepare(`DELETE FROM login_unlock_requests WHERE created_at < datetime('now', '-90 days')`).run();
}
