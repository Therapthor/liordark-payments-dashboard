// Manguito Code — utilidades de código para el navegador (no ejecutan nada).
//  · parseInfo / extractFiles: detectan lenguaje y ruta de cada bloque ```.
//  · highlight: resaltado de sintaxis propio. Todo se escapa antes de dar
//    color; el resultado solo lleva <span class="tk-…"> con texto escapado.
//  · buildZip: arma el .zip en el navegador con el ZIP sin comprimir de
//    MangoFiles. El código jamás se interpreta ni se envía a ningún lado.
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ── Lenguajes ──
  const ALIAS = {
    js: "js", javascript: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js", node: "js",
    json: "json", jsonc: "json", json5: "json", webmanifest: "json",
    html: "markup", htm: "markup", xml: "markup", svg: "markup", vue: "markup", xhtml: "markup", svelte: "markup",
    css: "css", scss: "css", sass: "css", less: "css",
    py: "hash", python: "hash", sh: "hash", bash: "hash", zsh: "hash", shell: "hash", yaml: "hash", yml: "hash", toml: "hash",
    ini: "hash", rb: "hash", ruby: "hash", dockerfile: "hash", env: "hash", ps1: "hash", powershell: "hash", r: "hash", pl: "hash", perl: "hash", makefile: "hash", conf: "hash", txt: "plain", text: "plain",
    sql: "sql", lua: "sql",
    java: "c", c: "c", h: "c", cpp: "c", cc: "c", hpp: "c", cs: "c", csharp: "c", go: "c", golang: "c", rs: "c", rust: "c",
    php: "c", swift: "c", kt: "c", kotlin: "c", dart: "c", scala: "c", groovy: "c", gradle: "c",
    md: "plain", markdown: "plain",
  };
  const LANG_LABEL = { js: "JavaScript", ts: "TypeScript", tsx: "TSX", jsx: "JSX", py: "Python", html: "HTML", css: "CSS", json: "JSON", sh: "Shell", bash: "Bash", sql: "SQL", java: "Java", go: "Go", rs: "Rust", php: "PHP", rb: "Ruby", yml: "YAML", yaml: "YAML", md: "Markdown", cs: "C#", cpp: "C++", c: "C", kt: "Kotlin", swift: "Swift", vue: "Vue", xml: "XML", svg: "SVG", dockerfile: "Dockerfile" };
  const EXT_LANG = { javascript: "js", typescript: "ts", python: "py", shell: "sh", markdown: "md", csharp: "cs", golang: "go", rust: "rs", ruby: "rb", kotlin: "kt", yml: "yaml", htm: "html" };

  const KW = new Set((
    "abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let namespace new null of package private protected public readonly return set static super switch this throw true try type typeof undefined var void while with yield " +
    "and assert def del elif except exec from global is lambda nonlocal not or pass print raise self None True False " +
    "fn impl mut pub use mod match loop where trait struct unsafe crate " +
    "func go defer chan map range select fallthrough goto " +
    "begin end then elsif unless until module require include " +
    "select insert update delete create table alter drop into values join left right inner outer on group order by having limit distinct primary key foreign references index unique null not and or as is in like between exists union all " +
    "echo fi esac done function local export readonly source " +
    "int long float double char bool boolean string byte short unsigned signed auto extern inline sizeof typedef volatile virtual override final fun val object when").split(/\s+/));
  const KW_CI = new Set("select insert update delete create table alter drop into values join left right inner outer on group order by having limit distinct primary key foreign references index unique null not and or as is in like between exists union all from where set".split(" "));

  function family(lang) {
    const l = String(lang || "").toLowerCase();
    return ALIAS[l] || ALIAS[EXT_LANG[l] || ""] || (l ? "c" : "plain");
  }

  // Un patrón por familia: [comentario, cadena, número, palabra]. Los grupos
  // se leen por posición.
  const STR = "\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?";
  const STR_T = STR + "|`(?:\\\\[\\s\\S]|[^`\\\\])*`?";
  const NUM = "\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b";
  const WORD = "[A-Za-z_$][\\w$]*";
  const mk = (cm, str) => new RegExp("(" + cm + ")|(" + str + ")|(" + NUM + ")|(" + WORD + ")", "g");
  const RX = {
    js: mk("\\/\\*[\\s\\S]*?(?:\\*\\/|$)|\\/\\/[^\\n]*", STR_T),
    c: mk("\\/\\*[\\s\\S]*?(?:\\*\\/|$)|\\/\\/[^\\n]*|#[^\\n]*", STR_T),
    hash: mk("#[^\\n]*", STR_T),
    sql: mk("--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)", STR),
    css: mk("\\/\\*[\\s\\S]*?(?:\\*\\/|$)", STR),
    json: mk("(?!)", STR),
    markup: /(<!--[\s\S]*?(?:-->|$))|("[^"\n]*"?|'[^'\n]*'?)|(<\/?[A-Za-z][\w:-]*|\/?>)|(&\w+;)/g,
  };
  const CSS_PROP = /^[a-z-]+$/;

  /** Devuelve las líneas ya resaltadas (cada una HTML seguro). */
  function highlightLines(code, lang) {
    const src = String(code ?? "").replace(/\r\n?/g, "\n");
    const fam = family(lang);
    const lines = [""];
    const push = (txt, cls) => {
      const parts = txt.split("\n");
      parts.forEach((p, i) => {
        if (i > 0) lines.push("");
        if (!p) return;
        lines[lines.length - 1] += cls ? '<span class="' + cls + '">' + esc(p) + "</span>" : esc(p);
      });
    };
    // Código enorme: sin color (evita congelar el navegador).
    if (fam === "plain" || src.length > 60000) { push(src, ""); return lines; }
    const rx = RX[fam];
    rx.lastIndex = 0;
    let last = 0, m;
    while ((m = rx.exec(src))) {
      if (m[0] === "") { rx.lastIndex++; continue; }
      if (m.index > last) push(src.slice(last, m.index), "");
      last = m.index + m[0].length;
      const t = m[0];
      if (fam === "markup") {
        push(t, m[1] ? "tk-c" : m[2] ? "tk-s" : m[3] ? "tk-t" : "tk-n");
      } else if (m[1]) push(t, "tk-c");
      else if (m[2]) {
        // «clave»: en JSON, la cadena seguida de dos puntos.
        const isKey = fam === "json" && /^\s*:/.test(src.slice(last, last + 12));
        push(t, isKey ? "tk-k" : "tk-s");
      } else if (m[3]) push(t, "tk-n");
      else if (m[4]) {
        const w = m[4];
        if (fam === "json") push(w, /^(true|false|null)$/.test(w) ? "tk-k" : "");
        else if (fam === "css") push(w, "");
        else if (KW.has(w) || (fam === "sql" && KW_CI.has(w.toLowerCase()))) push(w, "tk-k");
        else if (/^[A-Z][A-Za-z0-9_]*$/.test(w) && w.length > 1 && /[a-z]/.test(w)) push(w, "tk-t");
        else if (src[last] === "(") push(w, "tk-f");
        else push(w, "");
      }
    }
    if (last < src.length) push(src.slice(last), "");
    return lines;
  }

  /** Bloque con números de línea (cada línea es un <span class="ln">). */
  function highlightHtml(code, lang) {
    return highlightLines(code, lang).map(l => '<span class="ln">' + l + "</span>").join("");
  }

  // ── Información del bloque: lenguaje y ruta ──
  const PATH_RX = /^(?!\/)(?:[\w@.+-]+\/)*[\w@.+-]+\.[A-Za-z0-9]{1,8}$|^(?:Dockerfile|Makefile|\.gitignore|\.env(?:\.example)?)$/;
  function cleanPath(p) {
    let s = String(p || "").trim().replace(/^["'`]|["'`]$/g, "").replace(/\\/g, "/").replace(/^[A-Za-z]:\//, "");
    s = s.split("/").filter(x => x && x !== "." && x !== "..").join("/").replace(/[\u0000-\u001f<>:"|?*]/g, "").slice(0, 160);
    return PATH_RX.test(s) ? s : "";
  }
  const langFromPath = p => { const m = /\.([A-Za-z0-9]+)$/.exec(p || ""); return m ? m[1].toLowerCase() : /dockerfile$/i.test(p || "") ? "dockerfile" : ""; };

  /** info = lo que va tras ```; first = primera línea del código. */
  function parseInfo(info, first) {
    const s = String(info || "").trim();
    let lang = "", path = "", m;
    if ((m = /^(\S*?)[\s:]+(?:title|file|filename|path|name)\s*=\s*("[^"]+"|'[^']+'|\S+)/i.exec(s))) { lang = m[1]; path = cleanPath(m[2]); }
    else if ((m = /^(?:title|file|filename|path|name)\s*=\s*("[^"]+"|'[^']+'|\S+)/i.exec(s))) path = cleanPath(m[1]);
    else if ((m = /^(\w+):((?:[\w@.+-]+\/)*[\w@.+-]+\.\w+)$/.exec(s)) && !/^(archivo|file)$/i.test(m[1])) { lang = m[1]; path = cleanPath(m[2]); }
    else if ((m = /^(\w+)\s+(\S+\.\w+)$/.exec(s))) { lang = m[1]; path = cleanPath(m[2]); }
    else if (PATH_RX.test(s) && /[./]/.test(s)) path = cleanPath(s);
    else lang = s.split(/\s+/)[0] || "";
    if (!path && first != null) {
      // comentario de ruta en la primera línea: // src/app.js  ·  # main.py  ·  <!-- index.html -->  ·  /* a.css */
      const c = /^\s*(?:\/\/|#|--|<!--|\/\*)\s*(?:file(?:name)?|ruta|path|archivo)?\s*:?\s*(\S+)\s*(?:-->|\*\/)?\s*$/i.exec(first);
      if (c) path = cleanPath(c[1]);
    }
    if (!lang && path) lang = langFromPath(path);
    return { lang: lang.toLowerCase(), path };
  }

  function svgHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36).slice(0, 6); }
  /** Recorre un texto Markdown y devuelve los archivos con ruta que contiene. */
  function extractFiles(text) {
    const out = [];
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const f = /^\s*```(.*)$/.exec(lines[i]);
      if (!f) continue;
      const info = f[1].trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      const af = /^(?:archivo|file)\s*:\s*(.+)$/i.exec(info);
      const meta = af ? { lang: langFromPath(af[1]), path: cleanPath(af[1]) } : parseInfo(info, buf[0]);
      if (!meta.path && meta.lang === "svg" && buf.length) meta.path = "disenos/diseno-" + svgHash(buf.join("\n")) + ".svg";
      if (!meta.path) continue;
      out.push({ path: meta.path, lang: meta.lang || langFromPath(meta.path), code: buf.join("\n") });
    }
    return out;
  }

  /** Último contenido de cada ruta, en el orden en que aparecieron por primera vez. */
  function latestFiles(texts) {
    const map = new Map();
    for (const t of texts) for (const f of extractFiles(t)) map.set(f.path, f);
    return [...map.values()];
  }

  // ── Descargas (todo en el navegador) ──
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function saveFile(file) {
    saveBlob(new Blob([file.code.endsWith("\n") ? file.code : file.code + "\n"], { type: "text/plain;charset=utf-8" }), file.path.split("/").pop());
  }
  function buildZip(files) {
    const F = window.MangoFiles;
    if (!F || !F.zip) throw new Error("No se pudo armar el .zip");
    return F.zip(files.map(f => [f.path, f.code.endsWith("\n") ? f.code : f.code + "\n"]));
  }
  function saveZip(files, name) {
    const base = String(name || "proyecto").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "proyecto";
    saveBlob(buildZip(files), base + ".zip");
  }

  /** Árbol {name, path?, children[]} a partir de rutas. */
  function buildTree(files) {
    const root = { name: "", children: [] };
    for (const f of files) {
      let node = root;
      const parts = f.path.split("/");
      parts.forEach((p, i) => {
        const leaf = i === parts.length - 1;
        let n = node.children.find(c => c.name === p && !!c.file === leaf);
        if (!n) { n = leaf ? { name: p, file: f } : { name: p, children: [] }; node.children.push(n); }
        node = n;
      });
    }
    const sort = n => { if (n.children) { n.children.sort((a, b) => (!!a.file - !!b.file) || a.name.localeCompare(b.name)); n.children.forEach(sort); } };
    sort(root);
    return root;
  }

  window.MangoCode = { highlightHtml, highlightLines, parseInfo, extractFiles, latestFiles, saveFile, saveZip, buildZip, buildTree, family, langLabel: l => LANG_LABEL[String(l || "").toLowerCase()] || (l ? String(l) : "Código") };
})();
