import crypto from "crypto";
import { db } from "../db/db";
import { env } from "../config/env";
import { isPhoneBlocked } from "../db/security.repository";
import { isSafeEmail } from "../utils/email.util";
import { sendEmail } from "./email.service";
import { buildPromoEmail, type PromoEmailItem } from "./promo-email.service";
import { getAdminSetting } from "../db/security.repository";
import { buildLiveEmail } from "./live-email.service";
import { getLiveConfig, liveMode, liveProductsView } from "./directos.service";
import { campaignEndsAt, listPromoViews, promosEnabled } from "./promos.service";

// ─────────────────────────────────────────────────────────────
// AVISO DE PROMOS POR CORREO — a los clientes con correo verificado que no se
// dieron de baja (nunca a mayoristas). Se envía en segundo plano de a uno
// (1 cada 2 s), UNA vez por campaña: para repetirlo hay que confirmar de nuevo.
// La baja es un enlace firmado por cliente (HMAC con SESSION_SECRET): lleva
// solo el número interno del cliente, nunca correo ni celular.
// ─────────────────────────────────────────────────────────────

const SITE = "https://liordark.com";
const GAP_MS = () => Number(process.env.PROMO_MAIL_GAP_MS) || 2000;

// ── Baja ──
function sig(id: number): string {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update("promo-unsub." + id).digest("base64url").slice(0, 24);
}
export function unsubToken(customerId: number): string { return customerId + "." + sig(customerId); }
export function customerFromUnsubToken(token: string): number | null {
  const m = /^(\d{1,9})\.([A-Za-z0-9_-]{24})$/.exec(String(token || ""));
  if (!m) return null;
  const id = Number(m[1]);
  const want = Buffer.from(sig(id)), got = Buffer.from(m[2]!);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? id : null;
}
export function unsubscribePromos(customerId: number): void {
  db.prepare(`INSERT OR IGNORE INTO promo_unsub (customer_id) VALUES (?)`).run(customerId);
}
export const unsubUrl = (customerId: number) => `${SITE}/promos/baja/${unsubToken(customerId)}`;

// ── Destinatarios ──
const last9 = (p: string) => String(p || "").replace(/\D/g, "").slice(-9);

export function eligibleRecipients(): { id: number; email: string }[] {
  const wh = new Set((db.prepare(`SELECT phone FROM wholesalers`).all() as { phone: string }[]).map(w => last9(w.phone)));
  const unsub = new Set((db.prepare(`SELECT customer_id FROM promo_unsub`).all() as { customer_id: number }[]).map(r => r.customer_id));
  const rows = db.prepare(`SELECT id, phone, email FROM customers WHERE email != '' AND email_verified_at IS NOT NULL ORDER BY id`).all() as { id: number; phone: string; email: string }[];
  const seen = new Set<string>(), out: { id: number; email: string }[] = [];
  for (const c of rows) {
    const e = c.email.trim().toLowerCase();
    if (!isSafeEmail(e) || seen.has(e) || unsub.has(c.id) || wh.has(last9(c.phone)) || isPhoneBlocked(c.phone)) continue;
    seen.add(e);
    out.push({ id: c.id, email: e });
  }
  return out;
}

// ── Contenido (lo que hay en promo AHORA) ──
function currentItems(): { items: PromoEmailItem[]; key: string; endsAt: string | null } {
  if (!promosEnabled()) return { items: [], key: "", endsAt: null };
  const views = listPromoViews().filter(v => v.status === "activa" && v.promoPrice < v.basePrice);
  const items: PromoEmailItem[] = views.map(v => ({
    title: v.title, basePrice: v.basePrice, promoPrice: v.promoPrice, mode: v.mode === "stock" ? "stock" : "campaign",
    ...(v.mode === "stock" ? { left: Math.max(0, v.stockTotal - v.stockSold), total: v.stockTotal } : {}),
  }));
  const endsAt = items.some(x => x.mode === "campaign") ? campaignEndsAt() : null;
  return { items, key: endsAt || "exclusivas", endsAt };
}

