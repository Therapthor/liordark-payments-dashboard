import { MANGO, mangoEmail, infoRows, note, esc } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// Correo de recordatorio de vencimiento (3 días y 1 día antes), con la
// misma plantilla «Manguito Pro» de los demás correos (mango-email.ts):
// mango si faltan 3 días, coral si vence mañana.
// ─────────────────────────────────────────────────────────────

export function buildExpiryReminderSubject(platformTag: string, daysLeft: 1 | 3): string {
  return daysLeft === 1
    ? `🥭 ¡Manguito! Tu cuenta de ${platformTag} vence mañana`
    : `🥭 ¡Manguito! Tu cuenta de ${platformTag} vence en ${daysLeft} días`;
}

export function buildExpiryReminderHtml(params: {
  platformTag: string;
  price: string;
  imageUrl: string;
  daysLeft: 1 | 3;
  renewUrl: string;
}): string {
  const { platformTag, price, imageUrl, daysLeft, renewUrl } = params;
  const whenLabel = daysLeft === 1 ? "Vence mañana" : `Vence en ${daysLeft} días`;
  const urgent = daysLeft === 1;
  const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";

  // Si el producto tiene imagen se usa esa; si no, un bloque mango con la
  // inicial, para que nunca quede un hueco (y si la imagen no carga, el
  // nombre de la plataforma sigue ahí al lado).
  const visual = imageUrl
    ? `<img src="${esc(imageUrl)}" width="48" height="48" alt="" style="display: block; width: 48px; height: 48px; border-radius: 14px; object-fit: cover; background: ${MANGO.mangoSoft};">`
    : `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" style="width: 48px; height: 48px; border-radius: 14px; background: ${MANGO.band}; font-family: ${FONT}; font-weight: bold; font-size: 21px; color: ${MANGO.ink}; text-align: center; vertical-align: middle;">${esc(platformTag.charAt(0).toUpperCase())}</td></tr></table>`;

  const ticket = `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: ${MANGO.soft}; border-radius: 18px; margin: 0 0 12px;">
    <tr><td style="padding: 16px 16px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td width="60" style="width: 60px; vertical-align: middle;">${visual}</td>
        <td style="vertical-align: middle;">
          <div style="font-family: ${FONT}; font-size: 17px; font-weight: bold; color: ${MANGO.ink};">${esc(platformTag)}</div>
          <div style="margin-top: 5px;"><span style="display: inline-block; background: ${urgent ? MANGO.coralSoft : MANGO.mangoSoft}; color: ${urgent ? "#9A3416" : MANGO.chip}; font-family: ${FONT}; font-size: 11.5px; font-weight: bold; padding: 4px 10px; border-radius: 999px;">${whenLabel}</span></div>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="padding: 0 16px;"><div style="border-top: 2px dashed ${MANGO.line}; font-size: 0; line-height: 0;">&nbsp;</div></td></tr>
    <tr><td style="padding: 12px 16px 6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${infoRows([{ label: "Total a pagar", value: `S/ ${price}` }])}</table>
    </td></tr>
  </table>`;

  return mangoEmail({
    tone: urgent ? "coral" : "mango",
    icon: urgent ? "⏰" : "🥭",
    preheader: `${whenLabel}: tu orden de renovación de ${platformTag} ya está lista.`,
    kicker: whenLabel,
    title: urgent ? "Tu cuenta vence mañana" : `Tu cuenta vence en ${daysLeft} días`,
    intro: "Tu orden de renovación ya está lista. Renueva a tiempo y sigue disfrutando sin cortes.",
    body: ticket + note("💡 Renovar toma menos de un minuto: tocas el botón, pagas y listo.") ,
    cta: { label: "Renovar ahora", url: renewUrl },
    footnote: "Si no reconoces esta cuenta, ignora este correo.",
  });
}

const comboWhen = (daysLeft: number) => daysLeft <= 1 ? "vence mañana" : `vence en ${daysLeft} días`;

export function buildComboReminderSubject(daysLeft: number): string {
  return `🥭 ¡Manguito! Tu combo ${comboWhen(daysLeft)}`;
}

/** Combo: un solo correo con todos sus productos. price null = todavía no se
 *  puede renovar antes de que venza (trae un producto que se activa a mano). */
export function buildComboReminderHtml(params: { products: string[]; price: string | null; daysLeft: number }): string {
  const { products, price, daysLeft } = params;
  const when = comboWhen(daysLeft), urgent = daysLeft <= 1;
  return mangoEmail({
    tone: urgent ? "coral" : "mango",
    icon: urgent ? "⏰" : "🥭",
    preheader: price ? `Renuévalo por S/ ${price} y conserva tus mismas cuentas.` : `Tu combo ${when}.`,
    kicker: when.charAt(0).toUpperCase() + when.slice(1),
    title: `Tu combo ${when}`,
    intro: price ? "Renuévalo antes de esa fecha y conservas tus mismas cuentas, sin perder ningún día." : "Desde mañana podrás renovarlo en «Mis cuentas».",
    body: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${infoRows([{ label: "Tu combo", value: products.join(" + ") }, { label: "Total a pagar", value: price ? `S/ ${price}` : "" }])}</table>`
      + (price ? note("💡 ¿Quieres quitar o cambiar algún producto? Lo eliges al renovar y el precio se calcula de nuevo.") : ""),
    cta: { label: price ? "Renovar mi combo" : "Ver mis cuentas", url: "https://liordark.com/#cuentas" },
    footnote: "Si no reconoces este combo, ignora este correo.",
  });
}
