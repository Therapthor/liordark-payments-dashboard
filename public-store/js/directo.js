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
  let token = "", tokenAt = 0, since = 0, playing = false, starting = false, mode = "", pc = null, whepUrl = "", hls = null, onAir = false;
  const player = $("dr-player");

  async function call(method, url, body) {
    const h = body ? { "Content-Type": "application/json" } : {};
    // Con su token anterior (renovación) el servidor sabe que ya estaba dentro y nunca lo corta por el tope.
    if (token && (GUEST || url.slice(-6) === "/token")) h.Authorization = "Bearer " + token;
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

  // ── Ingreso prioritario (pago único): sin pase no hay video ──
  let passTimer = null, payTimer = null, payClock = null;
  function stopPay() { clearInterval(payTimer); clearInterval(payClock); payTimer = payClock = null; }
  function closePay() { stopPay(); $("dr-pay").hidden = true; }
  function setPayBody(nodes) { const b = $("dr-pay-body"); b.textContent = ""; nodes.forEach(n => b.appendChild(n)); $("dr-pay").hidden = false; }
  function passScreen(d) {
    $("dr-stage-wrap").hidden = true; $("dr-gate").hidden = true; $("dr-pass").hidden = false;
    document.title = (d.title || "Directo") + " · Manguitope";
    $("dr-pass-title").textContent = d.title || "Directo de Manguitope";
    $("dr-pass-desc").textContent = d.description || ""; $("dr-pass-desc").hidden = !d.description;
    const u = safeImg(d.bannerUrl);
    $("dr-pass-hero").style.backgroundImage = u ? "url(\"" + u.replace(/["\\()]/g, "") + "\")" : "";
    const pr = money(d.price);
    $("dr-pass-price").textContent = pr; $("dr-pass-btn").textContent = "Pagar " + pr;
    $("dr-pass-btn").onclick = () => startPay(d);
    // Si ya pagó (en este u otro aparato), entra solo: sondeo liviano cada 3 s.
    clearInterval(passTimer);
    passTimer = setInterval(async () => {
      const r = await call("GET", A + "/info");
      if (r.ok) { clearInterval(passTimer); closePay(); $("dr-pass").hidden = true; init(); }
      else if (r.status === 409) location.reload();
    }, 3000);
  }
  async function startPay(d) {
    const err = $("dr-pass-err"); err.hidden = true;
    stopPay();
    setPayBody([el("h2", "", "Preparando tu pago…"), (() => { const w = el("div", "dr-wait"); w.appendChild(el("i")); return w; })()]);
    const r = await call("POST", API + "/pass/buy");
    if (!r.ok) {
      closePay();
      if (r.data && r.data.owned) { location.reload(); return; }
      err.textContent = r.data.message || "No se pudo crear el pago. Intenta de nuevo."; err.hidden = false;
      return;
    }
    const order = r.data;
    let yape = null;
    try {
      const pm = await (await fetch("/api/store/payment-methods", { credentials: "same-origin" })).json();
      yape = (pm.methods || []).find(m => String(m.name).toLowerCase().indexOf("yape") >= 0) || null;
    } catch (e) { /* sin QR, igual se puede pagar */ }
    const nodes = [];
    const h = el("h2", "", "Paga con Yape"); h.id = "dr-pay-title"; nodes.push(h);
    nodes.push(el("p", "", "Yapea exactamente este monto (con los céntimos) y entras solo:"));
    const amt = el("div", "dr-amt"); amt.appendChild(el("b", "", "S/ " + order.amount));
    const cp = el("button", "dr-mini", "Copiar"); cp.type = "button";
    cp.onclick = () => { try { navigator.clipboard.writeText(String(order.amount)); cp.textContent = "✓ Copiado"; } catch (e) { /* nada */ } };
    amt.appendChild(cp); nodes.push(amt);
    if (yape && yape.imageUrl && /^\/[^/]/.test(yape.imageUrl)) { const q = el("img", "dr-qr"); q.src = yape.imageUrl; q.alt = "QR de Yape"; nodes.push(q); }
    if (yape && yape.description) nodes.push(el("div", "dr-payinfo", yape.description));
    const w = el("div", "dr-wait"); w.appendChild(el("i")); const wt = el("span", "", "Esperando tu pago…"); w.appendChild(wt); nodes.push(w);
    const left = el("p", "", ""); left.style.fontSize = ".8rem"; nodes.push(left);
    const links = el("div", "dr-pay-links");
    const again = el("button", "", "Generar un nuevo monto"); again.type = "button"; again.hidden = true; again.onclick = () => startPay(d);
    const close = el("button", "", "Cerrar"); close.type = "button"; close.onclick = closePay;
    const help = el("a", "", "¿Problemas con el pago?"); help.href = "/soporte";
    links.appendChild(again); links.appendChild(close); links.appendChild(help); nodes.push(links);
    setPayBody(nodes);
    const t0 = Date.now(), WINDOW = 5 * 60000;
    payClock = setInterval(() => {
      const l = Math.max(0, WINDOW - (Date.now() - t0));
      left.textContent = "Este monto vale " + Math.floor(l / 60000) + ":" + String(Math.floor(l / 1000) % 60).padStart(2, "0");
      if (l <= 0) { wt.textContent = "¿Ya yapeaste? Seguimos revisando…"; again.hidden = false; }
    }, 1000);
    payTimer = setInterval(async () => {
      if (Date.now() - t0 > 30 * 60000) { stopPay(); return; }
      const s = await call("GET", API + "/pass/buy/" + encodeURIComponent(order.orderName));
      if (s.ok && s.data.paid) {
        stopPay(); clearInterval(passTimer);
        setPayBody([el("h2", "", "¡Pago confirmado!"), el("p", "", "Ya tienes el ingreso prioritario. Entrando al directo…")]);
        setTimeout(() => { closePay(); $("dr-pass").hidden = true; init(); }, 900);
      }
    }, 2500);
  }

  let fullMax = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function showFull(max, on) { $("dr-capfull-n").textContent = String(max || ""); $("dr-capfull").hidden = !on; if (on) { $("dr-stage-wrap").hidden = true; $("dr-gate").hidden = true; } }
  async function newToken() {
    const r = await call("POST", A + "/token");
    fullMax = (r.status === 429 && r.data && r.data.full) ? (r.data.max || 1) : 0;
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
    $("dr-soon").hidden = false; $("dr-unmute").hidden = true; paintCtl();
  }
  function shown() { playing = true; $("dr-soon").hidden = true; $("dr-unmute").hidden = !(video.muted && !userMuted); video.play().catch(() => {}); paintCtl(); wake(); }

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

  // ── Controles propios ──
  let userMuted = false, hideT = null;
  function loadVol() {
    try { const v = JSON.parse(localStorage.getItem("dr_vol") || "null"); if (v) { if (typeof v.v === "number") video.volume = Math.min(1, Math.max(0, v.v)); userMuted = !!v.m; } } catch (e) { /* sin almacenamiento */ }
    $("dr-vol").value = String(video.volume);
  }
  function saveVol() { try { localStorage.setItem("dr_vol", JSON.stringify({ v: video.volume, m: userMuted })); } catch (e) { /* nada */ } }
  function atLive() {
    if (video.paused) return false;
    if (mode === "hls" && hls && hls.liveSyncPosition) return hls.liveSyncPosition - video.currentTime < 4;
    if (mode === "hls-native" && video.seekable && video.seekable.length) return video.seekable.end(video.seekable.length - 1) - video.currentTime < 4;
    return true;
  }
  function goLive() {
    try {
      if (mode === "hls" && hls && hls.liveSyncPosition) video.currentTime = hls.liveSyncPosition;
      else if (video.seekable && video.seekable.length) video.currentTime = video.seekable.end(video.seekable.length - 1) - 0.5;
    } catch (e) { /* nada */ }
    video.play().catch(() => {});
  }
  function paintCtl() {
    player.classList.toggle("paused", video.paused);
    player.classList.toggle("muted", video.muted || video.volume === 0);
    $("dr-play").setAttribute("aria-label", video.paused ? "Reanudar" : "Pausar");
    $("dr-mute").setAttribute("aria-label", video.muted ? "Activar sonido" : "Silenciar");
    $("dr-livebtn").classList.toggle("at", playing && atLive());
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    player.classList.toggle("isfull", fs === player);
  }
  function wake() {
    player.classList.remove("idle"); clearTimeout(hideT);
    hideT = setTimeout(() => player.classList.add("idle"), 3000);
  }
  function togglePlay() { if (video.paused) { goLive(); } else { video.pause(); } paintCtl(); wake(); }
  function setMuted(m) {
    video.muted = m; userMuted = m;
    if (!m && video.volume === 0) { video.volume = 0.6; $("dr-vol").value = "0.6"; }
    $("dr-unmute").hidden = true; saveVol(); paintCtl(); wake();
  }
  function toggleFull() {
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    try {
      if (fs) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
      else if (player.requestFullscreen) player.requestFullscreen().catch(() => {});
      else if (player.webkitRequestFullscreen) player.webkitRequestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();   // iPhone
    } catch (e) { /* nada */ }
  }
  function togglePip() {
    try {
      if (document.pictureInPictureElement) document.exitPictureInPicture();
      else if (video.requestPictureInPicture) video.requestPictureInPicture().catch(() => {});
    } catch (e) { /* nada */ }
  }
  loadVol();
  if (document.pictureInPictureEnabled && video.requestPictureInPicture && !video.disablePictureInPicture) $("dr-pip").hidden = false;
  $("dr-play").addEventListener("click", togglePlay);
  $("dr-mute").addEventListener("click", () => setMuted(!video.muted));
  $("dr-unmute").addEventListener("click", () => { video.volume = video.volume || 0.8; $("dr-vol").value = String(video.volume); setMuted(false); video.play().catch(() => {}); });
  $("dr-vol").addEventListener("input", () => { video.volume = parseFloat($("dr-vol").value); if (video.volume > 0 && video.muted) { video.muted = false; userMuted = false; $("dr-unmute").hidden = true; } saveVol(); paintCtl(); wake(); });
  $("dr-livebtn").addEventListener("click", () => { goLive(); paintCtl(); wake(); });
  $("dr-full").addEventListener("click", toggleFull);
  $("dr-pip").addEventListener("click", togglePip);
  video.addEventListener("click", e => { if (e.pointerType === "touch" || (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents)) { wake(); return; } togglePlay(); });
  video.addEventListener("dblclick", toggleFull);
  ["mousemove", "touchstart", "pointerdown", "keydown"].forEach(ev => player.addEventListener(ev, wake, { passive: true }));
  ["play", "pause", "volumechange", "playing"].forEach(ev => video.addEventListener(ev, paintCtl));
  document.addEventListener("fullscreenchange", paintCtl); document.addEventListener("webkitfullscreenchange", paintCtl);
  setInterval(paintCtl, 500);
  document.addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey || $("dr-stage-wrap").hidden) return;
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" && e.target.type !== "range") return;
    const k = e.key.toLowerCase();
    if (k === " " && tag !== "BUTTON" && tag !== "A") { e.preventDefault(); togglePlay(); }
    else if (k === "m") { setMuted(!video.muted); }
    else if (k === "f") { toggleFull(); }
  });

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
    if (r.status === 401 || r.status === 409 || r.status === 402) { location.reload(); return; }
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
    if (r.status === 429 && r.data && r.data.full) return { full: r.data.max || 1 };
    if (!r.ok) return false;
    token = r.data.token; tokenAt = Date.now();
    try { sessionStorage.setItem("dr_guest", JSON.stringify({ link: GM[1], token })); } catch (e) { /* nada */ }
    return true;
  }

  // ── Directo programado: pantalla sin video con cuenta regresiva y «🔔 Recordarme» ──
  let schedTick = null, schedPoll = null, schedOn = false, schedAudio = null;
  function ting() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      schedAudio = schedAudio || new AC(); if (schedAudio.state === "suspended") schedAudio.resume().catch(() => {});
      const t0 = schedAudio.currentTime;
      [[1568, 0], [2093, 0.17]].forEach(([f, d]) => {
        const o = schedAudio.createOscillator(), g = schedAudio.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.07, t0 + d + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.22);
        o.connect(g); g.connect(schedAudio.destination); o.start(t0 + d); o.stop(t0 + d + 0.24);
      });
    } catch (e) { /* sin sonido */ }
  }
  function paintRemind() {
    const b = $("dr-remind"); b.classList.toggle("is-on", schedOn); b.setAttribute("aria-pressed", schedOn ? "true" : "false");
    $("dr-remind-t").textContent = schedOn ? "Recordatorio activado ✓" : "Recordarme";
  }
  function remindMsg(t) { const m = $("dr-remind-msg"); m.hidden = !t; m.textContent = t || ""; }
  async function schedScreen(sc) {
    $("dr-stage-wrap").hidden = true; $("dr-gate").hidden = true; $("dr-pass").hidden = true; $("dr-sched").hidden = false;
    document.title = (sc.title || "Directo") + " · Manguitope";
    $("dr-sched-title").textContent = sc.title || "Directo de Manguitope";
    $("dr-sched-desc").textContent = sc.description || ""; $("dr-sched-desc").hidden = !sc.description;
    $("dr-sched-when").textContent = sc.label + " (hora de Lima)";
    const u = safeImg(sc.bannerUrl);
    $("dr-sched-hero").style.backgroundImage = u ? "url(\"" + u.replace(/["\\()]/g, "") + "\")" : "";
    const skew = (sc.now || Date.now()) - Date.now();
    const paint = () => {
      const ms = sc.startsAt - (Date.now() + skew);
      if (ms <= 0) { $("dr-sched-count").textContent = "¡Empezamos en unos minutos!"; return; }
      const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60, p = n => String(n).padStart(2, "0");
      $("dr-sched-count").textContent = d > 0 ? d + (d === 1 ? " día " : " días ") + h + " h " + m + " min" : p(h) + ":" + p(m) + ":" + p(ss);
    };
    paint(); clearInterval(schedTick); schedTick = setInterval(paint, 1000);
    // Cuando empieza la transmisión (o se cancela/cambia) la página se actualiza sola.
    clearInterval(schedPoll);
    schedPoll = setInterval(async () => {
      try {
        const d = await (await fetch(API + "/public", { credentials: "same-origin" })).json();
        if (d.active || !d.scheduled || d.scheduled.startsAt !== sc.startsAt) location.reload();
      } catch (e) { /* se reintenta */ }
    }, 10000);
    // ¿Ya pidió el recordatorio? (sin sesión no hay nada que mirar)
    const st = await call("GET", API + "/reminder");
    schedOn = st.ok && !!st.data.subscribed; paintRemind();
    let busy = false;
    $("dr-remind").onclick = async () => {
      if (busy) return;
      remindMsg("");
      const loggedIn = (await call("GET", API + "/reminder")).ok;
      if (!loggedIn) { location.href = "/#recordar-directo"; return; }   // login y correo: mismo flujo de la tienda
      busy = true;
      const r = await call(schedOn ? "DELETE" : "POST", API + "/reminder");
      busy = false;
      if (r.status === 409 && r.data && r.data.needEmail) { location.href = "/#recordar-directo"; return; }
      if (!r.ok) { remindMsg(r.data.message || "No se pudo completar. Intenta de nuevo."); return; }
      const was = schedOn; schedOn = !!r.data.subscribed; paintRemind();
      if (schedOn && !was) {
        const b = $("dr-remind"); b.classList.remove("is-ringing"); void b.offsetWidth; b.classList.add("is-ringing"); ting();
        remindMsg("Te avisaremos por correo cuando empiece");
        $("dr-remind-msg").style.color = "var(--mango)";
      } else if (!schedOn) { remindMsg("Recordatorio quitado"); $("dr-remind-msg").style.color = ""; }
    };
  }

  async function init() {
    if (!PREVIEW && !GUEST) {
      // Directo programado y aún sin transmitir: pantalla de «Próximo directo» (sin video).
      try {
        const pub = await (await fetch(API + "/public", { credentials: "same-origin", cache: "no-store" })).json();
        if (!pub.active && pub.scheduled) { await schedScreen(pub.scheduled); return; }
      } catch (e) { /* sin red: sigue el flujo normal */ }
    }
    if (GUEST) {
      let g = await openGuest();
      while (g && g.full) { showFull(g.full, true); await sleep(20000); g = await openGuest(); }   // «Directo lleno»: reintenta solo; el link no se gasta
      if (!g) { say("Link vencido"); return; }
      showFull(0, false);
    }
    const r = await call("GET", A + "/info");
    if (GUEST && !r.ok) { say(r.status === 401 || r.status === 409 ? "Link vencido" : "No se pudo cargar el directo."); return; }
    if (r.status === 401) { gate(); return; }
    if (r.status === 402 && r.data && r.data.needsPass) { passScreen(r.data); return; }
    if (r.status === 409) { say("El directo no está activo en este momento."); return; }
    if (!r.ok) { say("No se pudo cargar el directo. Intenta de nuevo."); return; }
    // Cupo: un cliente NUEVO puede toparse con «Directo lleno» (ya pagó: su pase se mantiene).
    if (!PREVIEW && !GUEST) {
      while (!(await newToken())) {
        if (!fullMax) { say("No se pudo entrar al directo. Intenta de nuevo en un momento."); return; }
        showFull(fullMax, true); await sleep(20000);
      }
      showFull(0, false);
    }
    const d = r.data;
    document.title = d.title + " · Manguitope";
    $("dr-title").textContent = d.title;
    $("dr-desc").textContent = d.description || ""; $("dr-desc").hidden = !d.description;
    $("dr-stage-wrap").hidden = false;
    $("dr-back").href = STORE + "/"; $("dr-brand").href = STORE + "/";
    // Reacciones (solo clientes; el admin solo mira).
    const bar = $("dr-react");
    if (PREVIEW || GUEST) bar.hidden = true;   // el admin y los invitados solo miran
    (d.reactions || []).forEach(e => {
      const b = el("button", "", e); b.type = "button"; b.setAttribute("aria-label", "Reaccionar " + e);
      b.addEventListener("click", () => { floatEmoji(e); call("POST", API + "/react", { emoji: e }); });
      bar.appendChild(b);
    });
    // Productos: con precio de directo, normal tachado → directo; sin él, solo el normal
    const box = $("dr-products");
    (d.products || []).forEach(p => {
      const c = el("div", "dr-card");
      const imgw = el("div", "dr-card-img");
      const u = safeImg(p.imageUrl);
      if (u) { const im = el("img"); im.src = u; im.alt = ""; im.loading = "lazy"; imgw.appendChild(im); }
      c.appendChild(imgw);
      const b = el("div", "dr-card-b");
      if (p.livePrice) b.appendChild(el("span", "dr-badge", "Precio de directo"));
      b.appendChild(el("h3", "", p.title));
      const pr = el("div", "dr-price");
      if (p.livePrice) { pr.appendChild(el("span", "dr-new", money(p.livePrice))); pr.appendChild(el("span", "dr-old", money(p.price))); }
      else if (p.price) pr.appendChild(el("span", "dr-new", money(p.price)));
      b.appendChild(pr);
      const a = el("a", "dr-buy", "Comprar"); a.href = STORE + "/#comprar=" + encodeURIComponent(p.platform);
      b.appendChild(a); c.appendChild(b); box.appendChild(c);
    });
    $("dr-offers").hidden = !(d.products || []).length;
    await poll();
    pollTimer = setInterval(poll, 2000);
  }
  // Al cerrar la pestaña se libera el lugar al instante (si no llega, se libera solo a los 4 min).
  window.addEventListener("pagehide", () => {
    if (PREVIEW) return;
    try { navigator.sendBeacon(API + "/release", new Blob([JSON.stringify({ token: GUEST ? token : "" })], { type: "application/json" })); } catch (e) { /* nada */ }
  });
  window.addEventListener("pagehide", () => { if (whepUrl && token) { try { fetch(whepUrl, { method: "DELETE", headers: { Authorization: "Bearer " + token }, keepalive: true }); } catch (e) { /* nada */ } } });
  init().catch(() => say("No se pudo cargar el directo. Intenta de nuevo."));
})();
