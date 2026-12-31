import {
  getAccountById,
  setAccountExpiry,
  resetRenewalMarkers,
  setRenewalPending,
  listRenewableAccountsWithProfiles,
  applyRenewalExtension,
  listAccountsDueForRenewalCleanup,
  applyRenewalCleanup,
  setProfileRenewal,
  listAccountsWithFreeProfiles,
  pickBestFitProfile,
  replaceClientAccount,
  assignClientToFreeProfile,
  sellProfile,
  listAccountSubscribers,
  listPlacementSlots,
  type AccessAccountWithProfiles,
  type SubscriberProfile,
} from "../db/access.repository";
import {
  createPendingAssignment, listPendingAssignments, markPendingAssigned, countPendingAssignments,
} from "../db/pending-assignments.repository";
import { getCatalogProductByPlatform } from "../db/catalog.repository";
import { isBrainPlatform, isRotatePlatform, isSingleBrainPlatform, alignRank, recordGift } from "../db/brain-platforms";
import { fitInfo } from "../db/best-fit";
import { SHARE_MAX_DAYS, SHORT_MAX_EXTRA_DAYS, findShareHost, addSharedClient } from "../db/share-host";
import { markProviderRenewed } from "./brain.service";
import { db } from "../db/db";
import { logRenewalHistory } from "../db/renewal-history.repository";
import { createCustomerNotifications, createCustomerNotification } from "../db/customer-notifications.repository";
import { createWholesalerNotification } from "../db/wholesaler-notifications.repository";

const RENEW_DAYS = 30;

// Al pasar a otra cuenta a un cliente que ya pagó (Pendientes de cuenta
// nueva, o cuentas que no conviene renovar), sirve una cuenta que le dure al
// menos 28 de sus 30 días: hasta 2 días antes de la fecha que pagó.
export const RENEW_TOLERANCE_DAYS = 2;

/** Hasta cuándo tiene que durar como mínimo la cuenta destino de un cliente
 *  que pagó hasta `paidUntilISO` (nunca antes de hoy). */
export function minTargetExpiry(paidUntilISO: string): string {
  const floor = addDaysISO(paidUntilISO, -RENEW_TOLERANCE_DAYS);
  const today = limaTodayISO();
  return floor > today ? floor : today;
}

export type AccountStatus = "activo" | "por_vencer" | "vencido" | "sin_fecha";

// ─────────────────────────────────────────────────────────────
// FECHAS — Lima es UTC-5 fijo, sin horario de verano.
// Todo se maneja como YYYY-MM-DD, comparado como fecha pura
// (sin hora) para no arrastrar bugs de zona horaria.
// ─────────────────────────────────────────────────────────────

export function limaTodayISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());
}

function daysBetween(fromISO: string, toISO: string): number {
  const [fy, fm, fd] = fromISO.split("-").map(Number);
  const [ty, tm, td] = toISO.split("-").map(Number);
  const a = Date.UTC(fy as number, (fm as number) - 1, fd);
  const b = Date.UTC(ty as number, (tm as number) - 1, td);
  return Math.round((b - a) / 86_400_000);
}

export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y as number, (m as number) - 1, d as number));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Días restantes hasta el vencimiento. null si la cuenta no tiene fecha. */
export function daysLeft(expiresAt: string | null): number | null {
  if (!expiresAt) return null;
  return daysBetween(limaTodayISO(), expiresAt);
}

const WARNING_THRESHOLD_DAYS = 3;

/** Estado de la CUENTA — compartido por todos sus clientes/perfiles. */
export function accountStatus(expiresAt: string | null): AccountStatus {
  if (!expiresAt) return "sin_fecha";
  const left = daysLeft(expiresAt)!;
  if (left < 0) return "vencido";
  if (left <= WARNING_THRESHOLD_DAYS) return "por_vencer";
  return "activo";
}

// ─────────────────────────────────────────────────────────────
// RENOVAR CUENTA +30 DÍAS
// Renueva la cuenta entera (todos sus clientes comparten la misma
// fecha). Si ya venció, cuenta desde hoy, no desde la fecha vieja.
// ─────────────────────────────────────────────────────────────