type Run = { id: number; campaign_key: string; started_at: string; finished_at: string | null; total: number; sent: number; failed: number; status: string };
const lastRun = (key: string) => db.prepare(`SELECT * FROM promo_mail_runs WHERE campaign_key = ? ORDER BY id DESC LIMIT 1`).get(key) as Run | undefined;

export function promoMailStatus() {
  const { items, key } = currentItems();
  const r = key ? lastRun(key) : undefined;
  return {
    hasPromos: items.length > 0,
    recipients: eligibleRecipients().length,
    run: r ? { startedAt: r.started_at, finishedAt: r.finished_at, total: r.total, sent: r.sent, failed: r.failed, status: r.status } : null,
  };
}

type StartResult = { ok: true; total: number } | { ok: false; status: number; message: string; alreadySent?: { at: string } };

// ── Aviso «¡Estamos en vivo!» (mismas tablas, tandas y baja; una por directo) ──
const liveKey = () => "live:" + (getAdminSetting("live_since") || "0");
const isLiveKey = (k: string) => k.startsWith("live:");

export function liveMailStatus() {
  const r = lastRun(liveKey());
  return {
    mode: liveMode(),
    recipients: eligibleRecipients().length,
    run: r ? { startedAt: r.started_at, finishedAt: r.finished_at, total: r.total, sent: r.sent, failed: r.failed, status: r.status } : null,
  };
}
export function startLiveMail(resend: boolean): StartResult {
  if (liveMode() !== "all") return { ok: false, status: 400, message: "Solo se puede avisar con el modo «Transmitir para todos»." };
  return startRun(liveKey(), resend);
}
export function liveMailContent(unsubscribeUrl: string) {
  const c = getLiveConfig();
  const offers = (liveProductsView() as { title: string; price: number | null; livePrice: number | null }[])
    .filter(p => p.livePrice != null && p.price != null).map(p => ({ title: p.title, basePrice: p.price as number, livePrice: p.livePrice as number }));
  return buildLiveEmail({ title: c.title, description: c.description, bannerUrl: c.bannerUrl, offers, passPrice: c.passPrice, unsubscribeUrl });
}

export function startPromoMail(resend: boolean): StartResult {
  const { items, key } = currentItems();
  if (!items.length) return { ok: false, status: 400, message: "No hay promos activas para avisar." };
  return startRun(key, resend);
}

function startRun(key: string, resend: boolean): StartResult {
  if (db.prepare(`SELECT 1 FROM promo_mail_runs WHERE status = 'running'`).get()) return { ok: false, status: 409, message: "Ya hay un aviso enviándose." };
  const prev = lastRun(key);
  if (prev && !resend) return { ok: false, status: 409, message: "Ya se avisó por esta campaña.", alreadySent: { at: prev.started_at } };
  const rec = eligibleRecipients();
  if (!rec.length) return { ok: false, status: 400, message: "No hay clientes para avisar." };
  const runId = Number(db.prepare(`INSERT INTO promo_mail_runs (campaign_key, total) VALUES (?, ?)`).run(key, rec.length).lastInsertRowid);
  const ins = db.prepare(`INSERT INTO promo_mail_recips (run_id, customer_id) VALUES (?, ?)`);
  db.transaction(() => { for (const r of rec) ins.run(runId, r.id); })();
  startWorker();
  return { ok: true, total: rec.length };
}

