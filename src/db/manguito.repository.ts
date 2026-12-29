import { db } from "./db";
import { getAdminSetting, setAdminSetting } from "./security.repository";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — chat con Claude dentro de liordark.com (prueba privada).
// Conversaciones y mensajes de cada cliente, imágenes que sube y lo que
// gasta cada llamada a la API (para los topes de gasto). Ver
// services/manguito.service.ts.
// ─────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_conversations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    title       TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_conv_customer ON ai_conversations(customer_id, updated_at);

  CREATE TABLE IF NOT EXISTS ai_messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    role            TEXT    NOT NULL,              -- 'user' | 'assistant'
    text            TEXT    NOT NULL DEFAULT '',
    images          TEXT    NOT NULL DEFAULT '[]', -- ids de ai_uploads (solo user)
    tier            TEXT    NOT NULL DEFAULT '',   -- rapido | equilibrado | experto
    model           TEXT    NOT NULL DEFAULT '',
    status          TEXT    NOT NULL DEFAULT 'ok', -- ok | stopped | error | refusal
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_messages(conversation_id, id);

  CREATE TABLE IF NOT EXISTS ai_uploads (
    id          TEXT    PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    media_type  TEXT    NOT NULL,
    bytes       INTEGER NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ai_usage (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id   INTEGER NOT NULL,
    kind          TEXT    NOT NULL,                -- chat | router | test
    tier          TEXT    NOT NULL DEFAULT '',
    model         TEXT    NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read    INTEGER NOT NULL DEFAULT 0,
    cache_write   INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at);
  CREATE INDEX IF NOT EXISTS idx_ai_usage_customer ON ai_usage(customer_id, created_at);
`);
// Memoria unificada por conversación (objetivo, decisiones, hecho, pendiente,
// datos del cliente e índice de archivos) y estado del proyecto: la última
// versión de cada archivo con ruta que la IA entregó. Ver manguito.service.ts.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_conv_memory (
    conversation_id INTEGER PRIMARY KEY,
    memory          TEXT    NOT NULL DEFAULT '',
    ctx_from        INTEGER NOT NULL DEFAULT 0,   -- solo se mandan mensajes con id > ctx_from
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS ai_conv_files (
    conversation_id INTEGER NOT NULL,
    path            TEXT    NOT NULL,
    lang            TEXT    NOT NULL DEFAULT '',
    code            TEXT    NOT NULL DEFAULT '',
    version         INTEGER NOT NULL DEFAULT 1,
    msg_id          INTEGER NOT NULL DEFAULT 0,   -- mensaje de la IA que lo entregó por última vez
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (conversation_id, path)
  );
`);

// Resumen de lo ya compactado de cada conversación (ver compactación en
// manguito.service.ts): los mensajes viejos se borran y queda su resumen.
{
  const cols = (db.prepare(`PRAGMA table_info(ai_conversations)`).all() as { name: string }[]).map(c => c.name);
  if (!cols.includes("summary")) db.exec(`ALTER TABLE ai_conversations ADD COLUMN summary TEXT NOT NULL DEFAULT ''`);
  if (!cols.includes("compacted")) db.exec(`ALTER TABLE ai_conversations ADD COLUMN compacted INTEGER NOT NULL DEFAULT 0`);
}
// Archivos adjuntos (además de imágenes): documentos (PDF o texto sacado de
// Word/Excel/etc. en el navegador) y cuadros de video. `files` del mensaje
// guarda nombre/tamaño aunque el archivo ya se haya borrado.
{
  const up = (db.prepare(`PRAGMA table_info(ai_uploads)`).all() as { name: string }[]).map(c => c.name);
  if (!up.includes("kind")) db.exec(`ALTER TABLE ai_uploads ADD COLUMN kind TEXT NOT NULL DEFAULT 'image'`); // image | pdf | text | frame
  if (!up.includes("name")) db.exec(`ALTER TABLE ai_uploads ADD COLUMN name TEXT NOT NULL DEFAULT ''`);
  // Descripción corta de una página de PDF (pdfpage), hecha una sola vez por la IA.
  if (!up.includes("description")) db.exec(`ALTER TABLE ai_uploads ADD COLUMN description TEXT NOT NULL DEFAULT ''`);
  const msg = (db.prepare(`PRAGMA table_info(ai_messages)`).all() as { name: string }[]).map(c => c.name);
  if (!msg.includes("files")) db.exec(`ALTER TABLE ai_messages ADD COLUMN files TEXT NOT NULL DEFAULT '[]'`);
}
// Resumen de los archivos de un mensaje (lo escribe el «lector» una sola vez y
// se reutiliza en los turnos siguientes; ver services/manguito.service.ts).
if (!(db.prepare(`PRAGMA table_info(ai_messages)`).all() as { name: string }[]).some(c => c.name === "digest")) {
  db.exec(`ALTER TABLE ai_messages ADD COLUMN digest TEXT NOT NULL DEFAULT ''`);
}
// «Cerebro» de cada cliente: lo que Manguito recuerda de él entre
// conversaciones, y la pausa de 1 hora cuando gasta mucho de golpe.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_customer_state (
    customer_id       INTEGER PRIMARY KEY,
    memory            TEXT    NOT NULL DEFAULT '',
    memory_updated_at TEXT,
    msgs_since_memory INTEGER NOT NULL DEFAULT 0,
    cooldown_until    INTEGER NOT NULL DEFAULT 0
  );
`);

// Pausas de 1 hora: cuántas lleva hoy (máximo 2 al día, ver manguito.service.ts).
{
  const cols = (db.prepare(`PRAGMA table_info(ai_customer_state)`).all() as { name: string }[]).map(c => c.name);
  if (!cols.includes("pauses_day")) db.exec(`ALTER TABLE ai_customer_state ADD COLUMN pauses_day TEXT NOT NULL DEFAULT ''`);
  if (!cols.includes("pauses_count")) db.exec(`ALTER TABLE ai_customer_state ADD COLUMN pauses_count INTEGER NOT NULL DEFAULT 0`);
}
// Hasta qué mensaje cubre el resumen de cada conversación: lo anterior ya
// no se vuelve a mandar a la API (se manda el resumen, mucho más corto).
if (!(db.prepare(`PRAGMA table_info(ai_conversations)`).all() as { name: string }[]).some(c => c.name === "mode")) {
  // Modo de la conversación: «chat» normal o «code» (Manguito Code).
  db.exec(`ALTER TABLE ai_conversations ADD COLUMN mode TEXT NOT NULL DEFAULT 'chat'`);
}
if (!(db.prepare(`PRAGMA table_info(ai_conversations)`).all() as { name: string }[]).some(c => c.name === "summary_upto")) {
  db.exec(`ALTER TABLE ai_conversations ADD COLUMN summary_upto INTEGER NOT NULL DEFAULT 0`);
}

// Venta de Manguito Pro: saldo de cada cliente (solo créditos), compras por
// Yape y links para compartir chats.
//  · ai_wallets: créditos (US$). Las columnas plan_* y window_start son del
//    plan mensual que se retiró (nov-2026): los planes vigentes pasaron a
//    créditos (ver manguito-creditos.service.ts) y ya nada las llena.
//  · ai_purchases: cada compra (pedido web del bot); al pagarse se acredita.
//  · ai_shares: copia fija de los mensajes elegidos + contraseña opcional.
//  · ai_usage.source: de dónde salió cada gasto (plan | credits | free).
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_wallets (
    customer_id  INTEGER PRIMARY KEY,
    credits_usd  REAL    NOT NULL DEFAULT 0,
    plan_start   INTEGER NOT NULL DEFAULT 0,
    plan_end     INTEGER NOT NULL DEFAULT 0,
    plan_usd     REAL    NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS ai_purchases (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id  INTEGER NOT NULL,
    order_name   TEXT    NOT NULL UNIQUE,
    kind         TEXT    NOT NULL,              -- plan | credits | gift
    amount_soles TEXT    NOT NULL DEFAULT '',
    usd          REAL    NOT NULL DEFAULT 0,
    status       TEXT    NOT NULL DEFAULT 'pending',
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    paid_at      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_purch_customer ON ai_purchases(customer_id, status);
  CREATE TABLE IF NOT EXISTS ai_shares (
    token           TEXT    PRIMARY KEY,
    customer_id     INTEGER NOT NULL,
    conversation_id INTEGER NOT NULL,
    title           TEXT    NOT NULL DEFAULT '',
    mode            TEXT    NOT NULL DEFAULT 'all', -- all | result | selected
    messages        TEXT    NOT NULL DEFAULT '[]',
    pass_hash       TEXT    NOT NULL DEFAULT '',
    pass_salt       TEXT    NOT NULL DEFAULT '',
    views           INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_shares_customer ON ai_shares(customer_id, created_at);
`);
// Modelo que eligió cada cliente (o key de mayorista, id negativo). «auto» = el
// selector de siempre. fable_ok: ya confirmó el aviso de Fable.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_prefs (
    customer_id INTEGER PRIMARY KEY,
    model       TEXT    NOT NULL DEFAULT 'auto',
    fable_ok    INTEGER NOT NULL DEFAULT 0
  );