export function renewAccount(id: number): AccessAccountWithProfiles | null {
  const account = getAccountById(id);
  if (!account) return null;

  // Cerebro: renovar la cuenta = pagarle al proveedor 30 días más. Cada
  // cliente conserva su propia fecha (se renueva aparte, al pagar).
  if (isBrainPlatform(account.platform)) {
    markProviderRenewed(id);
    setRenewalPending(id, false);
    return getAccountById(id);
  }

  const base = account.expiresAt && daysLeft(account.expiresAt)! >= 0
    ? account.expiresAt
    : limaTodayISO();

  const newExpiresAt = addDaysISO(base, RENEW_DAYS);
  setAccountExpiry(id, newExpiresAt);

  // Registro permanente — quién estaba ocupando la cuenta en el momento
  // de renovarla, para el resumen exportable "Renovados — registro".
  const platformTag = getCatalogProductByPlatform(account.platform)?.title || "";
  logRenewalHistory(
    account.profiles
      .filter(p => p.clientPhone)
      .map(p => ({
        accountId: id, platform: account.platform, platformTag,
        clientPhone: p.clientPhone, profileName: p.profileName, newExpiresAt,
      }))
  );

  // Ciclo nuevo, marca en blanco de nuevo — evita arrastrar un "renueva"
  // o "no renueva" que ya no aplica al período que recién empieza.
  resetRenewalMarkers(id);

  createCustomerNotifications(
    account.profiles
      .filter(p => p.clientPhone)
      .map(p => ({
        clientPhone: p.clientPhone, type: "renewed" as const,
        platform: account.platform, accountEmail: account.email,
      }))
  );

  // Confirma cualquier renovación pendiente de pago que hubiera quedado
  // (ej. el cliente terminó pagando por el bot en vez de por acá).
  setRenewalPending(id, false);

  return getAccountById(id);
}

// ─────────────────────────────────────────────────────────────
// AVISO AUTOMÁTICO AL EDITAR UNA CUENTA (Accesos › ✏️ Editar cuenta) —
// reemplaza los botones "Enviar reemplazo a todos" / "Cambiar contraseña a
// todos". Solo a los clientes con suscripción vigente en esa cuenta (manda
// la fecha propia del perfil si Soporte se la congeló), y solo por la
// campanita de notificaciones: nunca por WhatsApp.
// ─────────────────────────────────────────────────────────────

export type AccountNotice = "replacement" | "password";

/** Qué aviso corresponde a una edición: cambió el correo (con la
 *  contraseña o sin ella) → reemplazo de cuenta; solo la contraseña →
 *  cambio de contraseña; ninguno de los dos → sin aviso. */
export function accountNoticeFor(
  before: { email: string; password: string }, after: { email: string; password: string },
): AccountNotice | null {
  if (before.email.trim().toLowerCase() !== after.email.trim().toLowerCase()) return "replacement";
  if (before.password !== after.password) return "password";
  return null;
}

/** Clientes de la cuenta con suscripción vigente (vence hoy o después, o
 *  sin fecha). */
export function listActiveSubscribers(accountId: number): SubscriberProfile[] {
  const today = limaTodayISO();
  return listAccountSubscribers(accountId).filter(p => !p.expiresAt || p.expiresAt >= today);
}

/** Avisa por la campanita (cliente de la tienda o su mayorista) con los
 *  datos que la cuenta YA tiene guardados. Devuelve a cuántos se avisó. */
export function notifyActiveSubscribers(accountId: number, notice: AccountNotice, alreadyNotified?: Set<string>): number {
  const account = getAccountById(accountId);
  if (!account) return 0;
  let active = listActiveSubscribers(accountId);
  // «Reemplazar en todas»: un cliente con perfiles en varias cuentas del grupo se avisa una sola vez.
  if (alreadyNotified) {
    active = active.filter(p => {
      const key = p.wholesalerId != null ? "w:" + p.wholesalerId : "c:" + p.clientPhone.replace(/\D/g, "").slice(-9);
      if (alreadyNotified.has(key)) return false;
      alreadyNotified.add(key);
      return true;
    });
  }
  for (const p of active) {
    if (notice === "password") {
      if (p.wholesalerId != null) createWholesalerNotification(p.wholesalerId, "password_changed", account.platform, account.email, account.password);
      else createCustomerNotification(p.clientPhone, "password_changed", account.platform, account.email, account.password);
      continue;
    }
    const left = daysLeft(p.expiresAt);
    const detail = `📧 Correo: ${account.email}\n🔑 Contraseña: ${account.password}` +
      (p.profileName ? `\n👤 Perfil: ${p.profileName}` : "") +
      (left !== null ? `\n⏳ Días restantes: ${left}` : "") +
      `\n\nCualquier inconveniente adicional, estamos atentos. 😊`;
    if (p.wholesalerId != null) createWholesalerNotification(p.wholesalerId, "account_replaced", account.platform, account.email, detail);
    else createCustomerNotification(p.clientPhone, "account_replaced", account.platform, account.email, detail);
  }
  return active.length;
}

