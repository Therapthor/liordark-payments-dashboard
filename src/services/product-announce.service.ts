import { db } from "../db/db";
import { listCatalogProducts, type CatalogProduct } from "../db/catalog.repository";
import { getAdminSetting, setAdminSetting, isPhoneBlocked } from "../db/security.repository";
import { normalizePeruPhone } from "../utils/phone.util";
import { availabilityByPlatform, availableFor } from "../routes/store.routes";
import { isEmailConfigured } from "./email.service";
import { MANGO, esc, mangoEmail } from "./mango-email";
import { monthlyBasePrice, storeMonthlyPrice } from "./promos.service";
import { eligibleRecipients, lastRunLike, startRun, stopRunsLike } from "./promo-mail.service";

// ─────────────────────────────────────────────────────────────
// 📣 AVISAR A TODOS DE UN PRODUCTO (Configuración › Catálogo). Lo envía el
// dueño a mano: campanita a los clientes de la tienda y correo a los que lo
// tienen verificado y no se dieron de baja de las promos. Nunca a mayoristas
// ni a bloqueados. El correo usa las tandas de promo-mail (1 cada 2 s) y se
// arma al momento de salir: precio y stock siempre son los de ese instante; si
// el producto se agota o se apaga, los que faltan ya no salen.
// ─────────────────────────────────────────────────────────────

const SITE = "https://liordark.com";
const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const UNTRACKED = 999; // productos que se activan a mano: no llevan stock
const money = (n: number) => (Math.round(n * 100) % 100 === 0 ? String(Math.round(n)) : n.toFixed(2));
const last9 = (p: string) => String(p || "").replace(/\D/g, "").slice(-9);

type Facts = { product: CatalogProduct; title: string; price: number; before: number | null; left: number | null };

/** El producto tal como se vende AHORA, o por qué no se puede avisar. */
function factsOf(id: number): Facts | { error: string } {
  const product = listCatalogProducts().find(p => p.id === id);
  if (!product) return { error: "Producto no encontrado." };
  if (!product.active) return { error: "El producto está apagado: enciéndelo antes de avisar." };
  const price = storeMonthlyPrice(product.platform);
  if (!price || !(price.price > 0)) return { error: "El producto no tiene precio." };
  const left = availableFor(product.platform, availabilityByPlatform());
  if (left <= 0) return { error: "No hay stock para vender: carga las cuentas antes de avisar." };
  return {
    product, title: product.title || product.platform, price: price.price,
    before: price.promo ? monthlyBasePrice(product.platform) : null, left: left >= UNTRACKED ? null : left,
  };
}

export function announceBell(f: Pick<Facts, "title" | "price">, limited: boolean): string {
  return limited
    ? `🆕 Nuevo producto limitado: ${f.title} a S/ ${money(f.price)}. ¡Hasta agotar stock! Tócame para verlo.`
    : `🆕 Nuevo producto: ${f.title} a S/ ${money(f.price)}. Tócame para verlo.`;
}