`);
export function getModelPrefs(customerId: number): { model: string; fableOk: boolean } {
  const r = db.prepare(`SELECT model, fable_ok AS f FROM ai_prefs WHERE customer_id = ?`).get(customerId) as { model: string; f: number } | undefined;
  return { model: r?.model ?? "auto", fableOk: !!r?.f };
}
export function saveModelPrefs(customerId: number, model: string, fableOk: boolean): void {
  db.prepare(`INSERT INTO ai_prefs (customer_id, model, fable_ok) VALUES (?, ?, ?)
    ON CONFLICT(customer_id) DO UPDATE SET model = excluded.model, fable_ok = excluded.fable_ok`).run(customerId, model, fableOk ? 1 : 0);
}
// Avisos de campanita ya mandados (para no repetirlos).
{
  const cols = (db.prepare(`PRAGMA table_info(ai_wallets)`).all() as { name: string }[]).map(c => c.name);
  for (const c of ["notice_expiring", "notice_expired", "notice_low", "notice_out", "plan_converted_at"]) {
    if (!cols.includes(c)) db.exec(`ALTER TABLE ai_wallets ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
  }
}
// Saldo justo después de la última recarga: referencia de la barra «% de saldo».
if (!(db.prepare(`PRAGMA table_info(ai_wallets)`).all() as { name: string }[]).some(c => c.name === "credits_ref")) {
  db.exec(`ALTER TABLE ai_wallets ADD COLUMN credits_ref REAL NOT NULL DEFAULT 0`);
  db.exec(`UPDATE ai_wallets SET credits_ref = credits_usd`);
}
// 🎨 Paquetes de imágenes: cuántas le quedan al cliente y cuántas trajo cada compra (kind «images»).
for (const t of ["ai_wallets", "ai_purchases"]) {
  if (!(db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some(c => c.name === "images")) {
    db.exec(`ALTER TABLE ${t} ADD COLUMN images INTEGER NOT NULL DEFAULT 0`);
  }
}
if (!(db.prepare(`PRAGMA table_info(ai_usage)`).all() as { name: string }[]).some(c => c.name === "source")) {
  db.exec(`ALTER TABLE ai_usage ADD COLUMN source TEXT NOT NULL DEFAULT ''`);
}
// Lo que se le COBRA al cliente, en SOLES (costo real US$ × multiplicador × tipo de cambio).
// cost_usd queda con el costo real en US$. El monedero (ai_wallets.credits_usd) también guarda SOLES (el nombre de la columna es histórico).
if (!(db.prepare(`PRAGMA table_info(ai_usage)`).all() as { name: string }[]).some(c => c.name === "charged_pen")) {
  db.exec(`ALTER TABLE ai_usage ADD COLUMN charged_pen REAL NOT NULL DEFAULT 0`);
  db.exec(`UPDATE ai_usage SET charged_pen = ROUND(cost_usd * 3.8, 4)`); // filas anteriores: costo real en soles
}
/** Tipo de cambio S/ por US$ (el cobro al cliente es en soles). */
export function chargeRate(): number {
  const n = Number(getAdminSetting("ai_exchange_rate"));
  return n > 1 && n < 10 ? n : 3.8;
}
/** Cuántas veces el costo real se le cobra al cliente (panel › Manguito Pro › Configuración). */
export function chargeMultiplier(): number {
  const n = Number(getAdminSetting("ai_charge_multiplier"));
  return n >= 1 && n <= 20 ? n : 3;
}
// Una sola vez (dic. 2026): el dueño bajó el cobro a ×3. Después manda lo que ponga en el panel.
if (getAdminSetting("ai_multiplier_x3") !== "1") {
  if (Number(getAdminSetting("ai_charge_multiplier")) > 3) setAdminSetting("ai_charge_multiplier", "3");
  setAdminSetting("ai_multiplier_x3", "1");
}
// Lo «gratis» (celulares de la lista del panel) es lo que cuentan los topes
// del panel; lo pagado (plan o créditos) tiene sus propios límites.
const FREE = `source IN ('free', '')`;

// Qué clave de la lista se usó (para ver el gasto de cada una).
if (!(db.prepare(`PRAGMA table_info(ai_usage)`).all() as { name: string }[]).some(c => c.name === "cred_id")) {
  db.exec(`ALTER TABLE ai_usage ADD COLUMN cred_id TEXT NOT NULL DEFAULT ''`);
}

// Cuánto se le cobró por cada respuesta (−1 = no se sabe) y si le gustó (1 / −1).
{
  const cols = (db.prepare(`PRAGMA table_info(ai_messages)`).all() as { name: string }[]).map(c => c.name);
  if (!cols.includes("cost_pen")) db.exec(`ALTER TABLE ai_messages ADD COLUMN cost_pen REAL NOT NULL DEFAULT -1`);
  if (!cols.includes("rating")) db.exec(`ALTER TABLE ai_messages ADD COLUMN rating INTEGER NOT NULL DEFAULT 0`);
  // Internet: en el mensaje del cliente, lo que se encontró; en la respuesta, sus fuentes.
  if (!cols.includes("web")) db.exec(`ALTER TABLE ai_messages ADD COLUMN web TEXT NOT NULL DEFAULT ''`);
  // «Otra respuesta»: todas las versiones (JSON) y cuál está puesta; la puesta también vive en las columnas de siempre.
  if (!cols.includes("versions")) db.exec(`ALTER TABLE ai_messages ADD COLUMN versions TEXT NOT NULL DEFAULT ''`);
  if (!cols.includes("version")) db.exec(`ALTER TABLE ai_messages ADD COLUMN version INTEGER NOT NULL DEFAULT 0`);
  // Memoria del chat antes del último intercambio: se vuelve a ella al editar o pedir otra respuesta.
  if (!(db.prepare(`PRAGMA table_info(ai_conv_memory)`).all() as { name: string }[]).some(c => c.name === "memory_prev")) db.exec(`
    ALTER TABLE ai_conv_memory ADD COLUMN memory_prev TEXT NOT NULL DEFAULT '';
    ALTER TABLE ai_conv_memory ADD COLUMN memory_msg INTEGER NOT NULL DEFAULT 0; -- última respuesta que ya está en la memoria
  `);
}

export type AiConversation = { id: number; title: string; createdAt: string; updatedAt: string; summary: string; compacted: number; summaryUpto: number; mode: "chat" | "code" };
/** Adjunto que no es imagen: documento (pdf/texto) o video (sus cuadros). */
export type AiFile =
  | { kind: "pdf" | "text"; id: string; name: string; bytes: number;
      /** PDF leído en el navegador: `id` es su texto; `pages` son capturas (kind pdfpage) de las páginas con imágenes. */
      fromPdf?: boolean; pages?: { id: string; n: number }[] }
  | { kind: "video"; name: string; bytes: number; duration: number; frames: string[] };
export type AiWeb = { text?: string; sources: { url: string; title: string }[]; at?: number };
export type AiVersion = { text: string; tier: string; model: string; status: string; costPen: number; rating: number; web: AiWeb | null };
export type AiMessage = {
  id: number; conversationId: number; role: "user" | "assistant"; text: string;
  images: string[]; files: AiFile[]; tier: string; model: string; status: string; createdAt: string;
  /** Resumen de los archivos adjuntos hecho por el lector ('' = no hay). */
  digest: string;
  /** Lo que se le cobró en soles (−1 = no se sabe o no se cobra). */
  costPen: number;
  rating: number;
  web: AiWeb | null;
  versions: AiVersion[];
  version: number;
};

const parseJson = <T>(v: unknown, def: T): T => { try { return v ? JSON.parse(String(v)) as T : def; } catch { return def; } };
function toMessage(r: any): AiMessage {
  let images: string[] = [];
  let files: AiFile[] = [];
  try { images = JSON.parse(r.images || "[]"); } catch { images = []; }
  try { files = JSON.parse(r.files || "[]"); } catch { files = []; }
  return {
    id: r.id, conversationId: r.conversation_id, role: r.role, text: r.text, images, files: Array.isArray(files) ? files : [],
    tier: r.tier, model: r.model, status: r.status, createdAt: r.created_at, digest: String(r.digest || ""),
    costPen: Number(r.cost_pen ?? -1), rating: Number(r.rating) || 0,
    web: parseJson<AiWeb | null>(r.web, null), versions: parseJson<AiVersion[]>(r.versions, []), version: Number(r.version) || 0,
  };
}

/** Todos los archivos subidos de un mensaje (imágenes, documentos y cuadros de video). */
export function attachmentIds(m: AiMessage): string[] {
  return [...m.images, ...m.files.flatMap(f => f.kind === "video" ? f.frames : [f.id, ...(f.pages ?? []).map(p => p.id)])];
}

export function listConversations(customerId: number, limit = 60): AiConversation[] {
  return db.prepare(`
    SELECT id, title, created_at AS createdAt, updated_at AS updatedAt, summary, compacted, mode
    FROM ai_conversations WHERE customer_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?
  `).all(customerId, limit) as AiConversation[];
}

export function getConversation(customerId: number, id: number): AiConversation | null {
  const row = db.prepare(`
    SELECT id, title, created_at AS createdAt, updated_at AS updatedAt, summary, compacted, summary_upto AS summaryUpto, mode
    FROM ai_conversations WHERE id = ? AND customer_id = ?
  `).get(id, customerId) as AiConversation | undefined;
  return row ?? null;
}

export function createConversation(customerId: number, title: string, mode: "chat" | "code" = "chat"): AiConversation {
  const r = db.prepare(`INSERT INTO ai_conversations (customer_id, title, mode) VALUES (?, ?, ?)`).run(customerId, title, mode === "code" ? "code" : "chat");
  return getConversation(customerId, Number(r.lastInsertRowid))!;
}

export function touchConversation(id: number): void {
  db.prepare(`UPDATE ai_conversations SET updated_at = datetime('now') WHERE id = ?`).run(id);
}

/** Borra la conversación y devuelve los ids de las imágenes que tenía. */
export const deleteConversation = db.transaction((customerId: number, id: number): string[] | null => {
  if (!getConversation(customerId, id)) return null;
  const images = listMessages(id).flatMap(attachmentIds);
  db.prepare(`DELETE FROM ai_messages WHERE conversation_id = ?`).run(id);
  db.prepare(`DELETE FROM ai_conv_memory WHERE conversation_id = ?`).run(id);
  db.prepare(`DELETE FROM ai_conv_files WHERE conversation_id = ?`).run(id);
  db.prepare(`DELETE FROM ai_conversations WHERE id = ?`).run(id);
  return images;
});

export function listMessages(conversationId: number): AiMessage[] {
  return (db.prepare(`SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC`).all(conversationId) as any[]).map(toMessage);
}

export function addMessage(m: {
  conversationId: number; role: "user" | "assistant"; text: string; images?: string[]; files?: AiFile[];
  tier?: string; model?: string; status?: string;
}): number {
  const r = db.prepare(`
    INSERT INTO ai_messages (conversation_id, role, text, images, files, tier, model, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(m.conversationId, m.role, m.text, JSON.stringify(m.images ?? []), JSON.stringify(m.files ?? []), m.tier ?? "", m.model ?? "", m.status ?? "ok");
  return Number(r.lastInsertRowid);
}

/** Hasta qué uso va la cuenta; con chargedSince() dice cuánto se cobró desde ahí. */
export function usageMark(): number {
  return (db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM ai_usage`).get() as { id: number }).id;
}
export function chargedSince(customerId: number, mark: number): number {
  return (db.prepare(`SELECT COALESCE(SUM(charged_pen), 0) AS n FROM ai_usage WHERE id > ? AND customer_id = ? AND source = 'credits'`).get(mark, customerId) as { n: number }).n;
}
export function setMessageWeb(id: number, web: AiWeb | null): void {
  db.prepare(`UPDATE ai_messages SET web = ? WHERE id = ?`).run(web ? JSON.stringify(web) : "", id);
}

