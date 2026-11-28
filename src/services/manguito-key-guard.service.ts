import net from "net";
import { db } from "../db/db";

// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — freno contra probar keys a lo loco.
// Por conexión (IP; en IPv6, su bloque /64 porque cada equipo tiene miles):
//   · 4 intentos fallidos → bloqueo 1 min
//   · 4 más → 10 min · 4 más → 1 hora · 4 más → 6 horas
//   · 4 más → bloqueo permanente (solo lo quita el admin desde el panel,
//     con el código que ve el cliente).
// · Entrar bien NO borra los fallos (si no, alguien con una key buena la
//   intercala entre pruebas y nunca se bloquea).
// · Sin fallos en 24 horas, la conexión vuelve a empezar de cero (salvo la
//   bloqueada para siempre).
// · Mientras está bloqueada no se revisa la key: ni una buena entra, así no
//   se puede usar el bloqueo para saber cuál sirve.
// ─────────────────────────────────────────────────────────────

const ATTEMPTS_PER_STEP = 4;
const LOCKS_MS = [60e3, 10 * 60e3, 3600e3, 6 * 3600e3]; // después: permanente
const FORGIVE_MS = 24 * 3600e3;
const PERMANENT = -1;

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_key_login_guard (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    conn         TEXT    NOT NULL UNIQUE, -- IP (IPv6: bloque /64)
    fails        INTEGER NOT NULL DEFAULT 0, -- fallos desde el último bloqueo
    level        INTEGER NOT NULL DEFAULT 0, -- bloqueos que ya tuvo
    total_fails  INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0, -- ms; -1 = permanente
    last_fail_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_ai_key_guard_last ON ai_key_login_guard(last_fail_at);
`);

type Row = { id: number; conn: string; fails: number; level: number; totalFails: number; lockedUntil: number; lastFailAt: number };
const COLS = `id, conn, fails, level, total_fails AS totalFails, locked_until AS lockedUntil, last_fail_at AS lastFailAt`;

/** IP → identificador de la conexión. IPv6 se agrupa por /64. */
export function connOf(ip: string): string {
  const s = String(ip || "").trim().replace(/^::ffff:/i, "");
  if (net.isIPv6(s)) {
    const [head, tail = ""] = s.split("::");
    const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
    const full = s.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
    return full.slice(0, 4).map(x => (parseInt(x, 16) || 0).toString(16)).join(":") + "::/64";
  }
  return s || "?";
}

function rowOf(conn: string): Row | null {
  return (db.prepare(`SELECT ${COLS} FROM ai_key_login_guard WHERE conn = ?`).get(conn) as Row | undefined) ?? null;
}

const code = (id: number) => `MG-${id}`;

function waitText(ms: number): string {
  const min = Math.ceil(ms / 60e3);
  if (min <= 1) return "1 minuto";
  if (min < 60) return `${min} minutos`;
  const h = Math.ceil(min / 60);
  return h === 1 ? "1 hora" : `${h} horas`;
}

export type GuardBlock = { status: number; message: string };

function blockedMessage(r: Row, now: number): GuardBlock | null {
  if (r.lockedUntil === PERMANENT) {
    return {
      status: 403,
      message: `Tu conexión quedó bloqueada por demasiados intentos con keys incorrectas. Comunícate con soporte o con tu vendedor y dales este código: ${code(r.id)}.`,
    };
  }
  if (r.lockedUntil > now) {
    return { status: 429, message: `Demasiados intentos con keys incorrectas. Espera ${waitText(r.lockedUntil - now)} y vuelve a probar.` };
  }
  return null;
}

/** Antes de revisar la key: ¿esta conexión puede intentar? */
export function checkKeyGuard(ip: string, now = Date.now()): GuardBlock | null {
  const r = rowOf(connOf(ip));
  if (!r) return null;
  if (r.lockedUntil !== PERMANENT && r.lastFailAt && now - r.lastFailAt > FORGIVE_MS) {
    db.prepare(`DELETE FROM ai_key_login_guard WHERE id = ?`).run(r.id);
    return null;
  }
  return blockedMessage(r, now);
}

/** Key mal: suma el fallo. Devuelve el bloqueo si con este se llegó al límite,
 *  o cuántos intentos le quedan antes del próximo bloqueo. */
export function recordKeyFail(ip: string, now = Date.now()): { block: GuardBlock | null; left: number } {
  const conn = connOf(ip);
  return db.transaction(() => {
    // Limpieza: conexiones que ya no fallan hace 2 días (las permanentes se quedan).
    db.prepare(`DELETE FROM ai_key_login_guard WHERE locked_until != ? AND last_fail_at < ?`).run(PERMANENT, now - 2 * FORGIVE_MS);
    let r = rowOf(conn);
    if (r && r.lockedUntil !== PERMANENT && now - r.lastFailAt > FORGIVE_MS) {
      db.prepare(`DELETE FROM ai_key_login_guard WHERE id = ?`).run(r.id);
      r = null;
    }
    if (!r) {
      db.prepare(`INSERT INTO ai_key_login_guard (conn) VALUES (?)`).run(conn);
      r = rowOf(conn)!;
    }
    let { fails, level, lockedUntil } = r;
    fails += 1;
    if (fails >= ATTEMPTS_PER_STEP) {
      lockedUntil = level < LOCKS_MS.length ? now + LOCKS_MS[level]! : PERMANENT;
      level += 1;
      fails = 0;
    }
    db.prepare(`UPDATE ai_key_login_guard SET fails = ?, level = ?, total_fails = total_fails + 1, locked_until = ?, last_fail_at = ? WHERE id = ?`)
      .run(fails, level, lockedUntil, now, r.id);
    const updated = { ...r, fails, level, lockedUntil, lastFailAt: now };
    return { block: blockedMessage(updated, now), left: ATTEMPTS_PER_STEP - fails };
  })();
}

// ── Panel (solo admin) ──

/** Conexiones bloqueadas ahora (permanentes primero). La IP no se muestra
 *  completa: basta el código que le sale al cliente. */
export function listKeyBlocks(now = Date.now()) {
  const rows = db.prepare(`SELECT ${COLS} FROM ai_key_login_guard WHERE locked_until = ? OR locked_until > ?
    ORDER BY (locked_until = ?) DESC, last_fail_at DESC LIMIT 200`).all(PERMANENT, now, PERMANENT) as Row[];
  return rows.map(r => ({
    id: r.id, code: code(r.id), conn: maskConn(r.conn), permanent: r.lockedUntil === PERMANENT,
    lockedUntil: r.lockedUntil === PERMANENT ? 0 : r.lockedUntil, totalFails: r.totalFails, lastFailAt: r.lastFailAt,
  }));
}

function maskConn(conn: string): string {
  if (conn.includes(":")) return conn.split(":").slice(0, 2).join(":") + ":…";
  const p = conn.split(".");
  return p.length === 4 ? `${p[0]}.${p[1]}.•.•` : "…";
}

/** Quitar el bloqueo (vuelve a empezar de cero). Acepta el id o el código «MG-123». */
export function clearKeyBlock(idOrCode: unknown): boolean {
  const id = Number(String(idOrCode ?? "").trim().toUpperCase().replace(/^MG-?/, ""));
  if (!Number.isInteger(id) || id <= 0) return false;
  return db.prepare(`DELETE FROM ai_key_login_guard WHERE id = ?`).run(id).changes > 0;
}
