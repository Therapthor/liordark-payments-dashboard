import { randomInt } from "crypto";
import { db, ensureColumn } from "./db";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — keys de mayoristas. El mayorista compra una key con su
// saldo y se la da a su cliente; el cliente entra en liordark.com/manguito/
// con esa key (sin cuenta en la tienda). Para el chat, cada key es un
// «cliente» con id NEGATIVO (-id de la key): así usa las mismas tablas de
// Manguito (saldo, conversaciones, memoria) sin chocar con los clientes de
// la tienda. Cambiar la key no cambia el id: el historial sigue.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_keys (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    wholesaler_id INTEGER NOT NULL,
    key           TEXT    NOT NULL UNIQUE,
    label         TEXT    NOT NULL DEFAULT '',
    status        TEXT    NOT NULL DEFAULT 'active', -- active | off (dada de baja)
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_keys_wholesaler ON ai_keys(wholesaler_id);
`);
// Qué le vendió el mayorista: hoy solo créditos (el plan mensual se retiró y pasó a créditos).
{
  const cols = (db.prepare(`PRAGMA table_info(ai_keys)`).all() as { name: string }[]).map(c => c.name);
  if (!cols.includes("mode")) db.exec(`ALTER TABLE ai_keys ADD COLUMN mode TEXT NOT NULL DEFAULT 'plan'`); // plan | credits
}

// Keys del dueño (vendidas directo, no por un mayorista): wholesaler_id = 0.
// sale_soles = lo cobrado (solo registro); phone = celular opcional del cliente
// (para que «retirar acceso» por celular también bloquee su key).
ensureColumn("ai_keys", "sale_soles", "sale_soles TEXT NOT NULL DEFAULT ''");
ensureColumn("ai_keys", "phone", "phone TEXT NOT NULL DEFAULT ''");
// Desde dic-2026 el mayorista vende con el CORREO de su cliente: customer_id > 0 = cliente de la
// tienda que recibe el saldo (entra con su correo). Esas filas no usan su key ni sirven para entrar con ella.
ensureColumn("ai_keys", "customer_id", "customer_id INTEGER NOT NULL DEFAULT 0");
ensureColumn("ai_keys", "email", "email TEXT NOT NULL DEFAULT ''");
// Acceso retirado a Manguito Pro. identity = id de cliente (>0) o de key (<0).
// Las conversaciones y el saldo se conservan; restaurar lo deja como estaba.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_access_blocks (
    identity   INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

export const ADMIN_OWNER = 0;

export type AiKey = {
  id: number; wholesalerId: number; key: string; label: string; status: "active" | "off"; mode: "plan" | "credits";
  createdAt: string; updatedAt: string; lastLoginAt: string | null; saleSoles: string; phone: string;
  customerId: number; email: string;
};
const COLS = `id, wholesaler_id AS wholesalerId, key, label, status, mode, created_at AS createdAt, updated_at AS updatedAt, last_login_at AS lastLoginAt, sale_soles AS saleSoles, phone, customer_id AS customerId, email`;

/** El cliente que usa esta fila: el de la tienda (venta por correo) o el propio de la key. */
export const keyUser = (k: AiKey): number => (k.customerId > 0 ? k.customerId : keyIdentity(k.id));

/** Id que usa el chat para esta key (negativo: nunca choca con un cliente). */
export const keyIdentity = (keyId: number): number => -keyId;

// Sin 0/O/1/I/L para que no se confundan al copiarla a mano.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function randomKey(): string {
  const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `MANGO-${part()}-${part()}-${part()}`;
}

/** Lo que escribió el cliente → formato MANGO-XXXX-XXXX-XXXX (o "" si no sirve). */
export function normalizeKey(raw: unknown): string {
  let s = String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.startsWith("MANGO")) s = s.slice(5);
  if (s.length !== 12) return "";
  return `MANGO-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export function getKey(id: number): AiKey | null {
  return (db.prepare(`SELECT ${COLS} FROM ai_keys WHERE id = ?`).get(id) as AiKey | undefined) ?? null;
}

export function findKey(key: string): AiKey | null {
  if (!key) return null;
  return (db.prepare(`SELECT ${COLS} FROM ai_keys WHERE key = ?`).get(key) as AiKey | undefined) ?? null;
}

