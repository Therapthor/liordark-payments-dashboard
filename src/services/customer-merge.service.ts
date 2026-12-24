import { db } from "../db/db";
import { findCustomerById, markCustomerEmailVerified, type Customer } from "../db/customer.repository";
import { isInternalPhone } from "../utils/phone.util";
import { emailHash } from "./email.service";
import { addressRecentlySuppressed } from "./resend-webhook.service";

// ─────────────────────────────────────────────────────────────
// UNIR REGISTROS DE CLIENTE
//
// Caso real: un cliente antiguo (registro ligado a su CELULAR, con otro correo
// o con un correo que Resend bloquea) entra con un correo NUEVO y se le crea
// un registro aparte «solo correo» (celular interno 000…). Sus cuentas de
// streaming cuelgan del celular real, así que no las ve.
//
// mergeCustomers(keepId, dropId): el que se queda es el de celular REAL; el que
// se va es el «solo correo». Todo lo que colgaba del celular interno (o del id
// del registro que se va) pasa al registro que se queda; el correo verificado
// del que se va pasa al que se queda; y el que se va se borra (queda un
// respaldo en customers_merged). Todo en una transacción: o se une todo o nada.
// ─────────────────────────────────────────────────────────────

/** Columnas de celular del cliente (tabla → columna). Si se crea una tabla nueva con celular, agregarla aquí. */
export const PHONE_COLUMNS: { table: string; column: string; unique?: boolean }[] = [
  { table: "access_profiles", column: "client_phone" },
  { table: "pending_orders_log", column: "phone" },
  { table: "renewals_log", column: "phone" },
  { table: "renewal_history_log", column: "client_phone" },
  { table: "canva_orders_log", column: "phone" },
  { table: "customer_notifications", column: "client_phone" },
  { table: "code_links", column: "client_phone" },
  { table: "code_requests", column: "client_phone", unique: true }, // UNIQUE(client_phone, account_id)
  { table: "code_searches", column: "client_phone" },
  { table: "manual_account_overrides", column: "client_phone" },
  { table: "pending_account_assignments", column: "client_phone" },
  { table: "profile_release_log", column: "client_phone" },
  { table: "renewal_pay_links", column: "client_phone" },
  { table: "sms_reminder_log", column: "client_phone" },
  { table: "sms_renewal_links", column: "phone" },
  { table: "support_chats", column: "client_phone" },
  { table: "support_tickets", column: "client_phone" },
  { table: "sale_links", column: "phone" },
  { table: "course_purchases", column: "phone" },
  { table: "course_wholesale_claims", column: "phone" },
  { table: "wholesale_full_account_orders", column: "end_client_phone" },
  { table: "security_events", column: "phone" },
  { table: "registration_log", column: "phone" },
  { table: "login_unlock_requests", column: "phone" },
];

/** Tablas con customer_id del registro (tabla → columna). `mode` dice qué hacer si la clave ya existe en el que se queda. */
export const ID_COLUMNS: { table: string; column: string; mode: "move" | "move-or-drop" | "wallet" | "keep-first" | "review" | "delete" }[] = [
  { table: "ai_conversations", column: "customer_id", mode: "move" },
  { table: "ai_purchases", column: "customer_id", mode: "move" },
  { table: "ai_keys", column: "customer_id", mode: "move" },          // ventas de mayoristas por correo
  { table: "live_pass_orders", column: "customer_id", mode: "move" },  // ingreso prioritario a directos (pase de por vida)
  { table: "ai_shares", column: "customer_id", mode: "move" },
  { table: "ai_uploads", column: "customer_id", mode: "move" },
  { table: "ai_usage", column: "customer_id", mode: "move" },
  { table: "ai_media", column: "customer_id", mode: "move" },
  { table: "ai_support_chats", column: "customer_id", mode: "move" },
  { table: "ai_wallets", column: "customer_id", mode: "wallet" },        // créditos: se suman
  { table: "ai_customer_state", column: "customer_id", mode: "keep-first" }, // memoria: queda la del que se queda
  { table: "course_purchases", column: "customer_id", mode: "move-or-drop" },
  { table: "course_progress", column: "customer_id", mode: "move-or-drop" },
  { table: "course_unlocks", column: "customer_id", mode: "move-or-drop" },
  { table: "course_downloads", column: "customer_id", mode: "move-or-drop" },
  { table: "course_coupons", column: "customer_id", mode: "move-or-drop" },
  { table: "course_wholesale_claims", column: "customer_id", mode: "move-or-drop" },
  { table: "pin_links", column: "customer_id", mode: "move-or-drop" },
  { table: "sale_links", column: "customer_id", mode: "move" },
  { table: "store_web_orders", column: "customer_id", mode: "move" },
  { table: "store_reviews", column: "customer_id", mode: "review" },     // una reseña por cliente
  { table: "email_codes", column: "customer_id", mode: "delete" },       // códigos pendientes del que se va
];

