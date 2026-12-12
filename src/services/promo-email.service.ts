import { MANGO, STORE_URL, WHATSAPP_URL, esc, mangoEmail, para } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// CORREO DE «NUEVA PROMO» — 5 diseños en el estilo Mango Pro. Solo arman el
// asunto y el HTML; el envío a los clientes todavía NO está conectado (el
// dueño elige un diseño primero). Cada correo lleva el enlace para dejar
// de recibir promociones (unsubscribeUrl).
// ─────────────────────────────────────────────────────────────

export type PromoEmailItem = { title: string; basePrice: string; promoPrice: string; when: string };
export type PromoEmailInput = { items: PromoEmailItem[]; unsubscribeUrl: string };

const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const RED = "#E5322D";

function unsub(url: string, color: string = MANGO.muted): string {
  return `<a href="${esc(url)}" style="color: ${color}; text-decoration: underline;">Dejar de recibir promociones</a>`;
}
const n = (items: PromoEmailItem[]) => items.length === 1 ? "1 promo" : `${items.length} promos`;
const priceLine = (it: PromoEmailItem, big = false) => `<span style="font-family: ${FONT}; color: ${MANGO.muted}; font-size: ${big ? 15 : 13}px; text-decoration: line-through;">S/ ${esc(it.basePrice)}</span> <span style="font-family: ${FONT}; color: ${RED}; font-size: ${big ? 30 : 18}px; font-weight: bold;">→ S/ ${esc(it.promoPrice)}</span>`;

