import crypto from "crypto";
import { db } from "./db";

// ─────────────────────────────────────────────────────────────
// SOPORTE CON IA — chats de liordark.com atendidos por una IA (y por una
// persona del panel cuando hace falta). Mensajes, imágenes que sube el
// cliente y lo que gasta cada llamada a la API. Ver
// services/support-ai.service.ts. (No confundir con support_chats, el
// asistente por reglas de WhatsApp.)
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_support_chats (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    token         TEXT    NOT NULL UNIQUE,
    customer_id   INTEGER,                              -- NULL = sin sesión
    ip_hash       TEXT    NOT NULL DEFAULT '',
    status        TEXT    NOT NULL DEFAULT 'active',    -- active | waiting | human | closed
    topic         TEXT    NOT NULL DEFAULT '',
    close_reason  TEXT    NOT NULL DEFAULT '',
    closed_by     TEXT    NOT NULL DEFAULT '',          -- ai | guard | customer | admin | limit
    abuse         INTEGER NOT NULL DEFAULT 0,           -- 1 = cierre por abuso (aplica pausa)
    handoff_reason TEXT   NOT NULL DEFAULT '',
    msg_count     INTEGER NOT NULL DEFAULT 0,           -- mensajes del cliente
    image_count   INTEGER NOT NULL DEFAULT 0,
    strikes       INTEGER NOT NULL DEFAULT 0,           -- avisos por tema ajeno
    flood         INTEGER NOT NULL DEFAULT 0,           -- mensajes demasiado seguidos
    recovery_sent INTEGER NOT NULL DEFAULT 0,
    last_msg_ms   INTEGER NOT NULL DEFAULT 0,
    last_poll_ms  INTEGER NOT NULL DEFAULT 0,
    admin_unread  INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    closed_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_support_chats_customer ON ai_support_chats(customer_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_ai_support_chats_ip ON ai_support_chats(ip_hash, created_at);
  CREATE INDEX IF NOT EXISTS idx_ai_support_chats_status ON ai_support_chats(status, updated_at);
  CREATE INDEX IF NOT EXISTS idx_ai_support_chats_updated ON ai_support_chats(updated_at);

  CREATE TABLE IF NOT EXISTS ai_support_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    INTEGER NOT NULL,
    role       TEXT    NOT NULL,            -- customer | assistant | admin | system | action
    text       TEXT    NOT NULL DEFAULT '',
    images     TEXT    NOT NULL DEFAULT '[]',
    meta       TEXT    NOT NULL DEFAULT '{}',
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_support_messages_chat ON ai_support_messages(chat_id, id);

  CREATE TABLE IF NOT EXISTS ai_support_uploads (
    id         TEXT PRIMARY KEY,
    chat_id    INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    bytes      INTEGER NOT NULL DEFAULT 0,
    deleted    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_support_uploads_chat ON ai_support_uploads(chat_id);

  CREATE TABLE IF NOT EXISTS ai_support_usage (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id       INTEGER NOT NULL,
    kind          TEXT    NOT NULL DEFAULT 'chat',   -- chat | test
    model         TEXT    NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read    INTEGER NOT NULL DEFAULT 0,
    cache_write   INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    cred_id       TEXT    NOT NULL DEFAULT '',
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_support_usage_created ON ai_support_usage(created_at);
`);

// Chats de mayoristas (mayorista.liordark.com): columna nueva en bases ya creadas.
{
  const cols = (db.prepare(`PRAGMA table_info(ai_support_chats)`).all() as { name: string }[]).map(c => c.name);
  if (!cols.includes("wholesaler_id")) db.exec(`ALTER TABLE ai_support_chats ADD COLUMN wholesaler_id INTEGER`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_ai_support_chats_wholesaler ON ai_support_chats(wholesaler_id, created_at)`);
}

export type SupportChatStatus = "active" | "waiting" | "human" | "closed";
export type SupportChat = {
  id: number; token: string; customerId: number | null; wholesalerId: number | null; ipHash: string; status: SupportChatStatus; topic: string;
  closeReason: string; closedBy: string; abuse: boolean; handoffReason: string; msgCount: number; imageCount: number;
  strikes: number; flood: number; recoverySent: number; lastMsgMs: number; lastPollMs: number; adminUnread: number;
  costUsd: number; createdAt: string; updatedAt: string; closedAt: string | null;
};
export type SupportMessage = {
  id: number; chatId: number; role: "customer" | "assistant" | "admin" | "system" | "action";
  text: string; images: string[]; meta: Record<string, any>; createdAt: string;
};

function toChat(r: any): SupportChat {
  return {
    id: r.id, token: r.token, customerId: r.customer_id ?? null, wholesalerId: r.wholesaler_id ?? null, ipHash: r.ip_hash, status: r.status, topic: r.topic,
    closeReason: r.close_reason, closedBy: r.closed_by, abuse: !!r.abuse, handoffReason: r.handoff_reason,
    msgCount: r.msg_count, imageCount: r.image_count, strikes: r.strikes, flood: r.flood, recoverySent: r.recovery_sent,
    lastMsgMs: r.last_msg_ms, lastPollMs: r.last_poll_ms, adminUnread: r.admin_unread, costUsd: r.cost_usd,
    createdAt: r.created_at, updatedAt: r.updated_at, closedAt: r.closed_at,
  };
}
function toMessage(r: any): SupportMessage {
  let images: string[] = []; let meta: Record<string, any> = {};
  try { images = JSON.parse(r.images || "[]"); } catch { /* vacío */ }
  try { meta = JSON.parse(r.meta || "{}"); } catch { /* vacío */ }
  return { id: r.id, chatId: r.chat_id, role: r.role, text: r.text, images, meta, createdAt: r.created_at };
}

export function createChat(customerId: number | null, ipHash: string, topic: string, wholesalerId: number | null = null): SupportChat {
  const token = crypto.randomBytes(16).toString("hex");
  const info = db.prepare(`INSERT INTO ai_support_chats (token, customer_id, wholesaler_id, ip_hash, topic) VALUES (?, ?, ?, ?, ?)`)
    .run(token, customerId, wholesalerId, ipHash, topic.slice(0, 20));
  return getChat(Number(info.lastInsertRowid))!;
}
export function getChat(id: number): SupportChat | null {
  const r = db.prepare(`SELECT * FROM ai_support_chats WHERE id = ?`).get(id);
  return r ? toChat(r) : null;
}
export function getChatByToken(token: string): SupportChat | null {
  if (!/^[a-f0-9]{32}$/.test(token)) return null;
  const r = db.prepare(`SELECT * FROM ai_support_chats WHERE token = ?`).get(token);
  return r ? toChat(r) : null;
}

type ChatPatch = Partial<{
  status: SupportChatStatus; closeReason: string; closedBy: string; abuse: boolean; handoffReason: string;
  recoverySent: number; lastMsgMs: number; lastPollMs: number; adminUnread: number; topic: string;
  customerId: number;
}>;
const COLS: Record<keyof ChatPatch, string> = {
  status: "status", closeReason: "close_reason", closedBy: "closed_by", abuse: "abuse", handoffReason: "handoff_reason",
  recoverySent: "recovery_sent", lastMsgMs: "last_msg_ms", lastPollMs: "last_poll_ms", adminUnread: "admin_unread", topic: "topic",
  customerId: "customer_id",
};
export function updateChat(id: number, patch: ChatPatch): void {
  const keys = Object.keys(patch) as (keyof ChatPatch)[];
  if (!keys.length) return;
  const sets = keys.map(k => `${COLS[k]} = ?`);
  const vals = keys.map(k => { const v = patch[k]; return typeof v === "boolean" ? (v ? 1 : 0) : v; });
  if (patch.status === "closed") sets.push(`closed_at = datetime('now')`);
  db.prepare(`UPDATE ai_support_chats SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`).run(...(vals as any[]), id);
}
export function bump(id: number, col: "msg_count" | "image_count" | "strikes" | "flood", by = 1): void {
  db.prepare(`UPDATE ai_support_chats SET ${col} = ${col} + ?, updated_at = datetime('now') WHERE id = ?`).run(by, id);
}
export function touchPoll(id: number): void {
  db.prepare(`UPDATE ai_support_chats SET last_poll_ms = ? WHERE id = ?`).run(Date.now(), id);
}

export function addMessage(m: { chatId: number; role: SupportMessage["role"]; text?: string; images?: string[]; meta?: Record<string, any> }): number {
  const info = db.prepare(`INSERT INTO ai_support_messages (chat_id, role, text, images, meta) VALUES (?, ?, ?, ?, ?)`)
    .run(m.chatId, m.role, m.text ?? "", JSON.stringify(m.images ?? []), JSON.stringify(m.meta ?? {}));
  db.prepare(`UPDATE ai_support_chats SET updated_at = datetime('now') WHERE id = ?`).run(m.chatId);
  return Number(info.lastInsertRowid);
}
export function listMessages(chatId: number, afterId = 0): SupportMessage[] {
  return (db.prepare(`SELECT * FROM ai_support_messages WHERE chat_id = ? AND id > ? ORDER BY id ASC`).all(chatId, afterId) as any[]).map(toMessage);
}

// Imágenes
export function saveUpload(id: string, chatId: number, mediaType: string, bytes: number): void {
  db.prepare(`INSERT INTO ai_support_uploads (id, chat_id, media_type, bytes) VALUES (?, ?, ?, ?)`).run(id, chatId, mediaType, bytes);
}
export function getUpload(id: string): { id: string; chatId: number; mediaType: string; deleted: boolean } | null {
  const r = db.prepare(`SELECT * FROM ai_support_uploads WHERE id = ?`).get(id) as any;
  return r ? { id: r.id, chatId: r.chat_id, mediaType: r.media_type, deleted: !!r.deleted } : null;
}
export function oldUploads(days: number): { id: string; mediaType: string }[] {
  return db.prepare(`SELECT id, media_type AS mediaType FROM ai_support_uploads WHERE deleted = 0 AND created_at < datetime('now', ?)`)
    .all(`-${Math.floor(days)} days`) as any[];
}
export function markUploadsDeleted(ids: string[]): void {
  const st = db.prepare(`UPDATE ai_support_uploads SET deleted = 1 WHERE id = ?`);
  db.transaction(() => { for (const id of ids) st.run(id); })();
}

// Límites
export function countChatsSince(who: { customerId: number | null; ipHash: string }, hours: number): number {
  const since = `-${hours} hours`;
  if (who.customerId) {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ai_support_chats WHERE customer_id = ? AND created_at >= datetime('now', ?)`).get(who.customerId, since) as any).n;
  }
  return (db.prepare(`SELECT COUNT(*) AS n FROM ai_support_chats WHERE customer_id IS NULL AND wholesaler_id IS NULL AND ip_hash = ? AND created_at >= datetime('now', ?)`).get(who.ipHash, since) as any).n;
}
/** Minutos que faltan de la pausa (último chat cerrado por abuso de esa persona o de esa conexión). */
export function cooldownLeftMs(who: { customerId: number | null; ipHash: string }, cooldownMs: number): number {
  const r = db.prepare(`
    SELECT CAST(strftime('%s', closed_at) AS INTEGER) * 1000 AS t FROM ai_support_chats
    WHERE abuse = 1 AND closed_at IS NOT NULL AND wholesaler_id IS NULL AND ((? IS NOT NULL AND customer_id = ?) OR ip_hash = ?)
    ORDER BY closed_at DESC LIMIT 1
  `).get(who.customerId, who.customerId, who.ipHash) as { t: number } | undefined;
  return r ? Math.max(0, r.t + cooldownMs - Date.now()) : 0;
}
export function openChatFor(who: { customerId: number | null; ipHash: string }): SupportChat | null {
  const r = who.customerId
    ? db.prepare(`SELECT * FROM ai_support_chats WHERE customer_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1`).get(who.customerId)
    : db.prepare(`SELECT * FROM ai_support_chats WHERE customer_id IS NULL AND wholesaler_id IS NULL AND ip_hash = ? AND status != 'closed' ORDER BY id DESC LIMIT 1`).get(who.ipHash);
  return r ? toChat(r) : null;
}

// Mayoristas: sus chats son solo suyos (sin mezclar con los de la tienda).
export function openChatForWholesaler(wholesalerId: number): SupportChat | null {
  const r = db.prepare(`SELECT * FROM ai_support_chats WHERE wholesaler_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1`).get(wholesalerId);
  return r ? toChat(r) : null;
}
export function countChatsSinceWholesaler(wholesalerId: number, hours: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ai_support_chats WHERE wholesaler_id = ? AND created_at >= datetime('now', ?)`).get(wholesalerId, `-${hours} hours`) as any).n;
}
export function cooldownLeftMsWholesaler(wholesalerId: number, cooldownMs: number): number {
  const r = db.prepare(`SELECT CAST(strftime('%s', closed_at) AS INTEGER) * 1000 AS t FROM ai_support_chats
    WHERE abuse = 1 AND closed_at IS NOT NULL AND wholesaler_id = ? ORDER BY closed_at DESC LIMIT 1`).get(wholesalerId) as { t: number } | undefined;
  return r ? Math.max(0, r.t + cooldownMs - Date.now()) : 0;
}

// Gasto
export function logUsage(u: { chatId: number; kind?: string; model: string; inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costUsd: number; credId: string }): void {
  db.prepare(`INSERT INTO ai_support_usage (chat_id, kind, model, input_tokens, output_tokens, cache_read, cache_write, cost_usd, cred_id) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(u.chatId, u.kind ?? "chat", u.model, u.inputTokens, u.outputTokens, u.cacheRead, u.cacheWrite, u.costUsd, u.credId);
  if (u.chatId) db.prepare(`UPDATE ai_support_chats SET cost_usd = cost_usd + ? WHERE id = ?`).run(u.costUsd, u.chatId);
}
export function spendSummary(): { today: { usd: number; calls: number; chats: number }; month: { usd: number; calls: number; chats: number }; tokens: { input: number; output: number } } {
  // Hora de Lima (UTC-5) para «hoy» y «este mes».
  const lima = `datetime(created_at, '-5 hours')`;
  const now = `datetime('now', '-5 hours')`;
  const q = (cond: string) => db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS calls, COUNT(DISTINCT chat_id) AS chats,
           COALESCE(SUM(input_tokens + cache_read + cache_write), 0) AS inTok, COALESCE(SUM(output_tokens), 0) AS outTok
    FROM ai_support_usage WHERE kind = 'chat' AND ${cond}`).get() as any;
  const t = q(`date(${lima}) = date(${now})`);
  const m = q(`strftime('%Y-%m', ${lima}) = strftime('%Y-%m', ${now})`);
  return {
    today: { usd: t.usd, calls: t.calls, chats: t.chats },
    month: { usd: m.usd, calls: m.calls, chats: m.chats },
    tokens: { input: m.inTok, output: m.outTok },
  };
}
export function spendTodayUsd(): number { return spendSummary().today.usd; }
export function monthSpendByCred(): Record<string, number> {
  const rows = db.prepare(`SELECT cred_id AS id, SUM(cost_usd) AS usd FROM ai_support_usage
    WHERE strftime('%Y-%m', datetime(created_at, '-5 hours')) = strftime('%Y-%m', datetime('now', '-5 hours')) GROUP BY cred_id`).all() as any[];
  const out: Record<string, number> = {};
  for (const r of rows) out[r.id] = r.usd;
  return out;
}

// Panel
export type ChatListRow = SupportChat & { lastText: string; lastRole: string };
export function listChats(filter: "active" | "waiting" | "closed" | "all", limit = 100): ChatListRow[] {
  const where = filter === "waiting" ? `status = 'waiting'` : filter === "active" ? `status IN ('active','human','waiting')`
    : filter === "closed" ? `status = 'closed'` : `1=1`;
  const rows = db.prepare(`SELECT * FROM ai_support_chats WHERE ${where} ORDER BY CASE status WHEN 'waiting' THEN 0 ELSE 1 END, updated_at DESC, id DESC LIMIT ?`).all(limit) as any[];
  const last = db.prepare(`SELECT role, text FROM ai_support_messages WHERE chat_id = ? AND role IN ('customer','assistant','admin') ORDER BY id DESC LIMIT 1`);
  return rows.map(r => {
    const l = last.get(r.id) as any;
    return { ...toChat(r), lastText: l?.text ?? "", lastRole: l?.role ?? "" };
  });
}
export function chatCounts(): { active: number; waiting: number; closed: number; unread: number } {
  const r = db.prepare(`SELECT
      SUM(status IN ('active','human','waiting')) AS active, SUM(status = 'waiting') AS waiting, SUM(status = 'closed') AS closed,
      SUM(status IN ('waiting','human') AND admin_unread > 0) AS unread
    FROM ai_support_chats`).get() as any;
  return { active: r.active || 0, waiting: r.waiting || 0, closed: r.closed || 0, unread: r.unread || 0 };
}

/** Chats creados desde una conexión (con o sin sesión) en las últimas horas. */
export function countChatsByIp(ipHash: string, hours: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ai_support_chats WHERE ip_hash = ? AND created_at >= datetime('now', ?)`).get(ipHash, `-${hours} hours`) as any).n;
}
/** Chats abiertos sin movimiento: se cierran solos. */
export function staleChats(activeHours: number, humanHours: number): SupportChat[] {
  return (db.prepare(`
    SELECT * FROM ai_support_chats WHERE status != 'closed' AND (
      (status = 'active' AND updated_at < datetime('now', ?)) OR (status IN ('waiting','human') AND updated_at < datetime('now', ?)))
  `).all(`-${activeHours} hours`, `-${humanHours} hours`) as any[]).map(toChat);
}

/** Imágenes subidas que todavía no van en ningún mensaje (para el tope de 6). */
export function listUnusedUploads(chatId: number): number {
  const ups = db.prepare(`SELECT id FROM ai_support_uploads WHERE chat_id = ? AND deleted = 0`).all(chatId) as { id: string }[];
  if (!ups.length) return 0;
  const used = new Set<string>();
  for (const m of db.prepare(`SELECT images FROM ai_support_messages WHERE chat_id = ? AND role IN ('customer','admin') AND images != '[]'`).all(chatId) as { images: string }[]) {
    try { for (const id of JSON.parse(m.images)) used.add(String(id)); } catch { /* vacío */ }
  }
  return ups.filter(u => !used.has(u.id)).length;
}


// ── Bandeja única del panel (Soportes): consultas por persona ──

// Resumen «🧠 Contexto» que pide el dueño (uno por conversación del panel: c:12, w:3, a:7…).
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_support_summaries (
    conv_key   TEXT PRIMARY KEY,
    text       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

export function getSummary(convKey: string): { text: string; createdAt: string } | null {
  const r = db.prepare(`SELECT text, created_at FROM ai_support_summaries WHERE conv_key = ?`).get(convKey) as any;
  return r && r.text ? { text: r.text, createdAt: r.created_at } : null;
}
export function saveSummary(convKey: string, text: string): void {
  db.prepare(`INSERT INTO ai_support_summaries (conv_key, text, created_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(conv_key) DO UPDATE SET text = excluded.text, created_at = datetime('now')`).run(convKey, text);
}

/** Chats abiertos + los movidos en los últimos `days` días (la bandeja no necesita más). */
export function listInboxChats(days: number, limit = 600): SupportChat[] {
  return (db.prepare(`SELECT * FROM ai_support_chats WHERE status != 'closed' OR updated_at >= datetime('now', ?) ORDER BY updated_at DESC, id DESC LIMIT ?`)
    .all(`-${Math.floor(days)} days`, limit) as any[]).map(toChat);
}

const marks = (n: number) => Array(n).fill("?").join(",");

/** Último mensaje «de conversación» (cliente, IA o equipo) de cada chat, en una sola consulta. */
export function lastVisibleMessages(chatIds: number[]): Map<number, SupportMessage> {
  const out = new Map<number, SupportMessage>();
  if (!chatIds.length) return out;
  const rows = db.prepare(`
    SELECT m.* FROM ai_support_messages m
    JOIN (SELECT MAX(id) AS mid FROM ai_support_messages WHERE chat_id IN (${marks(chatIds.length)}) AND role IN ('customer','assistant','admin') GROUP BY chat_id) x ON m.id = x.mid
  `).all(...chatIds) as any[];
  for (const r of rows) out.set(r.chat_id, toMessage(r));
  return out;
}

/** Mensajes del cliente que el equipo todavía no contestó (para la burbuja de «no leídos»). */
export function unreadCustomerCounts(chatIds: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!chatIds.length) return out;
  const rows = db.prepare(`
    SELECT m.chat_id AS cid, COUNT(*) AS n FROM ai_support_messages m
    WHERE m.chat_id IN (${marks(chatIds.length)}) AND m.role = 'customer'
      AND m.id > COALESCE((SELECT MAX(a.id) FROM ai_support_messages a WHERE a.chat_id = m.chat_id AND a.role = 'admin'), 0)
    GROUP BY m.chat_id
  `).all(...chatIds) as any[];
  for (const r of rows) out.set(r.cid, r.n);
  return out;
}

export function clearUnread(chatIds: number[]): void {
  if (!chatIds.length) return;
  db.prepare(`UPDATE ai_support_chats SET admin_unread = 0 WHERE admin_unread > 0 AND id IN (${marks(chatIds.length)})`).run(...chatIds);
}

/** Cuándo se pasó el chat a una persona por última vez (para ordenar el resumen del pase). */
export function lastHandoffAt(chatId: number): string | null {
  const r = db.prepare(`SELECT created_at FROM ai_support_messages WHERE chat_id = ? AND role = 'system' AND meta LIKE '%"event":"handoff"%' ORDER BY id DESC LIMIT 1`).get(chatId) as any;
  return r ? r.created_at : null;
}
