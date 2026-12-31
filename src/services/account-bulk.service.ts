import { db } from "../db/db";
import { getAccountById, type AccessAccountWithProfiles } from "../db/access.repository";
import { sameEmailGroupIds } from "../db/codes.repository";
import { listManualOverridesForAccount } from "../db/manual-overrides.repository";
import { TOTP_SOURCE_ID } from "./codes-lookup.service";
import { addDaysISO, limaTodayISO, notifyActiveSubscribers } from "./access.service";
import { normalizeTotpSecret } from "../utils/totp.util";

// ─────────────────────────────────────────────────────────────
// ACCIONES MASIVAS DE ACCESOS
//  · «🔁 Reemplazar en todas» (solo ChatGPT): cuando ChatGPT se cae, todas las
//    cuentas que comparten un correo pasan al correo/contraseña nuevos de una vez.
//  · Cuentas vacías: «↺ 30 días» y «🗑 Borrar» (con «Deshacer»).
// ─────────────────────────────────────────────────────────────

export class BulkError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Plataformas donde varias cuentas comparten el mismo login y, si cae, se
 *  reemplazan todas juntas («🔁 Reemplazar en todas»): ChatGPT y pHub. */
export function isChatgptPlatform(platform: string | null | undefined): boolean {
  return /chatgpt|prnhub|pornhub|phub/i.test(String(platform ?? ""));
}

/** Cuántas filas de ChatGPT comparten este correo (incluida esta). null = no es ChatGPT. */
export function chatgptGroupSize(accountId: number, platform: string): number | null {
  return isChatgptPlatform(platform) ? sameEmailGroupIds(accountId).length : null;
}

export type ReplaceAllResult = { updated: number; accountIds: number[]; notified: number; email: string; merged: number };

export function replaceChatgptGroup(accountId: number, input: {
  email?: unknown; password?: unknown; expiresAt?: unknown; totpSecret?: unknown; notifyClients?: boolean;
}): ReplaceAllResult {
  const base = getAccountById(accountId);
  if (!base) throw new BulkError("Cuenta no encontrada.", 404);
  if (!isChatgptPlatform(base.platform)) throw new BulkError("«Reemplazar en todas» solo existe para ChatGPT y pHub.");

  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!EMAIL_RE.test(email)) throw new BulkError("Escribe el correo nuevo (con @).");
  if (!password.trim()) throw new BulkError("Escribe la contraseña nueva.");
  const expiresAt = input.expiresAt === undefined || input.expiresAt === null || input.expiresAt === "" ? null : String(input.expiresAt);
  if (expiresAt && !DATE_RE.test(expiresAt)) throw new BulkError("Fecha inválida, usa YYYY-MM-DD.");
  const rawTotp = typeof input.totpSecret === "string" ? input.totpSecret.trim() : "";
  const totp = rawTotp ? normalizeTotpSecret(rawTotp) : null;
  if (rawTotp && !totp) throw new BulkError("La clave 2FA no es válida (mínimo 16 caracteres, solo letras A–Z y números 2–7).");

  const ids = [...sameEmailGroupIds(accountId)];
  const groupRows = ids.map(id => getAccountById(id)!).filter(Boolean);
  if (groupRows.some(a => !isChatgptPlatform(a.platform))) throw new BulkError("El grupo incluye cuentas de otra plataforma.");

  // Si el correo nuevo ya lo usan otras cuentas de ChatGPT, los dos grupos se
  // juntan (pedido del dueño): esas cuentas quedan con la misma contraseña,
  // fecha y «🔑 Código» que el resto.
  const others = (db.prepare(`
    SELECT id FROM access_accounts
    WHERE UPPER(TRIM(platform)) = UPPER(TRIM(?)) AND LOWER(TRIM(email)) = LOWER(?) AND id NOT IN (${ids.map(() => "?").join(",")})
  `).all(base.platform, email, ...ids) as { id: number }[]).map(r => r.id);
  const prevPassword = new Map<number, string>();
  for (const id of others) { const a = getAccountById(id); if (a) prevPassword.set(id, a.password); }
  ids.push(...others);

  const same = email.toLowerCase() === base.email.trim().toLowerCase() && password === base.password;
  if (same && !expiresAt && !totp) throw new BulkError("No hay nada que cambiar: el correo y la contraseña son los mismos.");

  const emailChanged = email.toLowerCase() !== base.email.trim().toLowerCase();
  const passwordChanged = password !== base.password;
  const notice = emailChanged ? "replacement" as const : passwordChanged ? "password" as const : null;

  const seen = new Set<string>();
  let notified = 0;
  db.transaction(() => {
    // «🔑 Código»: se copia de la cuenta que se tocó a todo el grupo (o la clave 2FA nueva).
    const cfg = {
      enabled: totp ? 1 : (base.codesEnabled ? 1 : 0),
      source: totp ? TOTP_SOURCE_ID : base.codeSource,
      totp: totp ?? base.totpSecret,
      inbox: base.codeInboxUrl ?? "",
      secret: (db.prepare(`SELECT code_source_secret AS s FROM access_accounts WHERE id = ?`).get(base.id) as { s: string } | undefined)?.s ?? "",
    };
    const upd = db.prepare(`
      UPDATE access_accounts
      SET email = ?, password = ?, expires_at = COALESCE(?, expires_at),
          codes_enabled = ?, code_source = ?, totp_secret = ?, code_inbox_url = ?, code_source_secret = ?,
          password_change_pending = 0, updated_at = datetime('now')
      WHERE id = ?
    `);
    for (const id of ids) upd.run(email, password, expiresAt, cfg.enabled, cfg.source, cfg.totp, cfg.inbox, cfg.secret, id);
    if (input.notifyClients !== false) {
      for (const id of ids) {
        // Las cuentas que se sumaron ya tenían ese correo: solo se avisa si cambió su contraseña.
        const n = prevPassword.has(id) ? (prevPassword.get(id) !== password ? "password" as const : null) : notice;
        if (n) notified += notifyActiveSubscribers(id, n, seen);
      }
    }
  })();

  return { updated: ids.length, accountIds: ids, notified, email, merged: others.length };
}

