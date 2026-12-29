// Manguito Pro — Markdown seguro para las respuestas (lo usan el chat y la
// página de chats compartidos). TODO se escapa antes de dar formato: lo que
// escriba el cliente o la IA nunca se vuelve HTML ni código ejecutable.
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ── Markdown seguro (todo se escapa antes de dar formato) ──
  // Primero se apartan el código y las fórmulas (su contenido no lleva formato).
  // Fórmulas: $$…$$, \[…\], \(…\) y $…$; el $ suelto solo si parece matemática
  // («$10 y $20» es dinero).
  const PARTS = /(`[^`\n]+`)|\$\$([^\n]+?)\$\$|\\\[([^\n]+?)\\\]|\\\(([^\n]+?)\\\)|(^|[^\w$\\])\$([^\s$](?:[^$\n]*[^\s$\\])?)\$(?![\w$])/g;
  const looksMath = t => /[\\^_=+<>]|&[lg]t;/.test(t) || /^[A-Za-z](?:\s*[,'*/-]\s*[A-Za-z0-9])*$/.test(t);
  const math = (tex, block) => `<span class="mg-math" data-d="${block ? 1 : 0}">${tex.replace(/\u0001/g, "|")}</span>`;
  function inline(s) {
    const kept = [];
    const keep = h => "\u0000" + (kept.push(h) - 1) + "\u0000";
    const t = s.replace(/\u0000/g, "").replace(PARTS, (all, code, d1, d2, i1, pre, i2) => {
      if (code) return keep("<code>" + code.slice(1, -1) + "</code>");
      if (d1 || d2) return keep(math(d1 || d2, true));
      if (i1) return keep(math(i1, false));
      return looksMath(i2) ? pre + keep(math(i2, false)) : all;
    })
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">`) + label + keep("</a>"))
      // Enlaces sueltos (sin el punto, la coma o el paréntesis del final).
      .replace(/(^|[\s(«¡¿:*]|&quot;)(https?:\/\/(?:(?!&(?:quot|lt|gt|#39);)[^\s<>\u0000»*])+)/g, (_, pre, raw) => {
        const url = raw.replace(/(?:[.,;:!?)\]_]|~~)+$/, "");
        return pre + keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`) + raw.slice(url.length);
      })
      .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(¿¡])\*([^*\n]+?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\n]+?)_(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
      .replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
    return t.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n]).replace(/\u0001/g, "|");
  }
  const isFence = l => /^\s*```/.test(l);
  const isUl = l => /^\s*[-*+]\s+/.test(l);
  const isOl = l => /^\s*\d+[.)]\s+/.test(l);
  const isTableRow = l => /^\s*\|.*\|\s*$/.test(l);
  const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const isMath = l => /^\s*(\$\$|\\\[)/.test(l);
  const isBlockStart = l => isFence(l) || isUl(l) || isOl(l) || /^#{1,4}\s/.test(l) || /^>\s?/.test(l) || isTableRow(l) || isMath(l);
  const cells = l => l.trim().replace(/\\\|/g, "\u0001").replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => inline(esc(c.trim())));

  // Archivo para descargar (```archivo:nombre.ext): la tarjeta lleva el
  // contenido escapado; manguito-files.js arma el archivo al tocar «Descargar».
  function fileCard(rawName, content, closed) {
    const F = window.MangoFiles;
    const inf = F ? F.info(rawName) : { name: String(rawName).trim() || "archivo.txt", ext: "txt", label: "Archivo", tone: "txt" };
    const d = F && F.describe ? F.describe(inf.ext, content) : { unit: "", size: "" };
    const head = '<div class="mg-file' + (closed ? "" : " mg-file-busy") + '" data-name="' + esc(inf.name) + '">' +
      '<div class="mg-file-row"><span class="mg-file-ic t-' + esc(inf.tone) + '">' + esc(inf.ext.toUpperCase().slice(0, 4)) + "</span>" +
      '<span class="mg-file-info"><b>' + esc(inf.name) + "</b><small>" +
      (closed ? esc(inf.label + (d.unit ? " · " + d.unit : "") + (d.size ? " · " + d.size : "")) : "⏳ Creando archivo… " + esc(d.unit)) + "</small></span>" +
      '<button type="button" class="mg-file-dl" data-mg-dl' + (closed ? "" : " disabled") + ">" + (closed ? "⬇️ Descargar" : "Creando…") + "</button>" +
      (closed ? '<button type="button" class="mg-file-more" data-mg-more aria-haspopup="menu" aria-expanded="false" aria-label="Más opciones" title="Más opciones">⋯</button>' +
        '<div class="mg-file-menu" role="menu" hidden><button type="button" role="menuitem" data-mg-act="view">👁️ <span>Ver contenido</span></button>' +
        (window.MangoVisor && window.MangoVisor.openFile ? '<button type="button" role="menuitem" data-mg-act="visor">🖥️ <span>Abrir en el visor</span></button>' : "") +
        '<button type="button" role="menuitem" data-mg-act="copy">📋 <span>Copiar</span></button></div>' : "") + "</div>";
    // Mientras se escribe no se muestra el texto crudo; ya listo, queda plegado.
    return head + (closed ? '<details class="mg-file-src"><summary>Ver contenido</summary><pre><code>' + esc(content) + "</code></pre></details>" : "") + "</div>";
  }

  // Bloque de código: lenguaje, ruta, números de línea y color (resaltado
  // propio, sin ejecutar nada: todo el texto se escapa antes).
  function codeBlock(info, buf, closed) {
    const C = window.MangoCode;
    const code = buf.join("\n");
    if (!C) {
      return '<div class="mg-code"><div class="mg-code-head"><span>' + esc(info || "código") +
        '</span><button type="button" data-copy-code>Copiar</button></div><pre><code>' + esc(code) + "</code></pre></div>";
    }
    const meta = C.parseInfo(info, buf[0]);
    const label = C.langLabel(meta.lang);
    const body = !closed && code.length > 20000 ? esc(code).split("\n").map(l => '<span class="ln">' + l + "</span>").join("") : C.highlightHtml(code, meta.lang);
    return '<div class="mg-code' + (buf.length > 1 ? " mg-code-n" : "") + '"' + (meta.path ? ' data-path="' + esc(meta.path) + '"' : "") + ' data-lang="' + esc(meta.lang) + '">' +
      '<div class="mg-code-head"><span class="mg-code-name">' + (meta.path ? "<b>" + esc(meta.path) + "</b>" : "") + "<em>" + esc(label) + "</em></span>" +
      '<span class="mg-code-acts">' + (meta.path && closed ? '<button type="button" data-dl-code title="Descargar este archivo">⬇ Descargar</button>' : "") +
      '<button type="button" data-copy-code>Copiar</button></span></div>' +
      "<pre><code>" + body + "</code></pre></div>";
  }

  // Listas con sublistas: lo que va con sangría bajo un punto (texto, otra lista,
  // código, tabla) queda dentro de ese punto; la numeración respeta la escrita.
  const indent = l => l.replace(/\t/g, "    ").match(/^ */)[0].length;
  const unindent = (l, n) => { const t = l.replace(/^[\t ]+/, x => x.replace(/\t/g, "    ")); return t.slice(Math.min(n, indent(t))); };
  const LIST_DEPTH = 8;
  const itemText = l => l.replace(/^\s*(?:\d+[.)]|[-*+])\s+/, "").replace(/^\[( |x|X)\]\s+/, (_, x) => (x === " " ? "☐ " : "☑ "));
  function list(lines, i, opt, depth) {
    const base = indent(lines[i]), ordered = isOl(lines[i]), items = [];
    const mine = l => (ordered ? isOl(l) : isUl(l)) && Math.abs(indent(l) - base) < 2;
    const first = ordered ? Number(lines[i].match(/\d+/)[0]) : 1;
    while (i < lines.length && mine(lines[i])) {
      const head = [itemText(lines[i++])], rest = [];
      let pad = 0;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          let j = i; while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && !mine(lines[j]) && indent(lines[j]) >= base + 2) { rest.push(""); i = j; continue; }
          if (j < lines.length && mine(lines[j])) i = j; // puntos separados por una línea en blanco: la misma lista
          break;
        }
        if (indent(l) < base + 2) break;
        if (!pad) pad = indent(l);
        if (isFence(l)) { // bloque de código dentro del punto: entero, hasta su cierre
          rest.push(unindent(l, pad)); i++;
          while (i < lines.length) { const c = lines[i++]; rest.push(unindent(c, pad)); if (/^\s*```\s*$/.test(c)) break; }
          continue;
        }
        if (!rest.length && !isBlockStart(l)) head.push(l.trim()); else rest.push(unindent(l, pad));
        i++;
      }
      items.push("<li>" + head.map(t => inline(esc(t))).join("<br>") + (rest.length ? blocks(rest, opt, depth + 1) : "") + "</li>");
    }
    const tag = ordered ? "ol" : "ul";
    return { i, html: `<${tag}${ordered && first !== 1 ? ` start="${first}"` : ""}>` + items.join("") + `</${tag}>` };
  }

  function md(src, opt) { return blocks(String(src || "").replace(/\r\n/g, "\n").split("\n"), opt, 0); }

  function blocks(lines, opt, depth) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (isFence(line)) {
        const lang = line.replace(/^\s*```/, "").trim();
        const buf = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        const closed = i < lines.length || !!(opt && opt.final); // mientras escribe, el bloque aún no cierra
        i++;
        const sv = /^svg(\s|$)/i.test(lang) || /^(?:archivo|file)\s*:\s*\S+\.svg$/i.test(lang) || /\btitle\s*=\s*\S+\.svg$/i.test(lang);
        if (sv && window.MangoSVG && (!buf.length || /^\s*(<\?xml|<svg)/i.test(buf.join("\n")))) { out.push(window.MangoSVG.card(buf.join("\n"), closed)); continue; }
        const file = lang.match(/^(?:archivo|file)\s*:\s*(.+)$/i);
        if (file) { out.push(fileCard(file[1], buf.join("\n"), closed)); continue; }
        out.push(codeBlock(lang, buf, closed));
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) { const n = h[1].length + 1; out.push(`<h${n}>${inline(esc(h[2]))}</h${n}>`); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && isTableRow(lines[i])) { rows.push(cells(lines[i])); i++; }
        out.push('<div class="mg-table"><table><thead><tr>' + head.map(c => "<th>" + c + "</th>").join("") + "</tr></thead><tbody>" +
          rows.map(r => "<tr>" + r.map(c => "<td>" + c + "</td>").join("") + "</tr>").join("") + "</tbody></table></div>");
        continue;
      }
      if ((isUl(line) || isOl(line)) && depth < LIST_DEPTH) {
        const r = list(lines, i, opt, depth);
        out.push(r.html); i = r.i;
        continue;
      }
      if (isMath(line)) { // fórmula en su propio bloque (una o varias líneas)
        const dollar = /^\s*\$\$/.test(line), end = dollar ? "$$" : "\\]";
        const body = line.replace(/^\s*(\$\$|\\\[)/, "");
        const buf = [];
        let j = i, l = body, at = l.indexOf(end);
        while (at < 0 && j + 1 < lines.length && j - i < 60) { buf.push(l); l = lines[++j]; at = l.indexOf(end); }
        if (at >= 0) {
          buf.push(l.slice(0, at));
          const tail = l.slice(at + 2).trim();
          out.push('<div class="mg-math-row">' + math(esc(buf.join("\n").trim()), true) + (tail ? inline(esc(tail)) : "") + "</div>");
          i = j + 1;
          continue;
        }
        if (!(opt && opt.final)) break; // aún la está escribiendo
      }
      if (/^>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(inline(esc(lines[i].replace(/^>\s?/, "")))); i++; }
        out.push("<blockquote>" + buf.join("<br>") + "</blockquote>");
        continue;
      }
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { buf.push(lines[i]); i++; }
      out.push("<p>" + buf.map(l => inline(esc(l))).join("<br>") + "</p>");
    }
    return out.join("");
  }

    // Menú «⋯» de la tarjeta de archivo: Ver contenido · Abrir en el visor · Copiar.
  function closeFileMenus(except) {
    document.querySelectorAll(".mg-file-menu:not([hidden])").forEach(m => {
      if (m === except) return;
      m.hidden = true;
      const b = m.parentNode && m.parentNode.querySelector("[data-mg-more]");
      if (b) b.setAttribute("aria-expanded", "false");
    });
  }
  document.addEventListener("click", e => {
    const more = e.target.closest && e.target.closest("[data-mg-more]");
    if (more) {
      const menu = more.parentNode.querySelector(".mg-file-menu");
      const open = menu.hidden;
      closeFileMenus(menu);
      menu.hidden = !open;
      more.setAttribute("aria-expanded", open ? "true" : "false");
      return;
    }
    const act = e.target.closest && e.target.closest("[data-mg-act]");
    if (act) {
      const card = act.closest(".mg-file"), kind = act.dataset.mgAct;
      const code = card && card.querySelector("pre code");
      closeFileMenus(null);
      if (kind === "view") { const d = card && card.querySelector(".mg-file-src"); if (d) d.open = !d.open; }
      else if (kind === "visor") { if (window.MangoVisor && window.MangoVisor.openFile) window.MangoVisor.openFile(card.dataset.name); }
      else if (kind === "copy" && code) {
        const txt = code.textContent;
        const ok = () => { const b = card.querySelector("[data-mg-more]"); if (b) { b.textContent = "✓"; setTimeout(() => { b.textContent = "⋯"; }, 1400); } };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok, () => {});
      }
      return;
    }
    closeFileMenus(null);
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeFileMenus(null); });

window.MangoMD = { md, esc };
})();
