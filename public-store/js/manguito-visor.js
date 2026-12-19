// Manguito Pro — Visor de proyectos (Chat y Manguito Code).
// Muestra los archivos con ruta que aparecen en la conversación: árbol,
// código y vista previa. NADA se ejecuta:
//  · HTML: se limpia con DOMParser (inerte), se le quitan scripts, eventos y
//    frames, y se muestra en <iframe sandbox="" srcdoc> (sin allow-scripts,
//    allow-same-origin ni allow-forms). El CSS del proyecto se incrusta como
//    «data:text/css» porque la CSP de /manguito/ no permite estilos en línea.
//  · Markdown: MangoMD (todo escapado). SVG: <img> con data:. JSON: texto.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ext = p => { const m = /\.([A-Za-z0-9]+)$/.exec(p || ""); return m ? m[1].toLowerCase() : ""; };
  const ICON = { js: "🟨", ts: "🟦", tsx: "🟦", jsx: "🟨", json: "🧾", html: "🌐", htm: "🌐", css: "🎨", py: "🐍", md: "📝", sh: "⌨️", sql: "🗄️", java: "☕", go: "🐹", rs: "🦀", php: "🐘", yml: "⚙️", yaml: "⚙️", svg: "🖼️" };
  const KIND = { html: "html", htm: "html", md: "md", markdown: "md", svg: "svg", json: "json" };
  const kindOf = p => KIND[ext(p)] || "";

  let host = null, files = [], sel = null, tab = "code", seen = "", mobileFile = false, lastFocus = null;
  const isMobile = () => window.matchMedia("(max-width: 820px)").matches;
  const sig = fs => fs.map(f => f.path + ":" + f.code.length).join("|");

  function b64(s) {
    const u = new TextEncoder().encode(s);
    let bin = "";
    for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const cssLink = css => "data:text/css;charset=utf-8;base64," + b64(css);
  const svgUri = code => (window.MangoSVG && window.MangoSVG.safeUri(code)) || ("data:image/svg+xml;charset=utf-8;base64," + b64(String(code).replace(/<script[\s\S]*?<\/script>|\son\w+\s*=/gi, "")));

  // ── Rutas relativas dentro del proyecto ──
  function findFile(base, ref) {
    let r = String(ref || "").trim().split(/[?#]/)[0];
    if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith("//")) return null;
    const parts = r.startsWith("/") ? [] : base.split("/").slice(0, -1);
    for (const p of r.split("/")) { if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p); }
    const full = parts.join("/");
    return files.find(f => f.path === full) || files.find(f => f.path.split("/").pop() === full.split("/").pop() && files.filter(g => g.path.split("/").pop() === full.split("/").pop()).length === 1) || null;
  }
  // url(x.svg) dentro de CSS → data: (solo imágenes SVG del proyecto)
  function cssWithAssets(css, base) {
    return String(css).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => {
      const f = findFile(base, u);
      return f && ext(f.path) === "svg" ? 'url("' + svgUri(f.code) + '")' : m;
    });
  }

  /** HTML del proyecto → documento seguro para srcdoc (sin scripts). */
  function buildPreviewDoc(file) {
    // Antes de analizar: fuera los on…= (el análisis posterior los revisa de nuevo).
    const src = String(file.code).replace(/(<[a-z][^>]*?[\s"'\/])on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "$1");
    const doc = new DOMParser().parseFromString(src, "text/html");
    let scripts = doc.querySelectorAll("script").length;
    doc.querySelectorAll("script, noscript, iframe, frame, frameset, object, embed, applet, base, meta[http-equiv], template").forEach(n => n.remove());
    // Hojas de estilo: <link> y <style> pasan a data: (la CSP no admite estilos en línea).
    doc.querySelectorAll("link").forEach(l => {
      const f = /stylesheet/i.test(l.getAttribute("rel") || "") ? findFile(file.path, l.getAttribute("href")) : null;
      if (f && ext(f.path) === "css") { l.setAttribute("href", cssLink(cssWithAssets(f.code, f.path))); l.removeAttribute("integrity"); l.removeAttribute("crossorigin"); }
      else l.remove();
    });
    doc.querySelectorAll("style").forEach(s => {
      const l = doc.createElement("link");
      l.setAttribute("rel", "stylesheet");
      l.setAttribute("href", cssLink(cssWithAssets(s.textContent, file.path)));
      s.replaceWith(l);
    });
    // style="…" tampoco se admite en línea: se pasa a una clase.
    let extra = "", n = 0;
    doc.querySelectorAll("[style]").forEach(el => {
      const cls = "mgs" + n++;
      extra += "." + cls + "{" + cssWithAssets(el.getAttribute("style"), file.path).replace(/[<>]/g, "") + "}\n";
      el.classList.add(cls); el.removeAttribute("style");
    });
    doc.querySelectorAll("*").forEach(el => {
      for (const a of [...el.attributes]) {
        const nm = a.name.toLowerCase(), v = a.value.trim();
        if (nm.startsWith("on")) el.removeAttribute(a.name);
        else if (nm === "srcdoc" || nm === "formaction" || nm === "ping") el.removeAttribute(a.name);
        else if (["href", "src", "action", "xlink:href", "poster", "data"].includes(nm)) {
          if (/^\s*(javascript|vbscript):/i.test(v)) { el.removeAttribute(a.name); continue; }
          if (nm === "src" && el.tagName === "IMG") {
            const f = findFile(file.path, v);
            if (f && ext(f.path) === "svg") el.setAttribute("src", svgUri(f.code));
            else if (!/^data:image\//i.test(v)) el.removeAttribute("src");
          } else if (nm === "href" && el.tagName === "A") el.removeAttribute("href");
          else if (nm !== "href" || el.tagName !== "LINK") { if (!/^#/.test(v) && !/^data:image\//i.test(v)) el.removeAttribute(a.name); }
        } else if (nm === "srcset") el.removeAttribute(a.name);
      }
    });
    const head = doc.head || doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
    const first = head.firstChild;
    const meta = doc.createElement("meta");
    meta.setAttribute("http-equiv", "Content-Security-Policy");
    meta.setAttribute("content", "default-src 'none'; style-src data:; img-src data:; font-src data:");
    head.insertBefore(meta, first);
    const base = doc.createElement("link");
    base.setAttribute("rel", "stylesheet");
    base.setAttribute("href", cssLink("html{background:#fff;color:#111;color-scheme:light}"));
    head.insertBefore(base, first);
    if (extra) { const l = doc.createElement("link"); l.setAttribute("rel", "stylesheet"); l.setAttribute("href", cssLink(extra)); head.appendChild(l); }
    return { html: "<!doctype html>" + doc.documentElement.outerHTML, scripts };
  }

  // ── Vista ──
  function treeHtml(node, depth) {
    return node.children.map(n => n.file
      ? `<button type="button" class="mg-tf-file d${Math.min(depth, 8)}${n.file.path === sel ? " on" : ""}" role="treeitem" data-vfile="${esc(n.file.path)}"${n.file.path === sel ? ' aria-current="true"' : ""}><span aria-hidden="true">${ICON[ext(n.name)] || "📄"}</span><span>${esc(n.name)}</span></button>`
      : `<div class="mg-tf-dir d${Math.min(depth, 8)}" role="group"><span aria-hidden="true">📂</span><span>${esc(n.name)}</span></div>${treeHtml(n, depth + 1)}`).join("");
  }
  function currentFile() { return files.find(f => f.path === sel) || null; }

  function renderTree() {
    const t = $("mg-visor-tree");
    t.innerHTML = files.length ? treeHtml(window.MangoCode.buildTree(files), 0)
      : '<p class="mg-files-empty">Aún no hay archivos. Cuando una respuesta traiga archivos con nombre (index.html, styles.css…), aparecerán aquí.</p>';
    $("mg-visor-zip").disabled = !files.length;
  }

  function renderPreview(f, box) {
    const k = kindOf(f.path);
    if (k === "html") {
      let built;
      try { built = buildPreviewDoc(f); } catch { box.innerHTML = '<p class="mg-files-empty">No se pudo preparar la vista previa.</p>'; return; }
      box.innerHTML = '<p class="mg-prev-note">🔒 Los scripts no se ejecutan en la vista previa.' + (built.scripts ? " Se quitaron " + built.scripts + "." : "") + "</p>";
      const fr = document.createElement("iframe");
      fr.setAttribute("sandbox", ""); // sin allow-scripts, allow-same-origin ni allow-forms
      fr.setAttribute("referrerpolicy", "no-referrer");
      fr.setAttribute("title", "Vista previa de " + f.path);
      fr.className = "mg-prev-frame";
      fr.srcdoc = built.html;
      box.appendChild(fr);
    } else if (k === "md") {
      box.innerHTML = '<div class="mg-prev-md mg-answer">' + window.MangoMD.md(f.code) + "</div>";
    } else if (k === "svg") {
      const su = window.MangoSVG && window.MangoSVG.safeUri(f.code);
      box.innerHTML = su ? '<div class="mg-prev-img mg-svg-stage"><img alt="' + esc(f.path) + '" src="' + su + '"></div>' : '<p class="mg-files-empty">El SVG tiene errores; mira la pestaña «Código».</p>';
    } else if (k === "json") {
      let txt = f.code, bad = false;
      try { txt = JSON.stringify(JSON.parse(f.code), null, 2); } catch { bad = true; }
      box.innerHTML = (bad ? '<p class="mg-prev-note">El JSON tiene errores; se muestra tal cual.</p>' : "") +
        '<div class="mg-code mg-code-n"><pre><code>' + window.MangoCode.highlightHtml(txt, "json") + "</code></pre></div>";
    } else {
      box.innerHTML = '<p class="mg-files-empty">Este tipo de archivo no tiene vista previa. Mira la pestaña «Código».</p>';
    }
  }

  function renderViewer() {
    const v = $("mg-visor-view"), f = currentFile();
    $("mg-visor").classList.toggle("show-file", mobileFile && !!f);
    if (!f) { v.innerHTML = '<p class="mg-files-empty">Elige un archivo del árbol.</p>'; return; }
    const can = !!kindOf(f.path);
    if (!can && tab === "preview") tab = "code";
    v.innerHTML =
      `<div class="mg-fv-head"><button type="button" class="mg-ctool mg-visor-back" data-v-back>← Archivos</button><span class="mg-fv-name" title="${esc(f.path)}">${esc(f.path)}</span></div>` +
      `<div class="mg-vtabs"><div class="mg-vtabset" role="tablist" aria-label="Vista">` +
      `<button type="button" role="tab" data-vtab="code" aria-selected="${tab === "code"}">Código</button>` +
      `<button type="button" role="tab" data-vtab="preview" aria-selected="${tab === "preview"}"${can ? "" : " disabled"}>Vista previa</button></div>` +
      `<span class="mg-vacts"><button type="button" class="mg-ctool" data-v-copy>Copiar</button><button type="button" class="mg-ctool" data-v-dl title="Descargar este archivo">⬇ <span>Archivo</span></button></span></div>` +
      `<div class="mg-visor-body" id="mg-visor-body"></div>`;
    const body = $("mg-visor-body");
    if (tab === "preview") renderPreview(f, body);
    else body.innerHTML = '<div class="mg-code mg-code-n"><pre><code>' + window.MangoCode.highlightHtml(f.code, f.lang) + "</code></pre></div>";
  }

  function render() { renderTree(); renderViewer(); }

  function pickDefault() {
    if (sel && files.some(f => f.path === sel)) return;
    const idx = files.find(f => /(^|\/)index\.html?$/i.test(f.path)) || files.find(f => kindOf(f.path) === "html") || files[0];
    sel = idx ? idx.path : null;
    tab = idx && kindOf(idx.path) ? "preview" : "code";
  }
  function select(path) {
    sel = path; mobileFile = true;
    tab = kindOf(path) ? "preview" : "code";
    render();
  }

  const isOpen = () => !$("mg-visor").hidden;
  function open() {
    if (host && host.closeFiles) host.closeFiles();
    lastFocus = document.activeElement;
    files = host.getFiles(); pickDefault(); seen = sig(files);
    mobileFile = false;
    $("mg-visor").hidden = false;
    $("mg-visor-btn").setAttribute("aria-expanded", "true");
    $("mg-visor-dot").hidden = true;
    render();
    $("mg-visor-close").focus({ preventScroll: true });
  }
  function close() {
    if (!isOpen()) return;
    $("mg-visor").hidden = true;
    $("mg-visor-btn").setAttribute("aria-expanded", "false");
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch { /* nada */ } }
  }

  /** Se llama cuando cambian los archivos de la conversación. */
  function update(fromResponse) {
    files = host.getFiles();
    const s = sig(files);
    if (isOpen()) {
      if (sel && !files.some(f => f.path === sel)) sel = null;
      pickDefault(); seen = s; render();
    } else if (fromResponse && files.length && s !== seen) {
      $("mg-visor-dot").hidden = false;
    } else if (!fromResponse) { seen = s; $("mg-visor-dot").hidden = true; }
  }

  function init(h) {
    host = h;
    $("mg-visor-btn").addEventListener("click", () => (isOpen() ? close() : open()));
    $("mg-visor-close").addEventListener("click", close);
    $("mg-visor-zip").addEventListener("click", () => host.downloadProject(files));
    $("mg-visor").addEventListener("click", e => {
      const f = e.target.closest("[data-vfile]");
      if (f) { select(f.dataset.vfile); return; }
      if (e.target.closest("[data-v-back]")) { mobileFile = false; renderViewer(); return; }
      const t = e.target.closest("[data-vtab]");
      if (t && !t.disabled) { tab = t.dataset.vtab; renderViewer(); return; }
      const cur = currentFile();
      if (!cur) return;
      if (e.target.closest("[data-v-copy]")) host.copyText(cur.code);
      else if (e.target.closest("[data-v-dl]")) window.MangoCode.saveFile(cur);
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && isOpen()) close(); });
    // Celular: deslizar desde el borde izquierdo hacia la derecha = volver / cerrar.
    let sx = null, sy = 0;
    const el = $("mg-visor");
    el.addEventListener("touchstart", e => { const t = e.touches[0]; sx = t.clientX <= 36 ? t.clientX : null; sy = t.clientY; }, { passive: true });
    el.addEventListener("touchend", e => {
      if (sx == null) return;
      const t = e.changedTouches[0];
      if (t.clientX - sx > 70 && Math.abs(t.clientY - sy) < 60) { if (isMobile() && mobileFile) { mobileFile = false; renderViewer(); } else close(); }
      sx = null;
    }, { passive: true });
  }

  /** Abre el visor en un archivo por nombre (tarjeta «Abrir en el visor»). */
  function openFile(name) {
    const all = host.getFiles(), n = String(name || "");
    const f = all.find(x => x.path === n) || all.find(x => x.path.split("/").pop() === n.split("/").pop());
    if (!f) { if (host.toast) host.toast("Ese archivo no tiene vista en el visor."); return; }
    if (!isOpen()) open();
    select(f.path);
  }
  /** Documento seguro (sin scripts) de un HTML del proyecto, para el panel en vivo. */
  function buildDoc(list, file) {
    const keep = files;
    files = list;
    try { return buildPreviewDoc(file); } finally { files = keep; }
  }

  window.MangoVisor = { init, update, close, open, openFile, buildDoc };
})();