/** 1 · Clásico: lista simple, una fila por producto. */
function v1(i: PromoEmailInput) {
  const rows = i.items.map(it => `
    <tr><td style="padding: 0 0 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="background: ${MANGO.soft}; border-radius: 14px; padding: 12px 14px;">
        <div style="font-family: ${FONT}; font-size: 16px; font-weight: bold; color: ${MANGO.ink};">${esc(it.title)}</div>
        <div style="margin-top: 3px;">${priceLine(it)}</div>
        <div style="margin-top: 3px; font-family: ${FONT}; font-size: 12.5px; color: ${MANGO.muted};">⏱ ${esc(it.when)}</div>
      </td></tr></table></td></tr>`).join("");
  return {
    subject: "🔥 Nuevas promos en Manguitope",
    html: mangoEmail({
      preheader: `${n(i.items)} con precio rebajado por tiempo limitado`, kicker: "Promo", title: "Hay promos nuevas",
      intro: "Precio rebajado en el plan de 1 mes, solo por tiempo limitado.", tone: "coral", icon: "🔥",
      body: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`,
      cta: { label: "Ver ofertas", url: STORE_URL },
      footnote: `Recibes este correo por ser cliente. ${unsub(i.unsubscribeUrl)}`,
    }),
  };
}

/** 2 · Tarjetas grandes: precio enorme, una tarjeta por producto. */
function v2(i: PromoEmailInput) {
  const cards = i.items.map(it => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 12px;"><tr>
      <td style="border: 2px solid ${RED}; border-radius: 18px; padding: 16px; background: #ffffff;">
        <span style="display: inline-block; background: ${RED}; color: #fff; font-family: ${FONT}; font-size: 11px; font-weight: bold; padding: 4px 10px; border-radius: 999px;">🔥 PROMO</span>
        <div style="margin-top: 8px; font-family: ${FONT}; font-size: 19px; font-weight: bold; color: ${MANGO.ink};">${esc(it.title)}</div>
        <div style="margin-top: 4px;">${priceLine(it, true)}</div>
        <div style="margin-top: 6px; font-family: ${FONT}; font-size: 13px; font-weight: bold; color: ${RED};">⏱ ${esc(it.when)}</div>
      </td></tr></table>`).join("");
  return {
    subject: `🔥 ${n(i.items)} que no te puedes perder`,
    html: mangoEmail({
      preheader: "Aprovecha antes de que termine", kicker: "En tendencia ahora", title: "Precios que duran poco",
      body: cards, cta: { label: "Ver ofertas", url: STORE_URL }, tone: "coral", icon: "🔥",
      footnote: `${unsub(i.unsubscribeUrl)}`,
    }),
  };
}

/** 3 · Oscuro «ofertas relámpago» (igual que la tienda). */
function v3(i: PromoEmailInput) {
  const rows = i.items.map(it => `
    <tr><td style="padding: 0 0 10px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="background: #3B2815; border-radius: 16px; padding: 14px 16px;">
        <div style="font-family: ${FONT}; font-size: 16px; font-weight: bold; color: #ffffff;">${esc(it.title)}</div>
        <div style="margin-top: 4px; font-family: ${FONT};"><span style="color: #bfae98; font-size: 13px; text-decoration: line-through;">S/ ${esc(it.basePrice)}</span> <span style="color: ${MANGO.band}; font-size: 24px; font-weight: bold;">S/ ${esc(it.promoPrice)}</span></div>
        <div style="margin-top: 4px; font-family: ${FONT}; font-size: 12.5px; font-weight: bold; color: ${MANGO.band};">⏱ ${esc(it.when)}</div>
      </td></tr></table></td></tr>`).join("");
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><title>Ofertas relámpago</title></head>
<body style="margin: 0; padding: 0; background: ${MANGO.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding: 24px 14px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; background: ${MANGO.ink}; border: 2px solid ${MANGO.band}; border-radius: 26px;">
    <tr><td style="padding: 26px 24px 8px;">
      <div style="font-family: ${FONT}; font-size: 12px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase; color: ${MANGO.band};">Manguitope 🥭 · ofertas relámpago</div>
      <h1 style="margin: 10px 0 6px; font-family: ${FONT}; font-size: 27px; line-height: 1.2; color: #ffffff;">🔥 En tendencia ahora</h1>
      <p style="margin: 0 0 16px; font-family: ${FONT}; font-size: 15px; line-height: 1.5; color: #d8c9b4;">Precio rebajado en el plan de 1 mes. Cuando termina, vuelve al normal.</p>
    </td></tr>
    <tr><td style="padding: 0 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
    <tr><td style="padding: 8px 24px 8px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="${MANGO.band}" style="background: ${MANGO.band}; border-radius: 16px;"><a href="${STORE_URL}" style="display: block; padding: 17px 18px; font-family: ${FONT}; font-size: 17px; font-weight: bold; color: ${MANGO.ink}; text-decoration: none;">Ver ofertas</a></td></tr></table></td></tr>
    <tr><td style="padding: 12px 24px 24px; text-align: center; font-family: ${FONT}; font-size: 12.5px; color: #bfae98;">${unsub(i.unsubscribeUrl, "#d8c9b4")}</td></tr>
  </table>
</td></tr></table></body></html>`;
  return { subject: "⚡ Ofertas relámpago en Manguitope", html };
}

/** 4 · Estrella: una promo principal enorme y el resto en lista corta. */
function v4(i: PromoEmailInput) {
  const [main, ...rest] = i.items;
  const hero = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 14px;"><tr>
      <td align="center" style="background: ${MANGO.band}; background-image: linear-gradient(135deg, ${MANGO.band}, ${MANGO.bandDeep}); border-radius: 20px; padding: 22px 16px;">
        <div style="font-family: ${FONT}; font-size: 12px; font-weight: bold; letter-spacing: 1px; color: ${MANGO.chip};">LA PROMO DEL MOMENTO</div>
        <div style="margin-top: 6px; font-family: ${FONT}; font-size: 22px; font-weight: bold; color: ${MANGO.ink};">${esc(main!.title)}</div>
        <div style="margin-top: 4px; font-family: ${FONT}; font-size: 15px; color: ${MANGO.ink}; text-decoration: line-through;">S/ ${esc(main!.basePrice)}</div>
        <div style="font-family: ${FONT}; font-size: 46px; line-height: 1.05; font-weight: bold; color: ${MANGO.ink};">S/ ${esc(main!.promoPrice)}</div>
        <div style="margin-top: 10px; display: inline-block; background: ${MANGO.ink}; color: ${MANGO.band}; font-family: ${FONT}; font-size: 13px; font-weight: bold; padding: 7px 14px; border-radius: 12px;">⏱ ${esc(main!.when)}</div>
      </td></tr></table>`;
  const list = rest.length ? `<div style="font-family: ${FONT}; font-size: 13px; font-weight: bold; color: ${MANGO.muted}; margin: 0 0 6px;">Y también:</div>` + rest.map(it => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 6px;"><tr>
      <td style="font-family: ${FONT}; font-size: 15px; font-weight: bold; color: ${MANGO.ink}; padding: 8px 0; border-bottom: 1px solid ${MANGO.line};">${esc(it.title)}<br><span style="font-size: 12px; font-weight: normal; color: ${MANGO.muted};">${esc(it.when)}</span></td>
      <td align="right" style="padding: 8px 0; border-bottom: 1px solid ${MANGO.line}; white-space: nowrap;">${priceLine(it)}</td>
    </tr></table>`).join("") : "";
  return {
    subject: `🔥 ${main!.title} a S/ ${main!.promoPrice}`,
    html: mangoEmail({
      preheader: `${main!.title} a S/ ${main!.promoPrice} — ${main!.when}`, kicker: "Promo", title: "Una promo que vale la pena",
      body: hero + list, cta: { label: "Ver ofertas", url: STORE_URL }, tone: "mango", icon: "🥭",
      footnote: `${unsub(i.unsubscribeUrl)}`,
    }),
  };
}

/** 5 · Suave y verde: sobrio, tipo aviso de la cuenta. */
function v5(i: PromoEmailInput) {
  const rows = i.items.map(it => `
    <tr>
      <td style="padding: 11px 0; border-bottom: 1px solid ${MANGO.line}; font-family: ${FONT};">
        <div style="font-size: 15.5px; font-weight: bold; color: ${MANGO.ink};">${esc(it.title)}</div>
        <div style="margin-top: 3px;"><span style="display: inline-block; background: ${MANGO.leafSoft}; color: ${MANGO.leaf}; font-size: 11.5px; font-weight: bold; padding: 3px 9px; border-radius: 999px;">${esc(it.when)}</span></div>
      </td>
      <td align="right" style="padding: 11px 0; border-bottom: 1px solid ${MANGO.line}; white-space: nowrap; font-family: ${FONT};">
        <div style="font-size: 12.5px; color: ${MANGO.muted}; text-decoration: line-through;">S/ ${esc(it.basePrice)}</div>
        <div style="font-size: 21px; font-weight: bold; color: ${MANGO.leaf};">S/ ${esc(it.promoPrice)}</div>
      </td>
    </tr>`).join("");
  return {
    subject: "Promos de esta semana en Manguitope",
    html: mangoEmail({
      preheader: "Precio rebajado por tiempo limitado", kicker: "Ofertas", title: "Promos para ti",
      intro: "Estos productos tienen precio especial en el plan de 1 mes.", tone: "leaf", icon: "🏷️",
      body: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 8px;">${rows}</table>${para("Cuando una promo termina, el precio vuelve al normal.", { muted: true, small: true })}`,
      cta: { label: "Ver ofertas", url: STORE_URL },
      footnote: `¿Dudas? <a href="${WHATSAPP_URL}" style="color: ${MANGO.leaf};">Escríbenos por WhatsApp</a> · ${unsub(i.unsubscribeUrl)}`,
    }),
  };
}

export function promoEmailVariant(variant: 1 | 2 | 3 | 4 | 5, input: PromoEmailInput): { subject: string; html: string } {
  return [v1, v2, v3, v4, v5][variant - 1]!(input);
}
