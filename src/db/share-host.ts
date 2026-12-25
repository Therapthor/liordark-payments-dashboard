import { db } from "./db";
import { limaToday, daysBetweenISO } from "./brain-platforms";
import { fitInfo } from "./best-fit";

// ─────────────────────────────────────────────────────────────
// CLIENTES DE POCOS DÍAS (regla del dueño): a quien le quedan ≤ 5 días no se
// le gasta un lugar de una cuenta larga. Comparte el perfil de otro cliente
// hasta que termine. La usan el cerebro (mudanzas) y «Pendientes de cuenta
// nueva» (al subir stock).
// ─────────────────────────────────────────────────────────────

/** Le quedan estos días o menos: es un cliente de pocos días. */
export const SHARE_MAX_DAYS = 5;
/** A un cliente de pocos días no se le da lugar propio donde sobren más días que estos. */
export const SHORT_MAX_EXTRA_DAYS = 5;

export type ShareHost = { profileId: number; accountId: number; email: string; name: string; pin: string; expiresAt: string | null };

/** Perfil OCUPADO que puede compartirse hasta `clientDate`: su dueño sigue al menos
 *  hasta esa fecha y nadie más lo comparte. Primero cuentas usadas y donde menos sobra. */
export function findShareHost(platform: string, clientDate: string, clientPhone: string): ShareHost | null {
  const today = limaToday();
  const rows = db.prepare(`
    SELECT h.id AS profileId, a.id AS accountId, a.email AS email, h.profile_name AS name, h.pin AS pin, a.expires_at AS expiresAt,
           COALESCE(h.expires_override, a.expires_at) AS hostDate
    FROM access_profiles h JOIN access_accounts a ON a.id = h.account_id
    WHERE a.platform = @platform AND a.has_profiles = 1 AND a.sale_paused = 0 AND a.removed_profiles = '[]'
      AND NOT (a.brain_action = 'drop' AND a.brain_action_for = a.expires_at)
      AND a.expires_at >= @date AND a.expires_at > @today
      AND h.client_phone != '' AND h.client_phone != @phone AND h.shared_of IS NULL
      AND COALESCE(h.expires_override, a.expires_at) >= @date
      AND NOT EXISTS (SELECT 1 FROM access_profiles s WHERE s.shared_of = h.id)
  `).all({ platform: platform.trim().toUpperCase(), date: clientDate, today, phone: clientPhone }) as (ShareHost & { hostDate: string })[];
  const key = (r: ShareHost & { hostDate: string }) => {
    const f = fitInfo(platform, { accountId: r.accountId, providerDate: r.expiresAt, inUse: true }, clientDate, today);
    return [f.isNew ? 1 : 0, Math.max(0, f.excessDays ?? 0), daysBetweenISO(clientDate, r.hostDate), r.profileId];
  };
  const best = rows.map(r => ({ r, k: key(r) })).sort((a, b) => a.k.map((v, i) => v - b.k[i]).find(d => d !== 0) ?? 0)[0];
  return best ? best.r : null;
}

/** Agrega al cliente compartiendo el perfil del anfitrión (no ocupa lugar; la fila se borra sola al vencer). */
export function addSharedClient(host: ShareHost, c: { clientPhone: string; wholesalerId: number | null; expiresAt: string; fromEmail: string }): number {
  const slot = (db.prepare(`SELECT COALESCE(MAX(slot_number), 99) + 1 AS n FROM access_profiles WHERE account_id = ? AND slot_number >= 100`).get(host.accountId) as { n: number }).n;
  const r = db.prepare(`
    INSERT INTO access_profiles (account_id, slot_number, profile_name, pin, client_phone, order_ref, wholesaler_id, seen_by_wholesaler,
      expires_override, moved_at, replaced_from, replaced_at, replaced_by, shared_of)
    VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, datetime('now'), ?, datetime('now'), 'cerebro', ?)
  `).run(host.accountId, slot, host.name, host.pin, c.clientPhone, c.wholesalerId, c.wholesalerId === null ? 1 : 0, c.expiresAt, c.fromEmail || null, host.profileId);
  return Number(r.lastInsertRowid);
}