// ── Versiones de una respuesta («Otra respuesta») ──
const MAX_VERSIONS = 5;
const versionOf = (m: AiMessage): AiVersion => ({ text: m.text, tier: m.tier, model: m.model, status: m.status, costPen: m.costPen, rating: m.rating, web: m.web });
function putVersions(id: number, list: AiVersion[], i: number): void {
  const v = list[i]!;
  db.prepare(`UPDATE ai_messages SET text = ?, tier = ?, model = ?, status = ?, cost_pen = ?, rating = ?, web = ?, versions = ?, version = ? WHERE id = ?`)
    .run(v.text, v.tier, v.model, v.status, v.costPen, v.rating, v.web ? JSON.stringify(v.web) : "", JSON.stringify(list), i, id);
}
/** La puesta se guarda en su sitio (pudo cambiar su 👍 o su costo) antes de mover nada. */
const currentVersions = (m: AiMessage): AiVersion[] => m.versions.length ? m.versions.map((v, i) => i === m.version ? versionOf(m) : v) : [versionOf(m)];
export const addVersion = db.transaction((m: AiMessage, v: AiVersion): void => {
  const list = [...currentVersions(m), v].slice(-MAX_VERSIONS);
  putVersions(m.id, list, list.length - 1);
});
export const chooseVersion = db.transaction((m: AiMessage, i: number): boolean => {
  const list = currentVersions(m);
  if (!list[i]) return false;
  putVersions(m.id, list, i);
  return true;
});

/** Último intercambio del chat: el mensaje del cliente y lo que se le respondió después. */
export function lastExchange(conversationId: number): { user: AiMessage; replies: AiMessage[] } | null {
  const list = listMessages(conversationId), replies: AiMessage[] = [];
  while (list.length && list[list.length - 1]!.role === "assistant") replies.unshift(list.pop()!);
  const user = list.pop();
  return user ? { user, replies } : null;
}
/** Cambia el último mensaje del cliente: se van sus respuestas y la memoria vuelve a como estaba antes. */
export const editLastMessage = db.transaction((conversationId: number, userId: number, text: string, replyIds: number[]): void => {
  db.prepare(`UPDATE ai_messages SET text = ?, web = '' WHERE id = ? AND conversation_id = ?`).run(text, userId, conversationId);
  for (const id of replyIds) deleteMessage(conversationId, id);
  restoreMemory(conversationId, replyIds);
});
export function keepMemory(conversationId: number, prev: string, msgId: number): void {
  db.prepare(`UPDATE ai_conv_memory SET memory_prev = ?, memory_msg = ? WHERE conversation_id = ?`).run(prev, msgId, conversationId);
}
/** Quita de la memoria el último intercambio, solo si ya estaba en ella (y no se compactó después). */
export function restoreMemory(conversationId: number, replyIds: number[]): void {
  for (const id of replyIds) db.prepare(`UPDATE ai_conv_memory SET memory = memory_prev, memory_msg = 0 WHERE conversation_id = ? AND memory_msg = ?`).run(conversationId, id);
}

