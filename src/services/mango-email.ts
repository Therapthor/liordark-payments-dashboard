// ─────────────────────────────────────────────────────────────
// PLANTILLA DE CORREO «MANGO PRO» — la misma para todos los correos al
// cliente (compra, bienvenida, restablecer PIN, cambios de cuenta,
// soporte). Tablas + estilos inline a propósito: Gmail, Outlook y Apple
// Mail no cargan CSS externo ni todo el CSS moderno. Sin imágenes
// obligatorias: si el logo no carga, igual se ve bien.
// ─────────────────────────────────────────────────────────────

export const MANGO = {
  page: "#FFF8EC", band: "#FFC93C", bandDeep: "#FFB21A", card: "#FFFFFF", ink: "#2B1B0E",
  muted: "#8A6E4B", soft: "#F6EFE4", line: "#F1E4D3", leaf: "#1F6B44", leafSoft: "#E3F3E9",
  coral: "#E2552B", coralSoft: "#FFE4D6", chip: "#6B4A10",
  mangoSoft: "#FFF1C7", inkSoft: "#EFE6DA", sky: "#2F6DB5", skySoft: "#E3EEFB",
};

/** Color e ícono de cabecera de cada tipo de correo. */
export type MangoTone = "leaf" | "mango" | "coral" | "ink" | "sky";
const TONES: Record<MangoTone, { icon: string; accent: string; soft: string; text: string }> = {
  leaf:  { icon: "✅", accent: MANGO.leaf,  soft: MANGO.leafSoft,  text: MANGO.leaf },
  mango: { icon: "🥭", accent: MANGO.bandDeep, soft: MANGO.mangoSoft, text: MANGO.chip },
  coral: { icon: "⏰", accent: MANGO.coral, soft: MANGO.coralSoft, text: "#9A3416" },
  ink:   { icon: "🔐", accent: MANGO.ink,   soft: MANGO.inkSoft,   text: MANGO.ink },
  sky:   { icon: "💬", accent: MANGO.sky,   soft: MANGO.skySoft,   text: "#1F4D87" },
};

const LOGO_URL = "https://liordark.com/assets/logo.webp";
export const STORE_URL = "https://liordark.com/";
export const WHATSAPP_URL = "https://wa.me/51963081436";
export const WHATSAPP_LABEL = "+51 963 081 436";
const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "'SFMono-Regular', Menlo, Consolas, monospace";
const CARD_W = 560;

