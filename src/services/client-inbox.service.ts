import { db } from "../db/db";
import { getAccountCodeSource, getAccountTotpSecret } from "../db/codes.repository";
import { clientCodesAccounts } from "./client-codes.service";
import { recentBrokenSource } from "./codes-brain.service";
import { autoStatusOfUrl } from "./auto-approve.service";
import { laneIsSlow } from "./codes-lanes";
import { OZARK_ID, ozarkEveryMs, OZARK_WINDOW_SECONDS } from "./ozark.service";
import {
  clientBlockReason, describeLookupError, lookupCodeAction, loginLinkOf, parseProviderDate, platformMailHint,
  sanitizeEmailHtml, withLookupContext, QUICK_RETRY_SOURCES, SP_MIN_GAP_MS, SPOTPRE_ID, MAILREADER_ID, TOTP_SOURCE_ID,
  type CodeLookupResult,
} from "./codes-lookup.service";
import { getCurrentTotp } from "../utils/totp.util";

// ─────────────────────────────────────────────────────────────
// LISTA DE CÓDIGOS DEL CLIENTE (tienda › Códigos y liordark.com/mis-codigos)
// Todos los códigos y enlaces que llegaron al correo de SU cuenta en las
// últimas 24 h, más «Actualizar», sin límite por día.
//  · La lista sale de la bandeja (code_inbox): lo que ya encontró el
//    vigilante o cualquier consulta. Leerla no le pega al proveedor.
//  · «Actualizar» busca en el proveedor y sigue mirando un rato mientras el
//    cliente espera. Una búsqueda a la vez por cuenta (los perfiles que
//    comparten cuenta comparten la búsqueda) y con una pausa mínima: así se
//    puede tocar las veces que quiera sin que el proveedor nos bloquee.
//  · Mismas reglas de entrega de siempre (clientBlockReason): lo de cambiar
//    contraseña, correo o teléfono de la cuenta no aparece.
// ─────────────────────────────────────────────────────────────

export type InboxAccount = ReturnType<typeof clientCodesAccounts>[number];

const WATCH_MS = 90_000;
const SEEN_MS = 20_000; // sin nadie mirando la lista, la búsqueda para
const LINK_LIFE_MS = 15 * 60_000; // Netflix: el aviso de «Aprobar» dura 15 min

type Row = {
  id: number; platform: string; subject: string; kind: "code" | "link"; value: string; received_iso: string | null;
  first_seen_at: string; expired: number; provider_received_at: string; email_html: string | null; approval_json: string | null;
};

const selectRows = db.prepare(`
  SELECT id, platform, subject, kind, value, received_iso, first_seen_at, expired, provider_received_at, email_html, approval_json
  FROM code_inbox
  WHERE source_id = ? AND email = ? AND value <> '' AND account_change = 0
    AND first_seen_at >= datetime('now', '-2 days')
    AND COALESCE(received_iso, replace(first_seen_at, ' ', 'T') || 'Z') >= ?
  ORDER BY COALESCE(received_iso, replace(first_seen_at, ' ', 'T') || 'Z') DESC, id DESC LIMIT 80
`);

/** Un mismo correo puede estar en dos plataformas: cada una ve lo suyo. */
function samePlatform(a: string, b: string): boolean {
  const n = (s: string) => s.trim().toUpperCase();
  return !a.trim() || n(a) === n(b) || (!!platformMailHint(a) && platformMailHint(a)!.source === platformMailHint(b)?.source);
}

function resultOf(r: Row): CodeLookupResult {
  return {
    found: true, kind: r.kind, value: r.value, subject: r.subject,
    ...(r.email_html ? { emailHtml: r.email_html } : {}), ...(r.provider_received_at ? { providerReceivedAt: r.provider_received_at } : {}),
  };
}

function rowsFor(a: InboxAccount, sourceId: string): Row[] {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  return (selectRows.all(sourceId, a.email.trim().toLowerCase(), since) as Row[])
    .filter(r => samePlatform(r.platform, a.platform) && !clientBlockReason(sourceId, resultOf(r)))
    // Buzón compartido: además debe nombrar a su plataforma (nunca un correo ajeno).
    .filter(r => sourceId !== "correo_conectado" || (platformMailHint(a.platform)?.test(r.subject + " " + (r.email_html ?? "")) ?? true));
}

