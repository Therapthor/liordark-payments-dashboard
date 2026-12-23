import crypto from "crypto";
import bcrypt from "bcryptjs";
import { db } from "./db";
import { isInternalPhone, normalizePeruPhone } from "../utils/phone.util";
import { checkLockout, nextCustomerLockoutState, type LockoutCheck } from "../services/login-lockout.service";

// ─────────────────────────────────────────────────────────────
// CLIENTES DE LA TIENDA WEB — ver tables.sql (customers)
// Login/registro es solo con celular + contraseña, sin correo.
// Se guarda la contraseña en texto plano (además del hash, que es lo
// que realmente valida el login) para que el panel admin la pueda
// mostrar y reenviar por WhatsApp si el cliente la pierde — mismo
// criterio que ya se usa con las cuentas de streaming (Accesos).
// ─────────────────────────────────────────────────────────────

export type Customer = {
  id:              number;
  phone:           string;
  passwordHash:    string;
  passwordPlain:   string;
  isGuest:         boolean;
  email:           string;
  suspendedUntil:  string | null;
  lockedUntil:     string | null;
  pinRecovery:     string;
  welcomeSentAt:   string | null;
  createdAt:       string;
  /** El cliente demostró con un código que el correo es suyo. */
  emailVerified:   boolean;
  /** Ya no entra con celular + PIN (solo con su correo). */
  phoneLoginOff:   boolean;
  /** El dueño reinició su correo (estaba mal escrito): hay que pedírselo de nuevo al entrar. */
  emailResetAt:    string | null;
};

/**
 * ¿Puede comprar, renovar y pedir avisos sin escribir un código? Sí con el correo confirmado y también quien
 * compró solo con su correo (sin celular): su sesión se abrió al pagar y sus cuentas llegan a ese correo.
 * Regla del dueño (dic-2026): nadie pone un código para comprar. El código queda solo para INICIAR sesión.
 */
export function hasUsableEmail(c: Pick<Customer, "phone" | "email" | "emailVerified" | "emailResetAt">): boolean {
  return c.emailVerified || (!!c.email && !c.emailResetAt && isInternalPhone(c.phone));
}

function toCustomer(row: any): Customer {
  return {
    id:              row.id,
    phone:           row.phone,
    passwordHash:    row.password_hash,
    passwordPlain:   row.password_plain,
    isGuest:         !!row.is_guest,
    email:           row.email || "",
    suspendedUntil:  row.suspended_until,
    lockedUntil:     row.locked_until,
    pinRecovery:     row.pin_recovery || "",
    welcomeSentAt:   row.welcome_sent_at ?? null,
    createdAt:       row.created_at,
    emailVerified:   !!row.email_verified_at && !!row.email,
    phoneLoginOff:   !!row.phone_login_off,
    emailResetAt:    row.email_reset_at ?? null,
  };
}

// ── Correo de bienvenida: se manda una sola vez (al registrarse con correo
// o en su primera compra). La columna se crea la primera vez que se usa;
// los que ya eran clientes con compras quedan marcados para no recibirla. ──
let welcomeReady = false;
/** Se llama al arrancar el panel (index.ts), con todas las tablas ya creadas. */
export function ensureWelcomeColumn(): void {
  if (welcomeReady) return;
  welcomeReady = true;
  const has = (db.prepare(`PRAGMA table_info(customers)`).all() as { name: string }[]).some(c => c.name === "welcome_sent_at");
  if (has) return;
  db.exec(`ALTER TABLE customers ADD COLUMN welcome_sent_at TEXT`);
  const already = [
    `EXISTS (SELECT 1 FROM access_profiles p WHERE p.client_phone != '' AND substr(p.client_phone, -9) = substr(customers.phone, -9))`,
    `EXISTS (SELECT 1 FROM access_accounts_history h WHERE h.profiles_json LIKE '%' || substr(customers.phone, -9) || '%')`,
    `EXISTS (SELECT 1 FROM manual_account_overrides o WHERE substr(o.client_phone, -9) = substr(customers.phone, -9))`,
    // Se registraron con correo en las últimas horas: ya les llegó al registrarse.
    `email != '' AND created_at >= datetime('now', '-6 hours')`,
  ];
  for (const cond of already) {
    try { db.exec(`UPDATE customers SET welcome_sent_at = created_at WHERE welcome_sent_at IS NULL AND ${cond}`); }
    catch { /* esa tabla todavía no existe: no hay nada que marcar ahí */ }
  }
}

/** ¿Todavía no le llegó la bienvenida? */
export function welcomePending(customerId: number): boolean {
  ensureWelcomeColumn();
  const r = db.prepare(`SELECT welcome_sent_at AS w FROM customers WHERE id = ?`).get(customerId) as { w: string | null } | undefined;
  return !!r && !r.w;
}

