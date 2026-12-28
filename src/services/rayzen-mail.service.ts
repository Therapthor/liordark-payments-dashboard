import crypto from "crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

// ─────────────────────────────────────────────────────────────
// RAYZEN — buzones de HBO Max en un hosting (SiteGround).
// El buzón tiene su propio correo y clave, aparte de los de la cuenta de Max.
// Van en access_accounts.code_source_secret («correo:clave», o solo la clave
// si el buzón es el mismo correo de la cuenta), solo en el servidor: nunca
// salen al navegador, a logs ni al cliente. Se lee por IMAP seguro
// (SSL, puerto 993), no por su página web, y es de SOLO LECTURA: no marca
// como leído, no borra y no envía nada.
//  · Solo correos de HBO Max; cualquier otro se ignora sin bajar su contenido.
//  · La conexión queda abierta un rato mientras alguien espera su código.
//  · Clave rechazada: no se insiste 10 min con la misma (el hosting bloquea
//    a quien falla muchas veces); con una clave nueva se intenta enseguida.
// ─────────────────────────────────────────────────────────────

const HOST = "gtxm1210.siteground.biz";
const PORT = 993;

export type RayzenMail = { ref: string; subject: string; receivedAt: string; html: string; /** A quién iba (encabezados y texto). */ about: string };

/** Lo guardado en la cuenta → con qué correo y clave se entra al buzón. */
export function rayzenLogin(accountEmail: string, stored: string): { mailbox: string; pass: string; separate: boolean } {
  const m = stored.match(/^([^\s@:]+@[^\s@:]+\.[^\s@:]+):(.+)$/);
  return m ? { mailbox: m[1]!.toLowerCase(), pass: m[2]!, separate: true } : { mailbox: accountEmail.trim().toLowerCase(), pass: stored, separate: false };
}
/** `auth`: la clave está mal. `net`: no respondió. */
export class RayzenError extends Error {
  constructor(public kind: "auth" | "net", message: string) { super(message); }
}

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_MAILS = 8;
const MAX_BYTES = 2_000_000;
const REUSE_MS = 2_000;
const SPAM_EVERY_MS = 12_000;
const IDLE_MS = 60_000;
const TIMEOUT_MS = 20_000;
const BAD_KEY_MS = 10 * 60_000;
const MAX_SESSIONS = 12;

type Session = {
  client: ImapFlow; keyId: string; folders: string[]; mails: Map<string, RayzenMail>; skip: Set<string>;
  spamAt: number; usedAt: number; idle: ReturnType<typeof setTimeout> | null; dead: boolean;
};
const sessions = new Map<string, Session>();
const running = new Map<string, Promise<RayzenMail[]>>();
const last = new Map<string, { at: number; mails: RayzenMail[] }>();
const badKey = new Map<string, number>();

/** En pruebas locales se puede apuntar a un servidor de mentira; en producción se ignora. */
function server(): { host: string; port: number; secure: boolean } {
  const test = process.env.NODE_ENV !== "production" ? String(process.env.RAYZEN_IMAP_TEST ?? "").trim() : "";
  const m = test.match(/^(127\.0\.0\.1):(\d+)$/);
  return m ? { host: m[1]!, port: Number(m[2]), secure: false } : { host: HOST, port: PORT, secure: true };
}

const keyIdOf = (email: string, secret: string): string =>
  crypto.createHash("sha256").update("rayzen|" + email + "|" + secret).digest("hex").slice(0, 16);

/** ¿Lo mandó HBO Max? (hbomax.com, max.com, hbo.com o el nombre visible). */
const OFFICIAL_RE = /@(?:[\w-]+\.)*(?:hbomax|max|hbo)\.com\b/i;
const NAME_RE = /\bhbo ?max\b|\bhbo\b|\bmax\b/i;
export function isHboMail(from: string, subject: string, spam: boolean): boolean {
  if (OFFICIAL_RE.test(from)) return true;
  // En «spam» solo vale el remitente oficial; en la bandeja, también uno reenviado que lo nombra.
  return !spam && (NAME_RE.test(from) || NAME_RE.test(subject));
}

