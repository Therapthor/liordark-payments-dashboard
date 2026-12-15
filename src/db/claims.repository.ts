import { db } from "./db";

// ─────────────────────────────────────────────────────────────
// LIBRO DE RECLAMACIONES VIRTUAL (Ley 29571 y su reglamento).
// Cada hoja queda guardada con su número correlativo (AAAA-NNNNNN). El
// dueño la responde desde el panel (Configuración › Reclamaciones) y la
// respuesta sale por correo al consumidor. Plazo legal: 15 días hábiles.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS consumer_claims (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    year           INTEGER NOT NULL,
    seq            INTEGER NOT NULL,
    number         TEXT    NOT NULL UNIQUE,          -- 2026-000001
    claim_date     TEXT    NOT NULL,                 -- fecha del reclamo (AAAA-MM-DD, Lima)
    name           TEXT    NOT NULL,
    doc_type       TEXT    NOT NULL,                 -- DNI | CE
    doc_number     TEXT    NOT NULL,
    address        TEXT    NOT NULL,
    email          TEXT    NOT NULL,
    phone          TEXT    NOT NULL,
    is_minor       INTEGER NOT NULL DEFAULT 0,
    guardian_name  TEXT    NOT NULL DEFAULT '',
    guardian_doc_type   TEXT NOT NULL DEFAULT '',
    guardian_doc_number TEXT NOT NULL DEFAULT '',
    item_kind      TEXT    NOT NULL,                 -- producto | servicio
    item_desc      TEXT    NOT NULL,
    amount         TEXT    NOT NULL DEFAULT '',
    kind           TEXT    NOT NULL,                 -- reclamo | queja
    detail         TEXT    NOT NULL,
    request        TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'pendiente', -- pendiente | respondido
    response       TEXT    NOT NULL DEFAULT '',
    responded_at   TEXT,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (year, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_consumer_claims_status ON consumer_claims(status, created_at);
`);

export type Claim = {
  id: number; number: string; claimDate: string; name: string; docType: string; docNumber: string;
  address: string; email: string; phone: string; isMinor: boolean; guardianName: string;
  guardianDocType: string; guardianDocNumber: string; itemKind: string; itemDesc: string;
  amount: string; kind: string; detail: string; request: string; status: string;
  response: string; respondedAt: string | null; createdAt: string;
};

type Row = {
  id: number; number: string; claim_date: string; name: string; doc_type: string; doc_number: string;
  address: string; email: string; phone: string; is_minor: number; guardian_name: string;
  guardian_doc_type: string; guardian_doc_number: string; item_kind: string; item_desc: string;
  amount: string; kind: string; detail: string; request: string; status: string;
  response: string; responded_at: string | null; created_at: string;
};

const toClaim = (r: Row): Claim => ({
  id: r.id, number: r.number, claimDate: r.claim_date, name: r.name, docType: r.doc_type, docNumber: r.doc_number,
  address: r.address, email: r.email, phone: r.phone, isMinor: !!r.is_minor, guardianName: r.guardian_name,
  guardianDocType: r.guardian_doc_type, guardianDocNumber: r.guardian_doc_number, itemKind: r.item_kind,
  itemDesc: r.item_desc, amount: r.amount, kind: r.kind, detail: r.detail, request: r.request, status: r.status,
  response: r.response, respondedAt: r.responded_at, createdAt: r.created_at,
});

const clip = (v: unknown, max: number): string => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

/** Fecha de hoy en Lima (AAAA-MM-DD). */
export function limaToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());
}

export type ClaimInput = Omit<Claim, "id" | "number" | "claimDate" | "status" | "response" | "respondedAt" | "createdAt">;

/** Valida y limpia lo que manda el formulario público. */
export function cleanClaimInput(b: any): { error: string } | { input: ClaimInput } {
  const o = b && typeof b === "object" ? b : {};
  const docType = clip(o.docType, 3).toUpperCase();
  const docNumber = clip(o.docNumber, 20).toUpperCase();
  const isMinor = o.isMinor === true || o.isMinor === "true" || o.isMinor === 1;
  const itemKind = clip(o.itemKind, 10).toLowerCase();
  const kind = clip(o.kind, 10).toLowerCase();
  const input: ClaimInput = {
    name: clip(o.name, 120), docType, docNumber, address: clip(o.address, 200),
    email: clip(o.email, 120).toLowerCase(), phone: clip(o.phone, 20), isMinor,
    guardianName: isMinor ? clip(o.guardianName, 120) : "",
    guardianDocType: isMinor ? clip(o.guardianDocType, 3).toUpperCase() : "",
    guardianDocNumber: isMinor ? clip(o.guardianDocNumber, 20).toUpperCase() : "",
    itemKind, itemDesc: clip(o.itemDesc, 200), amount: clip(o.amount, 20), kind,
    detail: clip(o.detail, 2000), request: clip(o.request, 1000),
  };
  if (input.name.length < 3) return { error: "Escribe tu nombre completo." };
  if (!["DNI", "CE"].includes(docType)) return { error: "Elige DNI o CE." };
  if (docType === "DNI" ? !/^\d{8}$/.test(docNumber) : !/^[A-Z0-9]{6,15}$/.test(docNumber)) {
    return { error: docType === "DNI" ? "El DNI tiene 8 números." : "Revisa tu carné de extranjería." };
  }
  if (input.address.length < 5) return { error: "Escribe tu domicilio." };
  if (!EMAIL_RE.test(input.email)) return { error: "Revisa tu correo." };
  if (!/^\+?[\d\s-]{6,18}$/.test(input.phone)) return { error: "Revisa tu teléfono." };
  if (isMinor) {
    if (input.guardianName.length < 3) return { error: "Escribe el nombre de tu padre, madre o apoderado." };
    if (!["DNI", "CE"].includes(input.guardianDocType)) return { error: "Elige el tipo de documento del apoderado." };
    if (!/^[A-Z0-9]{6,15}$/.test(input.guardianDocNumber)) return { error: "Revisa el documento del apoderado." };
  }
  if (!["producto", "servicio"].includes(itemKind)) return { error: "Indica si es un producto o un servicio." };
  if (input.itemDesc.length < 3) return { error: "Describe el producto o servicio contratado." };
  if (input.amount && !/^\d{1,6}(\.\d{1,2})?$/.test(input.amount.replace(",", "."))) return { error: "Revisa el monto (ej. 15.90)." };
  input.amount = input.amount.replace(",", ".");
  if (!["reclamo", "queja"].includes(kind)) return { error: "Elige Reclamo o Queja." };
  if (input.detail.length < 10) return { error: "Cuéntanos con más detalle qué pasó." };
  if (input.request.length < 5) return { error: "Escribe qué solicitas." };
  return { input };
}

/** Guarda la hoja y le asigna el siguiente número del año. */
export function createClaim(input: ClaimInput): Claim {
  const today = limaToday();
  const year = Number(today.slice(0, 4));
  const insert = db.transaction((): number => {
    const seq = ((db.prepare(`SELECT MAX(seq) AS m FROM consumer_claims WHERE year = ?`).get(year) as { m: number | null }).m ?? 0) + 1;
    const number = `${year}-${String(seq).padStart(6, "0")}`;
    return Number(db.prepare(`
      INSERT INTO consumer_claims (year, seq, number, claim_date, name, doc_type, doc_number, address, email, phone,
        is_minor, guardian_name, guardian_doc_type, guardian_doc_number, item_kind, item_desc, amount, kind, detail, request)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(year, seq, number, today, input.name, input.docType, input.docNumber, input.address, input.email, input.phone,
      input.isMinor ? 1 : 0, input.guardianName, input.guardianDocType, input.guardianDocNumber, input.itemKind,
      input.itemDesc, input.amount, input.kind, input.detail, input.request).lastInsertRowid);
  });
  return getClaim(insert())!;
}

export function getClaim(id: number): Claim | null {
  const r = db.prepare(`SELECT * FROM consumer_claims WHERE id = ?`).get(id) as Row | undefined;
  return r ? toClaim(r) : null;
}

export function listClaims(): Claim[] {
  return (db.prepare(`SELECT * FROM consumer_claims ORDER BY (status = 'pendiente') DESC, id DESC LIMIT 500`).all() as Row[]).map(toClaim);
}

export function countPendingClaims(): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM consumer_claims WHERE status = 'pendiente'`).get() as { n: number }).n;
}

/** Cuántas hojas mandó el mismo correo en las últimas 24 h (freno anti-spam extra). */
export function recentClaimsByEmail(email: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM consumer_claims WHERE email = ? AND created_at > datetime('now','-1 day')`).get(email) as { n: number }).n;
}

export function saveClaimResponse(id: number, response: string): Claim | null {
  db.prepare(`UPDATE consumer_claims SET status = 'respondido', response = ?, responded_at = datetime('now') WHERE id = ?`).run(response, id);
  return getClaim(id);
}
