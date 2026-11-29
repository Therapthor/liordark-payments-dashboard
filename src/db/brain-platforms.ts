import { db } from "./db";

// ─────────────────────────────────────────────────────────────
// CEREBRO DE CUENTAS — piezas de base (sin depender de servicios, para que
// access.repository pueda usarlas sin ciclos de import). La lógica de las
// 10 pm vive en services/brain.service.ts.
//
// En las plataformas del cerebro cada cliente tiene SU fecha
// (access_profiles.expires_override) y la cuenta guarda hasta cuándo está
// pagada al proveedor (access_accounts.expires_at). Plataformas:
//  · las de perfiles del catálogo (Netflix, Crunchyroll, Disney, HBO…);
//  · las de accesos compartidos que se cambian de correo cada mes
//    (ChatGPT, CapCut): nunca se renuevan, el cliente pasa a otra cuenta.
// Las de activación manual (Canva, Gemini, YouTube) siguen como siempre.
// ─────────────────────────────────────────────────────────────

export const ROTATE_PLATFORMS = new Set(["CHATGPT", "CAPCUT PRO"]);
const MANUAL_ACTIVATION_RE = /canva|gemini|youtube/i;
// Cuentas individuales (1 cliente por cuenta, sin perfiles) con planes por
// meses: el cliente tiene su fecha y la cuenta se le paga al proveedor mes a
// mes mientras siga (el cerebro la pide en «Pagos al proveedor»).
const SINGLE_RE = /spotify/i;

let cache: { at: number; set: Set<string> } | null = null;

export function brainPlatforms(): Set<string> {
  if (cache && Date.now() - cache.at < 60_000) return cache.set;
  const rows = db.prepare(`SELECT UPPER(TRIM(platform)) AS p, has_profiles AS hp FROM catalog_products`).all() as { p: string; hp: number }[];
  const set = new Set<string>(ROTATE_PLATFORMS);
  for (const r of rows) if ((r.hp === 1 && !MANUAL_ACTIVATION_RE.test(r.p)) || SINGLE_RE.test(r.p)) set.add(r.p);
  cache = { at: Date.now(), set };
  return set;
}

export function invalidateBrainPlatforms(): void { cache = null; }

export function isBrainPlatform(platform: string | null | undefined): boolean {
  return brainPlatforms().has(String(platform ?? "").trim().toUpperCase());
}

/** Plataforma del cerebro de cuentas individuales (Spotify). */
export function isSingleBrainPlatform(platform: string | null | undefined): boolean {
  return SINGLE_RE.test(String(platform ?? "")) && isBrainPlatform(platform);
}

export function isRotatePlatform(platform: string | null | undefined): boolean {
  return ROTATE_PLATFORMS.has(String(platform ?? "").trim().toUpperCase());
}

// ── Fechas (hora Lima), sin depender de access.service ──

export function limaToday(): string {
  return new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
}

export function addDays(dateISO: string, days: number): string {
  const t = Date.parse(dateISO + "T00:00:00Z") + days * 86400e3;
  return new Date(t).toISOString().slice(0, 10);
}

