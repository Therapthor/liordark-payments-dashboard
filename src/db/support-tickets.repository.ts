import { db } from "./db";
import { getCatalogProductByPlatform } from "./catalog.repository";
import { findWholesalerById } from "./wholesaler.repository";

// ─────────────────────────────────────────────────────────────
// SOPORTES — reportes «sin suscripción» que el cliente manda desde el
// asistente de liordark.com (solo botones, sin chat) → panel > Soportes.
//
// Estados: pending (recién enviado) → seen (el admin tocó «En revisión»)
// → attended (resuelto: resolution = 'active' si la cuenta sí tenía
// suscripción, 'solved' si se arregló, 'replaced' si se le cambió).
// Un cliente no puede reportar la misma cuenta mientras su reporte siga
// abierto (ver findOpenTicketForAccount).
// ─────────────────────────────────────────────────────────────

// Respuestas del equipo a un reporte (el cliente o el mayorista las ve bajo el reporte).
db.exec(`
  CREATE TABLE IF NOT EXISTS support_ticket_replies (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id  INTEGER NOT NULL,
    author     TEXT    NOT NULL DEFAULT 'admin',
    text       TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_support_ticket_replies_ticket ON support_ticket_replies(ticket_id);
`);

export type SupportTicketReply = { id: number; ticketId: number; author: string; text: string; createdAt: string };

function toReply(r: any): SupportTicketReply {
  return { id: r.id, ticketId: r.ticket_id, author: r.author, text: r.text, createdAt: r.created_at };
}

export function addSupportTicketReply(ticketId: number, text: string, author = "admin"): SupportTicketReply {
  const info = db.prepare(`INSERT INTO support_ticket_replies (ticket_id, author, text) VALUES (?, ?, ?)`).run(ticketId, author, text);
  return toReply(db.prepare(`SELECT * FROM support_ticket_replies WHERE id = ?`).get(info.lastInsertRowid));
}

/** Respuestas de varios reportes de una vez, agrupadas por reporte (más viejas primero). */
export function listRepliesByTickets(ticketIds: number[]): Map<number, SupportTicketReply[]> {
  const out = new Map<number, SupportTicketReply[]>();
  if (!ticketIds.length) return out;
  const rows = db.prepare(`
    SELECT * FROM support_ticket_replies WHERE ticket_id IN (${ticketIds.map(() => "?").join(",")}) ORDER BY id ASC
  `).all(...ticketIds) as any[];
  for (const r of rows) {
    const list = out.get(r.ticket_id) ?? [];
    list.push(toReply(r));
    out.set(r.ticket_id, list);
  }
  return out;
}

export type SupportTicketStatus = "pending" | "seen" | "attended";
export type SupportTicketResolution = "" | "active" | "solved" | "replaced" | "reactivated" | "renewed";

export type SupportTicketKind = "" | "account" | "codes" | "system" | "renewal";

export type SupportTicket = {
  id:              number;
  clientPhone:     string;
  wholesalerId:    number | null; // null = lo reportó un cliente de liordark.com
  wholesalerName:  string;
  wholesalerPhone: string;
  kind:            SupportTicketKind; // '' = reporte «sin suscripción» de liordark.com
  profileId:       number | null;
  platform:        string;
  platformTag:     string;
  accountEmail:    string;
  accountPassword: string;
  profileName:     string;
  provider:        string;
  problem:         string;
  status:          SupportTicketStatus;
  resolution:      SupportTicketResolution;
  resolutionMessage: string;
  createdAt:       string;
  reviewedAt:      string | null;
  attendedAt:      string | null;
  replacedAt:      string | null;
  details:         string;      // solo incidencias del sistema
};

function toTicket(row: any): SupportTicket {
  const wholesaler = row.wholesaler_id ? findWholesalerById(row.wholesaler_id) : null;
  return {
    id:              row.id,
    clientPhone:     row.client_phone,
    wholesalerId:    row.wholesaler_id,
    wholesalerName:  wholesaler?.displayName || "",
    wholesalerPhone: wholesaler?.phone || "",
    kind:            (row.kind || "") as SupportTicketKind,
    profileId:       row.profile_id ?? null,
    platform:        row.platform,
    platformTag:     getCatalogProductByPlatform(row.platform)?.title || row.platform,
    accountEmail:    row.account_email,
    accountPassword: row.account_password,
    profileName:     row.profile_name || "",
    provider:        row.provider,
    problem:         row.problem,
    status:          row.status,
    resolution:      row.resolution || "",
    resolutionMessage: row.resolution_message || "",
    createdAt:       row.created_at,
    reviewedAt:      row.reviewed_at ?? null,
    attendedAt:      row.attended_at,
    replacedAt:      row.replaced_at,
    details:         row.details || "",
  };
}

