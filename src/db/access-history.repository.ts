import { db } from "./db";
import { phoneSearchDigits, sqlCleanPhone, phoneMatches } from "../utils/phone.util";

// ─────────────────────────────────────────────────────────────
// HISTORIAL DE CUENTAS VENCIDAS (Accesos > Historial)
//
// Cuando una cuenta vence, se copia completa (perfiles incluidos, como
// snapshot) acá y se borra de access_accounts/access_profiles — ver
// archiveExpiredAccounts(), corrida periódica desde index.ts. Es de solo
// lectura desde el panel: sirve para resolver reclamos futuros, no para
// operar cuentas activas.
// ─────────────────────────────────────────────────────────────

export type ArchivedProfile = {
  slotNumber:    number;
  profileName:   string;
  clientPhone:   string;
  renewalStatus: string;
  orderRef?:     string;
};

export type ArchivedAccount = {
  id:                 number;
  originalAccountId:  number;
  platform:           string;
  email:              string;
  password:           string;
  provider:           string;
  hasProfiles:        boolean;
  expiresAt:          string | null;
  link:               string;
  notes:              string;
  profiles:           ArchivedProfile[];
  archivedAt:         string;
};

function toArchived(row: any): ArchivedAccount {
  let profiles: ArchivedProfile[] = [];
  try { profiles = JSON.parse(row.profiles_json || "[]"); } catch { /* queda vacío */ }
  return {
    id:                row.id,
    originalAccountId: row.original_account_id,
    platform:          row.platform,
    email:             row.email,
    password:          row.password,
    provider:          row.provider ?? "",
    hasProfiles:       row.has_profiles === 1,
    expiresAt:         row.expires_at ?? null,
    link:              row.link ?? "",
    notes:             row.notes ?? "",
    profiles,
    archivedAt:        row.archived_at,
  };
}

export function listArchivedAccounts(): ArchivedAccount[] {
  return (db.prepare(`
    SELECT * FROM access_accounts_history ORDER BY archived_at DESC LIMIT 500
  `).all() as any[]).map(toArchived);
}

export type ArchivedAccountView = {
  platform:    string;
  email:       string;
  expiresAt:   string | null;
  profileName: string;
};

/**
 * Cuentas VENCIDAS de un cliente puntual — para su "Mis cuentas" en
 * liordark.com. Un mismo registro archivado puede traer perfiles de
 * VARIOS clientes (cuenta compartida) — acá se filtra para devolver solo
 * el/los perfiles de este celular, nunca los de otros. A propósito NO
 * incluye password: una cuenta vencida ya no sirve para entrar, mostrar
 * la contraseña vieja no aporta nada y sí es una exposición de más.
 */
export function listArchivedAccountsByPhone(clientPhone: string): ArchivedAccountView[] {
  const digits = clientPhone.replace(/\D/g, "");
  if (!digits) return [];
  const last9 = digits.slice(-9);

  // El pre-filtro LIKE usa solo los últimos 9 dígitos (no "digits" completo)
  // — si no, buscar con el "51" delante nunca encontraba a un cliente
  // guardado SIN el prefijo (el patrón quedaba más largo que el valor).
  const rows = db.prepare(`
    SELECT platform, email, expires_at, profiles_json
    FROM access_accounts_history
    WHERE profiles_json LIKE '%' || ? || '%'
    ORDER BY archived_at DESC LIMIT 500
  `).all(last9) as any[];

  const result: ArchivedAccountView[] = [];
  for (const row of rows) {
    let profiles: ArchivedProfile[] = [];
    try { profiles = JSON.parse(row.profiles_json || "[]"); } catch { continue; }
    for (const p of profiles) {
      // Comparación por los últimos 9 dígitos — el mismo celular puede
      // haber quedado guardado con o sin el prefijo "51" según por dónde
      // entró el dato (ver listAccountsByClientPhone, mismo caso).
      if (p.clientPhone.replace(/\D/g, "").slice(-9) === last9) {
        result.push({ platform: row.platform, email: row.email, expiresAt: row.expires_at ?? null, profileName: p.profileName });
      }
    }
  }
  return result;
}

/**
 * Busca por correo, plataforma, o teléfono de cliente (dentro del
 * snapshot de perfiles). Si el término parece celular, compara por los
 * últimos 9 dígitos (mismo criterio que listArchivedAccountsByPhone) en
 * vez de un LIKE literal — un LIKE plano solo encontraba el número si se
 * tipeaba EXACTO como quedó guardado (con o sin "51", sin espacios);
 * buscando "51 930 541 619" no encontraba a un cliente guardado como
 * "51930541619" o "930541619".
 */