export function setMessageCost(id: number, pen: number): void {
  db.prepare(`UPDATE ai_messages SET cost_pen = ? WHERE id = ?`).run(pen, id);
}
/** 👍 1 · 👎 −1 · 0 lo quita. Solo en respuestas de sus propios chats. */
export function rateMessage(customerId: number, id: number, rating: number): boolean {
  return db.prepare(`
    UPDATE ai_messages SET rating = ? WHERE id = ? AND role = 'assistant'
      AND conversation_id IN (SELECT id FROM ai_conversations WHERE customer_id = ?)
  `).run(rating > 0 ? 1 : rating < 0 ? -1 : 0, id, customerId).changes > 0;
}
export function ratingsSummary(): { tier: string; up: number; down: number }[] {
  return db.prepare(`
    SELECT tier, SUM(rating = 1) AS up, SUM(rating = -1) AS down FROM ai_messages
    WHERE rating != 0 AND created_at >= datetime('now', '-30 days') GROUP BY tier ORDER BY up + down DESC
  `).all() as { tier: string; up: number; down: number }[];
}
export function renameConversation(customerId: number, id: number, title: string): boolean {
  return db.prepare(`UPDATE ai_conversations SET title = ? WHERE id = ? AND customer_id = ?`).run(title, id, customerId).changes > 0;
}

/** Quita una respuesta que falló (al reintentar). */
export function deleteMessage(conversationId: number, id: number): void {
  db.prepare(`DELETE FROM ai_messages WHERE id = ? AND conversation_id = ?`).run(id, conversationId);
}

/** Guarda el resumen de los archivos de un mensaje (para no volver a leerlos). */
export function setMessageDigest(messageId: number, digest: string): void {
  db.prepare(`UPDATE ai_messages SET digest = ? WHERE id = ?`).run(digest, messageId);
}

export type UploadKind = "image" | "pdf" | "text" | "frame" | "pdfpage";
export type AiUpload = { id: string; customerId: number; mediaType: string; kind: UploadKind; name: string; bytes: number; description: string };

export function saveUpload(id: string, customerId: number, mediaType: string, bytes: number, kind: UploadKind = "image", name = ""): void {
  db.prepare(`INSERT INTO ai_uploads (id, customer_id, media_type, bytes, kind, name) VALUES (?, ?, ?, ?, ?, ?)`).run(id, customerId, mediaType, bytes, kind, name);
}

export function getUpload(id: string): AiUpload | null {
  const r = db.prepare(`SELECT id, customer_id AS customerId, media_type AS mediaType, kind, name, bytes, description FROM ai_uploads WHERE id = ?`).get(id) as any;
  return r ?? null;
}

/** Guarda la descripción corta de una página de PDF (para no repetirla). */
export function setUploadDescription(id: string, description: string): void {
  db.prepare(`UPDATE ai_uploads SET description = ? WHERE id = ?`).run(description, id);
}

/** Cuánto subió el cliente en la última hora (para que nadie llene el disco). */
export function recentUploadBytes(customerId: number): { count: number; bytes: number } {
  return db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM ai_uploads
    WHERE customer_id = ? AND created_at >= datetime('now', '-1 hour')
  `).get(customerId) as { count: number; bytes: number };
}

export function deleteUploadRows(ids: string[]): void {
  const del = db.prepare(`DELETE FROM ai_uploads WHERE id = ?`);
  for (const id of ids) del.run(id);
}

export type UsageSource = "plan" | "credits" | "free";

/** Guarda el gasto; si salió de los créditos, los descuenta (nunca bajan de 0). */
export const logUsage = db.transaction((u: {
  customerId: number; kind: "chat" | "router" | "test" | "compact" | "memory" | "pdfpage" | "digest" | "media" | "read" | "web"; tier?: string; model: string; credId?: string;
  inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costUsd: number; chargedPen?: number; source?: UsageSource;
}): void => {
  const charged = u.chargedPen ?? u.costUsd * chargeMultiplier() * chargeRate();
  db.prepare(`
    INSERT INTO ai_usage (customer_id, kind, tier, model, cred_id, input_tokens, output_tokens, cache_read, cache_write, cost_usd, charged_pen, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(u.customerId, u.kind, u.tier ?? "", u.model, u.credId ?? "", u.inputTokens, u.outputTokens, u.cacheRead, u.cacheWrite, u.costUsd, charged, u.source ?? "free");
  if (u.source === "credits" && charged > 0) {
    db.prepare(`UPDATE ai_wallets SET credits_usd = MAX(0, credits_usd - ?) WHERE customer_id = ?`).run(charged, u.customerId);
  }
});

// Días y meses en hora de Lima (UTC-5), igual que el resto del panel.
export function spentTodayByCustomer(customerId: number): number {
  const r = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage
    WHERE customer_id = ? AND ${FREE} AND date(created_at, '-5 hours') = date('now', '-5 hours')
  `).get(customerId) as { t: number };
  return r.t;
}

/** Gasto gratis (de prueba) de todos este mes: lo que cuenta el tope total del panel. */
export function spentThisMonth(): number {
  const r = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage
    WHERE ${FREE} AND strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
  `).get() as { t: number };
  return r.t;
}

export function usageSummary() {
  const today = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS usd, COALESCE(SUM(charged_pen), 0) AS charged, SUM(kind = 'chat') AS messages FROM ai_usage
    WHERE date(created_at, '-5 hours') = date('now', '-5 hours')
  `).get() as { usd: number; charged: number; messages: number | null };
  const month = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS usd, COALESCE(SUM(charged_pen), 0) AS charged, SUM(kind = 'chat') AS messages FROM ai_usage
    WHERE strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
  `).get() as { usd: number; charged: number; messages: number | null };
  const byTier = db.prepare(`
    SELECT CASE WHEN kind = 'chat' THEN tier ELSE kind END AS tier, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS usd
    FROM ai_usage WHERE strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
    GROUP BY 1 ORDER BY usd DESC
  `).all() as { tier: string; calls: number; usd: number }[];
  return {
    today: { usd: today.usd, chargedPen: today.charged, messages: today.messages ?? 0 },
    month: { usd: month.usd, chargedPen: month.charged, messages: month.messages ?? 0 },
    byTier,
  };
}

/** Gasto estimado de este mes por clave de la lista. */
export function monthSpendByCredential(): Record<string, number> {
  const rows = db.prepare(`
    SELECT cred_id AS id, COALESCE(SUM(cost_usd), 0) AS usd FROM ai_usage
    WHERE strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours') AND cred_id != ''
    GROUP BY cred_id
  `).all() as { id: string; usd: number }[];
  return Object.fromEntries(rows.map(r => [r.id, r.usd]));
}

// ── Compactación y límites de espacio ──

/** Reemplaza los mensajes con id <= upto por su resumen (en una transacción). */
/** El resumen ahora cubre hasta el mensaje `upto` (esos ya no se mandan a la API). */
export function setSummary(conversationId: number, upto: number, summary: string): void {
  db.prepare(`UPDATE ai_conversations SET summary = ?, summary_upto = MAX(summary_upto, ?) WHERE id = ?`).run(summary, upto, conversationId);
}