function announceEmail(f: Facts, limited: boolean, unsubscribeUrl: string): { subject: string; html: string; text: string } {
  const url = `${SITE}/#comprar=${encodeURIComponent(f.product.platform)}`;
  const raw = f.product.imageUrl;
  const img = raw.startsWith("/") ? SITE + raw : /^https:\/\//i.test(raw) ? raw : "";
  const desc = f.product.description.replace(/\s+/g, " ").trim();
  const short = desc.length > 220 ? desc.slice(0, 217).replace(/\s\S*$/, "") + "…" : desc;
  const stock = limited && f.left !== null ? (f.left === 1 ? "Queda 1 unidad" : `Quedan ${f.left} unidades`) : "";
  const chip = limited ? "⭐ LIMITADO · hasta agotar stock" : "🆕 NUEVO";
  const body = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;"><tr><td align="center" style="border:2px solid ${MANGO.band};border-radius:18px;padding:18px 16px;background:#fff;text-align:center;">
    ${img ? `<img src="${esc(img)}" width="220" alt="${esc(f.title)}" style="display:block;margin:0 auto 14px;width:220px;max-width:100%;height:auto;border:0;border-radius:14px;">` : ""}
    <span style="display:inline-block;background:${MANGO.band};color:${MANGO.ink};font-family:${FONT};font-size:11.5px;font-weight:bold;letter-spacing:.4px;padding:5px 12px;border-radius:999px;">${chip}</span>
    <div style="margin-top:10px;font-family:${FONT};font-size:20px;font-weight:bold;color:${MANGO.ink};">${esc(f.title)}</div>
    <div style="margin-top:4px;">${f.before !== null ? `<span style="font-family:${FONT};color:${MANGO.muted};font-size:15px;text-decoration:line-through;">S/ ${money(f.before)}</span> ` : ""}<span style="font-family:${FONT};color:${MANGO.leaf};font-size:30px;font-weight:bold;">S/ ${money(f.price)}</span></div>
    ${stock ? `<div style="margin-top:6px;font-family:${FONT};font-size:14px;font-weight:bold;color:${MANGO.ink};">📦 ${stock}</div>` : ""}
    ${short ? `<div style="margin-top:10px;font-family:${FONT};font-size:14px;line-height:1.5;color:${MANGO.muted};">${esc(short)}</div>` : ""}
  </td></tr></table>`;
  const html = mangoEmail({
    preheader: `${f.title} a S/ ${money(f.price)}.${limited ? " Hasta agotar stock." : ""}`,
    kicker: limited ? "Producto limitado" : "Producto nuevo", title: `Llegó ${f.title}`, tone: "mango", icon: "🆕",
    body, cta: { label: "Verlo en la tienda", url },
    footnote: `<a href="${esc(unsubscribeUrl)}" style="color: ${MANGO.muted}; text-decoration: underline;">Dejar de recibir promociones</a>`,
  });
  const text = [`Llegó ${f.title}`, "", `Precio: S/ ${money(f.price)}`, ...(limited ? [`Limitado, hasta agotar stock.${stock ? " " + stock + "." : ""}`] : []), ...(short ? ["", short] : []), "", `Verlo: ${url}`, "", `Dejar de recibir promociones: ${unsubscribeUrl}`].join("\n");
  return { subject: limited ? `🆕 Llegó ${f.title}: hasta agotar stock` : `🆕 Llegó ${f.title}`, html, text };
}

// ── Tandas de correo: la clave lleva el producto y si es limitado ──
const PREFIX = "prod:";
export const isAnnounceKey = (k: string) => k.startsWith(PREFIX);
/** El correo que toca ahora; null = se agotó o se apagó: ya no se avisa a los que faltan. */
export function announceMailFor(runKey: string, unsubscribeUrl: string): { subject: string; html: string; text: string } | null {
  const [, id, limited] = runKey.split(":");
  const f = factsOf(Number(id));
  return "error" in f ? null : announceEmail(f, limited === "1", unsubscribeUrl);
}

function bellPhones(): string[] {
  const wholesalers = new Set((db.prepare(`SELECT phone FROM wholesalers`).all() as { phone: string }[]).map(w => last9(w.phone)));
  const out = new Map<string, string>();
  for (const c of db.prepare(`SELECT phone FROM customers`).all() as { phone: string }[]) {
    const digits = normalizePeruPhone(c.phone);
    if (digits && !wholesalers.has(last9(digits)) && !isPhoneBlocked(c.phone)) out.set(last9(digits), digits);
  }
  return [...out.values()];
}

type Saved = { at: string; bells: number };
function savedOf(id: number): Saved | null {
  try { const s = JSON.parse(getAdminSetting("announce_" + id) || "null"); return s?.at ? s : null; } catch { return null; }
}

/** Todo lo que muestra la ventana del panel: a cuántos, vista previa y cómo va el envío. */
export function announceInfo(id: number, limited: boolean) {
  const f = factsOf(id), saved = savedOf(id), r = lastRunLike(`${PREFIX}${id}:%`);
  return {
    problem: "error" in f ? f.error : null,
    tracked: "error" in f ? true : f.left !== null,
    bells: bellPhones().length, emails: isEmailConfigured() ? eligibleRecipients().length : 0,
    bellText: "error" in f ? "" : announceBell(f, limited),
    ...("error" in f ? { subject: "", html: "" } : (({ subject, html }) => ({ subject, html }))(announceEmail(f, limited, `${SITE}/promos/baja/ejemplo`))),
    last: saved ? { ...saved, run: r && r.started_at >= saved.at.slice(0, 19).replace("T", " ") ? { status: r.status, total: r.total, sent: r.sent, failed: r.failed } : null } : null,
  };
}

export function startAnnounce(id: number, limited: boolean, resend: boolean): { ok: true; bells: number; emails: number } | { ok: false; status: number; message: string } {
  const f = factsOf(id);
  if ("error" in f) return { ok: false, status: 400, message: f.error };
  if (savedOf(id) && !resend) return { ok: false, status: 409, message: "Ya avisaste de este producto." };
  const phones = bellPhones(), rec = isEmailConfigured() ? eligibleRecipients() : [];
  if (!phones.length && !rec.length) return { ok: false, status: 400, message: "Todavía no hay clientes para avisar." };
  const at = new Date().toISOString();
  if (rec.length) {
    const run = startRun(`${PREFIX}${id}:${limited ? 1 : 0}`, true, rec);
    if (!run.ok) return { ok: false, status: run.status, message: run.message };
  }
  const message = announceBell(f, limited);
  db.transaction(() => {
    // Si se repite, el aviso anterior que nadie leyó se cambia por este (no se acumulan).
    db.prepare(`DELETE FROM customer_notifications WHERE type = 'new_product' AND platform = ? AND read_at IS NULL`).run(f.product.platform);
    const ins = db.prepare(`INSERT INTO customer_notifications (client_phone, type, platform, account_email, message) VALUES (?, 'new_product', ?, '', ?)`);
    for (const p of phones) ins.run(p, f.product.platform, message);
    setAdminSetting("announce_" + id, JSON.stringify({ at, bells: phones.length }));
  })();
  console.log(`📣 Producto nuevo: campanita a ${phones.length} clientes, ${rec.length} correos en cola`);
  return { ok: true, bells: phones.length, emails: rec.length };
}

/** «Detener»: los correos que faltan ya no salen. */
export function stopAnnounce(id: number): void { stopRunsLike(`${PREFIX}${id}:%`); }
