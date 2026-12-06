// ─────────────────────────────────────────────────────────────
// TEXTO PLANO AUTOMÁTICO de un correo HTML (ver sendEmail): título, datos y
// enlaces como «Etiqueta: url», código en su propia línea y el pie.
// Sin librerías: el HTML de los correos (mango-email.ts) es nuestro y simple.
// ─────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zwnj: "", zwj: "", middot: "·", hellip: "…" };

function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ""; } })
    .replace(/&#(\d+);/g, (_m, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ""; } })
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()]! : m));
}

/**
 * `dropCode`: no repite el código en una línea (quien llama ya lo puso arriba).
 */
export function htmlToText(html: string, opts: { dropCode?: boolean } = {}): string {
  let s = String(html || "");
  s = s.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/\s+/g, " ");
  // Texto de vista previa (oculto en el correo).
  s = s.replace(/<div[^>]*display:\s*none[^>]*>.*?<\/div>/gi, "");
  // Código en cajas: una línea propia, bien visible.
  s = s.replace(/<table[^>]*data-code="([^"]*)"[^>]*>.*?<\/table>/gi, (_m, c) => (opts.dropCode ? "<br>" : `<br><br>${String(c).split("").join(" ")}<br><br>`));
  // Enlaces: «Etiqueta: url».
  s = s.replace(/<a\b[^>]*?href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (_m, href, inner) => {
    const url = decode(String(href)).trim();
    const label = decode(String(inner).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!/^(https?:|mailto:)/i.test(url)) return label;
    const bare = url.replace(/^mailto:/i, "");
    const noProto = bare.replace(/^https?:\/\//i, "").replace(/\/$/, "");
    if (!label || label === url || label === bare || label.toLowerCase() === noProto.toLowerCase()) return ` ${bare} `;
    return ` ${label}: ${bare} `;
  });
  s = s.replace(/<td width="8"[^>]*>/gi, "<br>") // separador entre botones (Tienda / Soporte): cada uno en su línea
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|table|li|ul|ol)>/gi, "\n")
    .replace(/<h1\b[^>]*>/gi, "\n")
    .replace(/<\/td>/gi, " ")
    .replace(/<[^>]+>/g, "");
  s = decode(s).replace(/[​-‍﻿]/g, "");
  const lines = s.split("\n").map(l => l.replace(/[ \t]+/g, " ").trim());
  const out: string[] = [];
  for (const l of lines) {
    if (l === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}