function linkLabel(url: string, approval: boolean, subject = ""): string {
  if (approval || /aprobaci[oó]n de solicitud/i.test(subject)) return "Aprobar el ingreso";
  if (/update-primary-location|household|hogar/i.test(url) || /actualizar el hogar/i.test(subject)) return "Actualizar el Hogar";
  if (/crunchyroll/i.test(url)) return "Confirmar dispositivo";
  return "Abrir enlace para entrar";
}

export type ClientInboxItem = {
  id: number; kind: "code" | "link"; value: string; label: string; subject: string; at: string; expired: boolean;
  hasMail: boolean; device: string | null; denyUrl: string | null; autoApproved: boolean;
};

function itemOf(r: Row): ClientInboxItem {
  const at = Math.min(Date.parse(r.received_iso ?? r.first_seen_at.replace(" ", "T") + "Z"), Date.now());
  const value = r.kind === "link" ? (loginLinkOf(resultOf(r)) ?? r.value) : r.value;
  let approval: { denyUrl?: unknown; device?: unknown } | null = null;
  try { approval = r.approval_json ? JSON.parse(r.approval_json) : null; } catch { /* sin datos extra */ }
  const autoApproved = r.kind === "link" && autoStatusOfUrl(r.value) === "ok";
  return {
    id: r.id, kind: r.kind, value: r.kind === "link" && !/^https:\/\//i.test(value) ? "" : value,
    label: r.kind === "link" ? linkLabel(value, !!approval, r.subject) : "Código", subject: r.subject, at: new Date(at).toISOString(),
    expired: !!r.expired || (r.kind === "link" && /netflix\.com/i.test(value) && Date.now() - at > LINK_LIFE_MS),
    hasMail: !!r.email_html, autoApproved,
    device: typeof approval?.device === "string" ? approval.device : null,
    denyUrl: typeof approval?.denyUrl === "string" ? approval.denyUrl : null,
  };
}

function listItems(a: InboxAccount, sourceId: string): ClientInboxItem[] {
  const seen = new Set<string>();
  const out: ClientInboxItem[] = [];
  for (const item of rowsFor(a, sourceId).map(itemOf)) {
    if (!item.value) continue;
    // El mismo correo visto dos veces (con y sin hora del proveedor).
    const key = item.kind + "|" + item.value;
    if (seen.has(key)) continue;
    seen.add(key);
    // Varios seguidos en el mismo buzón: solo vale el más reciente.
    if (sourceId === "correo_conectado" && out.length) item.expired = true;
    out.push(item);
  }
  return out;
}

// ── «Actualizar» ──

type Job = {
  sourceId: string; action: string; until: number; seenAt: number; known: Set<number>;
  startedAt: number; passes: number; rushed: boolean; wake: (() => void) | null;
};
const jobs = new Map<string, Job>();
const lastCheck = new Map<string, { at: number; problem: boolean }>();

const jobKey = (a: InboxAccount, sourceId: string) => sourceId + "|" + a.email.trim().toLowerCase() + "|" + a.platform.trim().toUpperCase();

/** Pausa mínima entre dos consultas al proveedor por la misma cuenta. */
function minGapMs(sourceId: string): number {
  if (sourceId === OZARK_ID) return 8_000; // al tocar otra opción; si no, cada 20 s (everyMs)
  if (sourceId === SPOTPRE_ID || sourceId === MAILREADER_ID) return SP_MIN_GAP_MS;
  return sourceId === "correo_conectado" ? 2_000 : 4_000;
}
function everyMs(sourceId: string): number {
  if (sourceId === OZARK_ID) return ozarkEveryMs();
  if (laneIsSlow(sourceId)) return 20_000;
  return Math.max(minGapMs(sourceId), sourceId === "correo_conectado" ? 2_000 : QUICK_RETRY_SOURCES.includes(sourceId) ? 4_000 : 8_000);
}

function sleep(job: Job, ms: number): Promise<void> {
  return new Promise(resolve => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); job.wake = null; resolve(); }
    job.wake = done;
  });
}