const last9 = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-9);

function tableColumns(table: string): Set<string> | null {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.length ? new Set(rows.map(r => r.name)) : null; // null = la tabla no existe
}

/** ¿Resend bloqueó o rebotó esa dirección (30 días), o la rechazó por inválida? Por huella: sin direcciones en la base. */
export function emailIsDead(email: string): boolean {
  const h = emailHash(email);
  if (!h) return false;
  if (addressRecentlySuppressed(h)) return true;
  return !!db.prepare(`
    SELECT 1 FROM email_log WHERE to_hash = ? AND ok = 0 AND reason LIKE 'rejected:validation%' AND created_at >= datetime('now', '-30 days') LIMIT 1
  `).get(h);
}

export type MergeError = { ok: false; status: number; message: string };
export type MergeOk = { ok: true; keep: Customer; moved: number };

/** ¿Estos dos registros se pueden unir (uno de celular real, el otro solo correo)? Devuelve quién es quién. */
export function mergePair(aId: number, bId: number): { ok: true; keep: Customer; drop: Customer } | MergeError {
  const a = findCustomerById(aId), b = findCustomerById(bId);
  if (!a || !b) return { ok: false, status: 404, message: "No se encontró uno de los registros." };
  if (a.id === b.id) return { ok: false, status: 400, message: "Elige otro registro: no se puede unir consigo mismo." };
  const ai = isInternalPhone(a.phone), bi = isInternalPhone(b.phone);
  if (ai && bi) return { ok: false, status: 400, message: "Los dos son «solo correo»: no hay un celular real al cual unirlos." };
  if (!ai && !bi) return { ok: false, status: 400, message: "Los dos tienen celular real: son clientes distintos y no se unen desde aquí." };
  return ai ? { ok: true, keep: b, drop: a } : { ok: true, keep: a, drop: b };
}

/** Cuántas filas cuelgan de un registro, por tema (para mostrar «esto se mueve» antes de confirmar). */
export function mergeSummary(customerId: number): { accounts: number; history: number; tickets: number; notifications: number; other: number; total: number } {
  const c = findCustomerById(customerId);
  const out = { accounts: 0, history: 0, tickets: 0, notifications: 0, other: 0, total: 0 };
  if (!c) return out;
  const tail = last9(c.phone);
  const count = (sql: string, ...p: unknown[]) => { try { return (db.prepare(sql).get(...p) as { n: number }).n; } catch { return 0; } };
  out.accounts = count(`SELECT COUNT(*) AS n FROM access_profiles WHERE substr(client_phone, -9) = ?`, tail);
  out.history = count(`SELECT COUNT(*) AS n FROM pending_orders_log WHERE substr(phone, -9) = ?`, tail)
    + count(`SELECT COUNT(*) AS n FROM renewals_log WHERE substr(phone, -9) = ?`, tail);
  out.tickets = count(`SELECT COUNT(*) AS n FROM support_tickets WHERE substr(client_phone, -9) = ?`, tail)
    + count(`SELECT COUNT(*) AS n FROM support_chats WHERE substr(client_phone, -9) = ?`, tail);
  out.notifications = count(`SELECT COUNT(*) AS n FROM customer_notifications WHERE substr(client_phone, -9) = ?`, tail);
  for (const t of ["ai_purchases", "ai_conversations", "store_web_orders", "sale_links", "course_purchases", "store_reviews"]) {
    out.other += count(`SELECT COUNT(*) AS n FROM ${t} WHERE customer_id = ?`, customerId);
  }
  out.total = out.accounts + out.history + out.tickets + out.notifications + out.other;
  return out;
}

/**
 * Une `dropId` («solo correo») dentro de `keepId` (celular real). Transacción: si algo falla no se mueve nada.
 * Devuelve el registro que queda y cuántas filas se movieron (sin datos personales).
 */