/** Borra del servidor los mensajes hasta `upto` (ya están en el resumen). */
export const pruneMessages = db.transaction((conversationId: number, upto: number): number => {
  const n = db.prepare(`DELETE FROM ai_messages WHERE conversation_id = ? AND id <= ?`).run(conversationId, upto).changes;
  if (n) db.prepare(`UPDATE ai_conversations SET compacted = compacted + ? WHERE id = ?`).run(n, conversationId);
  return n;
});

export function countMessages(conversationId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ?`).get(conversationId) as { n: number }).n;
}

/** Conversaciones con muchos mensajes guardados (para compactar en segundo plano). */
export function conversationsToCompact(minMessages: number): { id: number; customerId: number }[] {
  return db.prepare(`
    SELECT c.id AS id, c.customer_id AS customerId FROM ai_conversations c
    WHERE (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) > ?
  `).all(minMessages) as { id: number; customerId: number }[];
}

/** Conversaciones que pasan del máximo por cliente (las más viejas primero). */
export function conversationsOverLimit(maxPerCustomer: number): { id: number; customerId: number }[] {
  return db.prepare(`
    SELECT id, customer_id AS customerId FROM (
      SELECT id, customer_id, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY updated_at DESC, id DESC) AS rn
      FROM ai_conversations
    ) WHERE rn > ?
  `).all(maxPerCustomer) as { id: number; customerId: number }[];
}

/** Archivos subidos hace más de `days` días; los cuadros de video, a las 24 horas. */
export function oldUploads(days: number): { id: string; mediaType: string }[] {
  return db.prepare(`
    SELECT id, media_type AS mediaType FROM ai_uploads
    WHERE created_at < datetime('now', ?) OR (kind = 'frame' AND created_at < datetime('now', '-24 hours'))
  `).all(`-${days} days`) as { id: string; mediaType: string }[];
}

// ── Estado del cliente: memoria («cerebro») y pausa ──

export type AiCustomerState = { memory: string; memoryUpdatedAt: string | null; msgsSinceMemory: number; cooldownUntil: number };

export function customerState(customerId: number): AiCustomerState {
  const r = db.prepare(`
    SELECT memory, memory_updated_at AS memoryUpdatedAt, msgs_since_memory AS msgsSinceMemory, cooldown_until AS cooldownUntil
    FROM ai_customer_state WHERE customer_id = ?
  `).get(customerId) as AiCustomerState | undefined;
  return r ?? { memory: "", memoryUpdatedAt: null, msgsSinceMemory: 0, cooldownUntil: 0 };
}

function ensureState(customerId: number): void {
  db.prepare(`INSERT OR IGNORE INTO ai_customer_state (customer_id) VALUES (?)`).run(customerId);
}

export function setMemory(customerId: number, memory: string): void {
  ensureState(customerId);
  db.prepare(`UPDATE ai_customer_state SET memory = ?, memory_updated_at = datetime('now'), msgs_since_memory = 0 WHERE customer_id = ?`).run(memory, customerId);
}

export function bumpMessagesSinceMemory(customerId: number): number {
  ensureState(customerId);
  db.prepare(`UPDATE ai_customer_state SET msgs_since_memory = msgs_since_memory + 1 WHERE customer_id = ?`).run(customerId);
  return customerState(customerId).msgsSinceMemory;
}

/** Pausa hasta `untilMs` si hoy (hora de Lima) aún no llegó a `maxPerDay` pausas. */
export const registerPause = db.transaction((customerId: number, untilMs: number, maxPerDay: number): boolean => {
  ensureState(customerId);
  const today = (db.prepare(`SELECT date('now', '-5 hours') AS d`).get() as { d: string }).d;
  const r = db.prepare(`SELECT pauses_day AS day, pauses_count AS n FROM ai_customer_state WHERE customer_id = ?`).get(customerId) as { day: string; n: number };
  const n = r.day === today ? r.n : 0;
  if (n >= maxPerDay) return false;
  db.prepare(`UPDATE ai_customer_state SET cooldown_until = ?, pauses_day = ?, pauses_count = ? WHERE customer_id = ?`).run(untilMs, today, n + 1, customerId);
  return true;
});

/** Pausas que ya tuvo hoy (hora de Lima). */
export function pausesToday(customerId: number): number {
  const r = db.prepare(`
    SELECT pauses_count AS n FROM ai_customer_state WHERE customer_id = ? AND pauses_day = date('now', '-5 hours')
  `).get(customerId) as { n: number } | undefined;
  return r?.n ?? 0;
}

/** Respuestas del chat desde `sinceMs` (para la tanda de mensajes antes de una pausa). */
export function chatsSince(customerId: number, sinceMs: number): number {
  const r = db.prepare(`
    SELECT COUNT(*) AS n FROM ai_usage WHERE customer_id = ? AND kind = 'chat' AND ${FREE} AND created_at >= datetime(?, 'unixepoch')
  `).get(customerId, Math.floor(sinceMs / 1000)) as { n: number };
  return r.n;
}


export function spentThisMonthByCustomer(customerId: number): number {
  const r = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage
    WHERE customer_id = ? AND ${FREE} AND strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
  `).get(customerId) as { t: number };
  return r.t;
}

// ── Saldo (plan mensual y créditos) ──

export type AiWallet = { credits: number; planStart: number; planEnd: number; planUsd: number; windowStart: number; ref?: number };

export function wallet(customerId: number): AiWallet {
  const r = db.prepare(`
    SELECT credits_usd AS credits, plan_start AS planStart, plan_end AS planEnd, plan_usd AS planUsd, window_start AS windowStart, credits_ref AS ref
    FROM ai_wallets WHERE customer_id = ?
  `).get(customerId) as AiWallet | undefined;
  return r ?? { credits: 0, planStart: 0, planEnd: 0, planUsd: 0, windowStart: 0 };
}

function ensureWallet(customerId: number): void {
  db.prepare(`INSERT OR IGNORE INTO ai_wallets (customer_id) VALUES (?)`).run(customerId);
}

/** Suma créditos (US$). Ya no hay plan mensual: una compra «plan» que quedó
 *  pendiente de antes del cambio también se acredita como créditos. */
function grant(customerId: number, usd: number): void {
  ensureWallet(customerId);
  db.prepare(`UPDATE ai_wallets SET credits_usd = credits_usd + ?, credits_ref = credits_usd + ?, notice_low = 0, notice_out = 0 WHERE customer_id = ?`).run(usd, usd, customerId);
}

/** Migración mensual → créditos de UNA cartera. Idempotente: la fila de
 *  `ai_purchases` (nombre único) impide acreditar dos veces. Devuelve false
 *  si ya estaba convertida. */
export const convertPlanWallet = db.transaction((customerId: number, usd: number, planStart: number): boolean => {
  ensureWallet(customerId);
  const orderName = `conversion-mensual-${customerId}-${planStart}`;
  const r = db.prepare(`
    INSERT OR IGNORE INTO ai_purchases (customer_id, order_name, kind, amount_soles, usd, status, paid_at) VALUES (?, ?, 'gift', '0', ?, 'paid', datetime('now'))
  `).run(customerId, orderName, usd);
  const added = r.changes > 0 ? usd : 0;
  db.prepare(`
    UPDATE ai_wallets SET credits_usd = credits_usd + ?, plan_end = 0, window_start = 0, plan_converted_at = ?,
      notice_low = 0, notice_out = 0 WHERE customer_id = ?
  `).run(added, Date.now(), customerId);
  return r.changes > 0;
});

/** Carteras con un plan mensual todavía vigente. */
export function activePlanWallets(now = Date.now()): number[] {
  return (db.prepare(`SELECT customer_id AS id FROM ai_wallets WHERE plan_end > ?`).all(now) as { id: number }[]).map(r => r.id);
}

/** Lo que pagó (S/) en su última compra de plan mensual (0 si fue regalo). */
export function lastPlanPaidSoles(customerId: number): number {
  const r = db.prepare(`
    SELECT CAST(amount_soles AS REAL) AS s FROM ai_purchases
    WHERE customer_id = ? AND kind = 'plan' AND status = 'paid' ORDER BY id DESC LIMIT 1
  `).get(customerId) as { s: number } | undefined;
  return r && r.s > 0 ? r.s : 0;
}

