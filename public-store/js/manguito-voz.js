/* Manguito Pro — voz: dictar (micrófono) y «Manos libres» (conversar hablando).
   Todo lo hace el navegador del cliente: pasa la voz a texto (Google o Apple, según el
   celular) y lee la respuesta con las voces instaladas. A nuestro servidor solo llega
   el texto, igual que si lo hubiera escrito; no cuesta nada extra. */
(() => {
  "use strict";
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const $ = id => document.getElementById(id);
  let ctx = null;

  // ═══ Texto de la respuesta → lo que se dice en voz alta ═══
  function mathWords(t) {
    let s = t;
    for (let i = 0; i < 4; i++) s = s.replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, " $1 sobre $2 ").replace(/\\sqrt\s*\{([^{}]*)\}/g, " raíz de $1 ");
    return s.replace(/\\(times|cdot)/g, " por ").replace(/\\div/g, " entre ").replace(/\\pm/g, " más o menos ").replace(/\\(leq?|geq?|neq)/g, (_, k) => k[0] === "l" ? " menor o igual a " : k[0] === "g" ? " mayor o igual a " : " distinto de ")
      .replace(/\\pi/g, " pi ").replace(/\^\{?2\}?/g, " al cuadrado ").replace(/\^\{?3\}?/g, " al cubo ").replace(/\^\{?([^{}\s]+)\}?/g, " a la $1 ")
      .replace(/_\{?([^{}\s])\}?/g, " $1 ").replace(/=/g, " igual a ").replace(/\+/g, " más ").replace(/(^|\s)-\s*(?=[\w\s])/g, "$1menos ").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}\\]/g, " ").replace(/\s+/g, " ").trim();
  }
  function clean(t) {
    return String(t)
      .replace(/\[\[crear-(imagen|video)\]\][^\n]*/g, (_, k) => `Estoy creando tu ${k}.`).replace(/\[\[[^\]]*\]\]/g, " ")
      .replace(/\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)/g, (_, a, b, c) => " " + mathWords(a || b || c || "") + " ")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "el enlace que te dejé en el chat")
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+•]\s+(\[[ xX]\]\s*)?|\d{1,3}[.)]\s+)/gm, "").replace(/^\s*([-*_]\s*){3,}$/gm, "")
      .replace(/(\*\*|__|~~|`|\*)/g, "").replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?]|$)/g, "$1$2")
      .replace(/(US\$|\$)\s?(\d[\d.,]*\d|\d)/g, "$2 dólares").replace(/S\/\.?\s?(\d[\d.,]*\d|\d)/g, "$1 soles")
      .replace(/(\d)\s?%/g, "$1 por ciento").replace(/\s*[→⇒]\s*/g, ", ").replace(/&/g, " y ")
      .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f\u20e3]/gu, "").replace(/\s+([.,;:!?])/g, "$1").replace(/\s+/g, " ").trim();
  }
  /** Va recibiendo la respuesta a medida que se escribe y devuelve las frases listas para decir. */
  function speaker() {
    let fed = 0, fence = "", table = false;
    return function feed(raw, final) {
      const out = [];
      const say = t => { const c = clean(t); if (/[\p{L}\p{N}]/u.test(c)) out.push(c); };
      for (;;) {
        const rest = raw.slice(fed);
        if (!rest) break;
        const lineStart = fed === 0 || raw[fed - 1] === "\n", nl = rest.indexOf("\n");
        const line = nl >= 0 ? rest.slice(0, nl) : rest;
        if (fence) { // dentro de código o de un archivo: no se lee
          if (nl < 0 && !final) break;
          if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).trim()) fence = "";
          fed += line.length + (nl >= 0 ? 1 : 0);
          continue;
        }
        if (lineStart) {
          if (nl < 0 && !final && /^\s*(`{0,2}|~{0,2}|\|.*|\$\$?.*|\\\[?.*)$/.test(line)) break; // todavía no se sabe qué es
          const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
          if (f) {
            if (nl < 0 && !final) break;
            fence = f[1]; table = false;
            say(/^\s*(archivo|\w+)?\s*[: ]\s*\S+\.\w+/.test(f[2]) ? "Te dejé el archivo en el chat." : "Te lo dejé en el chat.");
            fed += line.length + (nl >= 0 ? 1 : 0);
            continue;
          }
          if (/^\s*\|/.test(line)) {
            if (nl < 0 && !final) break;
            if (!table) say("Te dejé una tabla en el chat.");
            table = true; fed += line.length + (nl >= 0 ? 1 : 0);
            continue;
          }
          if (line.trim()) table = false;
        }
        // Fórmula en bloque: se espera a que termine.
        const m0 = /^\s*(\$\$|\\\[)/.exec(rest);
        if (m0) {
          const end = rest.indexOf(m0[1] === "$$" ? "$$" : "\\]", m0[0].length);
          if (end < 0 && !final) break;
          const n = end < 0 ? rest.length : end + 2;
          say(rest.slice(0, n)); fed += n; continue;
        }
        const s = /^(?!\s*\d{1,3}\.\s)\s*\S.*?[.!?…]+["»)*_]*(?=\s)|^\s*\d{1,3}\.\s+\S.*?[.!?…]+["»)*_]*(?=\s)/.exec(line); // «1.» de una lista no termina frase
        if (s) { const n = s[0].length; say(line.slice(0, n)); fed += n; continue; }
        if (nl < 0 && !final) break;
        say(line); fed += line.length + (nl >= 0 ? 1 : 0);
      }
      return out;
    };
  }
  /** Los navegadores cortan las lecturas largas: se dice en tramos cortos. */
  function pieces(t, max = 180) {
    const out = [];
    let s = t;
    while (s.length > max) {
      const cut = Math.max(s.lastIndexOf(", ", max), s.lastIndexOf("; ", max), s.lastIndexOf(": ", max));
      const n = cut > 40 ? cut + 1 : s.lastIndexOf(" ", max) > 0 ? s.lastIndexOf(" ", max) : max;
      out.push(s.slice(0, n).trim()); s = s.slice(n).trim();
    }
    if (s) out.push(s);
    return out;
  }

  // ═══ Voz elegida ═══
  const PREFS = { voice: "", rate: 1, pitch: 1, volume: 1 };
  const LIMITS = { rate: [0.6, 1.8], pitch: [0.4, 1.7], volume: [0.1, 1] };
  try {
    const p = JSON.parse(localStorage.getItem("mg_voz") || "{}");
    if (typeof p.voice === "string") PREFS.voice = p.voice;
    for (const k in LIMITS) if (Number.isFinite(p[k])) PREFS[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], p[k]));
  } catch { /* sin storage */ }
  const savePrefs = () => { try { localStorage.setItem("mg_voz", JSON.stringify(PREFS)); } catch { /* sin storage */ } };
  const STYLES = [
    { id: "natural", name: "Natural", rate: 1, pitch: 1 }, { id: "animada", name: "Animada", rate: 1.15, pitch: 1.2 },
    { id: "calmada", name: "Calmada", rate: 0.85, pitch: 0.95 }, { id: "grave", name: "Grave", rate: 0.95, pitch: 0.65 }, { id: "rapida", name: "Rápida", rate: 1.45, pitch: 1 },
  ];
  const ORDER = ["es-pe", "es-us", "es-419", "es-mx", "es-co", "es-cl", "es-ar"];
  const COUNTRY = { pe: "Perú", us: "Latino", 419: "Latino", mx: "México", co: "Colombia", cl: "Chile", ar: "Argentina", es: "España" };
  const langOf = v => String(v.lang || "").toLowerCase().replace("_", "-");
  function voices() {
    if (!synth) return [];
    const pos = v => { const i = ORDER.indexOf(langOf(v)); return i < 0 ? 50 : i; };
    return synth.getVoices().filter(v => /^es\b/.test(langOf(v))).sort((a, b) => pos(a) - pos(b));
  }
  function voiceNames(list) {
    const seen = {};
    return list.map(v => {
      const c = COUNTRY[langOf(v).split("-")[1]] || "Español";
      let n = String(v.name || "").replace(/^(Microsoft|Google|Apple)\s+/i, "").replace(/\s*(Online|\(Natural\)|\(.*\)|- .*|español.*|spanish.*|es[-_]\w+.*)/ig, "").trim();
      const base = n ? `${n} · ${c}` : `Voz · ${c}`;
      seen[base] = (seen[base] || 0) + 1;
      return seen[base] > 1 || !n ? `${base} ${seen[base]}` : base;
    });
  }
  const chosen = () => { const l = voices(); return l.find(v => v.voiceURI === PREFS.voice) || l[0] || null; };

  // ── Cola de lectura ──
  let queue = [], talking = null, talkTimer = 0, onQuiet = null, onSay = null;
  function talk(list) { queue.push(...list.flatMap(t => pieces(t))); if (!talking) next(); }
  function next() {
    clearTimeout(talkTimer);
    const text = queue.shift();
    if (!text || !synth) { talking = null; if (onQuiet) onQuiet(); return; }
    const u = talking = new SpeechSynthesisUtterance(text); // se guarda: si no, Chrome pierde el aviso de que terminó
    const v = chosen();
    if (v) u.voice = v;
    u.lang = v ? v.lang.replace("_", "-") : "es-MX";
    u.rate = PREFS.rate; u.pitch = PREFS.pitch; u.volume = PREFS.volume;
    const end = () => { if (talking === u) next(); };
    u.onend = end; u.onerror = end;
    if (onSay) onSay(text);
    synth.speak(u);
    // Por si el navegador no avisa que terminó.
    const wait = () => { if (talking !== u) return; if (synth.speaking) talkTimer = setTimeout(wait, 1500); else end(); };
    talkTimer = setTimeout(wait, 4000 + text.length * 110 / PREFS.rate);
  }
  function hush() { queue = []; talking = null; clearTimeout(talkTimer); if (synth) synth.cancel(); }

  // ═══ Escuchar ═══
  const BLOCKED = "Tu navegador tiene bloqueado el micrófono. Permítelo en el candado 🔒 de la barra de dirección.";
  const NO_REC = "Este navegador no puede escucharte. Abre Manguito Pro en Chrome (Android) o Safari (iPhone).";
  /** Una escucha. on: { text(t), end(textoFinal, error) } */
  function listen(on, quietMs) {
    const r = new Rec();
    r.lang = "es-PE"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    let text = "", error = "", done = false, quiet = 0;
    const stopSoon = () => { clearTimeout(quiet); if (quietMs) quiet = setTimeout(() => { try { r.stop(); } catch { /* ya paró */ } }, quietMs); };
    r.onresult = e => {
      // Se rearma entero cada vez: en Android los resultados se repiten y sumarlos duplica palabras.
      text = [...e.results].map(x => x[0].transcript.trim()).filter(Boolean).join(" ");
      on.text(text); stopSoon();
    };
    r.onerror = e => { error = e.error || "error"; };
    r.onend = () => { if (done) return; done = true; clearTimeout(quiet); on.end(text, error); };
    try { r.start(); } catch { setTimeout(() => { if (!done) { done = true; on.end("", "start"); } }, 0); }
    return {
      stop() { try { r.stop(); } catch { /* ya paró */ } },
      drop() { if (done) return; done = true; clearTimeout(quiet); try { r.abort(); } catch { /* ya paró */ } },
    };
  }

  // ═══ Dictar en la caja ═══
  let dic = null; // { base, rec, empty }
  const join = (a, b) => !a ? b : !b ? a : a + (/\s$/.test(a) ? "" : " ") + b;
  function setInput(t) { const i = ctx.input; i.value = t.slice(0, 100000); i.dispatchEvent(new Event("input", { bubbles: true })); i.scrollTop = i.scrollHeight; }
  function dictate() {
    if (dic) { stopDictation(); return; }
    if (!Rec) { ctx.toast(NO_REC); return; }
    dic = { base: ctx.input.value, rec: null, empty: 0 };
    document.body.classList.add("mg-dictando");
    $("mg-mic").setAttribute("aria-pressed", "true"); $("mg-mic").setAttribute("aria-label", "Dejar de dictar");
    $("mg-wave-txt").textContent = "Te escucho…";
    const go = () => {
      const d = dic; if (!d) return;
      d.rec = listen({
        text(t) { if (dic !== d) return; setInput(join(d.base, t)); beat(); },
        end(t, error) {
          if (dic !== d) return;
          if (t) { d.base = join(d.base, t); setInput(d.base); d.empty = 0; } else d.empty++;
          if (/not-allowed|service-not-allowed|audio-capture/.test(error)) { ctx.toast(BLOCKED); stopDictation(); return; }
          if (error === "network") { ctx.toast("Para dictar necesitas internet. Vuelve a intentar."); stopDictation(); return; }
          if (d.closing || d.empty >= 2) { stopDictation(); return; } // se quedó callado: se apaga solo
          setTimeout(go, 150);
        },
      });
    };
    go();
  }
  let beatTimer = 0;
  function beat() { // las barras saltan cuando te oye
    const w = $("mg-wave"); w.classList.add("loud"); clearTimeout(beatTimer); beatTimer = setTimeout(() => w.classList.remove("loud"), 500);
  }
  function stopDictation(drop) {
    const d = dic; if (!d) return;
    // La última frase puede llegar un instante después de tocar: se espera, salvo al enviar.
    if (!drop && !d.closing && d.rec) { d.closing = true; $("mg-wave-txt").textContent = "Listo…"; d.rec.stop(); setTimeout(() => { if (dic === d) stopDictation(true); }, 1500); return; }
    dic = null;
    if (d.rec) d.rec.drop();
    document.body.classList.remove("mg-dictando");
    $("mg-mic").setAttribute("aria-pressed", "false"); $("mg-mic").setAttribute("aria-label", "Dictar");
  }

  // ═══ Manos libres ═══
  let hf = null; // { state, rec, feed, silent, ended, wake }
  const LABEL = { listen: "Te escucho…", think: "Pensando…", talk: "Toca la naranja para interrumpir", pause: "Toca la naranja para hablar" };
  function setState(s, text) {
    if (!hf) return;
    hf.state = s;
    const v = $("mg-voz");
    v.dataset.state = s;
    $("mg-voz-state").textContent = text || LABEL[s];
    $("mg-voz-orb").setAttribute("aria-label", s === "talk" ? "Interrumpir y hablar" : s === "listen" ? "Pausar" : "Hablar");
  }
  const caption = (t, who) => { const c = $("mg-voz-cap"); c.textContent = t; c.dataset.who = who || ""; c.scrollTop = c.scrollHeight; };

  function openHands() {
    if (!Rec || !synth) { ctx.toast(NO_REC); return; }
    if (hf) return;
    stopDictation(true);
    hf = { state: "", rec: null, feed: null, silent: 0, ended: false, wake: null };
    hush();
    // El iPhone solo deja hablar si la primera vez sale de un toque: se «estrena» la voz aquí.
    try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; synth.speak(u); } catch { /* sin voz */ }
    document.body.classList.add("mg-voz-on");
    $("mg-voz").hidden = false; $("mg-voz-set").hidden = true;
    $("mg-voz-close").focus();
    caption("", ""); paintSettings();
    navigator.wakeLock?.request("screen").then(w => { if (hf) hf.wake = w; else w.release(); }).catch(() => {});
    if (ctx.state.streaming) setState("think"); else hear();
  }
  function closeHands() {
    if (!hf) return;
    const h = hf; hf = null;
    if (h.rec) h.rec.drop();
    hush(); onQuiet = null; onSay = null;
    h.wake?.release().catch(() => {});
    document.body.classList.remove("mg-voz-on");
    $("mg-voz").hidden = true;
    $("mg-hands").focus();
  }
  function hear() {
    const h = hf; if (!h) return;
    if (h.rec) h.rec.drop();
    hush(); onQuiet = null; h.feed = null; h.ended = false;
    setState("listen"); caption("", "user");
    h.rec = listen({
      text(t) { if (hf === h) { caption(t, "user"); orbBeat(); } },
      end(t, error) {
        if (hf !== h) return;
        h.rec = null;
        if (/not-allowed|service-not-allowed|audio-capture/.test(error)) { setState("pause", BLOCKED); return; }
        if (error === "network") { setState("pause", "Sin internet. Toca la naranja para volver a intentar."); return; }
        if (error === "start") { setState("pause"); return; }
        if (t.trim()) { h.silent = 0; sendVoice(t.trim()); return; }
        // Nadie habló: dos intentos más y se pausa (no deja el micrófono abierto para siempre).
        if (++h.silent >= 3) { h.silent = 0; setState("pause"); return; }
        setTimeout(() => { if (hf === h && h.state === "listen") hear(); }, 250);
      },
    }, 1700);
  }
  function sendVoice(t) {
    const h = hf;
    if (/^(adiós|adios|chau|chao|terminar|cerrar|salir)( manguito)?[.!]?$/i.test(t)) { closeHands(); return; }
    setState("think"); caption(t, "user");
    h.feed = speaker(); h.ended = false;
    onSay = s => { if (hf === h) { setState("talk"); caption(s, "bot"); } };
    onQuiet = () => { if (hf === h && h.ended) setTimeout(() => { if (hf === h && h.ended && !talking) hear(); }, 350); else if (hf === h && h.state === "talk") setState("think", "Sigo…"); };
    const r = ctx.send(t);
    if (r === "run") return;
    h.ended = true;
    if (r === "media") talk(["Estoy creando lo que pediste. Lo verás en el chat."]);
    else { h.ended = false; onQuiet = () => { if (hf === h) setState("pause"); }; talk(["No pude enviar tu mensaje. Revisa tu saldo en el chat."]); }
  }
  /** La respuesta va llegando (manguito.js). */
  function answer(text) {
    if (!hf || !hf.feed || hf.ended) return;
    const say = hf.feed(text, false);
    if (say.length) talk(say);
  }
  function answerEnd(msg) {
    if (!hf) return;
    if (!hf.feed) { if (hf.state === "think") hear(); return; } // era una respuesta de antes de abrir
    if (hf.ended) return;
    const say = msg.status === "error" ? [clean(msg.error || "No pude responder.")] : hf.feed(msg.text || "", true);
    hf.ended = true;
    const stop = msg.status === "error" && /^(no_balance|no_access)$/.test(msg.code || "");
    if (stop) { const h = hf; onQuiet = () => { if (hf === h) setState("pause"); }; }
    if (say.length) talk(say); else if (!talking) onQuiet();
  }
  function orbBeat() { const o = $("mg-voz-orb"); o.classList.add("loud"); clearTimeout(beatTimer); beatTimer = setTimeout(() => o.classList.remove("loud"), 450); }
  function tapOrb() {
    const h = hf; if (!h) return;
    if (h.state === "listen") { if (h.rec) h.rec.drop(); h.rec = null; h.silent = 0; setState("pause"); return; }
    if (h.state === "think") return;
    // Interrumpir: calla, corta lo que falta por escribir y escucha.
    if (ctx.state.streaming) { h.ended = true; h.feed = null; onQuiet = null; hush(); ctx.stop(); }
    hear();
  }

  // ── Ajustes de la voz ──
  function paintSettings() {
    const list = voices(), names = voiceNames(list), sel = $("mg-voz-sel"), cur = chosen();
    sel.innerHTML = "";
    list.forEach((v, i) => { const o = document.createElement("option"); o.value = v.voiceURI; o.textContent = names[i]; o.selected = v === cur; sel.appendChild(o); });
    if (!list.length) { const o = document.createElement("option"); o.textContent = "Voz de tu celular"; sel.appendChild(o); }
    sel.disabled = list.length < 2;
    for (const k in LIMITS) {
      const i = $("mg-voz-" + k); i.value = PREFS[k];
      $("mg-voz-" + k + "-n").textContent = k === "volume" ? Math.round(PREFS[k] * 100) + " %" : k === "rate" ? PREFS[k].toFixed(2).replace(/0$/, "") + "×"
        : PREFS[k] < 0.85 ? "Grave" : PREFS[k] > 1.15 ? "Agudo" : "Normal";
    }
    $("mg-voz-styles").innerHTML = STYLES.map(s => `<button type="button" data-style="${s.id}" aria-pressed="${Math.abs(s.rate - PREFS.rate) < .02 && Math.abs(s.pitch - PREFS.pitch) < .02}">${s.name}</button>`).join("");
  }
  /** Dice una frase con los ajustes de ahora y después sigue escuchando. */
  function sample() {
    const h = hf; if (!h) return;
    if (h.state === "think" || ctx.state.streaming) return; // no interrumpe una respuesta
    if (h.rec) h.rec.drop(); h.rec = null; h.feed = null; h.ended = true;
    hush();
    onSay = s => { if (hf === h) { setState("talk", "Así suena tu voz"); caption(s, "bot"); } };
    onQuiet = () => { if (hf === h) setState("pause"); };
    talk(["Hola, soy Manguito. ¿Así te gusta mi voz?"]);
  }

  window.MangoVoz = {
    clean, speaker, pieces, voiceNames, // para probarlos sueltos
    active: () => !!hf,
    answer, answerEnd,
    stopDictation: () => stopDictation(true),
    /** c: { state, toast, input, send(texto) → "run" | "media" | "", stop() } */
    bind(c) {
      ctx = c;
      $("mg-mic").addEventListener("click", dictate);
      $("mg-hands").addEventListener("click", openHands);
      document.querySelector('[data-plus="hands"]').addEventListener("click", () => openHands());
      $("mg-voz-close").addEventListener("click", closeHands);
      $("mg-voz-orb").addEventListener("click", tapOrb);
      $("mg-voz-gear").addEventListener("click", () => {
        const s = $("mg-voz-set"); s.hidden = !s.hidden;
        $("mg-voz-gear").setAttribute("aria-expanded", String(!s.hidden));
        if (!s.hidden) paintSettings();
      });
      $("mg-voz-set").addEventListener("input", e => {
        const k = (e.target.id || "").replace("mg-voz-", "");
        if (k in LIMITS) { PREFS[k] = Number(e.target.value); savePrefs(); paintSettings(); }
      });
      $("mg-voz-set").addEventListener("change", e => {
        if (e.target.id === "mg-voz-sel") { PREFS.voice = e.target.value; savePrefs(); }
        sample();
      });
      $("mg-voz-set").addEventListener("click", e => {
        const b = e.target.closest("[data-style]");
        if (b) { const s = STYLES.find(x => x.id === b.dataset.style); PREFS.rate = s.rate; PREFS.pitch = s.pitch; savePrefs(); paintSettings(); sample(); }
        else if (e.target.closest("#mg-voz-test")) sample();
      });
      document.addEventListener("keydown", e => { if (e.key === "Escape" && hf) { e.stopPropagation(); closeHands(); } else if (e.key === "Escape" && dic) stopDictation(); }, true);
      // Se fue a otra app o apagó la pantalla: se suelta el micrófono.
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) return;
        stopDictation(true);
        if (hf && hf.state === "listen") { if (hf.rec) hf.rec.drop(); hf.rec = null; setState("pause"); }
      });
      addEventListener("pagehide", () => { if (synth) synth.cancel(); });
      if (synth && synth.addEventListener) synth.addEventListener("voiceschanged", () => { if (hf && !$("mg-voz-set").hidden) paintSettings(); });
    },
  };
})();
