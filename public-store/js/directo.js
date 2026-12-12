// Pantalla del directo (liordark.com/directo y, en el panel, /directo-preview).
// Video: WebRTC (WHEP) con token; si no engancha en ~6 s, HLS de baja latencia.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const PREVIEW = location.pathname.indexOf("/directo-preview") === 0;
  const API = "/api/live";
  // Link de prueba (sin cuenta): /directo/prueba/<token>
  const GM = /^\/directo\/prueba\/([A-Za-z0-9_.-]{40,120})\/?$/.exec(location.pathname);
  const GUEST = !!GM;
  const A = PREVIEW ? API + "/admin" : GUEST ? API + "/guest" : API;
  const STORE = PREVIEW ? "https://liordark.com" : "";
  const video = $("dr-video");
  let token = "", tokenAt = 0, since = 0, playing = false, starting = false, mode = "", pc = null, whepUrl = "", hls = null, onAir = false, sound = false;

  async function call(method, url, body) {
    const h = body ? { "Content-Type": "application/json" } : {};
    if (GUEST && token) h.Authorization = "Bearer " + token;
    const r = await fetch(url, { method, credentials: "same-origin", headers: h, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, data };
  }
  function say(t) { const m = $("dr-msg"); m.hidden = !t; m.textContent = t || ""; }
  const safeImg = u => /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/.test(u || "") ? u : "";
  const money = n => "S/ " + (Math.round(Number(n) * 100) / 100).toFixed(2).replace(/\.00$/, "");

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function gate(cfgTitle) {
    $("dr-stage-wrap").hidden = true;
    $("dr-gate").hidden = false;
    if (cfgTitle) $("dr-gate-title").textContent = cfgTitle;
    $("dr-gate-btn").onclick = () => {
      try { sessionStorage.setItem("ldp_after_login", "/directo"); } catch (e) { /* sin almacenamiento */ }
      location.href = "/#directo-login";
    };
  }

  async function newToken() {
    const r = await call("POST", A + "/token");
    if (!r.ok) return false;
    token = r.data.token; tokenAt = Date.now();
    if (GUEST) { try { sessionStorage.setItem("dr_guest", JSON.stringify({ link: GM[1], token })); } catch (e) { /* sin almacenamiento */ } }
    return true;
  }

  // ── Reproductor ──
  function stopPlayer() {
    playing = false; mode = "";
    try { if (pc) pc.close(); } catch (e) { /* nada */ }
    pc = null;
    if (hls) { try { hls.destroy(); } catch (e) { /* nada */ } hls = null; }
    video.srcObject = null; video.removeAttribute("src"); try { video.load(); } catch (e) { /* nada */ }
    $("dr-soon").hidden = false; $("dr-sound").hidden = true;
  }
  function shown() { playing = true; $("dr-soon").hidden = true; $("dr-sound").hidden = !video.muted; video.play().catch(() => {}); }

  function waitIce(p) {
    return new Promise(res => {
      if (p.iceGatheringState === "complete") return res();
      const t = setTimeout(res, 2000);
      p.addEventListener("icegatheringstatechange", () => { if (p.iceGatheringState === "complete") { clearTimeout(t); res(); } });
    });
  }

  async function startWebrtc() {
    if (!window.RTCPeerConnection) throw new Error("sin webrtc");
    const p = new RTCPeerConnection({ iceServers: [] });
    pc = p;
    p.addTransceiver("video", { direction: "recvonly" });
    p.addTransceiver("audio", { direction: "recvonly" });
    const got = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("tiempo")), 6000);
      const ms = new MediaStream();
      p.ontrack = ev => { ms.addTrack(ev.track); video.srcObject = ms; clearTimeout(t); res(); };
      p.onconnectionstatechange = () => { if (p.connectionState === "failed") { clearTimeout(t); rej(new Error("falló")); } if (p.connectionState === "disconnected" || p.connectionState === "closed") { if (mode === "webrtc") { stopPlayer(); } } };
    });
    await p.setLocalDescription(await p.createOffer());
    await waitIce(p);
    const r = await fetch(API + "/whep", { method: "POST", headers: { "Content-Type": "application/sdp", Authorization: "Bearer " + token }, body: p.localDescription.sdp });
    if (r.status === 404) { const e = new Error("sin señal"); e.nosignal = true; throw e; }
    if (r.status !== 201 && r.status !== 200) throw new Error("whep " + r.status);
    const loc = r.headers.get("Location"); if (loc && /^\/api\/live\/whep\/[A-Za-z0-9-]+$/.test(loc)) whepUrl = loc;
    await p.setRemoteDescription({ type: "answer", sdp: await r.text() });
    await got;
    mode = "webrtc"; shown();
  }

  function startHls() {
    return new Promise((resolve, reject) => {
      const native = video.canPlayType("application/vnd.apple.mpegurl");
      if (native && !window.Hls) {
        video.src = API + "/hls/" + token + "/index.m3u8";
        mode = "hls-native";
        video.onloadeddata = () => { shown(); resolve(); };
        video.onerror = () => reject(new Error("hls"));
        return;
      }
      if (window.Hls && window.Hls.isSupported()) {
        const h = new window.Hls({ lowLatencyMode: true, liveSyncDuration: 2, xhrSetup: x => x.setRequestHeader("Authorization", "Bearer " + token) });
        hls = h; mode = "hls";
        h.on(window.Hls.Events.ERROR, (_e, d) => { if (d.fatal) { if (mode === "hls") { reject(new Error("hls")); } } });
        h.on(window.Hls.Events.MANIFEST_PARSED, () => { shown(); resolve(); });
        h.loadSource(API + "/hls/index.m3u8");
        h.attachMedia(video);
        return;
      }
      if (native) { video.src = API + "/hls/" + token + "/index.m3u8"; mode = "hls-native"; video.onloadeddata = () => { shown(); resolve(); }; return; }
      reject(new Error("sin hls"));
    });
  }

  async function startPlayer() {
    if (starting || playing) return;
    starting = true;
    try {
      if (!token || Date.now() - tokenAt > 200000) { if (!(await newToken())) { starting = false; return; } }
      try { await startWebrtc(); }
      catch (e) {
        try { if (pc) pc.close(); } catch (x) { /* nada */ } pc = null;
        if (e && e.nosignal) throw e;
        await startHls();
      }
    } catch (e) { stopPlayer(); }
    starting = false;
  }

  // Token nuevo cada ~3 min mientras mira (el HLS lo usa en cada pedido).
  setInterval(async () => {
    if (!token) return;
    if (GUEST && !(await newToken())) { ended("Tu acceso de prueba terminó."); return; }
    if (GUEST) { if (mode === "hls-native") { const t = video.currentTime; video.src = API + "/hls/" + token + "/index.m3u8"; video.currentTime = t; video.play().catch(() => {}); } return; }
    if (await newToken() && mode === "hls-native") { const t = video.currentTime; video.src = API + "/hls/" + token + "/index.m3u8"; video.currentTime = t; video.play().catch(() => {}); }
  }, 180000);

  $("dr-sound").addEventListener("click", () => { video.muted = false; sound = true; $("dr-sound").hidden = true; video.play().catch(() => {}); });

  // ── Estado, espectadores y reacciones ──
  function floatEmoji(e) {
    const s = el("span", "", e);
    s.style.left = (6 + Math.random() * 84) + "%";
    $("dr-float").appendChild(s);
    setTimeout(() => s.remove(), 3100);
  }
  let pollTimer = null;
  function ended(text) {
    clearInterval(pollTimer); stopPlayer();
    $("dr-stage-wrap").hidden = true; token = "";
    try { sessionStorage.removeItem("dr_guest"); } catch (e) { /* nada */ }
    say(text);
  }
  async function poll() {
    const r = await call("GET", A + "/state?since=" + since);
    if (GUEST && (r.status === 401 || r.status === 409)) { ended("Tu acceso de prueba terminó."); return; }
    if (r.status === 401 || r.status === 409) { location.reload(); return; }
    if (!r.ok) return;
    const d = r.data;
    onAir = !!d.onAir;
    $("dr-live-tag").hidden = !onAir;
    $("dr-viewers").hidden = !onAir; $("dr-viewers-n").textContent = String(d.viewers || 0);
    if (since === 0 && d.seq) { since = d.seq; } else {
      (d.items || []).forEach((it, i) => setTimeout(() => floatEmoji(it.e), i * 120));
      since = d.seq || since;
    }
    if (onAir && !playing) startPlayer();
    if (!onAir && playing) stopPlayer();
  }

  async function openGuest() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem("dr_guest") || "null"); } catch (e) { /* nada */ }
    if (saved && saved.link === GM[1] && saved.token) {
      token = saved.token;
      if (await newToken()) return true;   // recarga de la misma pestaña: sigue dentro de sus 30 min
      token = "";
      return false;
    }
    const r = await call("POST", API + "/guest/open", { link: GM[1] });
    if (!r.ok) return false;
    token = r.data.token; tokenAt = Date.now();
    try { sessionStorage.setItem("dr_guest", JSON.stringify({ link: GM[1], token })); } catch (e) { /* nada */ }
    return true;
  }

  async function init() {
    if (GUEST && !(await openGuest())) { say("Link vencido"); return; }
    const r = await call("GET", A + "/info");
    if (GUEST && !r.ok) { say(r.status === 401 || r.status === 409 ? "Link vencido" : "No se pudo cargar el directo."); return; }
    if (r.status === 401) { gate(); return; }
    if (r.status === 409) { say("El directo no está activo en este momento."); return; }
    if (!r.ok) { say("No se pudo cargar el directo. Intenta de nuevo."); return; }
    const d = r.data;
    document.title = d.title + " · Manguitope";
    $("dr-title").textContent = d.title;
    $("dr-desc").textContent = d.description || ""; $("dr-desc").hidden = !d.description;
    $("dr-stage-wrap").hidden = false;
    $("dr-back").href = STORE + "/";
    // Reacciones (solo clientes; el admin solo mira).
    const bar = $("dr-react");
    if (PREVIEW || GUEST) bar.hidden = true;   // el admin y los invitados solo miran
    (d.reactions || []).forEach(e => {
      const b = el("button", "", e); b.type = "button"; b.setAttribute("aria-label", "Reaccionar " + e);
      b.addEventListener("click", () => { floatEmoji(e); call("POST", API + "/react", { emoji: e }); });
      bar.appendChild(b);
    });
    // Productos
    const box = $("dr-products");
    (d.products || []).forEach(p => {
      const c = el("div", "dr-card");
      const u = safeImg(p.imageUrl);
      if (u) { const im = el("img"); im.src = u; im.alt = ""; im.loading = "lazy"; c.appendChild(im); }
      const b = el("div", "dr-card-b");
      b.appendChild(el("h3", "", p.title));
      const pr = el("div", "dr-price");
      if (p.livePrice) { pr.appendChild(el("span", "dr-old", money(p.price))); pr.appendChild(el("span", "dr-new", money(p.livePrice))); }
      else if (p.price) pr.appendChild(el("span", "dr-new", money(p.price)));
      b.appendChild(pr);
      const a = el("a", "dr-buy", "Comprar"); a.href = STORE + "/#comprar=" + encodeURIComponent(p.platform);
      b.appendChild(a); c.appendChild(b); box.appendChild(c);
    });
    $("dr-sec").hidden = !(d.products || []).length;
    await poll();
    pollTimer = setInterval(poll, 2000);
  }
  window.addEventListener("pagehide", () => { if (whepUrl && token) { try { fetch(whepUrl, { method: "DELETE", headers: { Authorization: "Bearer " + token }, keepalive: true }); } catch (e) { /* nada */ } } });
  init().catch(() => say("No se pudo cargar el directo. Intenta de nuevo."));
})();