/** Gasto pagado con el plan desde `sinceMs`. */
export function planSpentSince(customerId: number, sinceMs: number): number {
  const r = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage
    WHERE customer_id = ? AND source = 'plan' AND created_at >= datetime(?, 'unixepoch')
  `).get(customerId, Math.floor(sinceMs / 1000)) as { t: number };
  return r.t;
}

/** Créditos gastados desde `sinceMs` (para el ritmo de gasto). */
export function creditsSpentSince(customerId: number, sinceMs: number): { usd: number; messages: number } {
  const r = db.prepare(`
    SELECT COALESCE(SUM(charged_pen), 0) AS usd, SUM(kind = 'chat') AS messages FROM ai_usage
    WHERE customer_id = ? AND source = 'credits' AND created_at >= datetime(?, 'unixepoch')
  `).get(customerId, Math.floor(sinceMs / 1000)) as { usd: number; messages: number | null };
  return { usd: r.usd, messages: r.messages ?? 0 };
}

// ── Compras ──

export type AiPurchase = {
  id: number; customerId: number; orderName: string; kind: "plan" | "credits" | "gift" | "images";
  amountSoles: string; usd: number; images: number; status: "pending" | "paid"; createdAt: string; paidAt: string | null;
};
const PURCHASE_COLS = `id, customer_id AS customerId, order_name AS orderName, kind, amount_soles AS amountSoles, usd, images, status, created_at AS createdAt, paid_at AS paidAt`;

export function createAiPurchase(p: { customerId: number; orderName: string; kind: "credits" | "images"; amountSoles: string; usd: number; images?: number }): void {
  db.prepare(`
    INSERT OR IGNORE INTO ai_purchases (customer_id, order_name, kind, amount_soles, usd, images) VALUES (?, ?, ?, ?, ?, ?)
  `).run(p.customerId, p.orderName, p.kind, p.amountSoles, p.usd, p.images ?? 0);
}

// ── Imágenes del paquete (aparte de los créditos) ──
export function imagesLeft(customerId: number): number {
  return (db.prepare(`SELECT images AS n FROM ai_wallets WHERE customer_id = ?`).get(customerId) as { n: number } | undefined)?.n ?? 0;
}
/** Descuenta una imagen del paquete. false = ya no le quedaban. */
export function takeImage(customerId: number): boolean {
  return db.prepare(`UPDATE ai_wallets SET images = images - 1 WHERE customer_id = ? AND images > 0`).run(customerId).changes > 0;
}
/** ¿Compró alguna vez un paquete de imágenes? */
export function hasImagePack(customerId: number): boolean {
  return !!db.prepare(`SELECT 1 FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND kind = 'images' LIMIT 1`).get(customerId);
}

export function findAiPurchase(orderName: string): AiPurchase | null {
  return (db.prepare(`SELECT ${PURCHASE_COLS} FROM ai_purchases WHERE order_name = ?`).get(orderName) as AiPurchase | undefined) ?? null;
}

/** Marca la compra como pagada y acredita. Idempotente. */
export const markAiPurchasePaid = db.transaction((orderName: string, amountSoles?: string): { ok: boolean; alreadyPaid?: boolean; purchase?: AiPurchase } => {
  const p = findAiPurchase(orderName);
  if (!p) return { ok: false };
  if (p.status === "paid") return { ok: true, alreadyPaid: true, purchase: p };
  db.prepare(`UPDATE ai_purchases SET status = 'paid', paid_at = datetime('now'), amount_soles = COALESCE(?, amount_soles) WHERE id = ?`)
    .run(amountSoles ?? null, p.id);
  if (p.kind === "images") {
    ensureWallet(p.customerId);
    db.prepare(`UPDATE ai_wallets SET images = images + ? WHERE customer_id = ?`).run(p.images, p.customerId);
  } else grant(p.customerId, p.usd);
  return { ok: true, purchase: { ...p, status: "paid" } };
});

/** Regalo de créditos desde el panel; queda en la lista de compras. */
export const giftAi = db.transaction((customerId: number, usd: number): void => {
  const orderName = `regalo-credits-${customerId}-${Date.now()}`;
  db.prepare(`
    INSERT INTO ai_purchases (customer_id, order_name, kind, amount_soles, usd, status, paid_at) VALUES (?, ?, 'gift', '0', ?, 'paid', datetime('now'))
  `).run(customerId, orderName, usd);
  grant(customerId, usd);
});

/** Pone el saldo en 0 y deja el ajuste registrado en la lista de compras (crédito negativo). */
export const zeroWallet = db.transaction((customerId: number, note: string): number => {
  // «Retirar acceso» en 0 también quita las imágenes; el reembolso (solo créditos) no las toca.
  if (note === "retiro") db.prepare(`UPDATE ai_wallets SET images = 0 WHERE customer_id = ?`).run(customerId);
  const left = Math.max(0, wallet(customerId).credits);
  if (left <= 0) return 0;
  db.prepare(`
    INSERT INTO ai_purchases (customer_id, order_name, kind, amount_soles, usd, status, paid_at) VALUES (?, ?, 'gift', '0', ?, 'paid', datetime('now'))
  `).run(customerId, `ajuste-${note}-${customerId}-${Date.now()}`, -left);
  db.prepare(`UPDATE ai_wallets SET credits_usd = 0, credits_ref = 0 WHERE customer_id = ?`).run(customerId);
  return left;
});

// ── Reembolsos proporcionales (el dinero lo devuelve el dueño a mano por Yape) ──
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_refunds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    soles       REAL    NOT NULL,
    saldo       REAL    NOT NULL,
    recibido    REAL    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_refunds_customer ON ai_refunds(customer_id);
  CREATE TABLE IF NOT EXISTS ai_wallet_conversion (
    customer_id INTEGER NOT NULL, old_usd REAL NOT NULL, new_usd REAL NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
`);

const round2 = (n: number) => Math.round(n * 100) / 100;

export type RefundQuote = { paidSoles: number; alreadyRefunded: number; saldo: number; recibido: number; soles: number };

/** Reembolso = lo que pagó (en soles) × min(1, saldo actual ÷ saldo recibido). Todo en la unidad actual (soles):
 *  lo recibido antes de la conversión de saldos valía US$ ÷ 10 × 3.8. */
export function refundQuote(customerId: number): RefundQuote {
  const paid = (db.prepare(`SELECT COALESCE(SUM(CAST(amount_soles AS REAL)), 0) AS t FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND kind NOT IN ('gift', 'images')`).get(customerId) as { t: number }).t;
  const refunded = (db.prepare(`SELECT COALESCE(SUM(soles), 0) AS t FROM ai_refunds WHERE customer_id = ?`).get(customerId) as { t: number }).t;
  const conv = db.prepare(`SELECT MAX(at) AS at FROM ai_wallet_conversion WHERE customer_id = ?`).get(customerId) as { at: string | null };
  const rows = db.prepare(`
    SELECT usd, paid_at AS paidAt FROM ai_purchases
    WHERE customer_id = ? AND status = 'paid' AND usd > 0 AND order_name NOT LIKE 'ajuste-%'
  `).all(customerId) as { usd: number; paidAt: string | null }[];
  let recibido = 0;
  for (const r of rows) recibido += conv.at && r.paidAt && r.paidAt <= conv.at ? r.usd / 10 * 3.8 : r.usd;
  recibido = round2(recibido);
  const saldo = round2(Math.max(0, wallet(customerId).credits));
  const net = Math.max(0, paid - refunded);
  const soles = recibido > 0 ? round2(net * Math.min(1, saldo / recibido)) : 0;
  return { paidSoles: round2(paid), alreadyRefunded: round2(refunded), saldo, recibido, soles };
}