export function searchArchivedAccounts(term: string): ArchivedAccount[] {
  const trimmed = term.trim();
  const digits = trimmed.replace(/\D/g, "");
  const looksLikePhone = /^\+?[\d\s().-]{6,}$/.test(trimmed) && digits.length >= 6;

  if (looksLikePhone) {
    const wanted = phoneSearchDigits(trimmed);
    const rows = db.prepare(`
      SELECT * FROM access_accounts_history
      WHERE ${sqlCleanPhone("profiles_json")} LIKE '%' || ? || '%'
      ORDER BY archived_at DESC LIMIT 500
    `).all(wanted.slice(-9)) as any[];

    return rows
      .map(toArchived)
      .filter(acc => acc.profiles.some(p => phoneMatches(p.clientPhone, wanted)))
      .slice(0, 200);
  }

  const like = `%${trimmed}%`;
  return (db.prepare(`
    SELECT * FROM access_accounts_history
    WHERE email LIKE ? OR platform LIKE ? OR profiles_json LIKE ?
    ORDER BY archived_at DESC LIMIT 200
  `).all(like, like, like) as any[]).map(toArchived);
}

/** Buscador de Accesos (por correo): las vencidas van debajo de las activas. */
export function searchArchivedByEmail(term: string): ArchivedAccount[] {
  const t = term.trim();
  if (!t) return [];
  return (db.prepare(`
    SELECT * FROM access_accounts_history WHERE email LIKE ? ORDER BY archived_at DESC LIMIT 30
  `).all("%" + t + "%") as any[]).map(toArchived);
}

/**
 * Archiva toda cuenta con expires_at < todayISO: copia cuenta + perfiles a
 * access_accounts_history (como snapshot JSON) y la borra de las tablas
 * activas. Devuelve cuántas se archivaron. Sin vencimiento (expires_at
 * NULL) nunca se toca.
 */
export function archiveExpiredAccounts(todayISO: string): number {
  // Si hay un perfil marcado "renueva" sin procesar todavía, no se archiva
  // — se le da tiempo al corte (runRenewalCutover, corre a las 6am o a
  // mano) de extenderla antes. Sin este filtro, una renovación marcada un
  // poco tarde se puede borrar entera en la próxima pasada de este job
  // (corre cada hora) antes de que el corte alcance a procesarla.
  const expired = db.prepare(`
    SELECT * FROM access_accounts
    WHERE expires_at IS NOT NULL AND expires_at < ?
      AND NOT EXISTS (
        SELECT 1 FROM access_profiles p
        WHERE p.account_id = access_accounts.id AND p.renewal_status = 'yes'
      )
      -- Ya pagada, esperando que el dueño la renueve con el proveedor (Spotify).
      AND NOT EXISTS (
        SELECT 1 FROM access_profiles p
        WHERE p.account_id = access_accounts.id AND access_accounts.activation_pending = 1
          AND p.id = access_accounts.renewal_profile_id AND p.client_phone != ''
      )
      -- Cerebro: nunca se archiva una cuenta con un cliente que todavía
      -- tiene días (su fecha propia sigue vigente) — el cerebro lo mueve antes.
      AND NOT EXISTS (
        SELECT 1 FROM access_profiles p
        WHERE p.account_id = access_accounts.id AND (p.client_phone != '' OR p.wholesaler_id IS NOT NULL)
          AND p.expires_override IS NOT NULL AND p.expires_override >= ?
      )
  `).all(todayISO, todayISO) as any[];

  if (expired.length === 0) return 0;

  const getProfiles   = db.prepare(`SELECT * FROM access_profiles WHERE account_id = ? ORDER BY slot_number ASC`);
  const insertHistory  = db.prepare(`
    INSERT INTO access_accounts_history
      (original_account_id, platform, email, password, provider, has_profiles, expires_at, link, notes, profiles_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deleteProfiles = db.prepare(`DELETE FROM access_profiles WHERE account_id = ?`);
  const deleteAccount  = db.prepare(`DELETE FROM access_accounts WHERE id = ?`);

  const run = db.transaction((accounts: any[]) => {
    for (const acc of accounts) {
      const profiles: ArchivedProfile[] = (getProfiles.all(acc.id) as any[]).map(p => ({
        slotNumber:    p.slot_number,
        profileName:   p.profile_name,
        clientPhone:   p.client_phone,
        renewalStatus: p.renewal_status,
        orderRef:      p.order_ref || "",
      }));
      insertHistory.run(
        acc.id, acc.platform, acc.email, acc.password, acc.provider,
        acc.has_profiles, acc.expires_at, acc.link, acc.notes, JSON.stringify(profiles)
      );
      deleteProfiles.run(acc.id);
      deleteAccount.run(acc.id);
    }
  });
  run(expired);

  return expired.length;
}

/** Productos de combos del cliente (sobreviven al archivo): orderRef → plataformas. */
export function listComboMembersByPhone(clientPhone: string): Map<string, string[]> {
  const last9 = clientPhone.replace(/\D/g, "").slice(-9);
  const out = new Map<string, string[]>();
  if (!last9) return out;
  const rows = db.prepare(`SELECT order_ref, platform FROM combo_members WHERE phone_last9 = ? ORDER BY id`).all(last9) as { order_ref: string; platform: string }[];
  for (const r of rows) {
    const l = out.get(r.order_ref) ?? [];
    l.push(r.platform);
    out.set(r.order_ref, l);
  }
  return out;
}
