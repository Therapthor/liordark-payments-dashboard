// ─────────────────────────────────────────────────────────────
// CORREO CONECTADO — de quién es cada correo.
// Al buzón llegan, reenviados, correos de muchas cuentas y a veces ajenos.
//  · mailIsFrom: solo cuenta el remitente real de la plataforma (no basta con
//    que el asunto la nombre). Reenviado a mano («RV:»): el remitente citado.
//  · newestPart: si en un mismo correo vienen varios encadenados, se queda con
//    el más reciente dirigido a esa cuenta, nunca con el de hace rato.
// ─────────────────────────────────────────────────────────────

const ADDR = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const addressesIn = (s: string): string[] => (s.match(ADDR) || []).map(x => x.toLowerCase());

/** Gmail ignora los puntos y lo que va después de «+». */
export function normalizeAddress(raw: string): string {
  const s = String(raw ?? "").trim().toLowerCase();
  const at = s.lastIndexOf("@");
  if (at < 0) return s;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.split("+")[0]!.replace(/\./g, "");
  return local + "@" + domain;
}
export const sameMailbox = (a: string, b: string): boolean => normalizeAddress(a) === normalizeAddress(b);

/** ¿El texto nombra ESA dirección completa? («ana@x» no calza con «juana@x»). */
export const textHasAddress = (text: string, address: string): boolean => addressesIn(text).some(x => sameMailbox(x, address));

// Dominios oficiales de lo que más llega; el resto se reconoce por el nombre en su dirección.
const OFFICIAL: [RegExp, RegExp][] = [
  [/CLAUDE|ANTHROPIC/i, /@(?:[\w-]+\.)*(?:anthropic\.com|claude\.ai|claude\.com)$/i],
  [/AMAZON|PRIME/i, /@(?:[\w-]+\.)*(?:amazon\.(?:com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})|primevideo\.com)$/i],
];

const htmlToPlain = (html: string): string => html
  .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ").replace(/<(br|\/p|\/div|\/tr|\/li)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;|&#160;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");

/** ¿Lo mandó esa plataforma? `hint` = nombre de la plataforma; `html` solo si ya se bajó. */
export function mailIsFrom(platform: string, hint: RegExp, m: { from: string; subject: string }, html = ""): boolean {
  const official = OFFICIAL.find(([p]) => p.test(platform))?.[1];
  const isSender = (from: string) => {
    const addr = addressesIn(from);
    return official ? addr.some(x => official.test(x)) : hint.test(from);
  };
  if (isSender(m.from)) return true;
  if (!/^\s*(rv|re?env|fwd?|fw|tr)\s*:/i.test(m.subject)) return false;
  // Reenviado a mano: manda el remitente citado; sin cuerpo (Outlook), el asunto.
  if (!html) return hint.test(m.subject);
  return [...htmlToPlain(html).matchAll(/(?:^|\n)[\s*>]*(?:De|From)\s*:[ \t*]*([^\n]{3,200})/gi)].some(x => isSender(x[1]!));
}

const MONTHS = ["ene|jan", "feb", "mar", "abr|apr", "may", "jun", "jul", "ago|aug", "sep|set", "oct", "nov", "dic|dec"];
/** Fecha de un encabezado citado (es/en), solo para ordenar partes entre sí. */
function quotedDate(s: string): number | null {
  const t = s.toLowerCase().replace(/\u202f|\u00a0/g, " ");
  const time = t.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?\.?\s*(?:m\b)?/);
  const year = t.match(/\b(20\d{2})\b/)?.[1];
  if (!time || !year) return null;
  let month = MONTHS.findIndex(m => new RegExp(`\\b(?:${m})[a-z]*\\b`).test(t));
  let day = 0;
  if (month >= 0) {
    const d = t.match(/\b(\d{1,2})\b(?!\s*:)(?=\s*(?:de\s+)?(?:[a-z]{3,}\.?))/) ?? t.match(/[a-z]{3,}\.?\s+(\d{1,2})\b(?!:)/);
    day = Number(d?.[1] ?? 0);
  } else {
    const n = t.match(/\b(\d{1,2})[/-](\d{1,2})[/-]20\d{2}/);
    if (n) { day = Number(n[1]); month = Number(n[2]) - 1; }
  }
  if (!day || month < 0 || month > 11) return null;
  let h = Number(time[1]);
  if (time[4]) h = (h % 12) + (time[4] === "p" ? 12 : 0);
  return Date.UTC(Number(year), month, day, h, Number(time[2]), Number(time[3] ?? 0));
}

// Dónde empieza cada correo citado: «---------- Forwarded message», o su «De: … Fecha/Enviado: …».
const PART_START = /-{5,}\s*(?:forwarded message|mensaje reenviado|original message|mensaje original)[^<\n]{0,20}-{3,}|(?:^|>|\n)\s*(?:De|From)\s*:/gi;

/**
 * Un correo que trae varios encadenados → solo el más reciente para `address`.
 * `hasCode` dice si una parte trae código o enlace. Con una sola parte útil, el correo tal cual.
 */
export function newestPart(html: string, address: string, hasCode: (part: string) => boolean): string {
  const starts: number[] = [];
  for (const m of html.matchAll(PART_START)) {
    const at = m.index! + (m[0].startsWith(">") || m[0].startsWith("\n") ? 1 : 0);
    // El rótulo «Forwarded message» y su «De:» son el mismo comienzo.
    if (!starts.length || /[^\s-]/.test(htmlToPlain(html.slice(starts[starts.length - 1]!, at)).replace(/forwarded message|mensaje reenviado|original message|mensaje original/i, ""))) starts.push(at);
  }
  if (!starts.length) return html;
  const cuts = [0, ...starts];
  const parts = cuts.map((from, i) => ({ html: html.slice(from, cuts[i + 1] ?? html.length), order: i })).filter(p => hasCode(p.html));
  if (parts.length < 2) return html;
  const read = parts.map(p => {
    const head = htmlToPlain(p.html).slice(0, 1200);
    const to = addressesIn(head.match(/(?:^|\n)[\s*>]*(?:Para|To)\s*:[ \t*]*([^\n]*)/i)?.[1] ?? "");
    const date = p.order === 0 ? Infinity : quotedDate(head.match(/(?:^|\n)[\s*>]*(?:Fecha|Date|Enviado(?: el)?|Sent)\s*:[ \t*]*([^\n]*)/i)?.[1] ?? "");
    return { ...p, date, other: to.length > 0 && !to.some(x => sameMailbox(x, address)) };
  });
  const mine = read.filter(p => !p.other);
  const pool = mine.length ? mine : read;
  // Sin fecha legible: el de más arriba (así encadenan los programas de correo).
  pool.sort((a, b) => a.date !== null && b.date !== null ? (a.date === b.date ? a.order - b.order : b.date - a.date) : a.order - b.order);
  return pool[0]!.html;
}