// ─────────────────────────────────────────────────────────────
// CORTE AUTOMÁTICO DE CICLO — reemplaza tener que entrar cuenta por cuenta
// a renovar a mano. Los clientes se autogestionan (pagan desde
// liordark.com y eso marca su perfil "✅ Renueva" — ver confirmRenewalLog
// en renewal-log.repository.ts). Esto corre una vez al día (ver index.ts)
// y también se puede disparar a mano desde el panel:
//
//   1) 1 día antes de vencer: si alguien ya marcó "renueva", se extiende
//      la cuenta 30 días YA (para que a quien pagó no se le corte el
//      acceso ni un segundo) y se anota la fecha original de vencimiento
//      como "limpieza pendiente" — no se usa expires_at para el paso 2
//      porque acá mismo ya se movió 30 días para adelante.
//   2) En la fecha que quedó anotada (el día real de vencimiento del
//      ciclo viejo): se saca a quien no renovó, se les avisa al admin
//      que hay que cambiarle la contraseña a la cuenta.
//
// Si nadie renovó, no se hace nada acá — la cuenta sigue su curso normal
// y la recoge el archivado automático de siempre cuando de verdad vence.
// ─────────────────────────────────────────────────────────────

export type RenewalCutoverResult = {
  extended: { accountId: number; platform: string; email: string; renewedCount: number }[];
  cleaned:  { accountId: number; platform: string; email: string; freedCount: number }[];
  // Cuentas que no convenía renovar: clientes movidos / que quedaron pendientes.
  relocated: number;
  pendingNew: number;
  // Pendientes de cuenta nueva que ya se pudieron acomodar.
  assignedPending: number;
};

export function runRenewalCutover(): RenewalCutoverResult {
  const today = limaTodayISO();
  const result: RenewalCutoverResult = { extended: [], cleaned: [], relocated: 0, pendingNew: 0, assignedPending: 0 };

  // Paso 1 (extender a quien ya pagó) YA NO es automático: la cuenta entera
  // se renueva con el proveedor y eso lo confirma el admin en "Renovados"
  // (ver confirmCycleRenewal más abajo). Antes se sumaban 30 días solos
  // aunque el proveedor no hubiera renovado la cuenta — se terminaba
  // vendiendo una cuenta vencida.

  // Respaldo — cuentas que quedaron con una limpieza pendiente de un ciclo
  // anterior (ej. el job no corrió ese día) y todavía no se procesaron.
  const due = listAccountsDueForRenewalCleanup(today);
  for (const account of due) {
    const { freedCount } = applyRenewalCleanup(account.id);
    if (freedCount > 0) {
      result.cleaned.push({ accountId: account.id, platform: account.platform, email: account.email, freedCount });
    }
  }

  // Cuentas que no convenía renovar (la mitad o menos pagó), 1 día antes de
  // vencer: los que pagaron pasan a otra cuenta o a "Pendientes".
  const relocation = relocateUnworthyRenewals();
  result.relocated  = relocation.relocated;
  result.pendingNew = relocation.pending;
  result.assignedPending = assignPendingClients().assigned;

  return result;
}


// ─────────────────────────────────────────────────────────────
// RENOVADOS — CUENTAS CON PERFILES. Los clientes pagan la renovación de su
// perfil (marca "✅ Renueva"); la cuenta entera recién suma días cuando el
// admin confirma que ya la renovó con el proveedor.
// ─────────────────────────────────────────────────────────────