export function markWelcomeSent(customerId: number): void {
  ensureWelcomeColumn();
  db.prepare(`UPDATE customers SET welcome_sent_at = datetime('now') WHERE id = ?`).run(customerId);
}

export function normalizeCustomerPhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

export function isCustomerSuspended(customer: Customer): boolean {
  return !!customer.suspendedUntil && new Date(customer.suspendedUntil).getTime() > Date.now();
}

/** Los que entran solo con correo guardan un celular interno (000…) que nunca coincide con uno real. */
export function newPlaceholderPhone(): string {
  for (let i = 0; i < 20; i++) {
    const p = "000" + String(crypto.randomInt(0, 100_000_000)).padStart(8, "0");
    if (!findCustomerByPhone(p)) return p;
  }
  throw new Error("sin celular interno libre");
}

export function createCustomer(
  phone: string,
  passwordHash: string,
  passwordPlain: string,
  isGuest = false
): Customer {
  const info = db.prepare(`
    INSERT INTO customers (phone, password_hash, password_plain, is_guest) VALUES (?, ?, ?, ?)
  `).run(normalizePeruPhone(phone), passwordHash, passwordPlain, isGuest ? 1 : 0);

  return findCustomerById(info.lastInsertRowid as number) as Customer;
}

// Últimos 9 dígitos — el mismo celular puede haber quedado guardado con o
// sin el prefijo "51" (dato viejo, o un cliente que lo tipeó distinto al
// loguearse vs. al registrarse). Los celulares de Perú son siempre 9
// dígitos, así que comparar por los últimos 9 encuentra al cliente sin
// importar qué formato tenga guardado o cómo lo haya tipeado ahora.
export function findCustomerByPhone(phone: string): Customer | null {
  const digits = normalizeCustomerPhone(phone);
  const row = db.prepare(`SELECT * FROM customers WHERE substr(phone, -9) = substr(?, -9) ORDER BY id LIMIT 1`).get(digits);
  return row ? toCustomer(row) : null;
}

/** Cliente por su correo (en minúsculas). Para entrar con correo y para que
 *  el admin encuentre a alguien que le escribe por WhatsApp con su correo. */
/** Gmail ignora los puntos y lo que va después de «+»: «ana.perez+x@gmail.com» = «anaperez@gmail.com». */
function gmailKey(email: string): string | null {
  const m = /^([^@]+)@(gmail\.com|googlemail\.com)$/.exec(email);
  return m ? m[1]!.split("+")[0]!.replace(/\./g, "") + "@gmail.com" : null;
}

export function findCustomerByEmail(email: string): Customer | null {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return null;
  // Si el mismo correo quedó en 2 clientes, manda el verificado.
  const row = db.prepare(`SELECT * FROM customers WHERE email = ? ORDER BY (email_verified_at IS NULL), id LIMIT 1`).get(e);
  if (row) return toCustomer(row);
  // Mismo buzón de Gmail escrito distinto (con o sin puntos): se encuentra igual.
  const key = gmailKey(e);
  if (!key) return null;
  const rows = db.prepare(`SELECT * FROM customers WHERE email LIKE '%@gmail.com' OR email LIKE '%@googlemail.com' ORDER BY (email_verified_at IS NULL), id`).all() as any[];
  const hit = rows.find(r => gmailKey(String(r.email || "").trim().toLowerCase()) === key);
  return hit ? toCustomer(hit) : null;
}

export function findCustomerById(id: number): Customer | null {
  const row = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
  return row ? toCustomer(row) : null;
}

/** Para el panel admin — ver todos los clientes de la tienda web. */
export function listAllCustomers(): Customer[] {
  const rows = db.prepare(`SELECT * FROM customers ORDER BY created_at DESC`).all();
  return rows.map(toCustomer);
}

/** Suspender = pausar el login por `days` días (no borra nada). */
export function suspendCustomer(id: number, days: number): Customer | null {
  const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`UPDATE customers SET suspended_until = ? WHERE id = ?`).run(until, id);
  return findCustomerById(id);
}

/** Banear = borra la cuenta y sus datos de este panel (no toca cuentas de streaming ya entregadas). */
export function deleteCustomer(id: number): void {
  db.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
}

/**
 * Genera una contraseña nueva para una cuenta ya existente (ej. las que
 * se registraron antes de guardar password_plain: su contraseña original
 * quedó solo como hash, irrecuperable). Cambia el login real del cliente
 * — se usa cuando el admin necesita poder verla/reenviarla igual.
 */