function drop(email: string, s: Session, broken = false): void {
  if (sessions.get(email) === s) sessions.delete(email);
  if (s.idle) clearTimeout(s.idle);
  if (s.dead) return;
  s.dead = true;
  if (broken) s.client.close();
  else s.client.logout().catch(() => s.client.close());
}

async function open(email: string, secret: string, keyId: string): Promise<Session> {
  const cur = sessions.get(email);
  if (cur) {
    if (!cur.dead && cur.client.usable && cur.keyId === keyId) return cur;
    drop(email, cur);
  }
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions].filter(([e]) => !running.has(e)).sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
    if (oldest) drop(oldest[0], oldest[1]);
  }
  const at = server();
  const client = new ImapFlow({
    ...at, auth: { user: email, pass: secret }, logger: false,
    connectionTimeout: 10_000, greetingTimeout: 8_000, socketTimeout: 90_000,
    ...(at.secure ? {} : { doSTARTTLS: false }),
  });
  const s: Session = { client, keyId, folders: ["INBOX"], mails: new Map(), skip: new Set(), spamAt: 0, usedAt: Date.now(), idle: null, dead: false };
  const gone = () => { s.dead = true; if (s.idle) clearTimeout(s.idle); if (sessions.get(email) === s) sessions.delete(email); };
  client.on("error", gone); // sin esto, un corte del hosting tumbaría el proceso
  client.on("close", gone);
  try { await client.connect(); } catch (err) { client.close(); throw err; }
  try {
    for (const box of await client.list()) if (box.specialUse === "\\Junk" || /(^|[./])(spam|junk)$/i.test(box.path)) s.folders.push(box.path);
  } catch { /* solo la bandeja de entrada */ }
  sessions.set(email, s);
  return s;
}

async function readFolder(s: Session, folder: string, spam: boolean): Promise<void> {
  const { client } = s;
  const lock = await client.getMailboxLock(folder, { readOnly: true });
  try {
    await client.noop(); // que anuncie lo recién llegado
    const version = String((client.mailbox && client.mailbox.uidValidity) || "");
    const refOf = (uid: number) => `${folder}|${version}|${uid}`;
    // Un día de más: el servidor busca por día, no por hora.
    const uids = (await client.search({ since: new Date(Date.now() - WINDOW_MS - 86_400_000) }, { uid: true })) || [];
    const fresh = uids.slice(-60).filter(u => !s.mails.has(refOf(u)) && !s.skip.has(refOf(u)));
    if (!fresh.length) return;
    const found: { uid: number; subject: string; receivedAt: string; about: string }[] = [];
    for await (const m of client.fetch(fresh, { uid: true, envelope: true, internalDate: true, size: true,
      headers: ["delivered-to", "x-original-to", "x-forwarded-to", "x-forwarded-for", "cc"] }, { uid: true })) {
      const from = (m.envelope?.from || []).map((a: any) => [a.name, a.address ? "<" + a.address + ">" : ""].join(" ")).join(", ");
      const subject = String(m.envelope?.subject ?? "").replace(/\s+/g, " ").trim();
      const when = m.internalDate ? new Date(m.internalDate as any) : m.envelope?.date ? new Date(m.envelope.date) : null;
      if (!when || Number.isNaN(when.getTime()) || Date.now() - when.getTime() > WINDOW_MS
        || Number(m.size ?? 0) > MAX_BYTES || !isHboMail(from, subject, spam)) { s.skip.add(refOf(m.uid)); continue; }
      found.push({ uid: m.uid, subject, receivedAt: when.toISOString(),
        about: (m.envelope?.to || []).map((a: any) => String(a.address ?? "")).join(" ") + " " + String(m.headers ?? "") });
    }
    const want = found.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt) || b.uid - a.uid);
    for (const f of want.slice(MAX_MAILS)) s.skip.add(refOf(f.uid));
    const top = want.slice(0, MAX_MAILS);
    if (!top.length) return;
    for await (const m of client.fetch(top.map(f => f.uid), { uid: true, source: true }, { uid: true })) {
      const f = top.find(x => x.uid === m.uid);
      if (!f || !m.source) continue;
      let html = "";
      try {
        const p = await simpleParser(m.source as Buffer);
        html = String(p.html || p.textAsHtml || "");
      } catch { /* correo raro: queda sin contenido */ }
      const ref = refOf(f.uid);
      s.mails.set(ref, { ref, subject: f.subject || "(sin asunto)", receivedAt: f.receivedAt, html,
        about: (f.about + " " + html.replace(/<[^>]+>/g, " ").replace(/&lt;|&gt;/gi, " ")).toLowerCase() });
    }
  } finally { lock.release(); }
}