export type CycleRenewalAccount = {
  id: number; platform: string; email: string; provider: string;
  expiresAt: string | null; daysLeft: number | null; newExpiresAt: string | null;
  occupiedCount: number;
  // 🟢 conviene renovar: pagó MÁS de la mitad de los clientes de la cuenta.
  worthRenewing: boolean;
  percent: number;
  renewing: { profileId: number; clientPhone: string; profileName: string; wholesalerId: number | null }[];
};

/** Cuentas con perfiles donde alguien ya pagó y el admin todavía no
 *  confirmó la renovación de este ciclo. */
export function listCycleRenewalsAwaitingConfirmation(): CycleRenewalAccount[] {
  return listRenewableAccountsWithProfiles()
    .filter(a => !a.renewalCleanupDueAt)
    .map(a => {
      const renewing = a.profiles.filter(p => p.clientPhone && p.renewalStatus === "yes");
      return {
        id: a.id, platform: a.platform, email: a.email, provider: a.provider,
        expiresAt: a.expiresAt, daysLeft: daysLeft(a.expiresAt),
        newExpiresAt: a.expiresAt ? addDaysISO(a.expiresAt, RENEW_DAYS) : null,
        occupiedCount: a.profiles.filter(p => p.clientPhone).length,
        worthRenewing: renewing.length * 2 > a.profiles.filter(p => p.clientPhone).length,
        percent: Math.round(renewing.length * 100 / Math.max(1, a.profiles.filter(p => p.clientPhone).length)),
        renewing: renewing.map(p => ({ profileId: p.id, clientPhone: p.clientPhone, profileName: p.profileName, wholesalerId: p.wholesalerId })),
      };
    })
    .filter(a => a.renewing.length > 0)
    .sort((x, y) => Number(y.worthRenewing) - Number(x.worthRenewing) || (x.expiresAt ?? "").localeCompare(y.expiresAt ?? ""));
}

/** El admin ya renovó la cuenta con el proveedor: +30 días para todos
 *  desde el vencimiento actual. A quien no pagó se lo saca en la fecha de
 *  vencimiento original (si ya llegó, en este mismo momento). */
export function confirmCycleRenewal(accountId: number):
  { ok: true; newExpiresAt: string; renewedCount: number; freedCount: number } | { ok: false; error: string } {
  const account = getAccountById(accountId);
  if (!account || !account.hasProfiles || !account.expiresAt) return { ok: false, error: "Cuenta no encontrada." };
  if (account.renewalCleanupDueAt) return { ok: false, error: "Esta cuenta ya se confirmó en este ciclo." };

  const renewing = account.profiles.filter(p => p.clientPhone && p.renewalStatus === "yes");
  if (renewing.length === 0) return { ok: false, error: "Nadie pagó la renovación de esta cuenta todavía." };

  const originalExpiresAt = account.expiresAt;
  const newExpiresAt = addDaysISO(originalExpiresAt, RENEW_DAYS);
  applyRenewalExtension(account.id, newExpiresAt, originalExpiresAt);

  const platformTag = getCatalogProductByPlatform(account.platform)?.title || "";
  logRenewalHistory(renewing.map(p => ({
    accountId: account.id, platform: account.platform, platformTag,
    clientPhone: p.clientPhone, profileName: p.profileName, newExpiresAt,
  })));
  createCustomerNotifications(renewing.filter(p => p.wholesalerId == null).map(p => ({
    clientPhone: p.clientPhone, type: "renewed" as const,
    platform: account.platform, accountEmail: account.email,
  })));
  for (const wid of new Set(renewing.map(p => p.wholesalerId).filter((w): w is number => w != null))) {
    createWholesalerNotification(wid, "renewal_active", account.platform, account.email);
  }

  // Si ya llegó (o pasó) la fecha original, se saca hoy mismo a quien no
  // pagó; si no, lo hace el corte diario en esa fecha (renewal_cleanup_due_at).
  const left = daysLeft(originalExpiresAt);
  const freedCount = left !== null && left <= 1 ? applyRenewalCleanup(account.id).freedCount : 0;
  return { ok: true, newExpiresAt, renewedCount: renewing.length, freedCount };
}