export function recordRefund(customerId: number, q: RefundQuote): void {
  db.prepare(`INSERT INTO ai_refunds (customer_id, soles, saldo, recibido) VALUES (?, ?, ?, ?)`).run(customerId, q.soles, q.saldo, q.recibido);
}

export function recentRefunds(limit = 30): { customerId: number; soles: number; createdAt: string }[] {
  return db.prepare(`SELECT customer_id AS customerId, soles, created_at AS createdAt FROM ai_refunds ORDER BY id DESC LIMIT ?`).all(limit) as any[];
}

/** Lo que un mayorista le vendió a un cliente por correo (pedidos «key-<fila>-…»). `solo` = ese cliente no compró nada por otro lado. */
export function salesByKey(keyId: number, customerId: number): { usd: number; lastAt: string | null; solo: boolean } {
  const mine = `key-${keyId}-%`;
  const r = db.prepare(`SELECT COALESCE(SUM(usd), 0) AS usd, MAX(paid_at) AS lastAt FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND order_name LIKE ?`)
    .get(customerId, mine) as { usd: number; lastAt: string | null };
  const other = db.prepare(`SELECT 1 FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND order_name NOT LIKE ? LIMIT 1`).get(customerId, mine);
  return { ...r, solo: !other };
}

/** Correo mal escrito: pasa lo vendido en esa fila (sin usar) al cliente correcto. Va dentro de una transacción. */
export function moveKeySales(keyId: number, from: number, to: number): number {
  const { usd } = salesByKey(keyId, from);
  db.prepare(`UPDATE ai_purchases SET customer_id = ? WHERE customer_id = ? AND order_name LIKE ?`).run(to, from, `key-${keyId}-%`);
  db.prepare(`UPDATE ai_wallets SET credits_usd = MAX(0, credits_usd - ?), credits_ref = MAX(0, credits_ref - ?) WHERE customer_id = ?`).run(usd, usd, from);
  grant(to, usd);
  return usd;
}

export function countConversations(customerId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ai_conversations WHERE customer_id = ?`).get(customerId) as { n: number }).n;
}

/** Compró (o recibió) créditos alguna vez. Los paquetes de imágenes van aparte: hasImagePack. */
export function hasPaidAiPurchase(customerId: number): boolean {
  return !!db.prepare(`SELECT 1 FROM ai_purchases WHERE customer_id = ? AND status = 'paid' AND kind != 'images' LIMIT 1`).get(customerId);
}

/** ¿Pagó algo alguna vez (créditos o imágenes)? */
export function hasAnyPaidAiPurchase(customerId: number): boolean {
  return !!db.prepare(`SELECT 1 FROM ai_purchases WHERE customer_id = ? AND status = 'paid' LIMIT 1`).get(customerId);
}

export function recentAiPurchases(limit = 30): (AiPurchase & { phone: string })[] {
  return db.prepare(`
    SELECT ${PURCHASE_COLS.split(", ").map(c => "p." + c).join(", ")}, COALESCE(c.phone, '') AS phone
    FROM ai_purchases p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.status = 'paid' ORDER BY p.id DESC LIMIT ?
  `).all(limit) as (AiPurchase & { phone: string })[];
}

/** Lo vendido que aún no se usa: los créditos de todos. */
export function outstandingBalance(): { credits: number } {
  const credits = (db.prepare(`SELECT COALESCE(SUM(credits_usd), 0) AS t FROM ai_wallets`).get() as { t: number }).t;
  return { credits };
}

/** Pagos pendientes viejos (nunca se pagaron) se limpian. */
export function cleanupPendingAiPurchases(): void {
  db.prepare(`DELETE FROM ai_purchases WHERE status = 'pending' AND created_at < datetime('now', '-2 days')`).run();
}

// ── Borrar todo el historial ──

/** Borra todas las conversaciones del cliente y devuelve los ids de sus imágenes. */
export const deleteAllConversations = db.transaction((customerId: number): string[] => {
  const ids = (db.prepare(`SELECT id FROM ai_conversations WHERE customer_id = ?`).all(customerId) as { id: number }[]).map(r => r.id);
  const images: string[] = [];
  for (const id of ids) images.push(...listMessages(id).flatMap(attachmentIds));
  db.prepare(`DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE customer_id = ?)`).run(customerId);
  db.prepare(`DELETE FROM ai_conv_memory WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE customer_id = ?)`).run(customerId);
  db.prepare(`DELETE FROM ai_conv_files WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE customer_id = ?)`).run(customerId);
  db.prepare(`DELETE FROM ai_conversations WHERE customer_id = ?`).run(customerId);
  const orphan = (db.prepare(`SELECT id FROM ai_uploads WHERE customer_id = ?`).all(customerId) as { id: string }[]).map(r => r.id);
  return [...new Set([...images, ...orphan])];
});

// ── Links para compartir ──

export type AiShareMessage = { role: "user" | "assistant"; text: string; label?: string; images?: number };
export type AiShare = {
  token: string; customerId: number; conversationId: number; title: string; mode: string;
  messages: AiShareMessage[]; locked: boolean; passHash: string; passSalt: string; views: number; createdAt: string;
};
function toShare(r: any): AiShare {
  let messages: AiShareMessage[] = [];
  try { messages = JSON.parse(r.messages || "[]"); } catch { /* vacío */ }
  return {
    token: r.token, customerId: r.customer_id, conversationId: r.conversation_id, title: r.title, mode: r.mode,
    messages, locked: !!r.pass_hash, passHash: r.pass_hash, passSalt: r.pass_salt, views: r.views, createdAt: r.created_at,
  };
}

export function createShare(s: { token: string; customerId: number; conversationId: number; title: string; mode: string; messages: AiShareMessage[]; passHash: string; passSalt: string }): void {
  db.prepare(`
    INSERT INTO ai_shares (token, customer_id, conversation_id, title, mode, messages, pass_hash, pass_salt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(s.token, s.customerId, s.conversationId, s.title, s.mode, JSON.stringify(s.messages), s.passHash, s.passSalt);
}

export function getShare(token: string): AiShare | null {
  const r = db.prepare(`SELECT * FROM ai_shares WHERE token = ?`).get(token);
  return r ? toShare(r) : null;
}

export function listShares(customerId: number): AiShare[] {
  return (db.prepare(`SELECT * FROM ai_shares WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100`).all(customerId) as any[]).map(toShare);
}

export function deleteShare(customerId: number, token: string): boolean {
  return db.prepare(`DELETE FROM ai_shares WHERE customer_id = ? AND token = ?`).run(customerId, token).changes > 0;
}

export function deleteAllShares(customerId: number): number {
  return db.prepare(`DELETE FROM ai_shares WHERE customer_id = ?`).run(customerId).changes;
}

export function bumpShareViews(token: string): void {
  db.prepare(`UPDATE ai_shares SET views = views + 1 WHERE token = ?`).run(token);
}

/** Costo promedio por mensaje del cliente (últimos 30 días; respuesta + selector + resúmenes). */
export function avgCostPerMessage(customerId: number): number {
  const r = db.prepare(`
    SELECT COALESCE(SUM(charged_pen), 0) AS usd, SUM(kind = 'chat') AS n FROM ai_usage
    WHERE customer_id = ? AND created_at >= datetime('now', '-30 days')
  `).get(customerId) as { usd: number; n: number | null };
  return r.n && r.n >= 3 ? r.usd / r.n : 0;
}