export function listKeys(wholesalerId: number): AiKey[] {
  return db.prepare(`SELECT ${COLS} FROM ai_keys WHERE wholesaler_id = ? ORDER BY id DESC`).all(wholesalerId) as AiKey[];
}

export function findKeyByCustomer(wholesalerId: number, customerId: number): AiKey | null {
  return (db.prepare(`SELECT ${COLS} FROM ai_keys WHERE wholesaler_id = ? AND customer_id = ? ORDER BY id LIMIT 1`).get(wholesalerId, customerId) as AiKey | undefined) ?? null;
}
export function setKeyCustomer(id: number, customerId: number, email: string): void {
  db.prepare(`UPDATE ai_keys SET customer_id = ?, email = ?, updated_at = datetime('now') WHERE id = ?`).run(customerId, email, id);
}

export function listAdminKeys(): AiKey[] { return listKeys(ADMIN_OWNER); }

export function isBlocked(identity: number): boolean {
  return !!db.prepare(`SELECT 1 FROM ai_access_blocks WHERE identity = ?`).get(identity);
}
export function setBlocked(identity: number, blocked: boolean): void {
  if (blocked) db.prepare(`INSERT OR IGNORE INTO ai_access_blocks (identity) VALUES (?)`).run(identity);
  else db.prepare(`DELETE FROM ai_access_blocks WHERE identity = ?`).run(identity);
}
export function blockedIdentities(): number[] {
  return (db.prepare(`SELECT identity FROM ai_access_blocks ORDER BY created_at DESC`).all() as { identity: number }[]).map(r => r.identity);
}
export function keysByPhone(phone: string): AiKey[] {
  if (!phone) return [];
  return db.prepare(`SELECT ${COLS} FROM ai_keys WHERE phone = ?`).all(phone) as AiKey[];
}
export function setKeyMeta(id: number, saleSoles: string, phone: string): void {
  db.prepare(`UPDATE ai_keys SET sale_soles = ?, phone = ? WHERE id = ?`).run(saleSoles, phone, id);
}

export function createKey(wholesalerId: number, label: string): AiKey {
  for (let i = 0; i < 5; i++) {
    try {
      const r = db.prepare(`INSERT INTO ai_keys (wholesaler_id, key, label, mode) VALUES (?, ?, ?, 'credits')`).run(wholesalerId, randomKey(), label);
      return getKey(Number(r.lastInsertRowid))!;
    } catch (err: any) {
      if (!/UNIQUE/i.test(String(err?.message))) throw err;
    }
  }
  throw new Error("No se pudo crear la key.");
}

/** Key nueva para el mismo cliente: la anterior deja de servir; el historial sigue. */
export function rotateKey(id: number): AiKey | null {
  for (let i = 0; i < 5; i++) {
    try {
      db.prepare(`UPDATE ai_keys SET key = ?, updated_at = datetime('now') WHERE id = ?`).run(randomKey(), id);
      return getKey(id);
    } catch (err: any) {
      if (!/UNIQUE/i.test(String(err?.message))) throw err;
    }
  }
  return null;
}

export function setKeyStatus(id: number, status: "active" | "off"): void {
  db.prepare(`UPDATE ai_keys SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, id);
}

export function setKeyMode(id: number, mode: "plan" | "credits"): void {
  db.prepare(`UPDATE ai_keys SET mode = ?, updated_at = datetime('now') WHERE id = ?`).run(mode, id);
}

export function setKeyLabel(id: number, label: string): void {
  db.prepare(`UPDATE ai_keys SET label = ?, updated_at = datetime('now') WHERE id = ?`).run(label, id);
}

export function touchKeyLogin(id: number): void {
  db.prepare(`UPDATE ai_keys SET last_login_at = datetime('now') WHERE id = ?`).run(id);
}

/** Para el panel: «🔑 Nombre · mayorista». */
export function keyDisplay(id: number): string {
  const r = db.prepare(`
    SELECT COALESCE(NULLIF(k.label, ''), k.email) AS label, COALESCE(NULLIF(w.display_name, ''), w.phone, '') AS seller
    FROM ai_keys k LEFT JOIN wholesalers w ON w.id = k.wholesaler_id WHERE k.id = ?
  `).get(id) as { label: string; seller: string } | undefined;
  if (!r) return `🔑 Key #${id}`;
  return `🔑 ${r.label || "Key #" + id}${r.seller ? " · " + r.seller : ""}`;
}
