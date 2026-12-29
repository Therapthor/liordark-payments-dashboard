import { db } from "./db";
import { releaseProfile, startLongSeat, assignProfileClient, type ReplaceSnapshot } from "./access.repository";
import { createManualOverride, deleteManualOverride } from "./manual-overrides.repository";

// ─────────────────────────────────────────────────────────────
// «↩️ REVERSA» — antes de cambiarle la cuenta a un cliente se guarda una foto
// de dónde estaba (cuenta, perfil, fecha). Si el cambio fue un error, se
// regresa a esa foto: solo el último cambio de ese cliente en esa plataforma
// y dentro de 7 días. Ver replaceClientTo (support-reports.service.ts).
// ─────────────────────────────────────────────────────────────

export const UNDO_DAYS = 7;

const last9 = (p: string) => String(p).replace(/\D/g, "").slice(-9);

export type NewPlace = {
  kind: "profile" | "override"; accountId: number | null; accountEmail: string;
  profileId: number | null; overrideId: number | null; profileName: string; accountExpiresBefore: string | null;
};

export function recordAccountChange(p: {
  platform: string; clientPhone: string; wholesalerId: number | null; mode: string; temporary: boolean;
  from: ReplaceSnapshot; to: NewPlace; ticketId?: number | null;
}): number {
  const info = db.prepare(`
    INSERT INTO account_change_undo
      (platform, client_phone, wholesaler_id, mode, temporary, from_kind, from_account_id, from_account_email, from_profile_id,
       from_profile_name, from_expires_at, from_snapshot, to_kind, to_account_id, to_account_email, to_profile_id, to_override_id,
       to_profile_name, to_account_expires_before, ticket_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    p.platform.trim().toUpperCase(), String(p.clientPhone).replace(/\D/g, ""), p.wholesalerId, p.mode, p.temporary ? 1 : 0,
    p.from.kind, p.from.accountId, p.from.accountEmail, p.from.profileId, p.from.profileName, p.from.expiresAt,
    JSON.stringify(p.from.data), p.to.kind, p.to.accountId, p.to.accountEmail, p.to.profileId, p.to.overrideId,
    p.to.profileName, p.to.accountExpiresBefore, p.ticketId ?? null
  );
  return Number(info.lastInsertRowid);
}

/** El cambio se hizo desde una renovación pendiente («Pedidos pendientes»): si se
 *  regresa, la cuenta de antes vuelve a quedar por renovar, como estaba. */
export function attachPendingRenewal(undoId: number, p: { prev: string | null; accountDate: string | null; renewalProfileId: number | null; clientDate?: { override: string | null; date: string | null } }): void {
  const r = db.prepare(`SELECT from_snapshot AS s FROM account_change_undo WHERE id = ?`).get(undoId) as { s: string } | undefined;
  if (!r) return;
  const snap = { ...JSON.parse(r.s || "{}"), _pending: { prev: p.prev, accountDate: p.accountDate, renewalProfileId: p.renewalProfileId } } as Record<string, unknown>;
  if (p.clientDate) snap.expires_override = p.clientDate.override; // aún no se le sumaban los días
  db.prepare(`UPDATE account_change_undo SET from_snapshot = ?, from_expires_at = COALESCE(?, from_expires_at) WHERE id = ?`).run(JSON.stringify(snap), p.clientDate?.date ?? null, undoId);
}

export type UndoRow = {
  id: number; createdAt: string; platform: string; clientPhone: string; wholesalerId: number | null; temporary: boolean;
  fromKind: "profile" | "override"; fromAccountId: number | null; fromAccountEmail: string; fromProfileId: number | null;
  fromProfileName: string; fromExpiresAt: string | null; fromSnapshot: Record<string, any>;
  toKind: "profile" | "override"; toAccountId: number | null; toAccountEmail: string; toProfileId: number | null;
  toOverrideId: number | null; toProfileName: string; toAccountExpiresBefore: string | null;
  ticketId: number | null; undoneAt: string | null;
};

function toUndo(r: any): UndoRow {
  let snap: Record<string, any> = {};
  try { snap = JSON.parse(r.from_snapshot || "{}"); } catch { /* foto dañada */ }
  return {
    id: r.id, createdAt: r.created_at, platform: r.platform, clientPhone: r.client_phone, wholesalerId: r.wholesaler_id ?? null,
    temporary: r.temporary === 1, fromKind: r.from_kind, fromAccountId: r.from_account_id, fromAccountEmail: r.from_account_email,
    fromProfileId: r.from_profile_id, fromProfileName: r.from_profile_name, fromExpiresAt: r.from_expires_at, fromSnapshot: snap,
    toKind: r.to_kind, toAccountId: r.to_account_id, toAccountEmail: r.to_account_email, toProfileId: r.to_profile_id,
    toOverrideId: r.to_override_id, toProfileName: r.to_profile_name, toAccountExpiresBefore: r.to_account_expires_before,
    ticketId: r.ticket_id, undoneAt: r.undone_at,
  };
}

export function getUndoRow(id: number): UndoRow | null {
  const r = db.prepare(`SELECT * FROM account_change_undo WHERE id = ?`).get(id);
  return r ? toUndo(r) : null;
}

/** Motivo por el que NO se puede regresar (null = sí se puede). */
function whyNotUndoable(u: UndoRow): string | null {
  if (u.undoneAt) return "Este cambio ya se regresó antes.";
  const recent = db.prepare(`SELECT 1 FROM account_change_undo WHERE id = ? AND created_at >= datetime('now', ?)`).get(u.id, `-${UNDO_DAYS} days`);
  if (!recent) return `Pasaron más de ${UNDO_DAYS} días: ya no se puede regresar.`;
  const later = db.prepare(`
    SELECT 1 FROM account_change_undo WHERE id > ? AND platform = ? AND substr(client_phone, -9) = ? AND undone_at IS NULL LIMIT 1
  `).get(u.id, u.platform, last9(u.clientPhone));
  if (later) return "Después de este cambio hubo otro para este cliente: solo se puede regresar el último.";
  return null;
}

function findUndoId(col: "to_profile_id" | "to_override_id" | "ticket_id", value: number): number | null {
  const r = db.prepare(`SELECT id FROM account_change_undo WHERE ${col} = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1`).get(value) as { id: number } | undefined;
  if (!r) return null;
  const u = getUndoRow(r.id);
  return u && !whyNotUndoable(u) ? u.id : null;
}
/** Id del cambio que se puede regresar para… (null si no hay o ya no se puede). */
export const undoIdForProfile = (profileId: number) => findUndoId("to_profile_id", profileId);
export const undoIdForOverride = (overrideId: number) => findUndoId("to_override_id", overrideId);
export const undoIdForTicket = (ticketId: number) => findUndoId("ticket_id", ticketId);

export type UndoResult = {
  undo: UndoRow; accountId: number | null; email: string; profileName: string; expiresAt: string | null; fullAccount: boolean;
};

/** Regresa al cliente a su cuenta/perfil/fecha de antes. Todo o nada. */
export const undoAccountChange = db.transaction((id: number): UndoResult => {
  const u = getUndoRow(id);
  if (!u) throw new Error("No encontré ese cambio.");
  const why = whyNotUndoable(u);
  if (why) throw new Error(why);
  const d9 = last9(u.clientPhone);

  // Que el cliente siga donde lo dejó el cambio.
  if (u.toKind === "profile") {
    const cur = db.prepare(`SELECT client_phone AS ph FROM access_profiles WHERE id = ?`).get(u.toProfileId) as { ph: string } | undefined;
    if (!cur || last9(cur.ph) !== d9) throw new Error("El cliente ya no está en la cuenta nueva (se cambió o se quitó a mano): no se puede regresar.");
  } else {
    const cur = db.prepare(`SELECT 1 FROM manual_account_overrides WHERE id = ?`).get(u.toOverrideId);
    if (!cur) throw new Error("El reemplazo temporal del cliente ya no existe: no se puede regresar.");
  }

  // 1) Buscar dónde regresarlo (antes de tocar nada).
  const snap = u.fromSnapshot;
  let restoreProfileId: number | null = null;
  let outEmail = u.fromAccountEmail;
  let outName = u.fromProfileName;
  let fullAccount = false;
  if (u.fromKind === "profile") {
    const acc = db.prepare(`SELECT id, email, has_profiles AS hp FROM access_accounts WHERE id = ?`).get(u.fromAccountId) as { id: number; email: string; hp: number } | undefined;
    if (!acc) throw new Error("La cuenta original ya no existe en Accesos: no se puede regresar.");
    outEmail = acc.email;
    fullAccount = !acc.hp;
    const wid = u.wholesalerId;
    const freeOk = `client_phone = '' AND (wholesaler_id IS NULL OR wholesaler_id IS ${wid === null ? "NULL" : String(Number(wid))})`;
    const orig = u.fromProfileId
      ? db.prepare(`SELECT id FROM access_profiles WHERE id = ? AND account_id = ? AND ${freeOk}`).get(u.fromProfileId, acc.id) as { id: number } | undefined
      : undefined;
    if (orig) restoreProfileId = orig.id;
    else {
      const other = db.prepare(`
        SELECT id FROM access_profiles WHERE account_id = ? AND ${freeOk} AND pin_reset_pending = 0 ORDER BY slot_number ASC LIMIT 1
      `).get(acc.id) as { id: number } | undefined;
      if (!other) throw new Error("Su perfil de antes ya lo tiene otro cliente y la cuenta original no tiene otro perfil libre. No se cambió nada.");
      restoreProfileId = other.id;
    }
    outName = (db.prepare(`SELECT profile_name AS n FROM access_profiles WHERE id = ?`).get(restoreProfileId) as { n: string }).n || "";
    if (fullAccount) outName = "";
  }

  // 2) Soltar el lugar nuevo.
  if (u.toKind === "profile") {
    releaseProfile(u.toProfileId!, "reversa");
    if (u.toAccountId && u.toAccountExpiresBefore) {
      db.prepare(`UPDATE access_accounts SET expires_at = ?, updated_at = datetime('now') WHERE id = ?`).run(u.toAccountExpiresBefore, u.toAccountId);
    }
  } else {
    deleteManualOverride(u.toOverrideId!);
  }

  // 3) Ponerlo de vuelta.
  if (u.fromKind === "profile") {
    assignProfileClient(restoreProfileId!, u.clientPhone);
    db.prepare(`
      UPDATE access_profiles
      SET wholesaler_id = ?, seen_by_wholesaler = ?, renewal_status = ?, order_ref = ?, expires_override = ?,
          plan_months = ?, moved_at = ?, pin_reset_pending = CASE WHEN id = ? THEN ? ELSE pin_reset_pending END,
          replaced_from = NULL, replaced_at = NULL, replaced_by = NULL
      WHERE id = ?
    `).run(
      snap.wholesaler_id ?? null, snap.seen_by_wholesaler ?? 1, snap.renewal_status ?? "", snap.order_ref ?? "",
      snap.expires_override ?? null, snap.plan_months ?? null, snap.moved_at ?? null,
      u.fromProfileId, snap.pin_reset_pending ?? 0, restoreProfileId
    );
    // Venía de una renovación por hacer: la cuenta vuelve a «Pedidos pendientes».
    const pend = snap._pending;
    if (pend) {
      db.prepare(`UPDATE access_accounts SET activation_pending = 1, activation_prev = ?, renewal_profile_id = ?, expires_at = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(pend.prev ?? null, pend.renewalProfileId ? restoreProfileId : null, pend.accountDate ?? null, u.fromAccountId);
    }
    // Tenía un plan largo en una cuenta individual: vuelve con su fecha (y el aviso mensual del proveedor).
    const now = db.prepare(`SELECT expires_at AS e FROM access_accounts WHERE id = ?`).get(u.fromAccountId) as { e: string | null };
    if (!pend && fullAccount && !snap.expires_override && u.fromExpiresAt && now.e && u.fromExpiresAt > now.e) {
      const left = (Date.parse(u.fromExpiresAt) - Date.now()) / 86400e3;
      startLongSeat(u.fromAccountId!, u.fromExpiresAt, left > 190 ? 12 : left > 95 ? 6 : 3);
    }
  } else {
    createManualOverride({
      clientPhone: u.clientPhone, wholesalerId: u.wholesalerId, platform: u.platform, email: snap.email ?? u.fromAccountEmail,
      password: snap.password ?? "", profileName: snap.profile_name ?? "", provider: snap.provider ?? "",
      expiresAt: snap.expires_at ?? null, replacedFrom: snap.replaced_from ?? "",
    });
  }

  db.prepare(`UPDATE account_change_undo SET undone_at = datetime('now') WHERE id = ?`).run(u.id);
  return { undo: u, accountId: u.fromAccountId, email: outEmail, profileName: outName, expiresAt: u.fromExpiresAt, fullAccount };
});
