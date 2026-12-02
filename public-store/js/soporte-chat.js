// Soporte de liordark.com: chat con IA o, en «modo WhatsApp» (Configuración › Soporte IA), directo
// al WhatsApp del negocio con el celular del cliente en el mensaje. Funciona con o sin sesión.
//   window.LiordarkSupport.open(tema?)   tema: general | nosub | login | tienda | codigos | pago | monto
// Cualquier elemento con data-support="tema" también lo abre.
// Servidor: routes/support-ai.routes.ts (/api/store/support-ai). Las respuestas de la IA llegan en
// streaming; si una persona del panel responde, el chat lo consulta cada ~3 s.
// Imágenes: 📎, pegar (Ctrl+V / «Pegar» en el celular) o arrastrar y soltar; solo imágenes.
// El mismo archivo sirve al portal de mayoristas (mayorista.liordark.com): se configura con
// atributos data-* de la etiqueta <script> o con window.LIORDARK_SUPPORT:
//   data-api="/api/wholesaler/support-ai"  data-key="ld_support_chat_w"  data-title="Mensaje directo a Manguito"
//   data-launcher="💬 Mensaje a Manguito"  data-manual="1" (el botón flotante se muestra con LiordarkSupport.showLauncher())
(function () {
  "use strict";
  const SCRIPT = document.currentScript;
  const DS = (SCRIPT && SCRIPT.dataset) || {};
  const OPT = Object.assign({}, window.LIORDARK_SUPPORT || {});
  const cfg = (k, def) => (OPT[k] != null ? OPT[k] : DS[k] != null && DS[k] !== "" ? DS[k] : def);
  const API = cfg("api", "/api/store/support-ai");
  const LS_KEY = cfg("key", "ld_support_chat");
  const TITLE = cfg("title", "Soporte Liordark");
  const SUBTITLE = cfg("sub", "Asistente con IA");
  const LAUNCHER_TXT = cfg("launcher", "💬 Soporte");
  const WHO_BOT = cfg("whoBot", "🥭 Asistente");
  const WHO_ADMIN = cfg("whoAdmin", "👤 Equipo Liordark");
  const MANUAL = !!cfg("manual", "");
  const POLL_MS = 3000, POLL_HIDDEN_MS = 12000;
  const MAX_IMG_BYTES = 350 * 1024;   // objetivo al comprimir (el servidor acepta hasta 700 KB; nginx ~1 MB)
  const MAX_SEND_BYTES = 690 * 1024;
  const MAX_PENDING = 6;              // el servidor igual limita a 6 por chat
  const IMG_EXT = /\.(jpe?g|png|webp|gif|heic|heif|bmp|avif)$/i;
  let uploading = 0;
  let root = null, st = null, launcher = null, pollTimer = null, sending = false, topicNow = "general";
  let pending = []; // imágenes subidas que aún no se envían: { id, url }
  const seen = new Set();

  const LS = (() => { try { return window.localStorage; } catch { return null; } })();
  const lsGet = k => { try { return LS && LS.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { if (LS) { v == null ? LS.removeItem(k) : LS.setItem(k, v); } } catch { /* sin almacenamiento */ } };

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // **negrita** y saltos de línea, nada más (todo lo demás sale como texto).
  const fmt = t => esc(t).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");

  async function api(method, path, body) {
    const opts = { method, credentials: "same-origin", headers: {} };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    const res = await fetch(API + path, opts);
    let data = {};
    try { data = await res.json(); } catch { /* sin cuerpo */ }
    if (!res.ok) { const e = new Error(data.message || "No se pudo completar."); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  // ── Ventana ──
  function build() {
    root = document.createElement("div");
    root.className = "sc-root"; root.hidden = true;
    root.innerHTML = `
      <section class="sc-win" role="dialog" aria-modal="true" aria-label="Soporte">
        <header class="sc-head">
          <div class="sc-avatar" aria-hidden="true">🥭</div>
          <div class="sc-title"><b id="sc-ttl"></b><span id="sc-sub"></span></div>
          <button class="sc-x" id="sc-close" type="button" aria-label="Cerrar">✕</button>
        </header>
        <div class="sc-msgs" id="sc-msgs" aria-live="polite"></div>
        <div class="sc-bar" id="sc-bar"><button class="sc-pill" id="sc-human" type="button">🙋 Hablar con una persona</button></div>
        <div class="sc-prev" id="sc-prev" hidden></div>
        <form class="sc-form" id="sc-form">
          <button class="sc-ico" id="sc-attach" type="button" aria-label="Adjuntar captura" title="Adjuntar captura">📎</button>
          <input type="file" id="sc-file" accept="image/*" multiple hidden>
          <textarea id="sc-text" rows="1" maxlength="1500" placeholder="Escribe tu mensaje…" enterkeyhint="send"></textarea>
          <button class="sc-send" id="sc-send" type="submit" aria-label="Enviar">➤</button>
        </form>
        <div class="sc-drop" id="sc-drop" hidden>📷 Suelta la imagen aquí</div>
        <div class="sc-end" id="sc-end" hidden><p id="sc-end-msg"></p><button class="sc-go sc-wide" id="sc-new" type="button">Abrir un chat nuevo</button></div>
      </section>`;
    document.body.appendChild(root);
    const $ = id => root.querySelector("#" + id);
    $("sc-ttl").textContent = TITLE; $("sc-sub").textContent = SUBTITLE;
    root.firstElementChild.setAttribute("aria-label", TITLE);
    $("sc-close").addEventListener("click", hide);
    root.addEventListener("click", e => { if (e.target === root && window.innerWidth < 640) hide(); });
    $("sc-form").addEventListener("submit", e => { e.preventDefault(); send(); });
    // Enter envía; Shift+Enter hace salto de línea (y no se envía a media composición de teclado).
    $("sc-text").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); } });
    // Pegar (Ctrl+V, o mantener presionado › Pegar en el celular) y arrastrar y soltar.
    root.addEventListener("paste", onPaste);
    const win = root.firstElementChild; let dragDepth = 0;
    const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    const dropOff = () => { dragDepth = 0; $("sc-drop").hidden = true; };
    win.addEventListener("dragenter", e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; if (st && st.status !== "closed") $("sc-drop").hidden = false; });
    win.addEventListener("dragover", e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    win.addEventListener("dragleave", e => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropOff(); });
    win.addEventListener("drop", e => { if (!hasFiles(e)) return; e.preventDefault(); dropOff(); addFiles(e.dataTransfer.files); });
    $("sc-text").addEventListener("input", autosize);
    $("sc-attach").addEventListener("click", () => $("sc-file").click());
    $("sc-file").addEventListener("change", e => { const f = e.target.files; addFiles(f); e.target.value = ""; });
    $("sc-human").addEventListener("click", askHuman);
    $("sc-new").addEventListener("click", () => start(topicNow, true));
    $("sc-prev").addEventListener("click", e => { const b = e.target.closest("[data-rm]"); if (b) { pending = pending.filter(p => p.id !== b.dataset.rm); renderPrev(); } });
    $("sc-msgs").addEventListener("click", e => {
      const img = e.target.closest(".sc-m img");
      if (img) { zoom(img.src); return; }
      const go = e.target.closest("[data-goto]");
      if (go) { hide(); if (window.LiordarkStore && window.LiordarkStore.goto) window.LiordarkStore.goto(go.dataset.goto); else location.hash = "#" + go.dataset.goto; }
    });
    if (window.visualViewport) window.visualViewport.addEventListener("resize", () => { if (window.innerWidth < 640 && root && !root.hidden) root.firstElementChild.style.height = window.visualViewport.height + "px"; });
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      const z = document.querySelector(".sc-zoom");
      if (z) { z.remove(); return; }
      if (root && !root.hidden) hide();
    });
  }
  // Imagen en grande dentro de la página (toca para cerrar).
  function zoom(src) {
    const z = document.createElement("div"); z.className = "sc-zoom"; z.setAttribute("role", "dialog"); z.setAttribute("aria-label", "Imagen ampliada");
    z.innerHTML = `<img alt="Imagen ampliada"><button type="button" class="sc-zoom-x" aria-label="Cerrar">✕</button>`;
    z.firstChild.src = src; z.addEventListener("click", () => z.remove()); document.body.appendChild(z);
  }
  const q = id => root.querySelector("#" + id);
  function autosize() { const t = q("sc-text"); t.style.height = "auto"; t.style.height = Math.min(110, t.scrollHeight) + "px"; }

  function show() { if (!root) build(); root.hidden = false; document.documentElement.style.overflow = window.innerWidth < 640 ? "hidden" : ""; setUnread(false); schedulePoll(); setTimeout(() => q("sc-text").focus(), 50); }
  function hide() { if (!root) return; if (st && st.status === "closed") st.stale = true; root.hidden = true; document.documentElement.style.overflow = ""; schedulePoll(); }
  const isOpen = () => root && !root.hidden;

  // ── Pintar ──
  function scrollDown() { const m = q("sc-msgs"); m.scrollTop = m.scrollHeight; }
  function bubble(kind, html, who) {
    const d = document.createElement("div");
    d.className = "sc-m " + kind;
    d.innerHTML = (who ? `<span class="sc-who">${who}</span>` : "") + `<p>${html}</p>`;
    q("sc-msgs").appendChild(d); scrollDown(); return d;
  }
  function addMessage(m) {
    if (m.id && seen.has(m.id)) return null;
    if (m.id) seen.add(m.id);
    let el;
    if (m.role === "customer") { el = bubble("me", fmt(m.text)); attachImages(el, m.images); }
    else if (m.role === "assistant") { el = bubble("bot", fmt(m.text), WHO_BOT); attachImages(el, m.images); }
    else if (m.role === "admin") { el = bubble("admin", fmt(m.text), WHO_ADMIN); attachImages(el, m.images); }
    else if (m.role === "system") el = bubble("sys", fmt(m.text));
    else if (m.role === "action" && m.card) addCard(m.card);
    else if (m.role === "action" && m.goto) addGo(m.goto);
    if (m.id) st.last = Math.max(st.last || 0, m.id);
    return el;
  }
  // Imágenes de un mensaje (del cliente o de la persona del panel), arriba del texto.
  function attachImages(el, images) {
    const p = el.querySelector("p");
    (images || []).forEach(i => {
      if (i.url) { const im = document.createElement("img"); im.src = i.url; im.alt = "Imagen del chat"; im.loading = "lazy"; el.insertBefore(im, p); im.addEventListener("load", scrollDown, { once: true }); }
      else el.insertBefore(Object.assign(document.createElement("span"), { className: "sc-who", textContent: "📷 (imagen eliminada)" }), p);
    });
    if (p && !p.textContent.trim() && (images || []).length) p.remove();
  }
  function addGo(goto) {
    const d = document.createElement("div");
    d.className = "sc-act";
    d.innerHTML = `<button class="sc-go" type="button" data-goto="${esc(goto)}">🔑 Abrir Códigos</button>`;
    q("sc-msgs").appendChild(d); scrollDown();
  }
  // ── Cuadros que pone el asistente: código, renovar, comprar ──
  // Todo dato va escapado o como texto; los botones solo llevan a la tienda.
  function addCard(c) {
    if (!c || !c.type) return;
    const d = document.createElement("div");
    d.className = "sc-card sc-card-" + c.type;
    const S = window.LiordarkStore;
    if (c.type === "code") {
      d.innerHTML = `<div class="sc-card-h"><span class="sc-card-ic">🔑</span><div><b>Código de ${esc(c.platform)}</b><small>${esc(c.email)}</small></div></div>
        <div class="sc-code-box"><div class="sc-code-v" hidden></div><div class="sc-code-st"><span class="sc-spin"></span> Buscando tu código…</div></div>
        <div class="sc-card-row"><button class="sc-card-btn" type="button" data-copy hidden>📋 Copiar código</button><a class="sc-card-link" href="/codigo/${encodeURIComponent(c.token)}?from=tienda" target="_blank" rel="noopener">Ver en pantalla completa ↗</a></div>`;
    } else if (c.type === "renew") {
      d.innerHTML = `<div class="sc-card-h"><span class="sc-card-ic">🔄</span><div><b>Renueva tu ${esc(c.title)}</b><small>${esc(c.email)}</small></div></div>
        <button class="sc-card-cta" type="button">Renovar ahora</button>`;
      d.querySelector(".sc-card-cta").addEventListener("click", () => { hide(); if (S && S.showAccount) S.showAccount(c.platform, c.email, { renew: true }); else location.assign("/"); });
    } else if (c.type === "login") {
      d.innerHTML = `<div class="sc-card-h"><span class="sc-card-ic">👤</span><div><b>Ingresa a tu cuenta</b><small>Con tu correo y un código de 4 dígitos. Al entrar, este chat sigue.</small></div></div>
        <button class="sc-card-cta" type="button">Ingresar a mi cuenta</button>`;
      d.querySelector(".sc-card-cta").addEventListener("click", () => { hide(); if (S && S.login) S.login(); else location.assign("/"); });
    } else if (c.type === "buy") {
      d.innerHTML = `<div class="sc-card-h">${c.image ? `<img class="sc-card-img" alt="">` : `<span class="sc-card-ic">🛒</span>`}<div><b>${esc(c.title)}</b><small>Cuenta nueva · <strong>S/ ${esc(c.price)}</strong></small></div></div>
        <button class="sc-card-cta" type="button">Comprar ahora</button>`;
      const img = d.querySelector(".sc-card-img");
      if (img) { img.src = c.image; img.addEventListener("error", () => { img.replaceWith(Object.assign(document.createElement("span"), { className: "sc-card-ic", textContent: "🛒" })); }); }
      d.querySelector(".sc-card-cta").addEventListener("click", () => {
        hide();
        if (S && S.goto) { S.goto("catalog"); if (S.openProductDetail) S.openProductDetail({ kind: "platform", id: c.platform }); } else location.assign("/");
      });
    } else return;
    q("sc-msgs").appendChild(d); scrollDown();
    if (c.type === "code") watchCode(d, c.token, c.platform);
  }

  // Lee el estado de la búsqueda del código (la misma que la página /codigo/…):
  // el servidor busca solo; aquí solo se pregunta cada 3 s y se muestra al llegar.
  function watchCode(card, token, platform) {
    const stEl = card.querySelector(".sc-code-st"), val = card.querySelector(".sc-code-v"), copy = card.querySelector("[data-copy]");
    let totp = false;
    const show = (v) => { val.textContent = v; val.hidden = false; copy.hidden = false; card.classList.add("got"); };
    const say = (html) => { stEl.innerHTML = html; };
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(val.textContent); copy.textContent = "✓ Copiado"; } catch { copy.textContent = "Mantén presionado el código para copiarlo"; }
      setTimeout(() => { copy.textContent = "📋 Copiar código"; }, 1800);
    });
    const tick = async () => {
      if (!card.isConnected) return;
      if (document.hidden) { setTimeout(tick, 4000); return; }
      let res, d = {};
      try {
        res = await fetch("/api/code-link/" + encodeURIComponent(token) + "/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        d = await res.json().catch(() => ({}));
      } catch { setTimeout(tick, 5000); return; }
      if (!card.isConnected) return;
      if (res.status === 410 || res.status === 404) {
        if (totp || !card.classList.contains("got")) { val.hidden = true; copy.hidden = true; card.classList.remove("got"); card.classList.add("off"); say("⌛ Esta búsqueda ya terminó. Si aún lo necesitas, pídeme otro código."); }
        return;
      }
      if (!res.ok) { setTimeout(tick, 5000); return; }
      if (d.status === "totp" && d.value) {
        totp = true; show(d.value);
        const secs = Math.max(1, Number(d.secondsRemaining) || 30);
        say(`Código de verificación · cambia en ${secs} s`);
        setTimeout(tick, secs * 1000 + 600); return;
      }
      if (d.status === "found" && d.kind !== "link" && d.value) {
        show(d.value); say(`✅ Llegó tu código${d.receivedAtLima ? " · " + esc(d.receivedAtLima) : ""}. Escríbelo en ${esc(platform)}.`); return;
      }
      if (d.status === "found") { card.classList.add("got"); card.querySelector(".sc-card-link").classList.add("hot"); say("✅ Llegó como <b>enlace</b>: ábrelo en pantalla completa 👇"); return; }
      if (d.status === "advisor") { card.classList.add("off"); say("Este código lo entrega una persona del equipo. Escríbeme «persona» y te paso con alguien."); return; }
      say('<span class="sc-spin"></span> Buscando tu código… suele tardar 1 a 2 min');
      setTimeout(tick, 3000);
    };
    tick();
  }

  function typing(on) {
    let t = q("sc-msgs").querySelector(".sc-typing");
    if (on && !t) { t = document.createElement("div"); t.className = "sc-typing"; t.innerHTML = "<i></i><i></i><i></i>"; q("sc-msgs").appendChild(t); scrollDown(); }
    if (!on && t) t.remove();
  }
  function renderPrev() {
    const p = q("sc-prev");
    p.hidden = !pending.length && !uploading;
    p.innerHTML = pending.map(i => `<div><img src="${esc(i.url)}" alt="Captura lista"><button type="button" data-rm="${esc(i.id)}" aria-label="Quitar">✕</button></div>`).join("") + (uploading ? `<div class="sc-up" aria-label="Subiendo"><span class="sc-spin"></span></div>` : "");
  }
  function applyStatus(status, reason) {
    st.status = status;
    const sub = q("sc-sub");
    const closed = status === "closed";
    sub.textContent = closed ? "Chat cerrado" : status === "waiting" ? "Esperando a una persona…" : status === "human" ? "Te atiende una persona" : SUBTITLE;
    q("sc-form").hidden = closed;
    q("sc-bar").hidden = closed || status !== "active";
    q("sc-end").hidden = !closed;
    if (closed) {
      q("sc-end-msg").textContent = reason === "abuse" ? "Este chat se cerró. Podrás abrir otro en unos 30 minutos." : "Este chat terminó. Si necesitas algo más, abre uno nuevo.";
      q("sc-new").disabled = reason === "abuse";
      typing(false);
    }
  }
  function renderAll(view) {
    q("sc-msgs").innerHTML = ""; seen.clear(); st.last = 0;
    view.messages.forEach(addMessage);
    applyStatus(view.status, view.closeReason);
    q("sc-attach").hidden = false;
  }

  // ── Iniciar / retomar ──
  async function start(topic, forceNew) {
    topicNow = topic || "general";
    try {
      if (!forceNew) {
        const chat = lsGet(LS_KEY) || "";
        const s = await api("GET", "/status" + (chat ? "?chat=" + encodeURIComponent(chat) : ""));
        st = { token: s.chat ? s.chat.token : null, last: 0, status: "active" };
        if (s.chat) { lsSet(LS_KEY, s.chat.token); renderAll(s.chat); if (s.chat.status !== "closed" || !forceNew) return; }
        else if (s.cooldownMs > 0) { st.token = null; plainNotice(`Cerramos tu último chat por mal uso. Podrás abrir otro en ${Math.max(1, Math.ceil(s.cooldownMs / 60000))} min. 🙏`); return; }
      }
      const prev = lsGet(LS_KEY);
      const v = await api("POST", "/start", { topic: topicNow, chat: forceNew ? "" : prev || "" });
      st = { token: v.token, last: 0, status: v.status };
      lsSet(LS_KEY, v.token);
      renderAll(v);
    } catch (err) {
      st = st || { token: null, last: 0, status: "closed" };
      plainNotice(err.message || "No se pudo abrir el chat.");
    }
  }
  function plainNotice(text) {
    q("sc-msgs").innerHTML = ""; bubble("sys", esc(text));
    q("sc-form").hidden = true; q("sc-bar").hidden = true; q("sc-end").hidden = true;
  }

  // ── Enviar ──
  async function send() {
    if (sending || !st || !st.token || st.status === "closed") return;
    if (uploading) { bubble("sys", "Espera un momento: se está subiendo la imagen…"); return; }
    const t = q("sc-text");
    const text = t.value.trim();
    const imgs = pending.slice();
    if (!text && !imgs.length) return;
    sending = true; q("sc-send").disabled = true; t.value = ""; autosize(); pending = []; renderPrev();
    // El mensaje del cliente se pinta al instante; el id real llega con «saved».
    const el = bubble("me", fmt(text));
    attachImages(el, imgs);
    let cur = null, errMsg = "", needRefresh = false;
    try {
      const res = await fetch(`${API}/chats/${st.token}/message`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, images: imgs.map(i => i.id) }) });
      if (!res.ok || !(res.headers.get("content-type") || "").includes("ndjson")) {
        let d = {}; try { d = await res.json(); } catch { /* vacío */ }
        el.remove();
        if (d.closed) { await refresh(); return; }
        errMsg = d.message || "No se pudo enviar."; t.value = text; autosize(); pending = imgs; renderPrev(); // el texto no se pierde
        if (res.status === 401) errMsg = d.message || "Inicia sesión otra vez.";
        bubble("sys", esc(errMsg));
        return;
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
      const handle = ev => {
        if (ev.type === "saved") { if (ev.role === "customer") seen.add(ev.id); else { seen.add(ev.id); cur = null; } st.last = Math.max(st.last, ev.id); }
        else if (ev.type === "typing") { if (!cur) typing(true); }
        else if (ev.type === "text") { typing(false); if (!cur) cur = bubble("bot", "", WHO_BOT); cur.dataset.raw = (cur.dataset.raw || "") + ev.text; cur.querySelector("p").innerHTML = fmt(cur.dataset.raw); scrollDown(); }
        else if (ev.type === "bubble_end") { cur = null; }
        else if (ev.type === "action") { if (ev.card) addCard(ev.card); else if (ev.goto) addGo(ev.goto); if (ev.id) seen.add(ev.id); }
        else if (ev.type === "status") { applyStatus(ev.status, ev.reason === "abuse" ? "abuse" : ""); if (ev.status === "waiting" || ev.status === "closed") needRefresh = true; }
        else if (ev.type === "error") bubble("sys", esc(ev.message));
      };
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { try { handle(JSON.parse(line)); } catch { /* línea rota */ } } }
      }
    } catch { bubble("sys", "Se cortó la conexión. Revisa tu internet; tu mensaje quedó guardado."); }
    finally {
      typing(false); sending = false; q("sc-send").disabled = false;
      if (needRefresh) await refresh(true); // trae el aviso de «esperando a una persona» / cierre sin esperar al sondeo
      if (isOpen() && st.status !== "closed") q("sc-text").focus();
    }
  }

  // Trae lo que falta (respuestas de la persona del panel, avisos de cierre).
  // full = desde el principio (los avisos del sistema pueden tener un número menor que la última respuesta; `seen` evita repetir).
  async function refresh(full) {
    if (!st || !st.token || sending) return;
    try {
      const v = await api("GET", `/chats/${st.token}?after=${full ? 0 : st.last || 0}`);
      const fresh = v.messages.filter(m => !seen.has(m.id));
      fresh.forEach(addMessage);
      if (fresh.some(m => m.role === "admin" || m.role === "system") && !isOpen()) setUnread(true);
      if (v.status !== st.status || (v.status === "closed" && q("sc-end").hidden)) applyStatus(v.status, v.closeReason);
    } catch (err) {
      if (err.status === 401 || err.status === 404) { st.status = "closed"; lsSet(LS_KEY, null); }
    }
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    const live = st && st.token && st.status !== "closed";
    if (!live) return;
    pollTimer = setTimeout(async () => { await refresh(); schedulePoll(); }, isOpen() ? POLL_MS : POLL_HIDDEN_MS);
  }
  function setUnread(on) { if (!launcher) return; let d = launcher.querySelector(".sc-dot"); if (on && !d) { d = document.createElement("span"); d.className = "sc-dot"; launcher.appendChild(d); } if (!on && d) d.remove(); }

  async function askHuman() {
    if (!st || !st.token || sending || st.status !== "active") return;
    q("sc-human").disabled = true;
    try { const v = await api("POST", `/chats/${st.token}/handoff`, { after: st.last || 0 }); v.messages.forEach(addMessage); applyStatus(v.status, v.closeReason); }
    catch (err) { bubble("sys", esc(err.message)); }
    q("sc-human").disabled = false;
  }

  // ── Imágenes: se achican en el navegador (≤ ~350 KB) y se suben una por una ──
  async function shrink(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
    if (!bmp) throw new Error(/hei[cf]/i.test(file.type + " " + file.name) ? "Tu navegador no puede leer fotos HEIC. Envíala como JPG o toma una captura de pantalla." : "No se pudo leer esa imagen.");
    let max = 1400, quality = 0.82, blob = null;
    for (let i = 0; i < 8; i++) {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      blob = await new Promise(r => c.toBlob(r, "image/jpeg", quality));
      if (blob && blob.size <= MAX_IMG_BYTES) return blob;
      quality = Math.max(0.5, quality - 0.1); max = Math.round(max * 0.8);
    }
    if (blob && blob.size <= MAX_SEND_BYTES) return blob;
    throw new Error("La imagen es muy pesada.");
  }
  const isImageFile = f => /^image\//i.test(f.type || "") || (!f.type && IMG_EXT.test(f.name || ""));
  // Archivos que llegan por 📎, pegar o arrastrar: solo imágenes; lo demás se avisa y no se sube.
  async function addFiles(list) {
    const files = Array.from(list || []);
    if (!files.length) return;
    if (!st || !st.token || st.status === "closed") { bubble("sys", "Abre un chat para enviar imágenes."); return; }
    const imgs = files.filter(isImageFile);
    if (imgs.length < files.length) bubble("sys", imgs.length ? "Solo puedes enviar imágenes (JPG, PNG o WebP): los otros archivos no se subieron." : "Solo puedes enviar imágenes (JPG, PNG o WebP). Ese archivo no se subió.");
    for (const f of imgs) {
      if (pending.length + uploading >= MAX_PENDING) { bubble("sys", `Máximo ${MAX_PENDING} imágenes por mensaje.`); break; }
      uploading++; renderPrev(); q("sc-attach").disabled = true;
      try {
        const blob = await shrink(f);
        const fd = new FormData(); fd.append("image", blob, "captura.jpg");
        const r = await api("POST", `/chats/${st.token}/upload`, fd);
        pending.push({ id: r.id, url: URL.createObjectURL(blob) });
      } catch (err) { bubble("sys", esc(err.message || "No se pudo subir la imagen.")); }
      uploading--; renderPrev(); q("sc-attach").disabled = uploading > 0;
    }
  }
  function onPaste(e) {
    const cd = e.clipboardData; if (!cd) return;
    const files = Array.from(cd.files || []);
    if (!files.length) { // algunos navegadores solo traen items
      for (const it of Array.from(cd.items || [])) if (it.kind === "file") { const f = it.getAsFile(); if (f) files.push(f); }
    }
    if (!files.length) return; // texto normal: se pega como siempre
    e.preventDefault();
    addFiles(files);
  }

  // ── Modo WhatsApp (soporte web en pausa; se cambia en el panel) ──
  // Con sesión: abre WhatsApp con su celular ya escrito. Sin sesión: pide el
  // celular primero (así se le identifica aunque no recuerde su PIN ni tenga correo).
  const WA_DEFAULT = "51963081436";
  const TOPIC_TXT = { general: "", nosub: "No veo mi suscripción", login: "No puedo ingresar a mi cuenta", tienda: "No puedo ingresar a mi cuenta",
    codigos: "Ayuda con mis códigos", pago: "Ayuda con mi pago", monto: "Envié un monto distinto" };
  let modeInfo = null;
  async function getMode() {
    try { modeInfo = await api("GET", "/mode"); } catch { if (!modeInfo) modeInfo = { mode: "whatsapp", whatsapp: WA_DEFAULT, phone: "" }; }
    return modeInfo;
  }
  const fmtPhone = d => d.replace(/^(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3");
  function waGo(m, topic, phone) {
    const lines = [m.kind === "wholesaler" ? `Hola Manguito 🥭 Soy mayorista${m.name ? " " + m.name : ""}. Necesito soporte.` : "Hola Manguito 🥭 Necesito soporte."];
    const t = TOPIC_TXT[topic] || "";
    if (t) lines.push("Tema: " + t);
    lines.push("Mi número: " + fmtPhone(phone) + (m.phone ? "" : " (no pude ingresar a mi cuenta)"));
    const url = "https://wa.me/" + (m.whatsapp || WA_DEFAULT) + "?text=" + encodeURIComponent(lines.join("\n"));
    const w = window.open(url, "_blank", "noopener");
    if (!w) location.href = url;
  }
  function askPhone(m, topic) {
    let box = document.getElementById("sc-wa-ask");
    if (box) box.remove();
    box = document.createElement("div");
    box.id = "sc-wa-ask"; box.className = "sc-wa-back";
    box.innerHTML = `<div class="sc-wa-card" role="dialog" aria-modal="true" aria-labelledby="sc-wa-t">
      <button type="button" class="sc-wa-x" aria-label="Cerrar">✕</button>
      <div class="sc-wa-ic">💬</div>
      <h3 id="sc-wa-t">Soporte por WhatsApp</h3>
      <p>Escribe tu número de celular para identificarte al toque.</p>
      <input type="tel" inputmode="numeric" maxlength="12" placeholder="9XX XXX XXX" autocomplete="tel">
      <p class="sc-wa-err" hidden>Escribe tu celular de 9 dígitos (empieza con 9).</p>
      <button type="button" class="sc-wa-go">Abrir WhatsApp</button>
    </div>`;
    document.body.appendChild(box);
    const inp = box.querySelector("input"), err = box.querySelector(".sc-wa-err");
    const close = () => box.remove();
    box.addEventListener("click", e => { if (e.target === box || e.target.closest(".sc-wa-x")) close(); });
    const go = () => {
      const d = inp.value.replace(/\D/g, "").slice(-9);
      if (!/^9\d{8}$/.test(d)) { err.hidden = false; inp.focus(); return; }
      close(); waGo(m, topic, d);
    };
    box.querySelector(".sc-wa-go").addEventListener("click", go);
    inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); go(); } if (e.key === "Escape") close(); });
    setTimeout(() => inp.focus(), 50);
  }

  // En modo WhatsApp los textos de los botones lo dicen claro.
  function applyWaLabels() {
    if (launcher) launcher.textContent = "💬 WhatsApp";
    const b = document.getElementById("sp-chat-open");
    if (b) b.textContent = "💬 Escríbenos por WhatsApp";
    const p = document.querySelector(".sp-chat-txt p");
    if (p) p.textContent = "Te atendemos por WhatsApp. Al tocar el botón se abre con tu número ya escrito para identificarte al toque.";
    document.querySelectorAll("[data-support-chat]").forEach(el => { if (el.tagName === "BUTTON") el.textContent = "💬 Escríbenos por WhatsApp"; });
  }

  // ── API pública ──
  async function open(topic) {
    const m = await getMode();
    if (m.mode === "whatsapp") { if (m.phone) waGo(m, topic, m.phone); else askPhone(m, topic); return; }
    if (!root) build();
    show();
    if (!st || !st.token || st.status === "closed") { q("sc-msgs").innerHTML = ""; bubble("sys", "Abriendo el chat…"); await start(topic, !!(st && st.stale)); }
    schedulePoll();
  }
  function ensureLauncher() {
    if (launcher || document.body.hasAttribute("data-no-support-launcher")) return;
    launcher = document.createElement("button");
    launcher.type = "button"; launcher.className = "sc-launcher"; launcher.setAttribute("aria-label", "Abrir soporte");
    launcher.textContent = LAUNCHER_TXT;
    launcher.addEventListener("click", () => open("general"));
    document.body.appendChild(launcher);
  }
  // Cualquier elemento con data-support="tema" abre el chat (en el portal de mayoristas, donde data-support ya se usa, es data-support-chat).
  const TRIGGER = MANUAL ? "data-support-chat" : "data-support";
  document.addEventListener("click", e => { const b = e.target.closest("[" + TRIGGER + "]"); if (b) { e.preventDefault(); open(b.getAttribute(TRIGGER) || "general"); } });
  // Si quedó un chat guardado (ej. esperando a una persona), se vigila en segundo plano para avisar.
  let watched = false;
  async function watchStored() {
    if (watched) return; watched = true;
    if ((await getMode()).mode === "whatsapp") { applyWaLabels(); return; }
    const chat = lsGet(LS_KEY);
    if (!chat && !MANUAL) return;
    try {
      const s = await api("GET", "/status?chat=" + encodeURIComponent(chat || ""));
      if (s.chat && s.chat.status !== "closed" && (s.chat.status === "waiting" || s.chat.status === "human")) { if (!root) build(); st = { token: s.chat.token, last: 0, status: s.chat.status }; lsSet(LS_KEY, s.chat.token); renderAll(s.chat); schedulePoll(); }
      else if (!s.chat || s.chat.status === "closed") lsSet(LS_KEY, null);
    } catch { /* sin red o sin sesión */ }
  }
  // Portal de mayoristas: el botón flotante solo existe con sesión (el portal lo muestra al entrar y lo quita al salir).
  function showLauncher() { ensureLauncher(); if (launcher) launcher.hidden = false; watched = false; watchStored(); }
  function hideLauncher() { if (launcher) launcher.hidden = true; hide(); clearTimeout(pollTimer); st = null; watched = false; if (root) { root.remove(); root = null; } seen.clear(); pending = []; }
  window.LiordarkSupport = { open, close: hide, showLauncher, hideLauncher };
  if (!MANUAL) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ensureLauncher); else ensureLauncher();
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchStored); else watchStored();
  }
})();
