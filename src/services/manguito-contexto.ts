// ─────────────────────────────────────────────────────────────
// MANGUITO PRO — contexto liviano por conversación (funciones puras).
// Detecta los archivos que la IA entrega (```lang title=ruta), elige cuáles
// mandar al modelo en cada mensaje (los nombrados + los editados hace poco,
// o todos si pide «revisa todo») y estima tokens. No llama a ninguna API ni
// ejecuta nada: solo texto.
// ─────────────────────────────────────────────────────────────

export type ProjFile = { path: string; lang: string; code: string };
export type StoredFile = ProjFile & { version?: number; msgId: number };

const PATH_RX = /^(?!\/)(?:[\w@.+-]+\/)*[\w@.+-]+\.[A-Za-z0-9]{1,8}$|^(?:Dockerfile|Makefile|\.gitignore|\.env(?:\.example)?)$/;

export const MAX_FILE_CHARS = 120_000;     // un archivo más grande no se guarda
export const MAX_STORED_FILES = 60;        // por conversación
export const CTX_TOKENS_FILES = 12_000;    // tope de archivos mandados al modelo (normal)
export const CTX_TOKENS_FILES_ALL = 20_000; // «revisa todo»
export const COMPACT_AT_TOKENS = 30_000;   // pasado esto se compacta solo

const EXT_LANG: Record<string, string> = { javascript: "js", typescript: "ts", python: "py", shell: "sh", markdown: "md", csharp: "cs", golang: "go", rust: "rs", ruby: "rb", kotlin: "kt", yml: "yaml", htm: "html" };