async function runJob(key: string, a: InboxAccount, job: Job): Promise<void> {
  try {
    for (;;) {
      const gap = (lastCheck.get(key)?.at ?? 0) + (job.passes && !job.rushed ? everyMs(job.sourceId) : minGapMs(job.sourceId)) - Date.now();
      if (gap > 0) {
        if (Date.now() + gap > job.until) break;
        await sleep(job, gap);
        if (Date.now() - job.seenAt > SEEN_MS) break;
        continue; // al despertar se vuelve a medir la pausa mínima
      }
      job.rushed = false;
      const action = job.sourceId === OZARK_ID ? job.action
        : job.sourceId === "netflix_con_opciones" ? (job.passes % 3 === 1 ? "link_login" : "codigo_login") : undefined;
      let problem = !!recentBrokenSource(job.sourceId, a.email);
      if (!problem) {
        try {
          await withLookupContext({ origin: "cliente", accountId: a.accountId }, () => lookupCodeAction(job.sourceId, a.email, action));
        } catch (err) {
          problem = true;
          console.error("⚠️ lista de códigos:", job.sourceId, describeLookupError(err).message);
        }
      }
      job.passes++;
      lastCheck.set(key, { at: Date.now(), problem });
      // Llegó uno de ahora: listo. Uno viejo que recién se ve se lista, pero se sigue buscando.
      const fresh = new Date(job.startedAt - (job.sourceId === "correo_conectado" ? 90_000 : 10 * 60_000)).toISOString();
      if (rowsFor(a, job.sourceId).some(r => !job.known.has(r.id) && (r.received_iso ?? fresh) >= fresh)) break;
      if (Date.now() >= job.until || Date.now() - job.seenAt > SEEN_MS || recentBrokenSource(job.sourceId, a.email)) break;
    }
  } finally {
    if (jobs.get(key) === job) jobs.delete(key);
  }
}

/** Busca ahora en el proveedor. `action`: solo Ozark (quien llama la valida). */
export function refreshClientInbox(a: InboxAccount, action = ""): void {
  const sourceId = getAccountCodeSource(a.accountId);
  if (!sourceId || sourceId === TOTP_SOURCE_ID || (sourceId === OZARK_ID && !action)) return;
  const key = jobKey(a, sourceId);
  const span = sourceId === OZARK_ID ? OZARK_WINDOW_SECONDS * 1000 : WATCH_MS;
  const running = jobs.get(key);
  if (running) {
    running.until = Date.now() + span; running.seenAt = Date.now(); running.rushed = true;
    if (action) running.action = action;
    running.wake?.();
    return;
  }
  const job: Job = {
    sourceId, action, until: Date.now() + span, seenAt: Date.now(),
    known: new Set(rowsFor(a, sourceId).map(r => r.id)), startedAt: Date.now(), passes: 0, rushed: false, wake: null,
  };
  jobs.set(key, job);
  runJob(key, a, job).catch(err => console.error("⚠️ lista de códigos:", sourceId, err?.message));
}

/** Lo que ve el cliente: la lista de 24 h y cómo va la búsqueda. No consulta al proveedor. */
export function clientInboxState(a: InboxAccount) {
  const sourceId = getAccountCodeSource(a.accountId)!;
  const base = { serverNow: new Date().toISOString(), items: [] as ClientInboxItem[], searching: false, lastCheckAt: null as string | null, problem: false };
  if (sourceId === TOTP_SOURCE_ID) {
    const secret = getAccountTotpSecret(a.accountId);
    try {
      const t = secret ? getCurrentTotp(secret) : null;
      return { ...base, totp: t ? { value: t.code, secondsRemaining: t.secondsRemaining } : null };
    } catch { return { ...base, totp: null }; }
  }
  const key = jobKey(a, sourceId);
  const job = jobs.get(key);
  if (job) job.seenAt = Date.now();
  const last = lastCheck.get(key);
  return {
    ...base, items: listItems(a, sourceId), searching: !!job,
    lastCheckAt: last ? new Date(last.at).toISOString() : null, problem: !!last?.problem,
  };
}

/** El correo completo (sin enlaces) de algo que está en SU lista. */
export function clientInboxMail(a: InboxAccount, id: number): string | null {
  const sourceId = getAccountCodeSource(a.accountId);
  const row = sourceId ? rowsFor(a, sourceId).find(r => r.id === id) : undefined;
  return row?.email_html ? sanitizeEmailHtml(row.email_html, true) : null;
}

setInterval(() => {
  for (const [k, v] of lastCheck) if (Date.now() - v.at > 3600_000) lastCheck.delete(k);
}, 30 * 60_000).unref();
