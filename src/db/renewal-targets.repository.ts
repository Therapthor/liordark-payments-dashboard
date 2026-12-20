import { db } from "./db";
import { payWindowLeftMs } from "../services/pay-window.service";

// ─────────────────────────────────────────────────────────────
// A QUÉ CUENTA VA CADA RENOVACIÓN
//
// Un cliente puede tener varias cuentas de la misma plataforma (p. ej. 6
// Crunchyroll). Antes la renovación pagada caía en la «primera» que
// encontraba la base de datos —a veces una que vencía meses después— y la
// que de verdad estaba por vencer se cortaba aunque el cliente había pagado.
// Ahora la orden guarda el perfil exacto que eligió el cliente; si no hay
// (bot por WhatsApp, link de SMS), se usa la que vence primero.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS renewal_order_targets (
    order_name  TEXT PRIMARY KEY,
    profile_id  INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Hora en que se reservó el monto de cada renovación (para decir cuánto le queda al cliente).
db.exec(`
  CREATE TABLE IF NOT EXISTS renewal_order_times (
    order_name TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

export function markRenewalOrderTime(orderName: string): void {
  if (!orderName) return;
  db.prepare(`INSERT OR IGNORE INTO renewal_order_times (order_name) VALUES (?)`).run(orderName);
}

/** Milisegundos que le quedan al monto de esa renovación (null si no se conoce). */
export function renewalOrderWindowMs(orderName: string): number | null {
  const r = db.prepare(`SELECT created_at FROM renewal_order_times WHERE order_name = ?`).get(orderName) as { created_at: string } | undefined;
  return r ? payWindowLeftMs(r.created_at) : null;
}

function last9(phone: string): string {
  return String(phone || "").replace(/\D/g, "").slice(-9);
}

export type RenewalCandidate = {
  profileId:   number;
  platform:    string;
  email:       string;
  profileName: string;
  clientPhone: string;
  expiresAt:   string | null;
};

/** Perfiles (no de combo) de ese celular en esa plataforma, el que vence primero arriba. */
export function renewalCandidates(phone: string, platform: string): RenewalCandidate[] {
  const d9 = last9(phone);
  if (d9.length < 9 || !String(platform || "").trim()) return [];
  const rows = db.prepare(`
    SELECT p.id AS profileId, a.platform AS platform, a.email AS email, COALESCE(p.profile_name, '') AS profileName,
           p.client_phone AS clientPhone, COALESCE(p.expires_override, a.expires_at) AS expiresAt
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id
    WHERE UPPER(TRIM(a.platform)) = UPPER(TRIM(?)) AND p.client_phone != ''
      AND COALESCE(p.order_ref, '') NOT LIKE 'combo:%'
      AND p.wholesaler_id IS NULL -- lo de un mayorista lo renueva solo el mayorista, desde su panel
  `).all(platform) as RenewalCandidate[];
  return rows
    .filter(r => last9(r.clientPhone) === d9)
    .sort((a, b) => String(a.expiresAt || "9999").localeCompare(String(b.expiresAt || "9999")) || a.profileId - b.profileId);
}

/** Perfil a renovar: el que eligió (correo de la cuenta y, si hace falta, el
 *  perfil); si no se indicó o ya no está, el que vence primero. */
export function pickRenewalProfile(phone: string, platform: string, accountEmail?: string, profileName?: string): RenewalCandidate | null {
  const all = renewalCandidates(phone, platform);
  if (all.length === 0) return null;
  const em = String(accountEmail || "").trim().toLowerCase();
  if (em) {
    const sameAccount = all.filter(c => String(c.email).trim().toLowerCase() === em);
    const pn = String(profileName || "").trim().toLowerCase();
    const exact = pn ? sameAccount.find(c => c.profileName.trim().toLowerCase() === pn) : undefined;
    if (exact) return exact;
    if (sameAccount.length > 0) return sameAccount[0]!;
  }
  return all[0]!;
}

export function setRenewalTarget(orderName: string, profileId: number): void {
  if (!orderName || !Number.isInteger(profileId)) return;
  db.prepare(`INSERT OR REPLACE INTO renewal_order_targets (order_name, profile_id) VALUES (?, ?)`).run(orderName, profileId);
}

/** Perfil guardado para esa orden, solo si sigue siendo de ese celular. */
export function renewalTargetFor(orderName: string, phone: string): number | null {
  const row = db.prepare(`
    SELECT t.profile_id AS id, p.client_phone AS cp
    FROM renewal_order_targets t JOIN access_profiles p ON p.id = t.profile_id
    WHERE t.order_name = ?
  `).get(orderName) as { id: number; cp: string } | undefined;
  if (!row || last9(row.cp) !== last9(phone)) return null;
  return row.id;
}