// ── Cuentas vacías ──

/** Por qué una cuenta NO está vacía (null = vacía y se puede tocar). */
export function accountBusyReason(accountId: number): string | null {
  const acc = getAccountById(accountId);
  return acc ? busyReasonOf(acc) : "Cuenta no encontrada.";
}

/** El cliente del mayorista ya se cambió a otra cuenta y el perfil le quedó apartado: es un sobrante, no su stock. */
function movedAway(profileId: number, wholesalerId: number): boolean {
  return !!db.prepare(`
    SELECT 1 FROM account_change_undo WHERE from_kind = 'profile' AND from_profile_id = ? AND wholesaler_id = ? AND undone_at IS NULL LIMIT 1
  `).get(profileId, wholesalerId);
}

export function busyReasonOf(acc: AccessAccountWithProfiles): string | null {
  const clients = acc.profiles.filter(p => p.clientPhone).length;
  if (clients > 0) return `Esta cuenta tiene ${clients} cliente(s): no está vacía.`;
  if (acc.profiles.some(p => p.wholesalerId != null && !movedAway(p.id, p.wholesalerId))) return "Esta cuenta tiene perfiles asignados a un mayorista: no está vacía.";
  if (listManualOverridesForAccount(acc.platform, acc.email).length > 0) return "Esta cuenta tiene reemplazos en uso: no está vacía.";
  return null;
}

function requireEmpty(accountId: number): void {
  const why = accountBusyReason(accountId);
  if (why) throw new BulkError(why, why === "Cuenta no encontrada." ? 404 : 409);
}

/** «↺ 30 días»: vencimiento de la cuenta (y del proveedor, si aplica) = hoy + 30. */
export function resetEmptyAccountTo30(accountId: number) {
  requireEmpty(accountId);
  const target = addDaysISO(limaTodayISO(), 30);
  db.prepare(`
    UPDATE access_accounts
    SET expires_at = ?,
        provider_renewal_next_date = CASE WHEN provider_renewal_enabled = 1 THEN ? ELSE provider_renewal_next_date END,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(target, target, accountId);
  return getAccountById(accountId)!;
}

// «🗑 Borrar» sin confirmación: se guarda una copia 10 min en memoria para «Deshacer».
type Snapshot = { account: Record<string, unknown>; profiles: Record<string, unknown>[]; at: number };
const trash = new Map<string, Snapshot>();
const TRASH_TTL_MS = 10 * 60_000;

function sweepTrash(): void {
  const now = Date.now();
  for (const [k, v] of trash) if (now - v.at > TRASH_TTL_MS) trash.delete(k);
  while (trash.size > 50) trash.delete(trash.keys().next().value as string);
}

export function deleteEmptyAccount(accountId: number): { token: string } {
  requireEmpty(accountId);
  sweepTrash();
  const account = db.prepare(`SELECT * FROM access_accounts WHERE id = ?`).get(accountId) as Record<string, unknown>;
  const profiles = db.prepare(`SELECT * FROM access_profiles WHERE account_id = ? ORDER BY slot_number`).all(accountId) as Record<string, unknown>[];
  db.transaction(() => {
    db.prepare(`DELETE FROM access_profiles WHERE account_id = ?`).run(accountId);
    db.prepare(`DELETE FROM access_accounts WHERE id = ?`).run(accountId);
  })();
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  trash.set(token, { account, profiles, at: Date.now() });
  return { token };
}

function insertRaw(table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.map(c => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...cols.map(c => row[c]));
}

/** «Deshacer» del borrado: devuelve la cuenta con su mismo número y sus perfiles. */
export function restoreDeletedAccount(token: string) {
  sweepTrash();
  const snap = trash.get(token);
  if (!snap) throw new BulkError("Ya no se puede deshacer (pasaron más de 10 minutos).", 410);
  const id = Number(snap.account.id);
  if (db.prepare(`SELECT 1 FROM access_accounts WHERE id = ?`).get(id)) throw new BulkError("Esa cuenta ya existe.", 409);
  db.transaction(() => {
    insertRaw("access_accounts", snap.account);
    for (const p of snap.profiles) insertRaw("access_profiles", p);
  })();
  trash.delete(token);
  return getAccountById(id)!;
}