function last9(phone: string): string {
  return String(phone || "").replace(/\D/g, "").slice(-9);
}

export function createSupportTicket(params: {
  clientPhone: string; wholesalerId?: number | null; platform: string; accountEmail: string;
  accountPassword: string; profileName?: string; provider: string; problem: string;
  kind?: SupportTicketKind; profileId?: number | null;
}): SupportTicket {
  const info = db.prepare(`
    INSERT INTO support_tickets (client_phone, wholesaler_id, platform, account_email, account_password, profile_name, provider, problem, kind, profile_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.clientPhone, params.wholesalerId ?? null, params.platform.trim().toUpperCase(),
    params.accountEmail, params.accountPassword, params.profileName ?? "", params.provider, params.problem,
    params.kind ?? "", params.profileId ?? null
  );
  return toTicket(db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid));
}

/**
 * Incidencia automática del sistema (Soportes del panel): ej. «Manguito Pro:
 * la API se quedó sin saldo». Si ya hay una abierta con el mismo título, no
 * se repite: solo se actualiza el detalle y cuántas veces pasó.
 */
export function createSystemIncident(title: string, details: string, area = "MANGUITO PRO"): SupportTicket | null {
  const t = title.slice(0, 120);
  const d = details.slice(0, 2000);
  const open = db.prepare(`
    SELECT id, details FROM support_tickets WHERE kind = 'system' AND problem = ? AND status != 'attended' ORDER BY id DESC LIMIT 1
  `).get(t) as { id: number; details: string } | undefined;
  if (open) {
    const m = /\n\n🔁 Se repitió (\d+) vez/.exec(open.details);
    const n = m ? Number(m[1]) + 1 : 1;
    const stamp = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    db.prepare(`UPDATE support_tickets SET details = ? WHERE id = ?`)
      .run(`${d}\n\n🔁 Se repitió ${n} vez/veces · última: ${stamp} (hora Lima)`, open.id);
    return null;
  }
  const info = db.prepare(`
    INSERT INTO support_tickets (client_phone, wholesaler_id, platform, account_email, account_password, profile_name, provider, problem, kind, profile_id, details)
    VALUES ('', NULL, ?, '', '', '', 'Sistema', ?, 'system', NULL, ?)
  `).run(area.trim().toUpperCase().slice(0, 40) || "SISTEMA", t, d);
  return getSupportTicketById(Number(info.lastInsertRowid));
}

export function getSupportTicketById(id: number): SupportTicket | null {
  const row = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(id);
  return row ? toTicket(row) : null;
}

/** Abiertos primero (más viejos arriba: se atienden en orden), luego los
 *  resueltos más recientes. */
export function listSupportTickets(limit = 300): SupportTicket[] {
  return (db.prepare(`
    SELECT * FROM support_tickets
    ORDER BY (status = 'attended') ASC,
             CASE WHEN status = 'attended' THEN 0 ELSE julianday(created_at) END ASC,
             COALESCE(attended_at, created_at) DESC
    LIMIT ?
  `).all(limit) as any[]).map(toTicket);
}

/** Reporte abierto (pendiente o en revisión) de ESTA cuenta de ESTE cliente. */
export function findOpenTicketForAccount(phone: string, platform: string, email: string, kind: "codes" | "account" = "account"): SupportTicket | null {
  // «account» = reportes de la cuenta (sin suscripción…); «codes» = pedidos de
  // restablecer los intentos de códigos. Uno no tapa al otro.
  // Las renovaciones por hacer con el proveedor no son un problema de la cuenta.
  const kindSql = kind === "codes" ? "kind = 'codes'" : "kind NOT IN ('codes', 'renewal')";
  const row = db.prepare(`
    SELECT * FROM support_tickets
    WHERE substr(client_phone, -9) = ? AND wholesaler_id IS NULL AND ${kindSql}
      AND platform = ? AND lower(account_email) = lower(?) AND status IN ('pending', 'seen')
    ORDER BY id DESC LIMIT 1
  `).get(last9(phone), platform.trim().toUpperCase(), email.trim());
  return row ? toTicket(row) : null;
}

/** Reportes del cliente de liordark.com (los abiertos primero, luego los
 *  cerrados de los últimos 60 días) — para su sección «Soporte». */
export function listClientTickets(phone: string, limit = 30): SupportTicket[] {
  return (db.prepare(`
    SELECT * FROM support_tickets
    WHERE substr(client_phone, -9) = ? AND wholesaler_id IS NULL
      AND (status IN ('pending', 'seen') OR created_at >= datetime('now', '-60 days'))
    ORDER BY (status = 'attended') ASC, id DESC
    LIMIT ?
  `).all(last9(phone), limit) as any[]).map(toTicket);
}

/** Pedidos abiertos de «restablecer intentos de códigos» de este cliente. */
export function listOpenClientCodesTickets(phone: string): SupportTicket[] {
  return (db.prepare(`
    SELECT * FROM support_tickets
    WHERE substr(client_phone, -9) = ? AND wholesaler_id IS NULL AND kind = 'codes' AND status IN ('pending', 'seen')
  `).all(last9(phone)) as any[]).map(toTicket);
}

/** Reportes de hoy (hora Lima) de este cliente — tope anti-spam. */
export function countTicketsTodayForClient(phone: string): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM support_tickets
    WHERE substr(client_phone, -9) = ? AND wholesaler_id IS NULL
      AND date(created_at, '-5 hours') = date('now', '-5 hours')
  `).get(last9(phone)) as { n: number };
  return row.n;
}