export function setCustomerPassword(id: number, passwordHash: string, passwordPlain: string): Customer | null {
  db.prepare(`UPDATE customers SET password_hash = ?, password_plain = ? WHERE id = ?`)
    .run(passwordHash, passwordPlain, id);
  return findCustomerById(id);
}

/** Bloqueo por intentos fallidos — ver login-lockout.service.ts para la fórmula. */
export function customerLockoutStatus(phone: string): LockoutCheck {
  const customer = findCustomerByPhone(phone);
  return checkLockout(customer?.lockedUntil);
}

export function recordCustomerLoginFailure(phone: string): void {
  const customer = findCustomerByPhone(phone);
  if (!customer) return;
  const row = db.prepare(`SELECT failed_login_count AS n FROM customers WHERE id = ?`).get(customer.id) as { n: number };
  const { failedLoginCount, lockedUntil } = nextCustomerLockoutState(row.n);
  db.prepare(`UPDATE customers SET failed_login_count = ?, locked_until = ? WHERE id = ?`)
    .run(failedLoginCount, lockedUntil, customer.id);
}

export function recordCustomerLoginSuccess(phone: string): void {
  const customer = findCustomerByPhone(phone);
  if (!customer) return;
  db.prepare(`UPDATE customers SET failed_login_count = 0, locked_until = NULL WHERE id = ?`).run(customer.id);
}

/** Admin: quita el bloqueo por intentos fallidos (y reinicia el contador). */
export function clearCustomerLockout(id: number): void {
  db.prepare(`UPDATE customers SET failed_login_count = 0, locked_until = NULL WHERE id = ?`).run(id);
}

/** Correo para avisos de vencimiento (Resend) — opcional, el cliente lo
 *  pone en el checkout o desde "Mis cuentas" (banner / botón recordatorio).
 *  Simple sanity check, no hace falta verificación: si está mal escrito
 *  el correo rebota y no pasa nada más. */
export function setCustomerEmail(id: number, email: string): Customer | null {
  const trimmed = email.trim().toLowerCase();
  // Un correo distinto queda sin verificar (hasta que su dueño ponga un código).
  db.prepare(`UPDATE customers SET email_verified_at = NULL, email = ? WHERE id = ? AND email != ?`).run(trimmed, id, trimmed);
  return findCustomerById(id);
}

/** Admin: el correo estaba mal escrito. Lo borra y deja al cliente con celular + PIN; la tienda le pedirá escribirlo de nuevo. */
export function resetCustomerEmail(id: number): void {
  db.prepare(`UPDATE customers SET email = '', email_verified_at = NULL, phone_login_off = 0, email_reset_at = datetime('now') WHERE id = ?`).run(id);
}

/** El código llegó bien: el correo queda verificado y el celular + PIN deja de servir para entrar. */
export function markCustomerEmailVerified(id: number, email: string): Customer | null {
  db.prepare(`UPDATE customers SET email = ?, email_verified_at = datetime('now'), phone_login_off = 1, email_reset_at = NULL, failed_login_count = 0, locked_until = NULL WHERE id = ?`)
    .run(email.trim().toLowerCase(), id);
  return findCustomerById(id);
}

/** Cuántos ya pusieron su correo (banner/botón de recordatorio) — panel
 *  "Clientes", para seguir qué tanto se está adoptando el aviso por correo. */
export function countCustomersWithEmail(): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE email != ''`).get() as { n: number };
  return row.n;
}

export function countAllCustomers(): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM customers`).get() as { n: number };
  return row.n;
}

/**
 * Registros por día del mes en curso, para el gráfico de "Clientes web".
 * created_at se guarda en UTC sin indicarlo — se resta 5h (Lima, sin
 * horario de verano) antes de agrupar por día, mismo criterio que
 * limaTodayISO() en access.service.ts.
 */
export function dailyRegistrationsThisMonth(): { day: string; count: number }[] {
  return db.prepare(`
    SELECT date(created_at, '-5 hours') AS day, COUNT(*) AS count
    FROM customers
    WHERE date(created_at, '-5 hours') >= date('now', '-5 hours', 'start of month')
    GROUP BY day
    ORDER BY day ASC
  `).all() as { day: string; count: number }[];
}

// ─────────────────────────────────────────────────────────────
// DUPLICADOS — datos viejos dejaron el mismo celular dos veces (con y sin
// el "51"). El login siempre usó la fila más antigua (id menor), así que
// esa se queda con su PIN: el cliente sigue entrando igual. De la otra se
// rescata el correo, la contraseña visible (solo si es la misma) y todo lo
// del curso. La fila borrada queda respaldada en customers_merged.
// ─────────────────────────────────────────────────────────────
const CUSTOMER_REF_TABLES = [
  "course_purchases", "course_progress", "course_unlocks", "course_downloads",
  "course_coupons", "course_wholesale_claims", "pin_links",
];

