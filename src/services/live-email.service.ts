import { MANGO, esc, mangoEmail } from "./mango-email";

// ─────────────────────────────────────────────────────────────
// CORREO «¡ESTAMOS EN VIVO!» — aviso masivo del directo (mismo diseño Manguito
// que el de promos): portada = banner del directo, etiqueta roja EN VIVO,
// título y descripción, ofertas del directo (normal tachado → directo),
// precio del «Ingreso prioritario» y botón para entrar.
// ─────────────────────────────────────────────────────────────

export const LIVE_URL = "https://liordark.com/directo";
const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const RED = "#E5322D";
const money = (n: number) => (Math.round(n * 100) % 100 === 0 ? String(Math.round(n)) : n.toFixed(2));

export type LiveEmailInput = {
  title: string; description: string; bannerUrl: string;
  offers: { title: string; basePrice: number; livePrice: number }[];
  passPrice: number; unsubscribeUrl: string;
};

/** Banner guardado como «/media/...» o https → URL absoluta; otra cosa → vacío. */
export function absoluteBanner(u: string): string {
  const s = String(u || "").trim();
  if (/^\/media\/[A-Za-z0-9_\-./]+$/.test(s)) return "https://liordark.com" + s;
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : "";
}

export function buildLiveEmail(i: LiveEmailInput): { subject: string; html: string; text: string } {
  const banner = absoluteBanner(i.bannerUrl);
  const cover = banner
    ? `<img src="${esc(banner)}" width="512" alt="${esc(i.title)}" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:16px;margin:0 0 14px;">`
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;"><tr><td align="center" bgcolor="${MANGO.band}" style="background:${MANGO.band};background-image:linear-gradient(135deg,${MANGO.band} 0%,${MANGO.bandDeep} 100%);border-radius:16px;padding:34px 12px;font-family:${FONT};font-size:44px;line-height:1;">🥭🔴</td></tr></table>`;
  const tag = `<span style="display:inline-block;background:${RED};color:#fff;font-family:${FONT};font-size:12px;font-weight:bold;letter-spacing:1px;padding:6px 14px;border-radius:999px;">🔴 EN VIVO</span>`;
  const desc = i.description ? `<p style="margin:10px 0 0;font-family:${FONT};font-size:15px;line-height:1.55;color:${MANGO.muted};">${esc(i.description)}</p>` : "";
  const offers = i.offers.length ? `<div style="margin:18px 0 4px;font-family:${FONT};font-size:13px;font-weight:bold;letter-spacing:.6px;color:${MANGO.chip};text-transform:uppercase;">Ofertas solo en el directo</div>` +
    i.offers.map(o => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 0;"><tr><td style="border:2px solid ${RED};border-radius:16px;padding:12px 14px;background:#fff;">
      <div style="font-family:${FONT};font-size:17px;font-weight:bold;color:${MANGO.ink};">${esc(o.title)}</div>
      <div style="margin-top:2px;"><span style="font-family:${FONT};color:${MANGO.muted};font-size:14px;text-decoration:line-through;">S/ ${money(o.basePrice)}</span> <span style="font-family:${FONT};color:${RED};font-size:26px;font-weight:bold;">→ S/ ${money(o.livePrice)}</span></div>
    </td></tr></table>`).join("") : "";
  const pass = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 8px;"><tr><td style="background:${MANGO.mangoSoft};border-radius:16px;padding:14px 16px;">
      <div style="font-family:${FONT};font-size:15px;font-weight:bold;color:${MANGO.ink};">${i.passPrice > 0 ? `⭐ Ingreso prioritario: S/ ${money(i.passPrice)}` : "🎉 Entrada libre: solo inicia sesión y entra"}</div>
      <div style="margin-top:2px;font-family:${FONT};font-size:13.5px;line-height:1.5;color:${MANGO.chip};">${i.passPrice > 0 ? "Pago único, sirve para todos los directos." : "Sin pagos: con tu cuenta de Manguitope ya puedes ver el directo."}</div>
    </td></tr></table>`;
  const unsub = `<a href="${esc(i.unsubscribeUrl)}" style="color: ${MANGO.muted}; text-decoration: underline;">Dejar de recibir promociones</a>`;
  const subject = `🔴 ¡Estamos en vivo! — ${i.title}`;
  const html = mangoEmail({
    preheader: i.description || "Entra ahora al directo de Manguitope.",
    kicker: "¡Estamos en vivo!", title: i.title, tone: "coral", icon: "🔴",
    body: cover + tag + desc + offers + pass,
    cta: { label: "▶ Entrar al directo", url: LIVE_URL },
    footnote: unsub,
  });
  const text = [
    "¡Estamos en vivo!", i.title, ...(i.description ? ["", i.description] : []),
    ...(i.offers.length ? ["", "Ofertas solo en el directo:", ...i.offers.map(o => `- ${o.title}: antes S/ ${money(o.basePrice)}, ahora S/ ${money(o.livePrice)}`)] : []),
    "", i.passPrice > 0 ? `Ingreso prioritario: S/ ${money(i.passPrice)} (pago único, sirve para todos los directos).` : "Entrada libre: solo inicia sesión y entra.",
    "", `Entrar al directo: ${LIVE_URL}`, "", `Dejar de recibir promociones: ${i.unsubscribeUrl}`,
  ].join("\n");
  return { subject, html, text };
}
