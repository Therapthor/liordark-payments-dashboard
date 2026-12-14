import { MANGO, esc, mangoEmail } from "./mango-email";
import { absoluteBanner, LIVE_URL } from "./live-email.service";
import { limaLabel, type Schedule } from "./live-schedule.service";

// Correos del directo programado (mismo diseño Manguitope): confirmación al pedir
// el recordatorio, aviso 1 hora antes y «¡Empezó el directo!». Sin datos personales.

const FONT = "-apple-system, 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const RED = "#E5322D";

const gcal = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** Enlace «Agregar a Google Calendar» (solo título, descripción, hora y enlace del directo). */
export function calendarUrl(s: Pick<Schedule, "title" | "description" | "startsAt">): string {
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: s.title,
    dates: `${gcal(s.startsAt)}/${gcal(s.startsAt + 3600_000)}`,
    details: (s.description ? s.description + "\n\n" : "") + "Entra al directo: " + LIVE_URL,
    location: LIVE_URL,
  });
  return "https://calendar.google.com/calendar/render?" + q.toString().replace(/\+/g, "%20");
}

export type SchedMailKind = "confirm" | "hour" | "started";

export function buildSchedEmail(kind: SchedMailKind, s: Schedule, unsubUrl: string): { subject: string; html: string; text: string } {
  const when = limaLabel(s.startsAt) + " (hora de Lima)";
  const banner = absoluteBanner(s.bannerUrl);
  const cover = banner
    ? `<img src="${esc(banner)}" width="512" alt="${esc(s.title)}" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:16px;margin:0 0 14px;">`
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;"><tr><td align="center" bgcolor="${MANGO.band}" style="background:${MANGO.band};border-radius:16px;padding:34px 12px;font-family:${FONT};font-size:44px;line-height:1;">🥭${kind === "started" ? "🔴" : "📅"}</td></tr></table>`;
  const tagColor = kind === "started" ? RED : MANGO.chip;
  const tagTxt = kind === "started" ? "🔴 EN VIVO AHORA" : "📅 PRÓXIMO DIRECTO";
  const tag = `<span style="display:inline-block;background:${tagColor};color:#fff;font-family:${FONT};font-size:12px;font-weight:bold;letter-spacing:1px;padding:6px 14px;border-radius:999px;">${tagTxt}</span>`;
  const desc = s.description ? `<p style="margin:10px 0 0;font-family:${FONT};font-size:15px;line-height:1.55;color:${MANGO.muted};">${esc(s.description)}</p>` : "";
  const dateBox = kind === "started" ? "" : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 8px;"><tr><td style="background:${MANGO.mangoSoft};border-radius:16px;padding:14px 16px;">
      <div style="font-family:${FONT};font-size:12px;font-weight:bold;letter-spacing:.6px;color:${MANGO.chip};text-transform:uppercase;">Cuándo</div>
      <div style="margin-top:2px;font-family:${FONT};font-size:19px;font-weight:bold;color:${MANGO.ink};">${esc(when)}</div>
      ${kind === "confirm" ? `<div style="margin-top:6px;font-family:${FONT};font-size:13.5px;line-height:1.5;color:${MANGO.chip};">Te escribiremos 1 hora antes y apenas empiece. Solo a ti, nada más.</div>` : ""}
    </td></tr></table>`;
  const unsub = `<a href="${esc(unsubUrl)}" style="color: ${MANGO.muted}; text-decoration: underline;">Quitar el recordatorio de este directo</a>`;

  let subject: string, kicker: string, title: string, cta: { label: string; url: string }, icon: string, tone: "mango" | "coral", preheader: string, textHead: string;
  if (kind === "confirm") {
    subject = `🔔 Recordatorio activado — ${s.title}`; kicker = "Recordatorio activado"; title = s.title; icon = "🔔"; tone = "mango";
    cta = { label: "📅 Agregar a Google Calendar", url: calendarUrl(s) }; preheader = `Te avisaremos: ${when}.`; textHead = "Recordatorio activado";
  } else if (kind === "hour") {
    subject = `⏰ En 1 hora: ${s.title}`; kicker = "Falta 1 hora"; title = s.title; icon = "⏰"; tone = "coral";
    cta = { label: "Ver el directo", url: LIVE_URL }; preheader = `El directo empieza a las ${limaLabel(s.startsAt).split("· ")[1]} (Lima).`; textHead = "El directo empieza en 1 hora";
  } else {
    subject = `🔴 ¡Empezó el directo! — ${s.title}`; kicker = "¡Empezó el directo!"; title = s.title; icon = "🔴"; tone = "coral";
    cta = { label: "▶ Entrar al directo", url: LIVE_URL }; preheader = "Entra ahora al directo de Manguitope."; textHead = "¡Empezó el directo!";
  }
  const html = mangoEmail({ preheader, kicker, title, tone, icon, body: cover + tag + desc + dateBox, cta, footnote: unsub });
  const text = [
    textHead, s.title, ...(s.description ? ["", s.description] : []),
    ...(kind === "started" ? [] : ["", "Cuándo: " + when]),
    "", kind === "confirm" ? `Agregar a Google Calendar: ${cta.url}` : `${cta.label}: ${cta.url}`,
    "", `Quitar el recordatorio de este directo: ${unsubUrl}`,
  ].join("\n");
  return { subject, html, text };
}