export function mergeCustomers(keepId: number, dropId: number, opts: { bothMail?: boolean } = {}): MergeOk | MergeError {
  // bothMail: los dos son «solo correo» y el que se va tenía el correo mal escrito (ver email-fix.service.ts).
  const a = findCustomerById(keepId), b = findCustomerById(dropId);
  const pair = opts.bothMail && a && b && a.id !== b.id && isInternalPhone(a.phone) && isInternalPhone(b.phone)
    ? { ok: true as const, keep: a, drop: b } : mergePair(keepId, dropId);
  if (!pair.ok) return pair;
  if (pair.keep.id !== keepId) return { ok: false, status: 400, message: "El registro que se queda debe ser el del celular real." };
  const { keep, drop } = pair;

  db.exec(`
    CREATE TABLE IF NOT EXISTS customers_merged (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      merged_into INTEGER NOT NULL,
      row_json    TEXT    NOT NULL,
      merged_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const dropTail = last9(drop.phone);
  const keepPhone = keep.phone;
  let moved = 0;

  const run = db.transaction(() => {
    const dropRow = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(drop.id) as Record<string, unknown>;

    // 1) Celular: todo lo que colgaba del celular interno pasa al celular real.
    for (const { table, column, unique } of PHONE_COLUMNS) {
      const cols = tableColumns(table);
      if (!cols || !cols.has(column)) continue;
      const verb = unique ? "UPDATE OR IGNORE" : "UPDATE";
      moved += db.prepare(`${verb} ${table} SET ${column} = ? WHERE substr(${column}, -9) = ?`).run(keepPhone, dropTail).changes;
      // Lo que no pudo pasar (ya existía igual en el que se queda) se descarta.
      if (unique) db.prepare(`DELETE FROM ${table} WHERE substr(${column}, -9) = ?`).run(dropTail);
    }
    // Cuentas vencidas guardadas como texto (snapshot de perfiles) dentro del historial de Accesos.
    if (tableColumns("access_accounts_history")) {
      moved += db.prepare(`UPDATE access_accounts_history SET profiles_json = REPLACE(profiles_json, ?, ?) WHERE profiles_json LIKE ?`)
        .run(`"${drop.phone}"`, `"${keepPhone}"`, `%"${drop.phone}"%`).changes;
    }

    // 2) Identificador del registro (Manguito Pro, curso, enlaces, reseñas…).
    for (const { table, column, mode } of ID_COLUMNS) {
      const cols = tableColumns(table);
      if (!cols || !cols.has(column)) continue;
      if (mode === "move") {
        moved += db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep.id, drop.id).changes;
      } else if (mode === "move-or-drop") {
        moved += db.prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep.id, drop.id).changes;
        db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(drop.id);
      } else if (mode === "wallet") {
        const mine = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(keep.id);
        if (mine) {
          db.prepare(`UPDATE ${table} SET credits_usd = credits_usd + COALESCE((SELECT credits_usd FROM ${table} WHERE ${column} = ?), 0),
            images = images + COALESCE((SELECT images FROM ${table} WHERE ${column} = ?), 0) WHERE ${column} = ?`).run(drop.id, drop.id, keep.id);
          db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(drop.id);
        } else {
          moved += db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep.id, drop.id).changes;
        }
      } else if (mode === "keep-first") {
        const mine = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(keep.id);
        if (mine) db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(drop.id);
        else moved += db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep.id, drop.id).changes;
      } else if (mode === "review") {
        const mine = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(keep.id);
        // Una reseña por cliente: si los dos tenían, la del que se va queda sin dueño (no se pierde).
        moved += db.prepare(`UPDATE ${table} SET ${column} = ${mine ? "NULL" : "?"} WHERE ${column} = ?`).run(...(mine ? [drop.id] : [keep.id, drop.id])).changes;
      } else {
        db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(drop.id);
      }
    }

    // 3) Respaldo y baja del registro «solo correo».
    db.prepare(`INSERT INTO customers_merged (merged_into, row_json) VALUES (?, ?)`).run(keep.id, JSON.stringify(dropRow));
    db.prepare(`DELETE FROM customers WHERE id = ?`).run(drop.id);

    // 4) El correo verificado del que se va pasa al que se queda (reemplaza al anterior).
    if (drop.email && drop.emailVerified) {
      markCustomerEmailVerified(keep.id, drop.email);
    } else if (drop.email && !keep.email) {
      db.prepare(`UPDATE customers SET email = ? WHERE id = ?`).run(drop.email, keep.id);
    }
    if (!drop.isGuest) db.prepare(`UPDATE customers SET is_guest = 0 WHERE id = ?`).run(keep.id);
  });
  run();

  // Sin datos personales: solo números de registro y cuántas filas pasaron.
  console.log(`👥 Registros unidos: #${drop.id} → #${keep.id} (${moved} filas movidas)`);
  return { ok: true, keep: findCustomerById(keep.id) as Customer, moved };
}