// ── Panel mayorista ──

/** Reporte abierto de este tipo para esta venta (perfil) del mayorista. */
export function findOpenWholesalerTicket(wholesalerId: number, profileId: number, kind: SupportTicketKind): SupportTicket | null {
  const row = db.prepare(`
    SELECT * FROM support_tickets
    WHERE wholesaler_id = ? AND profile_id = ? AND kind = ? AND status IN ('pending', 'seen')
    ORDER BY id DESC LIMIT 1
  `).get(wholesalerId, profileId, kind);
  return row ? toTicket(row) : null;
}

/** Reportes de hoy (hora Lima) de este mayorista — tope anti-spam. */
export function countWholesalerTicketsToday(wholesalerId: number): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM support_tickets
    WHERE wholesaler_id = ? AND date(created_at, '-5 hours') = date('now', '-5 hours')
  `).get(wholesalerId) as { n: number };
  return row.n;
}

/** Sus reportes, los abiertos primero. */
export function listWholesalerTickets(wholesalerId: number, limit = 30): SupportTicket[] {
  return (db.prepare(`
    SELECT * FROM support_tickets WHERE wholesaler_id = ?
    ORDER BY (status = 'attended') ASC, id DESC LIMIT ?
  `).all(wholesalerId, limit) as any[]).map(toTicket);
}

export function countPendingSupportTickets(): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM support_tickets WHERE status IN ('pending', 'seen')
  `).get() as { n: number };
  return row.n;
}

/** «En revisión» — solo avanza pending→seen, nunca reabre uno resuelto. */
export function markSupportTicketSeen(id: number): SupportTicket | null {
  db.prepare(`
    UPDATE support_tickets SET status = 'seen', reviewed_at = datetime('now') WHERE id = ? AND status = 'pending'
  `).run(id);
  return getSupportTicketById(id);
}

export function markSupportTicketResolved(
  id: number, resolution: Exclude<SupportTicketResolution, "">, message: string
): SupportTicket | null {
  db.prepare(`
    UPDATE support_tickets
    SET status = 'attended', attended_at = datetime('now'), resolution = ?, resolution_message = ?,
        replaced_at = CASE WHEN ? = 'replaced' THEN datetime('now') ELSE replaced_at END
    WHERE id = ?
  `).run(resolution, message.trim(), resolution, id);
  return getSupportTicketById(id);
}


/** Bandeja del panel: reportes abiertos + los de los últimos `days` días (los más recientes primero). */
export function listInboxTickets(days: number, limit = 500): SupportTicket[] {
  const since = `-${Math.floor(days)} days`;
  return (db.prepare(`
    SELECT * FROM support_tickets
    WHERE status != 'attended' OR created_at >= datetime('now', ?) OR attended_at >= datetime('now', ?)
    ORDER BY id DESC LIMIT ?
  `).all(since, since, limit) as any[]).map(toTicket);
}