export function mergeDuplicateCustomers(): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers_merged (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      merged_into INTEGER NOT NULL,
      row_json    TEXT    NOT NULL,
      merged_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const groups = db.prepare(`
    SELECT substr(phone, -9) AS d FROM customers GROUP BY substr(phone, -9) HAVING COUNT(*) > 1
  `).all() as { d: string }[];
  const existingTables = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(t => t.name),
  );
  let merged = 0;
  const run = db.transaction((d: string) => {
    const rows = db.prepare(`SELECT * FROM customers WHERE substr(phone, -9) = ? ORDER BY id`).all(d) as any[];
    const keep = rows[0];
    let { email, password_plain: plain, is_guest: isGuest, created_at: createdAt } = keep;
    for (const r of rows.slice(1)) {
      if (!email && r.email) email = r.email;
      if (!plain && r.password_plain && bcrypt.compareSync(r.password_plain, keep.password_hash)) plain = r.password_plain;
      if (!r.is_guest) isGuest = 0;
      if (r.created_at < createdAt) createdAt = r.created_at;
      for (const t of CUSTOMER_REF_TABLES) {
        if (!existingTables.has(t)) continue;
        db.prepare(`UPDATE OR IGNORE ${t} SET customer_id = ? WHERE customer_id = ?`).run(keep.id, r.id);
        db.prepare(`DELETE FROM ${t} WHERE customer_id = ?`).run(r.id);
      }
      db.prepare(`INSERT INTO customers_merged (merged_into, row_json) VALUES (?, ?)`).run(keep.id, JSON.stringify(r));
      db.prepare(`DELETE FROM customers WHERE id = ?`).run(r.id);
      merged++;
    }
    db.prepare(`
      UPDATE customers SET phone = ?, email = ?, password_plain = ?, is_guest = ?, created_at = ? WHERE id = ?
    `).run(normalizePeruPhone(d), email || "", plain || "", isGuest ? 1 : 0, createdAt, keep.id);
  });
  for (const g of groups) {
    try { run(g.d); } catch (err: any) { console.error("⚠️ fusión de clientes duplicados:", g.d, err?.message); }
  }
  if (merged) console.log(`👥 Clientes duplicados fusionados: ${merged}`);
  return merged;
}

/** Login correcto: si el panel no tenía la contraseña visible (o era otra), se guarda. */
export function rememberCustomerPlain(id: number, plain: string): void {
  db.prepare(`UPDATE customers SET password_plain = ?, pin_recovery = '' WHERE id = ? AND password_plain != ?`).run(plain, id, plain);
}

/** Cuentas viejas sin contraseña visible a las que aún no se les buscó el PIN. */
export function listCustomersForPinRecovery(): { id: number; phone: string; passwordHash: string }[] {
  return (db.prepare(`
    SELECT id, phone, password_hash FROM customers WHERE password_plain = '' AND pin_recovery = '' ORDER BY id
  `).all() as any[]).map(r => ({ id: r.id, phone: r.phone, passwordHash: r.password_hash }));
}

export function savePinRecovery(id: number, pin: string | null): void {
  if (pin) db.prepare(`UPDATE customers SET password_plain = ?, pin_recovery = 'found' WHERE id = ? AND password_plain = ''`).run(pin, id);
  else db.prepare(`UPDATE customers SET pin_recovery = 'not_found' WHERE id = ?`).run(id);
}

/** Admin / ataque detectado: PIN nuevo de 4 números (visible en el panel). */
export function resetCustomerPin(id: number, hash: string, pin: string): void {
  db.prepare(`UPDATE customers SET password_hash = ?, password_plain = ?, pin_recovery = '', failed_login_count = 0, locked_until = NULL WHERE id = ?`)
    .run(hash, pin, id);
}


/** Clientes por los últimos 9 dígitos de su celular, en una sola consulta (bandeja de Soportes). */
export function findCustomersByLast9(phones: string[]): Map<string, Customer> {
  const out = new Map<string, Customer>();
  const list = [...new Set(phones.map(p => String(p || "").replace(/\D/g, "").slice(-9)).filter(Boolean))];
  if (!list.length) return out;
  const rows = db.prepare(`SELECT * FROM customers WHERE substr(phone, -9) IN (${list.map(() => "?").join(",")}) ORDER BY id DESC`).all(...list) as any[];
  for (const r of rows) out.set(String(r.phone).replace(/\D/g, "").slice(-9), toCustomer(r)); // el más antiguo gana (id DESC)
  return out;
}