/** Fecha propia del cliente de un perfil (o la de la cuenta si no tiene). */
export function clientDateOf(profileId: number): string | null {
  const row = db.prepare(`
    SELECT COALESCE(p.expires_override, a.expires_at) AS d
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(profileId) as { d: string | null } | undefined;
  return row?.d ?? null;
}

/** Fecha del cliente para una venta nueva: hoy + días del plan. */
export function setNewClientDate(profileId: number, days: number, months: number | null): string {
  const date = addDays(limaToday(), days);
  db.prepare(`
    UPDATE access_profiles
    SET expires_override = ?, plan_months = ?, renewal_status = '', reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
        expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL, moved_at = NULL
    WHERE id = ?
  `).run(date, months, profileId);
  return date;
}

// ── Alineación de fechas (regalo de hasta 3 días, nunca se quitan días) ──
// El proveedor se paga cada 30 días desde la fecha de la cuenta: sus «puntos
// de renovación» son fecha + k×30 (k ≥ 0). Si la fecha de un cliente cae a
// 1–3 días ANTES de uno, se sube hasta ese punto: así cuando el cliente se va
// la cuenta queda limpia y no hay que cambiar la contraseña por uno solo.

export const ALIGN_MAX_GIFT_DAYS = 3;
const CYCLE_DAYS = 30;

export function daysBetweenISO(fromISO: string, toISO: string): number {
  return Math.round((Date.parse(toISO + "T00:00:00Z") - Date.parse(fromISO + "T00:00:00Z")) / 86400e3);
}

/** Primer punto de renovación (providerDate + k×30, k ≥ 0) que no queda antes de `date`. */
export function nextCyclePoint(date: string, providerDate: string): string {
  const diff = daysBetweenISO(providerDate, date);
  if (diff <= 0) return providerDate;
  return addDays(providerDate, Math.ceil(diff / CYCLE_DAYS) * CYCLE_DAYS);
}

/** Sube `date` hasta el punto de renovación si está a G días o menos (nunca baja). */
export function alignUp(date: string, providerDate: string | null | undefined, maxGift = ALIGN_MAX_GIFT_DAYS): { date: string; gift: number } {
  if (!providerDate) return { date, gift: 0 };
  const point = nextCyclePoint(date, providerDate);
  const gift = daysBetweenISO(date, point);
  return gift > 0 && gift <= maxGift ? { date: point, gift } : { date, gift: 0 };
}

/** Qué tan bien le cae la fecha del cliente al ciclo de una cuenta (menor = mejor):
 *  0–3 = la fecha cae 0–3 días después de un punto de renovación; 4–6 = cabe
 *  con un regalo de 1–3 días; 10 = no encaja; 20 = la cuenta no tiene fecha. */
export function alignRank(clientDate: string | null, providerDate: string | null): { rank: number; gift: number; date: string | null } {
  if (!clientDate || !providerDate) return { rank: 20, gift: 0, date: clientDate };
  const up = alignUp(clientDate, providerDate);
  if (up.gift > 0) return { rank: ALIGN_MAX_GIFT_DAYS + up.gift, gift: up.gift, date: up.date };
  // Antes de la fecha de la cuenta no hay punto de renovación pasado que cuente
  // (el cliente se iría a mitad de ciclo): solo encaja con regalo (arriba).
  if (clientDate < providerDate) return { rank: 10, gift: 0, date: clientDate };
  const off = daysBetweenISO(providerDate, clientDate) % CYCLE_DAYS;
  return { rank: off <= ALIGN_MAX_GIFT_DAYS ? off : 10, gift: 0, date: clientDate };
}

export function recordGift(kind: "renovacion" | "mudanza", platform: string, accountId: number | null, profileId: number | null, fromDate: string, toDate: string): void {
  const gift = daysBetweenISO(fromDate, toDate);
  try {
    db.prepare(`INSERT INTO brain_gifts (kind, platform, account_id, profile_id, from_date, to_date, gift_days) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(kind, String(platform).trim().toUpperCase(), accountId, profileId, fromDate, toDate, gift);
    db.prepare(`DELETE FROM brain_gifts WHERE at < datetime('now', '-120 days')`).run();
  } catch { /* no crítico */ }
  console.log(`🎁 Alineación (${kind}): ${String(platform).trim().toUpperCase()} cuenta ${accountId ?? "?"} · +${gift} día(s) de regalo (${fromDate} → ${toDate})`);
}

/** Solo las cuentas de perfiles que se renuevan al proveedor se alinean
 *  (no ChatGPT/CapCut, que cambian de correo cada mes, ni Spotify, de un solo cliente). */
function alignTargetOf(profileId: number): { providerDate: string | null; accountId: number; platform: string } | null {
  const r = db.prepare(`
    SELECT a.id AS accountId, a.platform AS platform, a.expires_at AS providerDate, a.has_profiles AS hp,
           a.brain_action AS act, a.brain_action_for AS actFor
    FROM access_profiles p JOIN access_accounts a ON a.id = p.account_id WHERE p.id = ?
  `).get(profileId) as { accountId: number; platform: string; providerDate: string | null; hp: number; act: string | null; actFor: string | null } | undefined;
  if (!r || !r.providerDate || r.hp !== 1) return null;
  if (!isBrainPlatform(r.platform) || isRotatePlatform(r.platform) || isSingleBrainPlatform(r.platform)) return null;
  // Cuenta que se deja vencer: el cliente se mueve esta noche, no tiene ciclo que seguir.
  if (r.act === "drop" && r.actFor === r.providerDate) return null;
  return { providerDate: r.providerDate, accountId: r.accountId, platform: r.platform };
}

/** Renovación pagada: suma los días a la fecha del cliente (desde su fecha
 *  si sigue vigente, o desde hoy si ya venció). Si la fecha nueva cae a 1–3
 *  días antes de un punto de renovación de su cuenta, se sube hasta ese punto
 *  (regalo, queda registrado). Reinicia los avisos de vencimiento para el
 *  ciclo nuevo. Devuelve la fecha nueva. */
export function extendClientDate(profileId: number, days: number): string | null {
  const today = limaToday();
  const current = clientDateOf(profileId);
  const base = current && current >= today ? current : today;
  let date = addDays(base, days);
  const natural = date;
  const target = alignTargetOf(profileId);
  if (target) date = alignUp(date, target.providerDate).date;
  const r = db.prepare(`
    UPDATE access_profiles
    SET expires_override = ?, renewal_status = '', reminder_sent_at = NULL, sms_reminder_sent_at = NULL,
        expiry_notified_at = NULL, email_reminder_3d_sent_at = NULL, email_reminder_1d_sent_at = NULL,
        updated_at = datetime('now')
    WHERE id = ? AND (client_phone != '' OR wholesaler_id IS NOT NULL)
  `).run(date, profileId);
  if (r.changes > 0 && target && date !== natural) recordGift("renovacion", target.platform, target.accountId, profileId, natural, date);
  return r.changes > 0 ? date : null;
}

/** Ventas por plataforma (para calcular cuánto stock dejar libre). */
export function recordBrainSale(platform: string): void {
  try {
    db.prepare(`INSERT INTO brain_sales (platform) VALUES (?)`).run(String(platform).trim().toUpperCase());
  } catch { /* no crítico */ }
}