// ── Envío en segundo plano ──
let working = false;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function loop(): Promise<void> {
  try {
    for (;;) {
      const run = db.prepare(`SELECT * FROM promo_mail_runs WHERE status = 'running' ORDER BY id LIMIT 1`).get() as Run | undefined;
      if (!run) return;
      const next = db.prepare(`SELECT customer_id AS id FROM promo_mail_recips WHERE run_id = ? AND status = 'pending' ORDER BY customer_id LIMIT 1`).get(run.id) as { id: number } | undefined;
      const finish = () => db.prepare(`UPDATE promo_mail_runs SET status = 'done', finished_at = datetime('now') WHERE id = ?`).run(run.id);
      if (!next) { finish(); continue; }
      const setR = (st: string) => db.prepare(`UPDATE promo_mail_recips SET status = ? WHERE run_id = ? AND customer_id = ?`).run(st, run.id, next.id);
      const cust = db.prepare(`SELECT email FROM customers WHERE id = ? AND email != '' AND email_verified_at IS NOT NULL`).get(next.id) as { email: string } | undefined;
      const live = isLiveKey(run.campaign_key);
      const cur = live ? { items: [] as PromoEmailItem[], endsAt: null as string | null } : currentItems();
      // Se dio de baja o ya no hay promos: no se envía a este cliente.
      if (!cust || db.prepare(`SELECT 1 FROM promo_unsub WHERE customer_id = ?`).get(next.id)) { setR("skipped"); db.prepare(`UPDATE promo_mail_runs SET total = total - 1 WHERE id = ?`).run(run.id); continue; }
      if (live ? liveMode() !== "all" : !cur.items.length) { db.prepare(`UPDATE promo_mail_recips SET status = 'skipped' WHERE run_id = ? AND status = 'pending'`).run(run.id); finish(); continue; }
      setR("sending"); // si el servidor se reinicia aquí, no se reenvía (evita duplicados)
      const url = unsubUrl(next.id);
      const mail = live ? liveMailContent(url) : buildPromoEmail({
        items: cur.items, campaignEndsAt: cur.endsAt, unsubscribeUrl: url,
        timerUrl: `${SITE}/api/store/promo-timer.gif?c=${cur.endsAt ? Math.floor(Date.parse(cur.endsAt) / 1000) : 0}`,
      });
      const ok = await sendEmail(cust.email, mail.subject, mail.html, {
        kind: "promo", text: mail.text,
        headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
      setR(ok ? "sent" : "failed");
      db.prepare(`UPDATE promo_mail_runs SET ${ok ? "sent = sent + 1" : "failed = failed + 1"} WHERE id = ?`).run(run.id);
      await sleep(GAP_MS());
    }
  } catch (err: any) {
    console.error("⚠️ aviso de promos:", err?.message);
  } finally {
    working = false;
  }
}
function startWorker(): void { if (working) return; working = true; void loop(); }

export function resumePromoMailOnBoot(): void {
  // Lo que estaba «enviando» al reiniciar no se sabe si salió: no se reintenta (evita duplicar).
  db.prepare(`UPDATE promo_mail_recips SET status = 'failed' WHERE status = 'sending'`).run();
  if (db.prepare(`SELECT 1 FROM promo_mail_runs WHERE status = 'running'`).get()) startWorker();
}

// ── Vista previa y prueba del correo «en vivo» (no tocan envíos ni marcas) ──
const SAMPLE_UNSUB = `${SITE}/promos/baja/ejemplo`;
export const livePreviewHtml = (): string => liveMailContent(SAMPLE_UNSUB).html;
const testSends: number[] = [];
export async function sendLiveTest(rawTo: unknown): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const to = String(rawTo ?? "").trim().toLowerCase();
  if (!isSafeEmail(to)) return { ok: false, status: 400, message: "Escribe un correo válido." };
  const now = Date.now();
  while (testSends.length && now - testSends[0]! > 3600_000) testSends.shift();
  if (testSends.length >= 5) return { ok: false, status: 429, message: "Máximo 5 pruebas por hora. Prueba más tarde." };
  testSends.push(now);
  const mail = liveMailContent(SAMPLE_UNSUB);
  const ok = await sendEmail(to, "[PRUEBA] " + mail.subject, mail.html, { kind: "promo", text: mail.text });
  if (!ok) return { ok: false, status: 502, message: "No se pudo enviar la prueba." };
  return { ok: true };
}
