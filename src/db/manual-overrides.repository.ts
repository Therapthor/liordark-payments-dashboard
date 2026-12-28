import { db } from "./db";
import { phoneSearchDigits, sqlCleanPhone } from "../utils/phone.util";

// ─────────────────────────────────────────────────────────────
// REEMPLAZOS MANUALES DE SOPORTE — garantía puntual que el cliente ve en
// "Mis cuentas" (o el mayorista en "Clientes") hasta que vence, SIN pasar
// por el inventario de Accesos: no es una cuenta real del pool, no la
// vende nadie más, no aparece en Accesos. Exclusivo del flujo de Soporte
// — ver access.repository.ts (replaceClientAccountManual) y
// wholesaler.routes.ts / support.routes.ts.
// ─────────────────────────────────────────────────────────────

export type ManualAccountOverride = {
  id:           number;
  clientPhone:  string;
  wholesalerId: number | null; // null = cliente retail de liordark.com
  platform:     string;
  email:        string;
  password:     string;
  profileName:  string;
  provider:     string;
  expiresAt:    string | null;
  createdAt:    string;
  replacedFrom: string;
};

function last9(phone: string): string {
  return phone.replace(/\D/g, "").slice(-9);
}

function toOverride(row: any): ManualAccountOverride {
  return {
    id:           row.id,
    clientPhone:  row.client_phone,
    wholesalerId: row.wholesaler_id,
    platform:     row.platform,
    email:        row.email,
    password:     row.password,
    profileName:  row.profile_name ?? "",
    provider:     row.provider ?? "",
    expiresAt:    row.expires_at,
    createdAt:    row.created_at,
    replacedFrom: row.replaced_from ?? "",
  };
}

export function createManualOverride(params: {
  clientPhone: string; wholesalerId: number | null; platform: string;
  email: string; password: string; profileName: string; provider: string; expiresAt: string | null;
  replacedFrom?: string;
}): ManualAccountOverride {
  const digits = params.clientPhone.replace(/\D/g, "");
  const info = db.prepare(`
    INSERT INTO manual_account_overrides
      (client_phone, wholesaler_id, platform, email, password, profile_name, provider, expires_at, replaced_from)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    digits, params.wholesalerId, params.platform.trim().toUpperCase(), params.email.trim(),
    params.password, params.profileName.trim(), params.provider.trim(), params.expiresAt, params.replacedFrom || null
  );
  return toOverride(db.prepare(`SELECT * FROM manual_account_overrides WHERE id = ?`).get(info.lastInsertRowid));
}

/** Reemplazos «en uso» que apuntan a esta cuenta (correo + plataforma):
 *  no ocupan perfil, así que el panel los muestra aparte en la tarjeta. */
export function listManualOverridesForAccount(platform: string, email: string): ManualAccountOverride[] {
  return (db.prepare(`
    SELECT * FROM manual_account_overrides
    WHERE platform = ? AND LOWER(TRIM(email)) = LOWER(TRIM(?)) AND (expires_at IS NULL OR expires_at >= date('now', '-5 hours'))
    ORDER BY id DESC
  `).all(platform.trim().toUpperCase(), email) as any[]).map(toOverride);
}

/** Buscar por celular en Accesos: un reemplazo «en uso» no ocupa perfil, así
 *  que sin esto el cliente «desaparecía» de la búsqueda tras cambiarlo a una
 *  cuenta temporal. Mismo criterio de dígitos que searchProfilesByPhone. Los
 *  vencidos hace más de 30 días ya no se muestran. */
export function listManualOverridesByPhone(term: string): ManualAccountOverride[] {
  const digits = phoneSearchDigits(term);
  if (!digits) return [];
  return (db.prepare(`
    SELECT * FROM manual_account_overrides
    WHERE substr(${sqlCleanPhone("client_phone")}, -9) LIKE '%' || substr(?, -9) || '%'
      AND (expires_at IS NULL OR expires_at >= date('now', '-5 hours', '-30 days'))
    ORDER BY expires_at ASC
  `).all(digits) as any[]).map(toOverride);
}

export function getManualOverrideById(id: number): ManualAccountOverride | null {
  const row = db.prepare(`SELECT * FROM manual_account_overrides WHERE id = ?`).get(id) as any;
  return row ? toOverride(row) : null;
}

/** Para "Mis cuentas" de liordark.com — solo overrides de clientes retail. */
export function listManualOverridesForClient(clientPhone: string): ManualAccountOverride[] {
  return (db.prepare(`
    SELECT * FROM manual_account_overrides WHERE substr(client_phone, -9) = ? AND wholesaler_id IS NULL
  `).all(last9(clientPhone)) as any[]).map(toOverride);
}

/** Para "Clientes" del panel mayorista. */
export function listManualOverridesForWholesaler(wholesalerId: number): ManualAccountOverride[] {
  return (db.prepare(`
    SELECT * FROM manual_account_overrides WHERE wholesaler_id = ?
  `).all(wholesalerId) as any[]).map(toOverride);
}

/** Igual, sin los vencidos hace más de 30 días (panel: Accesos y Mayoristas). */
export function listRecentOverridesOfWholesaler(wholesalerId: number): ManualAccountOverride[] {
  return (db.prepare(`
    SELECT * FROM manual_account_overrides
    WHERE wholesaler_id = ? AND (expires_at IS NULL OR expires_at >= date('now', '-5 hours', '-30 days'))
    ORDER BY expires_at ASC
  `).all(wholesalerId) as any[]).map(toOverride);
}

/** wholesalerId: null busca overrides retail, un id busca los de ESE mayorista. */
export function findManualOverride(
  clientPhone: string, platform: string, email: string, wholesalerId: number | null
): ManualAccountOverride | null {
  const row = db.prepare(`
    SELECT * FROM manual_account_overrides
    WHERE substr(client_phone, -9) = ? AND platform = ? AND email = ? AND wholesaler_id IS ?
    LIMIT 1
  `).get(last9(clientPhone), platform.trim().toUpperCase(), email.trim(), wholesalerId) as any;
  return row ? toOverride(row) : null;
}

export function deleteManualOverride(id: number): void {
  db.prepare(`DELETE FROM manual_account_overrides WHERE id = ?`).run(id);
}