async function readAll(s: Session): Promise<RayzenMail[]> {
  const spamToo = Date.now() - s.spamAt >= SPAM_EVERY_MS;
  for (const [i, folder] of s.folders.entries()) {
    if (i > 0 && !spamToo) continue;
    try { await readFolder(s, folder, i > 0); } catch (err) { if (i === 0 || !s.client.usable) throw err; }
  }
  if (spamToo) s.spamAt = Date.now();
  const list = [...s.mails.values()].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
  for (const old of list.slice(MAX_MAILS * 2)) { s.mails.delete(old.ref); s.skip.add(old.ref); }
  if (s.skip.size > 1000) s.skip.clear();
  return list.slice(0, MAX_MAILS);
}

/** Un servidor que quedó mudo no puede dejar esperando al cliente. */
function inTime<T>(p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, no) => { t = setTimeout(() => no(new Error("tiempo agotado")), TIMEOUT_MS); })]).finally(() => clearTimeout(t));
}

const isAuthError = (err: any): boolean => err?.authenticationFailed === true || /AUTHENTICATIONFAILED|authentication failed|invalid credentials/i.test(String(err?.responseText ?? err?.message ?? ""));
const BAD_KEY_TEXT = "Rayzen: el buzón rechazó la clave (revisa el correo del buzón y su clave en Accesos › Editar cuenta).";

async function run(email: string, secret: string, keyId: string): Promise<RayzenMail[]> {
  for (let turn = 0; ; turn++) {
    const reused = sessions.has(email);
    let s: Session | undefined;
    try {
      s = await inTime(open(email, secret, keyId));
      if (s.idle) { clearTimeout(s.idle); s.idle = null; }
      s.usedAt = Date.now();
      const mails = await inTime(readAll(s));
      const live = s;
      live.idle = setTimeout(() => drop(email, live), IDLE_MS);
      live.idle.unref?.();
      last.set(keyId, { at: Date.now(), mails });
      if (last.size > 300) last.delete(last.keys().next().value!);
      return mails;
    } catch (err: any) {
      if (s) drop(email, s, true);
      if (isAuthError(err)) {
        badKey.set(keyId, Date.now() + BAD_KEY_MS);
        if (badKey.size > 300) badKey.delete(badKey.keys().next().value!);
        throw new RayzenError("auth", BAD_KEY_TEXT);
      }
      // La conexión guardada se había cortado: se entra de nuevo una vez.
      if (reused && turn === 0) continue;
      throw new RayzenError("net", "El correo de Rayzen no respondió. Se vuelve a intentar solo.");
    }
  }
}

/** Correos de HBO Max de ese buzón, el más nuevo primero. */
export async function rayzenMails(mailbox: string, secret: string): Promise<RayzenMail[]> {
  const email = mailbox.trim().toLowerCase();
  const keyId = keyIdOf(email, secret);
  if ((badKey.get(keyId) ?? 0) > Date.now()) throw new RayzenError("auth", BAD_KEY_TEXT);
  const hit = last.get(keyId);
  if (hit && Date.now() - hit.at < REUSE_MS) return hit.mails;
  const going = running.get(email);
  if (going) { await going.catch(() => {}); return rayzenMails(mailbox, secret); }
  const p = run(email, secret, keyId);
  running.set(email, p);
  try { return await p; } finally { if (running.get(email) === p) running.delete(email); }
}
