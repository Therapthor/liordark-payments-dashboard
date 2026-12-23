// Manguito Pro — imágenes, videos y lectura de audio/video con motores externos.
// Habla con /api/store/ai/media (ver routes/manguito-media.routes.ts). Aquí no
// hay claves: todo sale del servidor. Lo generado se muestra como <img>/<video>
// del mismo origen y se descarga con un botón. Nada del texto se ejecuta.
(function () {
  "use strict";
  const API = "/api/store/ai/media";
  const CHUNK = 900 * 1024;                 // el servidor web deja pasar ~1 MB por pedido
  const READ_MAX = 14 * 1024 * 1024;
  const MARK = /\[\[mgmedia:([a-f0-9]{24})\]\]/;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let ctx = null;
  let cfg = { image: false, video: false, read: false, imageUsd: 0.65, imageHdUsd: 2.8, videoUsd: 12.15, videoSeconds: 8 };
  const imgPrice = () => ($("mgm-q") && $("mgm-q").value === "hd" ? cfg.imageHdUsd : cfg.imageUsd);
  let cfgAt = 0;
  let busy = false;

  const usd = n => "S/ " + (Number(n) || 0).toFixed(2);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function call(path, opts) {
    const res = await fetch(API + path, { credentials: "include", cache: "no-store", ...(opts || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.message || "Algo falló. Intenta de nuevo."); e.code = data.code || ""; throw e; }
    return data;
  }
  const post = (path, body) => call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  // ── Botones del compositor ──
  function paintButtons() {
    const bi = $("mgm-img"), bv = $("mgm-vid"), br = $("mgm-read");
    if (!bi) return;
    const q = $("mgm-q");
    if (q) {
      const cur = q.value || "normal";
      q.innerHTML = `<option value="normal">Normal</option><option value="hd">HD</option>`;
      q.value = cur; q.disabled = busy || !cfg.image; q.hidden = !cfg.image;
    }
    bi.disabled = busy || !cfg.image; bv.disabled = busy || !cfg.video;
    bi.textContent = cfg.image ? "🎨 Imagen" : "🎨 Motor no disponible ahora";
    bv.textContent = cfg.video ? "🎬 Video" : "🎬 Motor no disponible ahora";
    bi.title = cfg.image ? "Crea una imagen con IA con lo que escribas" : "Motor no disponible ahora";
    bv.title = cfg.video ? "Crea un video con IA con lo que escribas (tarda unos minutos)" : "Motor no disponible ahora";
    br.hidden = !cfg.read; br.classList.toggle("disabled", busy);
  }

  async function refreshConfig(force) {
    if (!force && Date.now() - cfgAt < 60000) return;
    cfgAt = Date.now();
    try { cfg = await call("/config"); } catch { /* sin sesión o sin red: botones apagados */ cfg = { ...cfg, image: false, video: false, read: false }; }
    paintButtons();
  }

  function build() {
    const bar = document.querySelector("#mg-composer .mg-box-bar");
    if (!bar || $("mgm-img")) return;
    const wrap = document.createElement("span");
    wrap.className = "mgm-tools";
    wrap.innerHTML = `<button type="button" class="mgm-btn" id="mgm-img">🎨 Imagen</button>
      <select class="mgm-btn" id="mgm-q" aria-label="Calidad de la imagen"></select>
      <button type="button" class="mgm-btn" id="mgm-vid">🎬 Video</button>
      <label class="mgm-btn" id="mgm-read" hidden title="Gemini lee audios y videos (hasta 14 MB) y se lo pasa al chat como texto">🎧 Leer audio/video<input type="file" id="mgm-readfile" accept="audio/*,video/*" hidden></label>`;
    bar.insertBefore(wrap, $("mg-box-hint"));
    const sug = document.createElement("div");
    sug.className = "mgm-suggest"; sug.id = "mgm-suggest"; sug.hidden = true;
    const box = document.querySelector("#mg-composer .mg-box");
    box.parentNode.insertBefore(sug, box);
    $("mgm-img").addEventListener("click", () => generate("image", "", { auto: !!(window.MangoPacks && window.MangoPacks.info().only) }));
    $("mgm-q").addEventListener("change", paintButtons);
    $("mgm-vid").addEventListener("click", () => generate("video"));
    $("mgm-readfile").addEventListener("change", e => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) readFile(f); });
    sug.addEventListener("click", e => {
      if (e.target.closest("[data-x]")) { sug.hidden = true; sug.dataset.off = $("mg-input").value; }
    });
    $("mg-input").addEventListener("input", detect);
    $("mg-composer").addEventListener("focusin", () => refreshConfig(false));
    paintButtons();
  }

  // ── Detección de intención en el texto ──
  // Si el cliente PIDE una imagen o un video, se crea directo al enviar (sin preguntar):
  // imágenes con ChatGPT, videos con Gemini. Si pide SVG, vector o código, va al chat.
  const VERB = "(haz(me|nos)?|h[aá]game|cr[eé]a(me|nos)?|cr[eé]ame|genera(me|nos)?|g[eé]nerame|dibuja(me)?|d[ií]bujame|dise[ñn]a(me)?|ilustra(me)?|pinta(me)?|quiero|quisiera|necesito|dame|convierte|transforma|edita|p[aá]same|mu[eé]strame)";
  const VIDEO_RE = new RegExp("\\b" + VERB + "\\b[^.\\n]{0,60}\\b(video|v[ií]deo|clip|animaci[oó]n|reel|tiktok)\\b", "i");
  const IMAGE_RE = new RegExp("\\b" + VERB + "\\b[^.\\n]{0,60}\\b(imagen|im[aá]genes|foto|fotos|fotograf[ií]a|dibujo|ilustraci[oó]n|pixel ?art|logo|logotipo|[ií]cono|banner|sticker|p[oó]ster|afiche|flyer|portada|wallpaper|fondo de pantalla|retrato|avatar|meme|caricatura|render)\\b", "i");
  const CODE_RE = /\b(svg|vector|vectorial|html|css|c[oó]digo|p[aá]gina|web|landing|componente|react|script|programa)\b/i;
  function kindOf(t) {
    if (!t || t.length < 8 || t.length > 1500 || CODE_RE.test(t)) return "";
    return VIDEO_RE.test(t) ? "video" : IMAGE_RE.test(t) ? "image" : "";
  }
  const FIX_RE = /^(por favor,?\s*)?(ahora\s+)?(c[aá]mbia\w*|corr[ií]ge\w*|qu[ií]ta\w*|b[oó]rra\w*|agr[eé]ga\w*|a[ñn][aá]de\w*|p[oó]n\w*|h[aá]zl[oae]\w*|modif[ií]ca\w*|aj[uú]sta\w*|mej[oó]ra\w*|m[aá]s\b|menos\b|sin\b|con\b|que\s+(sea|tenga|est[eé]|diga))/i;
  function lastIsImage() {
    const all = document.querySelectorAll("#mg-messages .mg-msg.assistant"), last = all[all.length - 1];
    return !!(last && last.querySelector(".mgm-media img"));
  }
  function detect() {
    const sug = $("mgm-suggest"); if (!sug) return;
    const t = $("mg-input").value;
    if (busy || sug.dataset.off === t) { sug.hidden = true; return; }
    const kind = kindOf(t);
    if (!kind || !cfg[kind]) { sug.hidden = true; return; }
    sug.dataset.kind = kind;
    sug.innerHTML = `<span>${kind === "video" ? "🎬 Se creará como video" : "🎨 Se creará como imagen"}</span>
      <button type="button" data-x aria-label="Mejor responder en el chat">Mejor en el chat ✕</button>`;
    sug.hidden = false;
  }
  /** Al enviar: si pide una imagen o un video, se crea directo. Devuelve true si se encargó. */
  function intercept(text) {
    const sug = $("mgm-suggest");
    // Solo tiene paquete de imágenes: todo lo que escribe es un pedido de imagen (el servidor descarta lo demás sin cobrar).
    if (ctx && window.MangoPacks && window.MangoPacks.info().only) {
      if (busy) ctx.toast("Espera a que termine la imagen anterior.");
      else if (!text) ctx.toast("Escribe qué quieres hacer con tu foto.");
      else generate("image", "", { auto: true });
      return true;
    }
    if (!text || !ctx || busy || (sug && sug.dataset.off === text)) return false;
    // Justo después de una imagen: «ponle…», «quítale…», «más grande» la corrige; si no era eso, sigue al chat.
    if (cfg.image && FIX_RE.test(text) && text.length < 400 && !CODE_RE.test(text) && lastIsImage() && kindOf(text) !== "video") { generate("image", "", { auto: true }); return true; }
    const kind = kindOf(text);
    if (!kind || !cfg[kind]) return false;
    generate(kind);
    return true;
  }

  // ── Mensajes de progreso en el chat ──
  function appendBubbles(userText, noUser) {
    const box = $("mg-messages");
    $("mg-hello").hidden = true;
    if (!noUser) box.appendChild(ctx.userMessageEl({ text: userText }));
    const el = document.createElement("div");
    el.className = "mg-msg assistant";
    el.innerHTML = '<div class="mg-who"><img src="/assets/manguito-pro.svg" alt=""><b>Manguito</b></div><div class="mg-answer"><div class="mgm-prog"><span class="mg-spin"></span><span class="mgm-txt"></span></div></div>';
    box.appendChild(el);
    ctx.scrollToEnd(true);
    const userEl = noUser ? null : el.previousElementSibling;
    return { remove() { el.remove(); if (userEl) userEl.remove(); }, set: t => { const x = el.querySelector(".mgm-txt"); if (x) x.textContent = t; }, fail: m => { el.querySelector(".mg-answer").innerHTML = `<div class="mg-note">${esc(m)}</div>`; } };
  }

  async function waitJob(jobId, ui, label) {
    const t0 = Date.now();
    for (;;) {
      if (Date.now() - t0 > 16 * 60e3) throw new Error("Tardó demasiado y se canceló. No se cobró nada.");
      await sleep(3000);
      let j;
      try { j = await call("/jobs/" + jobId); } catch (e) { if (Date.now() - t0 > 30e3 && /no existe/.test(e.message)) throw e; continue; }
      if (j.status === "error") { const e = new Error(j.message || "No se pudo crear. No se cobró nada."); e.code = j.code; throw e; }
      if (j.status === "done") return j.result;
      const s = Math.round((Date.now() - t0) / 1000);
      ui.set(`${j.phase || label}  (${s} s)`);
    }
  }

  /** o.auto: el servidor decide si es crear, corregir la última o nada de imágenes · o.useCredits: pagar esta con créditos. */
  async function generate(kind, fromChat, o) {
    o = o || {};
    if (!ctx || busy) return;
    await refreshConfig(true);
    if (!cfg[kind]) { ctx.toast("Motor no disponible ahora."); return; }
    const input = $("mg-input");
    const prompt = fromChat ? fromChat.trim() : input.value.trim();
    if (prompt.length < 3) { ctx.toast("Escribe primero lo que quieres crear."); input.focus(); return; }
    const ref = kind === "image" ? ctx.state.pending.find(p => p.kind === "image" && p.id && !p.loading) : null;
    busy = true; paintButtons(); $("mgm-suggest").hidden = true;
    const ui = appendBubbles((kind === "image" ? "🎨 " : "🎬 ") + prompt, !!fromChat);
    const hd = kind === "image" && $("mgm-q") && $("mgm-q").value === "hd";
    ui.set(kind === "image" ? "Creando imagen…" : "Creando video (puede tardar varios minutos)…");
    if (!fromChat) { input.value = ""; input.dispatchEvent(new Event("input")); }
    let toChat = false;
    try {
      const made = await post("/generate", { kind, prompt, conversationId: ctx.state.convId || undefined, refImage: ref ? ref.id : undefined, hd: hd || undefined, auto: o.auto || undefined, useCredits: o.useCredits || undefined });
      if (made.off) {
        if (window.MangoPacks && window.MangoPacks.info().only) ui.fail(made.message);
        else { toChat = true; ui.remove(); }
        return;
      }
      const jobId = made.jobId;
      if (ref) { ctx.state.pending = ctx.state.pending.filter(p => p !== ref); ctx.renderThumbs(); }
      const r = await waitJob(jobId, ui, kind === "image" ? "Creando imagen…" : "Creando video…");
      ctx.state.convId = r.conversationId;
      try { localStorage.setItem("mg_conv", String(r.conversationId)); } catch { /* sin storage */ }
      await ctx.openConversation(r.conversationId);
      ctx.loadConversations(); ctx.refreshMeter();
    } catch (e) {
      const canPack = e.code === "no_images" && window.MangoPacks;
      if (canPack && !fromChat) ui.remove(); else ui.fail(e.message || "No se pudo crear.");
      if (canPack) {
        const c = ctx.state.meter && ctx.state.meter.credits;
        const again = extra => { if (fromChat) ui.remove(); generate(kind, fromChat, { ...o, ...extra }); };
        ctx.refreshMeter();
        window.MangoPacks.open({
          pending: true, price: cfg.imageUsd, onPaid: () => again({}),
          onCredits: c && c.balance >= cfg.imageUsd ? () => again({ useCredits: true }) : null,
        });
      }
      if (!fromChat) { input.value = prompt; input.dispatchEvent(new Event("input")); }
    } finally {
      busy = false; refreshConfig(true);
      if (toChat) { input.value = prompt; input.dispatchEvent(new Event("input")); const s = $("mgm-suggest"); s.dataset.off = prompt; s.hidden = true; $("mg-composer").requestSubmit(); }
    }
  }

  // ── Lectura de audio/video con Gemini ──
  async function readFile(file) {
    if (!ctx || busy) return;
    if (file.size > READ_MAX) { ctx.toast("Pesa más de 14 MB. Adjúntalo con 📎 para que se lea por cuadros."); return; }
    busy = true; paintButtons();
    const p = { key: Date.now(), kind: "doc", docKind: "text", name: "Lectura de " + (file.name || "archivo"), bytes: 0, id: null, loading: true, status: "Subiendo para leerlo con Gemini…" };
    ctx.state.pending.push(p); ctx.renderThumbs();
    try {
      const total = Math.max(1, Math.ceil(file.size / CHUNK));
      const mime = /^(audio|video)\//.test(file.type) ? file.type : (file.name.match(/\.(mp3|m4a|wav|ogg|aac)$/i) ? "audio/mpeg" : "video/mp4");
      let id = "";
      for (let i = 0; i < total; i++) {
        const q = new URLSearchParams({ part: String(i), total: String(total), name: file.name || "archivo", mime });
        if (id) q.set("id", id);
        const r = await call("/read/chunk?" + q, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(i * CHUNK, (i + 1) * CHUNK) });
        id = r.id;
      }
      p.status = "Gemini está leyendo el archivo…"; ctx.renderThumbs();
      const { jobId } = await post("/read", { id });
      const ui = { set: t => { p.status = t; ctx.renderThumbs(); } };
      const r = await waitJob(jobId, ui, "Gemini está leyendo el archivo…");
      p.id = r.uploadId; p.name = r.name; p.bytes = r.bytes; p.loading = false; p.status = "";
      ctx.toast("✓ Leído. Escribe tu pregunta y envía.");
      ctx.refreshMeter();
    } catch (e) {
      ctx.state.pending = ctx.state.pending.filter(x => x !== p);
      ctx.toast(e.message || "No se pudo leer el archivo.");
    } finally { busy = false; paintButtons(); ctx.renderThumbs(); }
  }

  // ── Mostrar lo generado dentro de los mensajes guardados ──
  function fill(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const hits = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) if (MARK.test(n.nodeValue)) hits.push(n);
    for (const n of hits) {
      const m = n.nodeValue.match(MARK); if (!m) continue;
      const id = m[1];
      const block = document.createElement("div");
      block.className = "mgm-media";
      block.dataset.id = id;
      const url = `${API}/file/${id}`;
      const holder = n.parentElement && n.parentElement.tagName === "P" && n.parentElement.textContent.trim() === m[0] ? n.parentElement : null;
      (holder || n).parentNode.replaceChild(block, holder || n);
      const note = e => { block.innerHTML = '<span class="mgm-gone">Archivo vencido (se borran a los 30 días)</span>'; void e; };
      // Se pregunta el tipo por la cabecera: un <img> falla en video y viceversa.
      fetch(url, { method: "HEAD", credentials: "include" }).then(r => {
        if (!r.ok) return note();
        const video = (r.headers.get("content-type") || "").startsWith("video/");
        const el = document.createElement(video ? "video" : "img");
        if (video) { el.controls = true; el.preload = "metadata"; el.playsInline = true; } else { el.alt = "Imagen creada por Manguito"; el.loading = "lazy"; }
        el.src = url;
        el.addEventListener("error", () => note());
        const a = document.createElement("a");
        a.className = "mgm-dl"; a.href = url + "?dl=1"; a.textContent = video ? "⬇️ Descargar video (mp4)" : "⬇️ Descargar imagen (png)";
        block.append(el, a);
      }).catch(() => note());
    }
  }
  // El chat pide crear una imagen/video con «[[crear-imagen]] descripción»: se muestra corto.
  const ASK = /\[\[crear-(imagen|video)\]\]/;
  function tidy(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const hits = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) if (ASK.test(n.nodeValue)) hits.push(n);
    for (const n of hits) n.nodeValue = n.nodeValue.replace(/\[\[crear-imagen\]\]\s*/g, "🎨 Imagen: ").replace(/\[\[crear-video\]\]\s*/g, "🎬 Video: ");
  }
  function watch() {
    const box = $("mg-messages"); if (!box) return;
    fill(box); tidy(box);
    new MutationObserver(() => { const t = box.textContent || ""; if (MARK.test(t)) fill(box); if (ASK.test(t)) tidy(box); }).observe(box, { childList: true, subtree: true });
  }
  /** Respuesta terminada del chat: si trae el pedido de imagen/video, se crea solo. */
  function fromAnswer(text, userText) {
    const m = String(text || "").match(/\[\[crear-(imagen|video)\]\]\s*([^\n]*)/);
    if (!m) return false;
    const kind = m[1] === "video" ? "video" : "image";
    if (!cfg[kind]) return false;
    generate(kind, (m[2] || "").trim() || userText || "");
    return true;
  }

  window.MangoMedia = {
    bind(c) { ctx = c; build(); watch(); refreshConfig(true); },
    intercept, fromAnswer,
  };
})();
