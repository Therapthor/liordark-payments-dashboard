// Manguito Pro — Manguito Code «en vivo»: junto a la conversación, un panel con
// Vista previa | Archivos | Código que se actualiza MIENTRAS la IA escribe
// (con una pausa de ~800 ms entre refrescos, sin parpadeo).
// NADA se ejecuta: la vista previa usa el mismo documento limpio del Visor
// (sin scripts, eventos ni frames) dentro de un <iframe sandbox> con srcdoc.
// «Abrir en pestaña» abre ese mismo documento limpio como página aparte.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ext = p => { const m = /\.([A-Za-z0-9]+)$/.exec(p || ""); return m ? m[1].toLowerCase() : ""; };
  const ICON = { js: "🟨", ts: "🟦", tsx: "🟦", jsx: "🟨", json: "🧾", html: "🌐", htm: "🌐", css: "🎨", py: "🐍", md: "📝", sh: "⌨️", sql: "🗄️", java: "☕", go: "🐹", rs: "🦀", php: "🐘", yml: "⚙️", yaml: "⚙️", svg: "🖼️" };
  const isHtml = p => /^(html?)$/.test(ext(p));
  const PAUSE = 800;

  let host = null, on = false;
  let files = [], writing = null;
  let tab = "preview", sel = null, userSel = false, mobTab = "chat";
  let timer = null, lastAt = 0, lastDoc = "", lastDocKey = "", lastTabUrl = null;

  const isMobile = () => window.matchMedia("(max-width: 860px)").matches;

  function mainHtml() {
    return files.find(f => /(^|\/)index\.html?$/i.test(f.path)) || files.find(f => isHtml(f.path)) || null;
  }
  function previewFile() {
    const s = files.find(f => f.path === sel);
    return s && isHtml(s.path) ? s : mainHtml();
  }
  function codeFile() {
    return files.find(f => f.path === sel) || null;
  }
  function pickSel() {
    if (!userSel || !files.some(f => f.path === sel)) {
      userSel = false;
      const w = writing && files.find(f => f.path === writing);
      const m = mainHtml();
      sel = (w || m || files[0] || {}).path || null;
    }
  }

  // ── Estado (En vivo / Escribiendo …) ──
  function paintStatus() {
    const st = $("mg-live-status");
    st.classList.toggle("writing", !!writing);
    st.classList.toggle("empty", !files.length && !writing);
    $("mg-live-status-txt").textContent = writing ? "Escribiendo " + writing + "…" : (files.length ? "En vivo · " + files.length + (files.length === 1 ? " archivo" : " archivos") : "Esperando tu proyecto");
    const n = $("mg-live-n");
    n.hidden = !files.length; n.textContent = String(files.length);
    $("mg-live-zip").disabled = !files.length;
    $("mg-live-tab").disabled = !previewFile();
  }

  // ── Vista previa con doble búfer: el nuevo se arma oculto y reemplaza al viejo al cargar ──
  function stage() {
    let s = $("mg-live-stage");
    if (!s) {
      $("mg-live-body").innerHTML = '<div class="mg-live-stage" id="mg-live-stage"></div>';
      s = $("mg-live-stage"); lastDoc = ""; lastDocKey = "";
    }
    return s;
  }
  function paintPreview() {
    const f = previewFile();
    const body = $("mg-live-body");
    if (!f) {
      body.innerHTML = '<div class="mg-live-empty"><b>👁️</b><p>Aquí verás tu página mientras la escribo.</p><small>Cuando haya un archivo HTML (index.html), aparece en vivo.</small></div>';
      lastDoc = ""; lastDocKey = "";
      return;
    }
    let built;
    try { built = window.MangoVisor.buildDoc(files, f); } catch { return; }
    if (built.html === lastDoc && $("mg-live-stage")) return;
    const s = stage();
    lastDoc = built.html;
    const fr = document.createElement("iframe");
    fr.setAttribute("sandbox", ""); // sin scripts, sin same-origin: solo se pinta
    fr.setAttribute("referrerpolicy", "no-referrer");
    fr.setAttribute("title", "Vista previa de " + f.path);
    fr.className = "mg-live-frame";
    let done = false;
    const swap = () => {
      if (done) return; done = true;
      fr.classList.add("on");
      for (const o of s.querySelectorAll(".mg-live-frame")) if (o !== fr) setTimeout(() => o.remove(), 180);
    };
    fr.addEventListener("load", swap);
    setTimeout(swap, 2500);
    fr.srcdoc = built.html;
    s.appendChild(fr);
    // No acumular marcos si llegan muchos seguidos.
    const all = s.querySelectorAll(".mg-live-frame");
    if (all.length > 3) for (let i = 0; i < all.length - 2; i++) all[i].remove();
  }

  // ── Archivos ──
  function treeHtml(node, depth) {
    return node.children.map(n => n.file
      ? `<button type="button" class="mg-tf-file d${Math.min(depth, 8)}${n.file.path === sel ? " on" : ""}" role="treeitem" data-lfile="${esc(n.file.path)}"><span aria-hidden="true">${ICON[ext(n.name)] || "📄"}</span><span>${esc(n.name)}</span>${n.file.path === writing ? '<em class="mg-live-pen">escribiendo…</em>' : ""}</button>`
      : `<div class="mg-tf-dir d${Math.min(depth, 8)}" role="group"><span aria-hidden="true">📂</span><span>${esc(n.name)}</span></div>${treeHtml(n, depth + 1)}`).join("");
  }
  function paintFiles() {
    $("mg-live-body").innerHTML = files.length
      ? '<div class="mg-live-tree" role="tree" aria-label="Archivos">' + treeHtml(window.MangoCode.buildTree(files), 0) + "</div>"
      : '<div class="mg-live-empty"><b>📁</b><p>Aún no hay archivos.</p><small>Pídele a Manguito Code que cree un proyecto y aquí aparecerán.</small></div>';
    lastDoc = ""; lastDocKey = "";
  }

  // ── Código ──
  function paintCode() {
    const f = codeFile(), C = window.MangoCode;
    const body = $("mg-live-body");
    if (!f) { body.innerHTML = '<div class="mg-live-empty"><b>&lt;/&gt;</b><p>Elige un archivo en «Archivos».</p></div>'; lastDoc = ""; lastDocKey = ""; return; }
    const key = f.path + ":" + f.code.length + ":" + (writing === f.path);
    if (key === lastDocKey && $("mg-live-code")) return;
    lastDocKey = key; lastDoc = "";
    const big = f.code.length > 20000 && writing === f.path;
    const html = big ? esc(f.code).split("\n").map(l => '<span class="ln">' + l + "</span>").join("") : C.highlightHtml(f.code, f.lang);
    const keep = $("mg-live-code") ? $("mg-live-code").scrollTop : 0;
    body.innerHTML =
      `<div class="mg-live-codehead"><button type="button" class="mg-ctool mg-live-back" data-l-back>← Archivos</button><span class="mg-fv-name" title="${esc(f.path)}">${esc(f.path)}</span>` +
      `<button type="button" class="mg-ctool" data-l-copy>Copiar</button><button type="button" class="mg-ctool" data-l-dl title="Descargar este archivo">⬇ <span>Archivo</span></button></div>` +
      `<div class="mg-live-code" id="mg-live-code"><div class="mg-code mg-code-n"><pre><code>${html}</code></pre></div></div>`;
    const sc = $("mg-live-code");
    if (writing === f.path) sc.scrollTop = sc.scrollHeight; else sc.scrollTop = keep;
  }

  function paintTabs() {
    for (const b of document.querySelectorAll("[data-lt]")) b.setAttribute("aria-selected", b.dataset.lt === tab ? "true" : "false");
    const mt = mobTab;
    for (const b of document.querySelectorAll("#mg-mobtabs [data-mt]")) b.setAttribute("aria-selected", b.dataset.mt === mt ? "true" : "false");
    document.body.dataset.mt = on && isMobile() ? mt : "";
  }

  function flush() {
    clearTimeout(timer); timer = null; lastAt = Date.now();
    if (!on) return;
    pickSel();
    paintStatus();
    if (tab === "preview") paintPreview();
    else if (tab === "files") paintFiles();
    else paintCode();
  }

  /** Llega la lista de archivos (también a medias, mientras se escribe). */
  function update(list, writingPath, now) {
    files = list || [];
    writing = writingPath || null;
    if (!on) return;
    paintStatus();
    if (now) { flush(); return; }
    if (timer) return;
    const wait = Math.max(0, PAUSE - (Date.now() - lastAt));
    timer = setTimeout(flush, wait);
  }

  function setActive(v) {
    on = !!v;
    if (!on) { clearTimeout(timer); timer = null; document.body.dataset.mt = ""; return; }
    paintTabs(); flush();
  }

  function setTab(t) {
    tab = t; lastDoc = ""; lastDocKey = "";
    if (isMobile()) mobTab = t === "preview" ? "preview" : "files";
    paintTabs(); flush();
  }
  function setMob(m) {
    mobTab = m;
    if (m === "preview") tab = "preview";
    else if (m === "files" && tab === "preview") tab = "files";
    lastDoc = ""; lastDocKey = "";
    paintTabs();
    if (m !== "chat") flush();
  }

  function openTab() {
    const f = previewFile();
    if (!f) return;
    let built;
    try { built = window.MangoVisor.buildDoc(files, f); } catch { host.toast("No se pudo preparar la vista previa."); return; }
    // Candado extra: la pestaña aparte no puede correr nada aunque algo se colara.
    const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; media-src data: blob:; style-src \'unsafe-inline\'; font-src data:">';
    const doc = /<head[^>]*>/i.test(built.html) ? built.html.replace(/<head[^>]*>/i, m => m + csp) : csp + built.html;
    const url = URL.createObjectURL(new Blob([doc], { type: "text/html;charset=utf-8" }));
    if (lastTabUrl) { const old = lastTabUrl; setTimeout(() => URL.revokeObjectURL(old), 60000); }
    lastTabUrl = url;
    const a = document.createElement("a");
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    document.body.appendChild(a); a.click(); a.remove();
  }

  function init(h) {
    host = h;
    document.querySelector(".mg-live-tabs").addEventListener("click", e => {
      const b = e.target.closest("[data-lt]");
      if (b) setTab(b.dataset.lt);
    });
    $("mg-mobtabs").addEventListener("click", e => {
      const b = e.target.closest("[data-mt]");
      if (b) setMob(b.dataset.mt);
    });
    $("mg-live-zip").addEventListener("click", () => host.downloadProject(files));
    $("mg-live-tab").addEventListener("click", openTab);
    $("mg-live-body").addEventListener("click", e => {
      const f = e.target.closest("[data-lfile]");
      if (f) { sel = f.dataset.lfile; userSel = true; tab = "code"; if (isMobile()) mobTab = "files"; lastDocKey = ""; paintTabs(); flush(); return; }
      if (e.target.closest("[data-l-back]")) { tab = "files"; paintTabs(); flush(); return; }
      const cur = codeFile();
      if (!cur) return;
      if (e.target.closest("[data-l-copy]")) host.copyText(cur.code);
      else if (e.target.closest("[data-l-dl]")) window.MangoCode.saveFile(cur);
    });
    window.addEventListener("resize", paintTabs);
  }

  window.MangoLive = { init, update, setActive, setMob };
})();
