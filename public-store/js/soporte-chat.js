// Chat de Soporte con IA de liordark.com (sin WhatsApp). Funciona con o sin sesión.
//   window.LiordarkSupport.open(tema?)   tema: general | nosub | login | tienda | codigos | pago | monto
// Cualquier elemento con data-support="tema" también lo abre.
// Servidor: routes/support-ai.routes.ts (/api/store/support-ai). Las respuestas de la IA llegan en
// streaming; si una persona del panel responde, el chat lo consulta cada ~3 s.
(function () {
  "use strict";
  const API = "/api/store/support-ai";
  const POLL_MS = 3000, POLL_HIDDEN_MS = 12000;
  const MAX_IMG_BYTES = 350 * 1024;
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
      <section class="sc-win" role="dialog" aria-modal="true" aria-label="Soporte Liordark">
        <header class="sc-head">
          <div class="sc-avatar" aria-hidden="true">🥭</div>
          <div class="sc-title"><b>Soporte Liordark</b><span id="sc-sub">Asistente con IA</span></div>
          <button class="sc-x" id="sc-close" type="button" aria-label="Cerrar">✕</button>
        </header>
        <div class="sc-msgs" id="sc-msgs" aria-live="polite"></div>
        <div class="sc-bar" id="sc-bar"><button class="sc-pill" id="sc-human" type="button">🙋 Hablar con una persona</button></div>
        <div class="sc-prev" id="sc-prev" hidden></div>
        <form class="sc-form" id="sc-form">
          <button class="sc-ico" id="sc-attach" type="button" aria-label="Adjuntar captura" title="Adjuntar captura">📎</button>
          <input type="file" id="sc-file" accept="image/png,image/jpeg,image/webp" hidden>
          <textarea id="sc-text" rows="1" maxlength="1500" placeholder="Escribe tu mensaje…" enterkeyhint="send"></textarea>
          <button class="sc-send" id="sc-send" type="submit" aria-label="Enviar">➤</button>
        </form>
        <div class="sc-end" id="sc-end" hidden><p id="sc-end-msg"></p><button class="sc-go sc-wide" id="sc-new" type="button">Abrir un chat nuevo</button></div>
      </section>`;
    document.body.appendChild(root);
    const $ = id => root.querySelector("#" + id);
    $("sc-close").addEventListener("click", hide);
    root.addEventListener("click", e => { if (e.target === root && window.innerWidth < 640) hide(); });
    $("sc-form").addEventListener("submit", e => { e.preventDefault(); send(); });
    $("sc-text").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
    $("sc-text").addEventListener("input", autosize);
    $("sc-attach").addEventListener("click", () => $("sc-file").click());
    $("sc-file").addEventListener("change", onFile);
    $("sc-human").addEventListener("click", askHuman);
    $("sc-new").addEventListener("click", () => start(topicNow, true));
    $("sc-prev").addEventListener("click", e => { const b = e.target.closest("[data-rm]"); if (b) { pending = pending.filter(p => p.id !== b.dataset.rm); renderPrev(); } });
    $("sc-msgs").addEventListener("click", e => {
      const img = e.target.closest("img");
      if (img) { const z = document.createElement("div"); z.className = "sc-zoom"; z.innerHTML = `<img alt="Captura">`; z.firstChild.src = img.src; z.addEventListener("click", () => z.remove()); document.body.appendChild(z); return; }
      const go = e.target.closest("[data-goto]");
      if (go) { hide(); if (window.LiordarkStore && window.LiordarkStore.goto) window.LiordarkStore.goto(go.dataset.goto); else location.hash = "#" + go.dataset.goto; }
    });
    if (window.visualViewport) window.visualViewport.addEventListener("resize", () => { if (window.innerWidth < 640 && root && !root.hidden) root.firstElementChild.style.height = window.visualViewport.height + "px"; });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && root && !root.hidden) hide(); });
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
    if (m.role === "customer") {
      el = bubble("me", fmt(m.text));
      (m.images || []).forEach(i => { if (i.url) { const im = document.createElement("img"); im.src = i.url; im.alt = "Captura enviada"; el.insertBefore(im, el.firstChild); } else el.insertAdjacentHTML("afterbegin", `<span class="sc-who">📷 (imagen eliminada)</span>`); });
    } else if (m.role === "assistant") el = bubble("bot", fmt(m.text), "🥭 Asistente");
    else if (m.role === "admin") {
      el = bubble("admin", fmt(m.text), "👤 Equipo Liordark");
      (m.images || []).forEach(i => { if (i.url) { const im = document.createElement("img"); im.src = i.url; im.alt = "Imagen del equipo"; el.appendChild(im); } else el.insertAdjacentHTML("beforeend", `<span class="sc-who">📷 (imagen eliminada)</span>`); });
    }
    else if (m.role === "system") el = bubble("sys", fmt(m.text));
    else if (m.role === "action" && m.card) addCard(m.card);
    else if (m.role === "action" && m.goto) addGo(m.goto);
    if (m.id) st.last = Math.max(st.last || 0, m.id);
    return el;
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
      d.querySelector(".sc-card-cta").addEventListener("click", () => { hide(); if (S && S.showAccount) S.showAccount(c.platform, c.email); else location.assign("/"); });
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
    p.hidden = !pending.length;
    p.innerHTML = pending.map(i => `<div><img src="${esc(i.url)}" alt="Captura lista"><button type="button" data-rm="${esc(i.id)}" aria-label="Quitar">✕</button></div>`).join("");
  }
  function applyStatus(status, reason) {
    st.status = status;
    const sub = q("sc-sub");
    const closed = status === "closed";
    sub.textContent = closed ? "Chat cerrado" : status === "waiting" ? "Esperando a una persona…" : status === "human" ? "Te atiende una persona" : "Asistente con IA";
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
        const chat = lsGet("ld_support_chat") || "";
        const s = await api("GET", "/status" + (chat ? "?chat=" + encodeURIComponent(chat) : ""));
        st = { token: s.chat ? s.chat.token : null, last: 0, status: "active" };
        if (s.chat) { lsSet("ld_support_chat", s.chat.token); renderAll(s.chat); if (s.chat.status !== "closed" || !forceNew) return; }
        else if (s.cooldownMs > 0) { st.token = null; plainNotice(`Cerramos tu último chat por mal uso. Podrás abrir otro en ${Math.max(1, Math.ceil(s.cooldownMs / 60000))} min. 🙏`); return; }
      }
      const prev = lsGet("ld_support_chat");
      const v = await api("POST", "/start", { topic: topicNow, chat: forceNew ? "" : prev || "" });
      st = { token: v.token, last: 0, status: v.status };
      lsSet("ld_support_chat", v.token);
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
    const t = q("sc-text");
    const text = t.value.trim();
    const imgs = pending.slice();
    if (!text && !imgs.length) return;
    sending = true; q("sc-send").disabled = true; t.value = ""; autosize(); pending = []; renderPrev();
    // El mensaje del cliente se pinta al instante; el id real llega con «saved».
    const el = bubble("me", fmt(text));
    imgs.forEach(i => { const im = document.createElement("img"); im.src = i.url; im.alt = "Captura enviada"; el.insertBefore(im, el.firstChild); });
    let cur = null, errMsg = "";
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
        else if (ev.type === "text") { typing(false); if (!cur) cur = bubble("bot", "", "🥭 Asistente"); cur.dataset.raw = (cur.dataset.raw || "") + ev.text; cur.querySelector("p").innerHTML = fmt(cur.dataset.raw); scrollDown(); }
        else if (ev.type === "bubble_end") { cur = null; }
        else if (ev.type === "action") { if (ev.card) addCard(ev.card); else if (ev.goto) addGo(ev.goto); if (ev.id) seen.add(ev.id); }
        else if (ev.type === "status") { applyStatus(ev.status, ev.reason === "abuse" ? "abuse" : ""); if (ev.status === "waiting" || ev.status === "closed") refresh(); }
        else if (ev.type === "error") bubble("sys", esc(ev.message));
      };
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { try { handle(JSON.parse(line)); } catch { /* línea rota */ } } }
      }
    } catch { bubble("sys", "Se cortó la conexión. Revisa tu internet; tu mensaje quedó guardado."); }
    finally { typing(false); sending = false; q("sc-send").disabled = false; if (isOpen() && st.status !== "closed") q("sc-text").focus(); }
  }

  // Trae lo que falta (respuestas de la persona del panel, avisos de cierre).
  async function refresh() {
    if (!st || !st.token || sending) return;
    try {
      const v = await api("GET", `/chats/${st.token}?after=${st.last || 0}`);
      const fresh = v.messages.filter(m => !seen.has(m.id));
      fresh.forEach(addMessage);
      if (fresh.some(m => m.role === "admin" || m.role === "system") && !isOpen()) setUnread(true);
      if (v.status !== st.status || (v.status === "closed" && q("sc-end").hidden)) applyStatus(v.status, v.closeReason);
    } catch (err) {
      if (err.status === 401 || err.status === 404) { st.status = "closed"; lsSet("ld_support_chat", null); }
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
    if (!bmp) throw new Error("No se pudo leer esa imagen.");
    let max = 1400, quality = 0.82, blob = null;
    for (let i = 0; i < 8; i++) {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      blob = await new Promise(r => c.toBlob(r, "image/jpeg", quality));
      if (blob && blob.size <= MAX_IMG_BYTES) return blob;
      quality = Math.max(0.5, quality - 0.1); max = Math.round(max * 0.8);
    }
    if (blob && blob.size <= 690 * 1024) return blob;
    throw new Error("La imagen es muy pesada.");
  }
  async function onFile(e) {
    const f = e.target.files && e.target.files[0]; e.target.value = "";
    if (!f || !st || !st.token || st.status === "closed") return;
    if (!/^image\//.test(f.type)) { bubble("sys", "Solo puedes adjuntar imágenes (capturas)."); return; }
    q("sc-attach").disabled = true;
    try {
      const blob = await shrink(f);
      const fd = new FormData(); fd.append("image", blob, "captura.jpg");
      const r = await api("POST", `/chats/${st.token}/upload`, fd);
      pending.push({ id: r.id, url: URL.createObjectURL(blob) }); renderPrev();
    } catch (err) { bubble("sys", esc(err.message || "No se pudo subir la imagen.")); }
    q("sc-attach").disabled = false;
  }

  // ── API pública ──
  async function open(topic) {
    if (!root) build();
    show();
    if (!st || !st.token || st.status === "closed") { q("sc-msgs").innerHTML = ""; bubble("sys", "Abriendo el chat…"); await start(topic, !!(st && st.stale)); }
    schedulePoll();
  }
  function ensureLauncher() {
    if (document.body.hasAttribute("data-no-support-launcher")) return;
    launcher = document.createElement("button");
    launcher.type = "button"; launcher.className = "sc-launcher"; launcher.setAttribute("aria-label", "Abrir soporte");
    launcher.innerHTML = "💬 Soporte";
    launcher.addEventListener("click", () => open("general"));
    document.body.appendChild(launcher);
  }
  document.addEventListener("click", e => { const b = e.target.closest("[data-support]"); if (b) { e.preventDefault(); open(b.getAttribute("data-support") || "general"); } });
  window.LiordarkSupport = { open, close: hide };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ensureLauncher); else ensureLauncher();
  // Si quedó un chat guardado (ej. esperando a una persona), se vigila en segundo plano para avisar.
  document.addEventListener("DOMContentLoaded", async () => {
    const chat = lsGet("ld_support_chat");
    if (!chat) return;
    try { const s = await api("GET", "/status?chat=" + encodeURIComponent(chat)); if (s.chat && s.chat.status !== "closed" && (s.chat.status === "waiting" || s.chat.status === "human")) { build(); st = { token: s.chat.token, last: 0, status: s.chat.status }; renderAll(s.chat); schedulePoll(); } else if (!s.chat || s.chat.status === "closed") lsSet("ld_support_chat", null); } catch { /* sin red */ }
  });
})();
