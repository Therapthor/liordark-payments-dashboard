import { MANGO, STORE_URL, esc, mangoEmail } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// CORREO DE «NUEVAS PROMOS» (diseño elegido por el dueño: franja mango con
// el reloj + tarjetas con borde rojo; las exclusivas de stock llevan cinta
// «EXCLUSIVO» y «Quedan N»). El reloj es un GIF del servidor
// (/api/store/promo-timer.gif); debajo siempre va la fecha de fin en texto
// por si el correo bloquea las imágenes.
// ─────────────────────────────────────────────────────────────

export type PromoEmailItem = {
  title: string; basePrice: number; promoPrice: number;
  /** campaign = con el tiempo de la campaña; stock = exclusiva hasta agotar. */
  mode: "campaign" | "stock"; left?: number; total?: number;
};
export type PromoEmailInput = { items: PromoEmailItem[]; campaignEndsAt: string | null; unsubscribeUrl: string; timerUrl: string };

const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const RED = "#E5322D";
const money = (n: number) => (Math.round(n * 100) % 100 === 0 ? String(Math.round(n)) : n.toFixed(2));

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"], MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** «sáb 12 dic, 11:59 pm» en hora de Lima. */
export function limaWhen(iso: string): string {
  const d = new Date(Date.parse(iso) - 5 * 3600_000); // Lima = UTC-5, sin horario de verano
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} ${MESES[d.getUTCMonth()]}, ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

function bar(pct: number): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;"><tr><td style="background:#EFE3D2;border-radius:999px;height:8px;font-size:0;line-height:0;"><table role="presentation" width="${Math.max(2, Math.min(100, pct))}%" cellpadding="0" cellspacing="0"><tr><td style="background:${MANGO.leaf};border-radius:999px;height:8px;font-size:0;line-height:0;">&nbsp;</td></tr></table></td></tr></table>`;
}

function card(it: PromoEmailItem): string {
  const ex = it.mode === "stock";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;"><tr><td style="border:2px solid ${ex ? MANGO.band : RED};border-radius:18px;padding:16px;background:#fff;">
    ${ex
      ? `<span style="display:inline-block;background:${MANGO.band};color:${MANGO.ink};font-family:${FONT};font-size:11px;font-weight:bold;letter-spacing:.8px;padding:5px 12px;border-radius:999px;">⭐ EXCLUSIVO · hasta agotar stock</span>`
      : `<span style="display:inline-block;background:${RED};color:#fff;font-family:${FONT};font-size:11px;font-weight:bold;padding:4px 10px;border-radius:999px;">🔥 PROMO</span>`}
    <div style="margin-top:8px;font-family:${FONT};font-size:19px;font-weight:bold;color:${MANGO.ink};">${esc(it.title)}</div>
    <div style="margin-top:4px;"><span style="font-family:${FONT};color:${MANGO.muted};font-size:15px;text-decoration:line-through;">S/ ${money(it.basePrice)}</span> <span style="font-family:${FONT};color:${RED};font-size:30px;font-weight:bold;">→ S/ ${money(it.promoPrice)}</span></div>
    ${ex && it.left != null && it.total ? `<div style="margin-top:8px;font-family:${FONT};font-size:14px;font-weight:bold;color:${MANGO.ink};">📦 Quedan ${it.left} de ${it.total}</div>${bar(Math.round(it.left / it.total * 100))}` : ""}
  </td></tr></table>`;
}

export function buildPromoEmail(i: PromoEmailInput): { subject: string; html: string; text: string } {
  const hasCampaign = i.items.some(x => x.mode === "campaign") && !!i.campaignEndsAt;
  const endTxt = i.campaignEndsAt ? limaWhen(i.campaignEndsAt) : "";
  const strip = hasCampaign ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 6px;"><tr><td style="background:${MANGO.band};border-radius:14px;overflow:hidden;text-align:center;">
      <img src="${esc(i.timerUrl)}" width="512" alt="⏰ Termina el ${esc(endTxt)}" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:14px;font-family:${FONT};font-size:17px;font-weight:bold;color:${MANGO.ink};">
    </td></tr></table>
    <div style="text-align:center;font-family:${FONT};font-size:12.5px;color:${MANGO.muted};margin:0 0 16px;">Termina el ${esc(endTxt)} (hora de Lima).${i.items.some(x => x.mode === "stock") ? " Las exclusivas duran hasta agotar stock." : ""}</div>` : "";
  const unsub = `<a href="${esc(i.unsubscribeUrl)}" style="color: ${MANGO.muted}; text-decoration: underline;">Dejar de recibir promociones</a>`;
  const html = mangoEmail({
    preheader: hasCampaign ? `Termina el ${endTxt}. Mira cuánto tiempo te queda.` : "Exclusivas hasta agotar stock.",
    kicker: "En tendencia ahora", title: "Precios que duran poco", tone: "coral", icon: "🔥",
    body: strip + i.items.map(card).join(""),
    cta: { label: "Ver ofertas", url: STORE_URL },
    footnote: unsub,
  });
  const lines = i.items.map(x => `- ${x.title}: antes S/ ${money(x.basePrice)}, ahora S/ ${money(x.promoPrice)}${x.mode === "stock" ? ` (EXCLUSIVO, quedan ${x.left ?? "?"} de ${x.total ?? "?"})` : ""}`);
  const text = ["Precios que duran poco", "", ...lines, "", hasCampaign ? `Termina el ${endTxt} (hora de Lima).` : "Las exclusivas duran hasta agotar stock.", "", `Ver ofertas: ${STORE_URL}`, "", `Dejar de recibir promociones: ${i.unsubscribeUrl}`].join("\n");
  return { subject: "🔥 Nuevas promos en Manguitope", html, text };
}