// ─────────────────────────────────────────────────────────────
// CUENTAS QUE NO CONVIENE RENOVAR (la mitad o menos pagó) — 1 día antes de
// vencer, a los que sí pagaron se los mueve a un cupo libre de otra cuenta
// que les dure hasta su fecha nueva; si no hay, quedan en "Pendientes de
// cuenta nueva" (Accesos) hasta que el admin cargue cuentas nuevas. La
// cuenta vieja se deja vencer (no se renueva con el proveedor).
// ─────────────────────────────────────────────────────────────

function notifyNewAccount(clientPhone: string, wholesalerId: number | null, platform: string, accountId: number, expiresAt: string): void {
  const acc = getAccountById(accountId);
  if (!acc) return;
  const profile = acc.profiles.find(p => p.clientPhone && p.clientPhone.slice(-9) === clientPhone.replace(/\D/g, "").slice(-9));
  const detail = `📧 Correo: ${acc.email}` + (acc.password ? `\n🔑 Contraseña: ${acc.password}` : "") +
    (profile?.profileName ? `\n👤 Perfil: ${profile.profileName}` : "") +
    `\n📅 Vence: ${expiresAt}\n\n¡Tu renovación ya está activa en esta cuenta nueva! Cualquier inconveniente, estamos atentos. 😊`;
  if (wholesalerId != null) createWholesalerNotification(wholesalerId, "account_replaced", platform, acc.email, detail);
  else createCustomerNotification(clientPhone, "account_replaced", platform, acc.email, detail);
}

export type RelocationResult = { relocated: number; pending: number; accounts: string[] };

export function relocateUnworthyRenewals(): RelocationResult {
  const result: RelocationResult = { relocated: 0, pending: 0, accounts: [] };
  for (const a of listCycleRenewalsAwaitingConfirmation()) {
    if (a.worthRenewing || a.daysLeft === null || a.daysLeft > 1 || !a.newExpiresAt) continue;
    result.accounts.push(`${a.platform} — ${a.email}`);
    for (const p of a.renewing) {
      // «Mejor hueco»: cuenta en uso que cubre su fecha nueva y menos sobra; la nueva, al final.
      const best = pickBestFitProfile(a.platform, a.newExpiresAt, {
        wholesalerId: p.wholesalerId, excludeAccountId: a.id, minProviderDate: minTargetExpiry(a.newExpiresAt),
      });
      const target = best ? { id: best.accountId } : undefined;
      if (target) {
        replaceClientAccount({
          clientPhone: p.clientPhone, platform: a.platform, email: a.email,
          targetAccountId: target.id, wholesalerId: p.wholesalerId, expiresAt: a.newExpiresAt,
        });
        notifyNewAccount(p.clientPhone, p.wholesalerId, a.platform, target.id, a.newExpiresAt);
        result.relocated++;
      } else {
        createPendingAssignment({
          platform: a.platform, clientPhone: p.clientPhone, wholesalerId: p.wholesalerId,
          profileName: p.profileName, expiresAt: a.newExpiresAt, fromEmail: a.email,
        });
        // Ya no "renueva" en esta cuenta (que no se renovará): sigue usándola
        // hasta que venza, y deja de bloquear su archivado.
        setProfileRenewal(p.profileId, "");
        result.pending++;
      }
    }
  }
  return result;
}

export type PendingAssigned = {
  pendingId: number; platform: string; clientPhone: string; wholesalerId: number | null; paidUntil: string;
  accountId: number; accountEmail: string; accountExpiresAt: string | null;
};
export type PendingNotPlaced = {
  pendingId: number; platform: string; clientPhone: string; wholesalerId: number | null; paidUntil: string;
  reason: string;
};
export type AssignPendingResult = {
  assigned: number; stillPending: number; assignedList: PendingAssigned[]; notPlaced: PendingNotPlaced[];
};

function ddmm(dateISO: string): string {
  const [, m, d] = dateISO.split("-");
  return `${d}/${m}`;
}

/** "Asignar pendientes" (Accesos) — y también en el corte diario: todos de
 *  una vez, los más antiguos primero, repartidos entre TODAS las cuentas de
 *  su plataforma con cupo libre. Cada uno va a la cuenta con cupo que vence
 *  antes pero igual le dura lo suficiente (ver minTargetExpiry): así las
 *  cuentas más largas quedan para quien las necesita. Los que no entran
 *  siguen pendientes, con el motivo.
 *  Clientes de pocos días (≤ 5, plataformas del cerebro): van al final y no
 *  gastan lugar de una cuenta larga — comparten el perfil de otro cliente. */