export function esc(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Datos para copiar (correo, contraseña, perfil, PIN, vence…): cada dato en
 * su cajita blanca, etiqueta chica arriba y el valor grande abajo; con un
 * toque largo (o doble clic) se selecciona entero.
 */
export function infoRows(rows: { label: string; value: string; strong?: boolean; mono?: boolean }[]): string {
  return rows.filter(r => r.value).map(r => `
    <tr><td style="padding: 0 0 8px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="background: #ffffff; border: 1px solid ${MANGO.line}; border-radius: 12px; padding: 9px 14px;">
          <div style="font-family: ${FONT}; font-size: 11px; font-weight: bold; letter-spacing: .5px; text-transform: uppercase; color: ${MANGO.muted};">${esc(r.label)}</div>
          <div style="margin-top: 2px; font-family: ${r.mono ? MONO : FONT}; font-size: ${r.mono ? "20px" : "15px"}; font-weight: bold; color: ${MANGO.ink}; word-break: break-all; ${r.mono ? "letter-spacing: 4px;" : ""} -webkit-user-select: all; user-select: all;">${esc(r.value)}</div>
        </td>
      </tr></table>
    </td></tr>`).join("");
}

/** Caja suave con un título opcional (ej. «NETFLIX») y datos adentro. */
export function infoBox(rowsHtml: string, head?: { title: string; tag?: string; tagTone?: "leaf" | "coral" | "mango" }): string {
  const t = head?.tagTone === "coral" ? { bg: MANGO.coralSoft, fg: "#9A3416" } : head?.tagTone === "mango" ? { bg: MANGO.mangoSoft, fg: MANGO.chip } : { bg: MANGO.leafSoft, fg: MANGO.leaf };
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: ${MANGO.soft}; border-radius: 18px; margin: 0 0 12px;">
    ${head ? `<tr><td style="padding: 14px 16px 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="font-family: ${FONT}; font-size: 16px; font-weight: bold; color: ${MANGO.ink};">${esc(head.title)}</td>
        ${head.tag ? `<td align="right" style="padding-left: 8px;"><span style="display: inline-block; background: ${t.bg}; color: ${t.fg}; font-family: ${FONT}; font-size: 11.5px; font-weight: bold; padding: 4px 10px; border-radius: 999px; white-space: nowrap;">${esc(head.tag)}</span></td>` : ""}
      </tr></table>
    </td></tr>` : ""}
    <tr><td style="padding: ${head ? "0" : "14px"} 16px 6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowsHtml}</table>
    </td></tr>
  </table>`;
}

/** Botón dentro del correo (el principal, verde, va aparte en `cta`). */
export function actionButton(label: string, url: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 16px;"><tr>
    <td align="center" bgcolor="${MANGO.band}" style="background: ${MANGO.band}; border-radius: 14px;">
      <a href="${esc(url)}" style="display: block; padding: 15px 16px; font-family: ${FONT}; font-size: 16px; font-weight: bold; color: ${MANGO.ink}; text-decoration: none;">${esc(label)}</a>
    </td></tr></table>`;
}

/** Código de 4 dígitos en cajas grandes separadas. */
export function codeBoxes(code: string): string {
  const cells = String(code).split("").map(d => `<td width="64" align="center" style="width: 64px; background: ${MANGO.soft}; border: 2px solid ${MANGO.band}; border-radius: 14px; padding: 14px 0; font-family: ${MONO}; font-size: 34px; line-height: 38px; font-weight: bold; color: ${MANGO.ink};">${esc(d)}</td>`)
    .join(`<td width="10" style="width: 10px; font-size: 0;">&nbsp;</td>`);
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" data-code="${esc(code)}" style="margin: 4px auto 16px;"><tr>${cells}</tr></table>`;
}

/** Párrafo de texto normal dentro del correo. */
export function para(html: string, opts?: { muted?: boolean; small?: boolean; center?: boolean }): string {
  return `<p style="margin: 0 0 12px; font-family: ${FONT}; font-size: ${opts?.small ? "12.5px" : "15px"}; line-height: 1.55; color: ${opts?.muted ? MANGO.muted : MANGO.ink}; ${opts?.center ? "text-align: center;" : ""}">${html}</p>`;
}

/** Aviso destacado (consejo, advertencia). */
export function note(html: string, tone: "tip" | "warn" = "tip"): string {
  const bg = tone === "warn" ? MANGO.coralSoft : "#FFF3D1";
  const color = tone === "warn" ? "#7A3518" : MANGO.chip;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 4px 0 12px;"><tr>
    <td style="background: ${bg}; border-radius: 14px; padding: 12px 16px; font-family: ${FONT}; font-size: 13px; line-height: 1.5; color: ${color};">${html}</td>
  </tr></table>`;
}

/**
 * Correo completo. `preheader` es el texto que se ve junto al asunto en la
 * bandeja (no se muestra adentro). `body` es HTML ya armado con las
 * funciones de arriba. `tone` elige el color e ícono de la cabecera.
 */
export function mangoEmail(opts: {
  preheader: string;
  kicker: string;
  title: string;
  intro?: string;
  body: string;
  cta?: { label: string; url: string };
  footnote?: string;
  tone?: MangoTone;
  icon?: string;
}): string {
  const { preheader, kicker, title, intro, body, cta, footnote } = opts;
  const tone = TONES[opts.tone ?? "mango"];
  const icon = opts.icon ?? tone.icon;
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${esc(title)}</title></head>
<body style="margin: 0; padding: 0; background: ${MANGO.page};">
<div style="display: none; max-height: 0; overflow: hidden; opacity: 0; color: transparent; font-size: 1px; line-height: 1px;">${esc(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: ${MANGO.page};">
  <tr><td align="center" bgcolor="${MANGO.band}" style="background: ${MANGO.band}; background-image: linear-gradient(135deg, ${MANGO.band} 0%, ${MANGO.bandDeep} 100%); padding: 26px 16px 78px;">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td style="padding-right: 12px; vertical-align: middle;">
        <img src="${LOGO_URL}" width="46" height="46" alt="" style="display: block; width: 46px; height: 46px; border-radius: 999px; border: 3px solid #ffffff; background: #ffffff;">
      </td>
      <td style="vertical-align: middle; text-align: left;">
        <div style="font-family: ${FONT}; font-size: 21px; font-weight: bold; color: ${MANGO.ink}; letter-spacing: -.2px;">Manguitope 🥭</div>
        <div style="font-family: ${FONT}; font-size: 12px; font-weight: bold; color: ${MANGO.chip};">Tu streaming favorito, al toque</div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td align="center" style="padding: 0 14px;">
    <!--[if mso]><table role="presentation" align="center" width="${CARD_W}" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: ${CARD_W}px; margin: -54px auto 0; background: ${MANGO.card}; border-radius: 26px; box-shadow: 0 18px 40px -24px rgba(43,27,14,.55);">
      <tr><td style="padding: 24px 24px 4px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td width="48" align="center" style="width: 48px; height: 48px; background: ${tone.soft}; border-radius: 999px; font-size: 23px; line-height: 48px; text-align: center;">${icon}</td>
          <td style="padding-left: 12px; vertical-align: middle;"><span style="display: inline-block; background: ${tone.soft}; color: ${tone.text}; font-family: ${FONT}; font-size: 11.5px; font-weight: bold; letter-spacing: .6px; text-transform: uppercase; padding: 6px 12px; border-radius: 999px;">${esc(kicker)}</span></td>
        </tr></table>
        <h1 style="margin: 16px 0 8px; font-family: ${FONT}; font-size: 25px; line-height: 1.25; color: ${MANGO.ink}; letter-spacing: -.3px;">${esc(title)}</h1>
        ${intro ? `<p style="margin: 0 0 18px; font-family: ${FONT}; font-size: 15px; line-height: 1.55; color: ${MANGO.muted};">${esc(intro)}</p>` : `<div style="height: 10px;"></div>`}
      </td></tr>
      <tr><td style="padding: 0 24px;">${body}</td></tr>
      ${cta ? `<tr><td style="padding: 8px 24px 4px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td align="center" bgcolor="${MANGO.leaf}" style="background: ${MANGO.leaf}; border-radius: 16px;">
            <a href="${esc(cta.url)}" style="display: block; padding: 17px 18px; font-family: ${FONT}; font-size: 17px; font-weight: bold; color: #ffffff; text-decoration: none;">${esc(cta.label)}</a>
          </td>
        </tr></table>
      </td></tr>` : ""}
      <tr><td style="padding: 16px 24px 24px;">
        ${footnote ? `<p style="margin: 0; font-family: ${FONT}; font-size: 12.5px; line-height: 1.5; color: ${MANGO.muted}; text-align: center;">${footnote}</p>` : ""}
      </td></tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: ${CARD_W}px; margin: 0 auto;">
      <tr><td align="center" style="padding: 22px 10px 8px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="background: ${MANGO.mangoSoft}; border-radius: 999px;"><a href="${STORE_URL}" style="display: block; padding: 9px 13px; white-space: nowrap; font-family: ${FONT}; font-size: 13px; font-weight: bold; color: ${MANGO.chip}; text-decoration: none;">🥭 Tienda</a></td>
          <td width="8" style="width: 8px; font-size: 0;">&nbsp;</td>
          <td style="background: ${MANGO.leafSoft}; border-radius: 999px;"><a href="${WHATSAPP_URL}" style="display: block; padding: 9px 13px; white-space: nowrap; font-family: ${FONT}; font-size: 13px; font-weight: bold; color: ${MANGO.leaf}; text-decoration: none;">💬 Soporte WhatsApp</a></td>
        </tr></table>
      </td></tr>
      <tr><td style="padding: 8px 10px 34px; text-align: center; font-family: ${FONT}; font-size: 12px; line-height: 1.6; color: ${MANGO.muted};">
        <b style="color: ${MANGO.ink};">Manguitope</b> · <a href="${STORE_URL}" style="color: ${MANGO.leaf}; text-decoration: none;">liordark.com</a> · <a href="${WHATSAPP_URL}" style="color: ${MANGO.leaf}; text-decoration: none;">${WHATSAPP_LABEL}</a><br>
        Recibes este correo porque tienes una cuenta en Manguitope.
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr>
</table>
</body></html>`;
}