/** Suscriptores (plan o créditos) con lo que pagaron y lo que gastaron. */
export function subscribersSummary(): {
  customerId: number; phone: string; planEnd: number; planUsd: number; credits: number; images: number;
  paidSoles: number; giftsUsd: number; refundSoles: number; spentUsd: number; monthUsd: number; costUsd: number; monthCostUsd: number; lastAt: string | null;
}[] {
  return db.prepare(`
    SELECT w.customer_id AS customerId, COALESCE(c.phone, '') AS phone, w.plan_end AS planEnd, w.plan_usd AS planUsd, w.credits_usd AS credits, w.images AS images,
      (SELECT COALESCE(SUM(CAST(p.amount_soles AS REAL)), 0) FROM ai_purchases p WHERE p.customer_id = w.customer_id AND p.status = 'paid' AND p.kind != 'gift') AS paidSoles,
      (SELECT COALESCE(SUM(p.usd), 0) FROM ai_purchases p WHERE p.customer_id = w.customer_id AND p.status = 'paid' AND p.kind = 'gift' AND p.usd > 0) AS giftsUsd,
      (SELECT COALESCE(SUM(r.soles), 0) FROM ai_refunds r WHERE r.customer_id = w.customer_id) AS refundSoles,
      (SELECT COALESCE(SUM(u.charged_pen), 0) FROM ai_usage u WHERE u.customer_id = w.customer_id AND u.source IN ('plan', 'credits')) AS spentUsd,
      (SELECT COALESCE(SUM(u.charged_pen), 0) FROM ai_usage u WHERE u.customer_id = w.customer_id AND u.source IN ('plan', 'credits')
         AND strftime('%Y-%m', u.created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')) AS monthUsd,
      (SELECT COALESCE(SUM(u.cost_usd), 0) FROM ai_usage u WHERE u.customer_id = w.customer_id AND u.source IN ('plan', 'credits')) AS costUsd,
      (SELECT COALESCE(SUM(u.cost_usd), 0) FROM ai_usage u WHERE u.customer_id = w.customer_id AND u.source IN ('plan', 'credits')
         AND strftime('%Y-%m', u.created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')) AS monthCostUsd,
      (SELECT MAX(u.created_at) FROM ai_usage u WHERE u.customer_id = w.customer_id AND u.kind = 'chat') AS lastAt
    FROM ai_wallets w LEFT JOIN customers c ON c.id = w.customer_id
    WHERE w.plan_end > 0 OR w.credits_usd > 0 OR w.images > 0 OR EXISTS (SELECT 1 FROM ai_purchases p WHERE p.customer_id = w.customer_id AND p.status = 'paid')
    ORDER BY (w.plan_end > strftime('%s', 'now') * 1000 OR w.credits_usd > 0) DESC, lastAt DESC
    LIMIT 300
  `).all() as any[];
}

/** Ventas y gasto pagado de este mes (hora de Lima). */
export function salesThisMonth(): { soles: number; sales: number; costUsd: number; chargedPen: number; refunds: number } {
  const a = db.prepare(`
    SELECT COALESCE(SUM(CAST(amount_soles AS REAL)), 0) AS soles, COUNT(*) AS sales FROM ai_purchases
    WHERE status = 'paid' AND kind != 'gift' AND strftime('%Y-%m', paid_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
  `).get() as { soles: number; sales: number };
  const b = db.prepare(`
    SELECT COALESCE(SUM(cost_usd), 0) AS t, COALESCE(SUM(charged_pen), 0) AS c FROM ai_usage
    WHERE source IN ('plan', 'credits') AND strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')
  `).get() as { t: number; c: number };
  const rf = (db.prepare(`SELECT COALESCE(SUM(soles), 0) AS t FROM ai_refunds WHERE strftime('%Y-%m', created_at, '-5 hours') = strftime('%Y-%m', 'now', '-5 hours')`).get() as { t: number }).t;
  return { soles: Math.round((a.soles - rf) * 100) / 100, sales: a.sales, costUsd: b.t, chargedPen: b.c, refunds: Math.round(rf * 100) / 100 };
}

export type WalletNoticeRow = {
  customerId: number; phone: string; planEnd: number; credits: number;
  noticeExpiring: number; noticeExpired: number; noticeLow: number; noticeOut: number; lastCreditsUsd: number;
};
export function walletsForNotices(): WalletNoticeRow[] {
  return db.prepare(`
    SELECT w.customer_id AS customerId, COALESCE(c.phone, '') AS phone, w.plan_end AS planEnd, w.credits_usd AS credits,
      w.notice_expiring AS noticeExpiring, w.notice_expired AS noticeExpired, w.notice_low AS noticeLow, w.notice_out AS noticeOut,
      (SELECT p.usd FROM ai_purchases p WHERE p.customer_id = w.customer_id AND p.status = 'paid' AND p.kind IN ('credits', 'gift') ORDER BY p.id DESC LIMIT 1) AS lastCreditsUsd
    FROM ai_wallets w LEFT JOIN customers c ON c.id = w.customer_id
    WHERE w.customer_id > 0 -- las keys de mayoristas no reciben avisos de la tienda
      -- …ni quien compró lo último a un mayorista (por correo): esa recarga es de su vendedor
      AND NOT EXISTS (SELECT 1 FROM ai_keys k WHERE k.customer_id = w.customer_id AND k.wholesaler_id > 0
        AND (SELECT p.order_name FROM ai_purchases p WHERE p.customer_id = w.customer_id AND p.status = 'paid' AND p.kind != 'gift' ORDER BY p.id DESC LIMIT 1) LIKE 'key-' || k.id || '-%')
  `).all() as WalletNoticeRow[];
}
export function setWalletNotice(customerId: number, field: "notice_expiring" | "notice_expired" | "notice_low" | "notice_out", value: number): void {
  db.prepare(`UPDATE ai_wallets SET ${field} = ? WHERE customer_id = ?`).run(value, customerId);
}


// ── Memoria unificada y estado del proyecto (por conversación) ──

export type ConvMemory = { memory: string; ctxFrom: number; updatedAt: string };
export type ConvFile = { path: string; lang: string; code: string; version: number; msgId: number };

export function getConvMemory(conversationId: number): ConvMemory | null {
  return (db.prepare(`SELECT memory, ctx_from AS ctxFrom, updated_at AS updatedAt FROM ai_conv_memory WHERE conversation_id = ?`).get(conversationId) as ConvMemory | undefined) ?? null;
}

/** Guarda la memoria; `ctxFrom` solo se toca si se pasa (compactar). */
export function setConvMemory(conversationId: number, memory: string, ctxFrom?: number): void {
  db.prepare(`
    INSERT INTO ai_conv_memory (conversation_id, memory, ctx_from) VALUES (?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET memory = excluded.memory,
      ctx_from = CASE WHEN ? IS NULL THEN ai_conv_memory.ctx_from ELSE MAX(ai_conv_memory.ctx_from, ?) END,
      memory_msg = 0, updated_at = datetime('now')
  `).run(conversationId, memory, ctxFrom ?? 0, ctxFrom ?? null, ctxFrom ?? null);
}

export function listConvFiles(conversationId: number): ConvFile[] {
  return db.prepare(`SELECT path, lang, code, version, msg_id AS msgId FROM ai_conv_files WHERE conversation_id = ? ORDER BY path`).all(conversationId) as ConvFile[];
}

/** Guarda la última versión de cada archivo (solo versión actual) y recorta al tope. */
export const upsertConvFiles = db.transaction((conversationId: number, msgId: number, files: { path: string; lang: string; code: string }[], maxFiles: number): void => {
  const up = db.prepare(`
    INSERT INTO ai_conv_files (conversation_id, path, lang, code, msg_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(conversation_id, path) DO UPDATE SET lang = excluded.lang, code = excluded.code,
      version = ai_conv_files.version + 1, msg_id = excluded.msg_id, updated_at = datetime('now')
  `);
  for (const f of files) up.run(conversationId, f.path, f.lang, f.code, msgId);
  // Pasado el tope se van los menos recientes.
  db.prepare(`
    DELETE FROM ai_conv_files WHERE conversation_id = ? AND path NOT IN (
      SELECT path FROM ai_conv_files WHERE conversation_id = ? ORDER BY msg_id DESC, path LIMIT ?)
  `).run(conversationId, conversationId, maxFiles);
});