export const assignPendingClients = db.transaction((): AssignPendingResult => {
  const today = limaTodayISO();
  const result: AssignPendingResult = { assigned: 0, stillPending: 0, assignedList: [], notPlaced: [] };
  const slotsByPlatform = new Map<string, { id: number; email: string; expiresAt: string | null; free: number; renewing: boolean; dropping: boolean }[]>();
  const tomorrow = addDaysISO(today, 1);
  const isAligned = (platform: string) => isBrainPlatform(platform) && !isRotatePlatform(platform) && !isSingleBrainPlatform(platform);
  const isShort = (p: { platform: string; expiresAt: string }) => isAligned(p.platform) && p.expiresAt <= addDaysISO(today, SHARE_MAX_DAYS);
  // Primero los de más días (los más antiguos antes); al final los de pocos días, del que más le queda al que menos
  // (si uno tiene que tomar un lugar, el siguiente lo comparte con él).
  const pending = [...listPendingAssignments()].sort((x, y) => Number(isShort(x)) - Number(isShort(y))
    || (isShort(x) ? y.expiresAt.localeCompare(x.expiresAt) : 0) || x.createdAt.localeCompare(y.createdAt) || x.id - y.id);

  for (const pend of pending) {
    let slots = slotsByPlatform.get(pend.platform);
    if (!slots) {
      // Las que vencen antes primero; sin fecha, al final.
      slots = listPlacementSlots(pend.platform, today)
        .map(a => ({ id: a.id, email: a.email, expiresAt: a.expiresAt, free: a.freeCount, renewing: a.renewing, dropping: a.dropping }))
        .sort((x, y) => (x.expiresAt ?? "9999-12-31").localeCompare(y.expiresAt ?? "9999-12-31") || x.id - y.id);
      slotsByPlatform.set(pend.platform, slots);
    }
    const need = minTargetExpiry(pend.expiresAt);
    const base = { pendingId: pend.id, platform: pend.platform, clientPhone: pend.clientPhone, wholesalerId: pend.wholesalerId, paidUntil: pend.expiresAt };
    // Cerebro (cuentas de perfiles que se renuevan): la cuenta destino tiene que durar
    // hasta la fecha del cliente (o estar marcada para renovar), y se prefiere
    // la que mejor le cae a su ciclo (regalo de hasta 3 días, nunca se quitan días).
    const aligned = isAligned(pend.platform);
    const short = isShort(pend);
    if (short && pend.expiresAt < today) {
      // Ya terminó: darle un lugar sería regalar una cuenta. Si venía de otra cuenta (cerebro), se cierra solo.
      if (pend.fromEmail) markPendingAssigned(pend.id, null);
      else result.notPlaced.push({ ...base, reason: `Su fecha ya pasó (${ddmm(pend.expiresAt)})` });
      continue;
    }
    if (short) {
      const extra = (t: (typeof slots)[number]) => fitInfo(pend.platform, { accountId: t.id, providerDate: t.expiresAt, inUse: true, renewing: t.renewing }, pend.expiresAt, today);
      const good = slots.some(t => { if (t.free <= 0 || t.dropping) return false; const f = extra(t); return f.covers && !f.isNew && (f.excessDays ?? Infinity) <= SHORT_MAX_EXTRA_DAYS; });
      const host = good ? null : findShareHost(pend.platform, pend.expiresAt, pend.clientPhone);
      if (host) {
        addSharedClient(host, { clientPhone: pend.clientPhone, wholesalerId: pend.wholesalerId, expiresAt: pend.expiresAt, fromEmail: pend.fromEmail });
        markPendingAssigned(pend.id, host.accountId);
        notifyNewAccount(pend.clientPhone, pend.wholesalerId, pend.platform, host.accountId, pend.expiresAt);
        result.assignedList.push({ ...base, accountId: host.accountId, accountEmail: host.email, accountExpiresAt: host.expiresAt });
        continue;
      }
    }

    // Combo de varios meses en una plataforma sin ciclo de perfiles (ChatGPT, Spotify, Claude…): ninguna cuenta
    // dura hasta su fecha; se entrega igual que una venta con ese plan, por los días que le quedan.
    const left = daysBetween(today, pend.expiresAt);
    if (pend.planMonths && !aligned && left > 31) {
      const sold = sellProfile(pend.platform, pend.clientPhone, pend.orderRef, null, { days: left, months: pend.planMonths });
      if (!sold) { result.notPlaced.push({ ...base, reason: `No hay cupos libres de ${pend.platform}` }); continue; }
      markPendingAssigned(pend.id, sold.accountId);
      slotsByPlatform.delete(pend.platform); // se tomó un cupo: se vuelve a leer
      result.assignedList.push({ ...base, accountId: sold.accountId, accountEmail: sold.email, accountExpiresAt: sold.expiresAt });
      continue;
    }

    let placed: { id: number; email: string; expiresAt: string | null; free: number; renewing: boolean; dropping: boolean } | null = null;
    let placedDate = pend.expiresAt;
    for (;;) {
      let target: (typeof slots)[number] | undefined;
      if (aligned) {
        let fits = slots.filter(t => t.free > 0 && (!t.expiresAt || t.renewing || t.expiresAt >= pend.expiresAt));
        // Plan largo (p. ej. anual): ninguna cuenta mensual dura hasta su fecha.
        // Va a una cuenta que sigue (no vence mañana ni está marcada para
        // dejarse vencer): el cerebro la renueva mientras tenga clientes que
        // siguen (las de clientes anuales siempre se renuevan).
        if (fits.length === 0) fits = slots.filter(t => t.free > 0 && !t.dropping && (!t.expiresAt || t.expiresAt > tomorrow));
        // sort estable: el orden de antes (la que vence antes) queda como desempate
        target = fits.map((t, i) => ({ t, i, fit: alignRank(pend.expiresAt, t.expiresAt) }))
          // Pocos días: la que vence antes (nunca la nueva si hay otra).
          .sort((x, y) => (short ? 0 : x.fit.rank - y.fit.rank) || x.i - y.i)[0]?.t;
      } else {
        target = slots.find(t => t.free > 0 && (!t.expiresAt || t.expiresAt >= need));
      }
      if (!target) break;
      const fit = aligned ? alignRank(pend.expiresAt, target.expiresAt) : null;
      const date = !short && fit && fit.gift > 0 && fit.date ? fit.date : pend.expiresAt;
      const profileId = assignClientToFreeProfile({
        accountId: target.id, clientPhone: pend.clientPhone, wholesalerId: pend.wholesalerId, expiresAt: date,
      });
      if (profileId) {
        if (pend.planMonths) db.prepare(`UPDATE access_profiles SET plan_months = ?, order_ref = ? WHERE id = ?`).run(pend.planMonths, pend.orderRef, profileId);
        target.free--; placed = target; placedDate = date;
        if (date !== pend.expiresAt) recordGift("mudanza", pend.platform, target.id, profileId, pend.expiresAt, date);
        break;
      }
      target.free = 0; // ya no le quedaba cupo de verdad
    }

    if (!placed) {
      const withRoom = slots.filter(t => t.free > 0 && !(aligned && (t.dropping || (!!t.expiresAt && t.expiresAt <= tomorrow))));
      const latest = withRoom.map(t => t.expiresAt ?? "").sort().pop() ?? "";
      result.notPlaced.push({
        ...base,
        reason: withRoom.length === 0
          ? `No hay cupos libres de ${pend.platform}${aligned ? " en cuentas que siguen (sube cuentas nuevas)" : ""}`
          : `Las cuentas con cupo de ${pend.platform} vencen el ${ddmm(latest)}; necesita una que dure hasta el ${ddmm(aligned ? pend.expiresAt : need)} (pagó hasta el ${ddmm(pend.expiresAt)})`,
      });
      continue;
    }

    markPendingAssigned(pend.id, placed.id);
    notifyNewAccount(pend.clientPhone, pend.wholesalerId, pend.platform, placed.id, placedDate);
    result.assignedList.push({ ...base, accountId: placed.id, accountEmail: placed.email, accountExpiresAt: placed.expiresAt });
  }

  result.assigned = result.assignedList.length;
  result.stillPending = countPendingAssignments();
  return result;
});