function cleanPath(p: string): string {
  let s = String(p || "").trim().replace(/^["'`]|["'`]$/g, "").replace(/\\/g, "/").replace(/^[A-Za-z]:\//, "");
  s = s.split("/").filter(x => x && x !== "." && x !== "..").join("/").replace(/[\u0000-\u001f<>:"|?*]/g, "").slice(0, 160);
  return PATH_RX.test(s) ? s : "";
}
const langFromPath = (p: string) => { const m = /\.([A-Za-z0-9]+)$/.exec(p || ""); return m ? (EXT_LANG[m[1]!.toLowerCase()] || m[1]!.toLowerCase()) : /dockerfile$/i.test(p || "") ? "dockerfile" : ""; };

function parseInfo(info: string, first: string | undefined): { lang: string; path: string } {
  const s = info.trim();
  let lang = "", path = "", m: RegExpExecArray | null;
  if ((m = /^(\S*?)[\s:]+(?:title|file|filename|path|name)\s*=\s*("[^"]+"|'[^']+'|\S+)/i.exec(s))) { lang = m[1]!; path = cleanPath(m[2]!); }
  else if ((m = /^(?:title|file|filename|path|name)\s*=\s*("[^"]+"|'[^']+'|\S+)/i.exec(s))) path = cleanPath(m[1]!);
  else if ((m = /^(\w+):((?:[\w@.+-]+\/)*[\w@.+-]+\.\w+)$/.exec(s)) && !/^(archivo|file)$/i.test(m[1]!)) { lang = m[1]!; path = cleanPath(m[2]!); }
  else if ((m = /^(\w+)\s+(\S+\.\w+)$/.exec(s))) { lang = m[1]!; path = cleanPath(m[2]!); }
  else if (PATH_RX.test(s) && /[./]/.test(s)) path = cleanPath(s);
  else lang = s.split(/\s+/)[0] || "";
  if (!path && first != null) {
    const c = /^\s*(?:\/\/|#|--|<!--|\/\*)\s*(?:file(?:name)?|ruta|path|archivo)?\s*:?\s*(\S+)\s*(?:-->|\*\/)?\s*$/i.exec(first);
    if (c) path = cleanPath(c[1]!);
  }
  if (!lang && path) lang = langFromPath(path);
  return { lang: lang.toLowerCase(), path };
}

/** Archivos con ruta de un texto Markdown (la última versión de cada ruta). */
export function extractFiles(text: string): ProjFile[] {
  const map = new Map<string, ProjFile>();
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const f = /^\s*```(.*)$/.exec(lines[i]!);
    if (!f) continue;
    const info = f[1]!.trim();
    const buf: string[] = [];
    i++;
    while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) { buf.push(lines[i]!); i++; }
    const af = /^(?:archivo|file)\s*:\s*(.+)$/i.exec(info);
    const meta = af ? { lang: langFromPath(cleanPath(af[1]!)), path: cleanPath(af[1]!) } : parseInfo(info, buf[0]);
    if (!meta.path) continue;
    const code = buf.join("\n");
    if (code.length > MAX_FILE_CHARS) continue;
    map.set(meta.path, { path: meta.path, lang: meta.lang || langFromPath(meta.path), code });
  }
  return [...map.values()];
}

/** Quita los bloques de archivo de una respuesta (para la memoria: solo se nombra cada archivo). */
export function stripFileBlocks(text: string): string {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const f = /^\s*```(.*)$/.exec(lines[i]!);
    if (!f) { out.push(lines[i]!); continue; }
    const buf: string[] = [];
    i++;
    while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) { buf.push(lines[i]!); i++; }
    const info = f[1]!.trim();
    const af = /^(?:archivo|file)\s*:\s*(.+)$/i.exec(info);
    const meta = af ? { path: cleanPath(af[1]!) } : parseInfo(info, buf[0]);
    // Un bloque más grande que el tope no se guarda en el servidor: queda tal cual.
    if (meta.path && buf.join("\n").length > MAX_FILE_CHARS) { out.push(lines[i - buf.length - 1]!, ...buf, "```"); continue; }
    out.push(meta.path ? `[archivo entregado: ${meta.path}, ${buf.length} líneas]` : "```\n" + buf.slice(0, 12).join("\n") + (buf.length > 12 ? "\n…" : "") + "\n```");
  }
  return out.join("\n");
}

/** ~3,5 caracteres por token (código y español): estimación barata para decidir. */
export const estTokens = (chars: number) => Math.ceil(chars / 3.5);

const ALL_RX = /\b(revis\w+|analiz\w+|lee|leer|mira|mirar|audit\w+|repas\w+|examin\w+)\b[^.\n]{0,40}\b(todo|toda|todos|todas|completo|completa|entero|entera)\b|\btodo\s+el\s+(proyecto|c[oó]digo|repo)\b|\b(proyecto|c[oó]digo)\s+(completo|entero)\b/i;
export const wantsAllFiles = (text: string) => ALL_RX.test(text || "");

/** ¿El mensaje nombra este archivo (ruta completa o solo el nombre)? */
export function mentions(text: string, path: string): boolean {
  const t = String(text || "").toLowerCase();
  const p = path.toLowerCase();
  if (t.includes(p)) return true;
  const base = p.split("/").pop()!;
  const word = (w: string) => new RegExp("(^|[^\\w.-])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^\\w-])", "i").test(t);
  const stem = base.replace(/\.[A-Za-z0-9]+$/, "");
  return (base.length >= 3 && word(base)) || (stem.length >= 3 && word(stem));
}

export type FileSelection = { included: StoredFile[]; skipped: string[]; reason: Record<string, "nombrado" | "reciente" | "todo"> };

/**
 * Archivos que viajan al modelo: los nombrados en el mensaje, los editados en
 * los últimos `recentTurns` turnos de la IA y, si pide «revisa todo», todos,
 * hasta el tope de tokens. El resto solo aparece en el índice.
 */
export function selectFiles(files: StoredFile[], userText: string, recentMsgIds: number[]): FileSelection {
  const all = wantsAllFiles(userText);
  const cap = all ? CTX_TOKENS_FILES_ALL : CTX_TOKENS_FILES;
  const reason: FileSelection["reason"] = {};
  const named = files.filter(f => mentions(userText, f.path));
  for (const f of named) reason[f.path] = "nombrado";
  // «Editados en los últimos 2 turnos»: los entregados en las últimas respuestas de la IA.
  const recent = files.filter(f => !reason[f.path] && recentMsgIds.includes(f.msgId)).sort((a, b) => b.msgId - a.msgId);
  for (const f of recent) reason[f.path] = "reciente";
  const rest = all ? files.filter(f => !reason[f.path]).sort((a, b) => b.msgId - a.msgId) : [];
  for (const f of rest) reason[f.path] = "todo";
  const included: StoredFile[] = [];
  const skipped: string[] = [];
  let used = 0;
  for (const f of [...named, ...recent, ...rest]) {
    const t = estTokens(f.code.length + f.path.length + 20);
    if (used + t > cap) { skipped.push(f.path); delete reason[f.path]; continue; }
    used += t; included.push(f);
  }
  return { included, skipped, reason };
}

/** Bloque de texto con los archivos elegidos y el índice de todos. */
export function filesBlock(all: StoredFile[], sel: FileSelection): string {
  if (!all.length) return "";
  const idx = all.map(f => `- ${f.path} (${f.code.split("\n").length} líneas${sel.reason[f.path] ? ", incluido abajo" : ""})`).join("\n");
  const body = [...sel.included].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => "```" + (f.lang || "") + " title=" + f.path + "\n" + f.code + "\n```").join("\n\n");
  return [
    "ARCHIVOS DEL PROYECTO guardados en esta conversación (versión actual de cada uno):",
    idx,
    ...(sel.skipped.length ? ["No cupieron en este mensaje (si los necesitas, pide al cliente que los nombre): " + sel.skipped.join(", ")] : []),
    ...(body ? ["", "Contenido de los archivos relevantes para este pedido:", body] : []),
  ].join("\n");
}
