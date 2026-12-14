// Configuración › 🎥 Directos. Servidor: routes/directos.routes.ts (/api/live/admin/*).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let wired = false, cfg = null, items = [], timer = null, link = null, linkTimer = null;

  function linkMsg(text, cls) {
    const e = $("dr-link-state"); e.hidden = !text; e.textContent = text || ""; e.className = "dr-link-state " + (cls || "");
  }
  // Cuenta regresiva del link; pregunta al servidor si ya lo abrieron o lo anularon.
  async function tickLink() {
    clearTimeout(linkTimer);
    if (!link) return;
    const left = Math.max(0, Math.ceil((link.expiresAt - Date.now()) / 1000));
    link.n = (link.n || 0) + 1;
    if (link.state === "pending" && link.n % 3 === 1) {
      try { const st = await call("GET", "/links/" + link.id); link.state = st.state; } catch { /* se reintenta */ }
    }
    if (link.state === "used") { linkMsg("✅ Link abierto. Ya no se puede volver a usar (quien lo abrió mira hasta 30 min).", "ok"); $("dr-link-box").hidden = true; return; }
    if (link.state === "revoked") { linkMsg("Link anulado — genera otro.", "warn"); $("dr-link-box").hidden = true; return; }
    if (link.state === "expired" || left === 0) { linkMsg("Link vencido — genera otro", "warn"); $("dr-link-box").hidden = true; return; }
    linkMsg("Vence en " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " si nadie lo abre.", "");
    linkTimer = setTimeout(tickLink, 1000);
  }

  async function call(method, path, body) {
    const res = await fetch("/api/live/admin" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  function msg(text, ok) {
    const el = $("dr-msg");
    el.hidden = !text; el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  const money = n => "S/ " + (Math.round(Number(n) * 100) / 100).toFixed(2).replace(/\.00$/, "");

  const MODE_TXT = {
    off: "Apagado: nadie puede ver el directo.",
    test: "🧪 MODO TEST: solo tú y los links de prueba ven el directo. La tienda no muestra nada y los precios de directo no se aplican.",
    all: "🔴 EN VIVO PARA TODOS: la portada muestra el banner y los precios de directo están activos.",
  };
  // ── Aviso por correo «¡Estamos en vivo!» (se envía en segundo plano; aquí se ve el avance) ──
  let mailTimer = null;
  const fmtDate = iso => new Date(String(iso).replace(" ", "T") + "Z").toLocaleString("es-PE", { timeZone: "America/Lima", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  async function refreshMail() {
    clearTimeout(mailTimer);
    const btn = $("dr-mail-btn"), st = $("dr-mail-status");
    let m;
    try { m = await call("GET", "/mail"); } catch { return null; }
    btn.disabled = m.mode !== "all" || (m.run && m.run.status === "running");
    const r = m.run;
    if (r) {
      st.textContent = r.status === "running"
        ? "Enviando… enviados " + r.sent + " de " + r.total + (r.failed ? " (" + r.failed + " con error)" : "")
        : "Aviso enviado el " + fmtDate(r.startedAt) + ": " + r.sent + " de " + r.total + (r.failed ? " (" + r.failed + " con error)" : "") + ".";
      if (r.status === "running") mailTimer = setTimeout(refreshMail, 3000);
    } else st.textContent = m.mode === "all" ? "Llegará a " + m.recipients + " clientes con correo verificado y sin baja." : "Disponible solo con «Transmitir para todos».";
    return m;
  }
  async function sendMail() {
    const m = await refreshMail();
    if (!m) { msg("No se pudo consultar."); return; }
    if (m.mode !== "all") { msg("Primero activa «Transmitir para todos»."); return; }
    if (m.run && m.run.status === "running") return;
    let resend = false;
    if (m.run) {
      if (!confirm("Ya avisaste de este directo el " + fmtDate(m.run.startedAt) + " (" + m.run.sent + " de " + m.run.total + ").\n\n¿Enviarlo de nuevo a " + m.recipients + " clientes?")) return;
      resend = true;
    } else if (!confirm("Se enviará «¡Estamos en vivo!» a " + m.recipients + " clientes (correo verificado y sin baja). Sale de a poco, 1 cada 2 segundos.\n\n¿Enviar?")) return;
    try { await call("POST", "/mail/start", { resend }); msg("", true); } catch (err) { msg(err.message); return; }
    refreshMail();
  }
  function paintActive() {
    document.querySelectorAll("#dr-modes .dr-mode").forEach(b => {
      const on = b.dataset.mode === cfg.mode;
      b.classList.toggle("on", on); b.setAttribute("aria-checked", on ? "true" : "false");
    });
    const bar = $("dr-modebar"); bar.className = "dr-modebar " + cfg.mode; bar.textContent = MODE_TXT[cfg.mode] || "";
  }
  function paintBanner() {
    const img = $("dr-banner-img");
    const ok = /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/.test(cfg.bannerUrl || "");
    img.hidden = !ok; if (ok) img.src = cfg.bannerUrl;
    $("dr-banner-del").hidden = !ok;
  }
  function paintItems() {
    const box = $("dr-items"); box.textContent = "";
    items.forEach((it, i) => {
      const p = cfg.catalog.find(c => c.platform === it.platform);
      const row = el("div", "dr-item");
      const name = el("div", "dr-item-name", p ? p.title : it.platform);
      name.appendChild(el("small", "", p && p.basePrice != null ? "Normal 1 mes: " + money(p.basePrice) : "Sin precio normal"));
      row.appendChild(name);
      const inp = el("input"); inp.type = "number"; inp.min = "0"; inp.step = "0.1"; inp.placeholder = "Precio directo";
      inp.value = it.price > 0 ? String(it.price) : "";
      inp.addEventListener("input", () => { it.price = parseFloat(inp.value) || 0; });
      row.appendChild(inp);
      const del = el("button", "btn-secondary btn-sm", "Quitar"); del.type = "button";
      del.addEventListener("click", () => { items.splice(i, 1); paintItems(); paintSelect(); });
      row.appendChild(del);
      box.appendChild(row);
    });
    if (!items.length) box.appendChild(el("p", "panel-hint", "Sin productos."));
  }
  function paintSelect() {
    const sel = $("dr-add-sel"); sel.textContent = "";
    cfg.catalog.filter(c => !items.some(i => i.platform === c.platform)).forEach(c => {
      const o = el("option", "", c.title + (c.basePrice != null ? " (" + money(c.basePrice) + ")" : "")); o.value = c.platform; sel.appendChild(o);
    });
  }
  function paintKey() {
    $("dr-key").textContent = cfg.key;
    $("dr-rtmp-key").textContent = "?user=obs&pass=" + cfg.key;
  }
  function render(d) {
    cfg = d; items = d.items.map(i => ({ platform: i.platform, price: i.price }));
    $("dr-title").value = d.title; $("dr-desc").value = d.description;
    $("dr-max").value = String(d.maxViewers || 25);
    $("dr-pass-price").value = d.passPrice; $("dr-pass-count").textContent = String(d.passCount || 0);
    paintActive(); paintBanner(); paintItems(); paintSelect(); paintKey(); refreshMail();
  }

  async function refreshStatus() {
    if ($("config-section-directos").hidden) return;
    try {
      const s = await call("GET", "/status");
      const e = $("dr-state");
      e.textContent = "Recibiendo señal de OBS: " + (s.onAir ? "sí" : "no") + " · Espectadores: " + s.viewers;
      e.classList.toggle("on", !!s.onAir);
      $("dr-slots").textContent = "Viendo ahora: " + s.slots + " / " + s.max;
    } catch { /* se reintenta */ }
  }

  // ── Imagen del banner: se comprime aquí y se sube como las del catálogo ──
  async function compress(file) {
    const src = await createImageBitmap(file, { imageOrientation: "from-image" });
    const render = (maxW, type, q, white) => {
      const s = Math.min(1, maxW / src.width), w = Math.round(src.width * s), h = Math.round(src.height * s);
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const x = c.getContext("2d"); if (white) { x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); }
      x.drawImage(src, 0, 0, w, h);
      return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error("No se pudo comprimir la imagen.")), type, q));
    };
    let main = await render(720, "image/webp", 0.8), small;
    if (main.type === "image/webp") small = await render(360, "image/webp", 0.8);
    else { main = await render(720, "image/jpeg", 0.84, true); small = await render(360, "image/jpeg", 0.84, true); }
    return { main, small, jpg: await render(720, "image/jpeg", 0.8, true) };
  }
  async function uploadBanner(file) {
    const { main, small, jpg } = await compress(file);
    const fd = new FormData();
    fd.append("label", "directo-banner"); fd.append("main", main, "main"); fd.append("small", small, "small"); fd.append("jpg", jpg, "jpg");
    const res = await fetch("/api/catalog/image", { method: "POST", credentials: "include", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo subir la imagen.");
    return data.url;
  }

  // ── 📅 Programar directo ──
  let sch = null, schImg = "";
  function smsg(t, ok) { const e = $("ds-msg"); e.hidden = !t; e.textContent = t || ""; e.style.color = ok ? "var(--mp-ok, #1f8a4c)" : ""; }
  function paintSchImg() {
    const ok = /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/.test(schImg || "");
    const i = $("ds-img"); i.hidden = !ok; if (ok) i.src = schImg;
    $("ds-img-del").hidden = !ok;
  }
  function runTxt(r, what) {
    if (!r) return "";
    return what + ": " + (r.status === "running" ? "enviando " + r.sent + " de " + r.total : "enviados " + r.sent + " de " + r.total + (r.failed ? " (" + r.failed + " con error)" : "")) + ". ";
  }
  function renderSched(d) {
    sch = d.schedule;
    const info = $("ds-info");
    if (!sch) {
      $("ds-title").value = ""; $("ds-desc").value = ""; $("ds-when").value = ""; schImg = "";
      $("ds-save").textContent = "Programar"; $("ds-cancel").hidden = true; info.hidden = true;
    } else {
      $("ds-title").value = sch.title; $("ds-desc").value = sch.description; $("ds-when").value = sch.startsAtLocal; schImg = sch.bannerUrl || "";
      $("ds-save").textContent = "Guardar cambios"; $("ds-cancel").hidden = false;
      info.hidden = false;
      info.textContent = (sch.started ? "✅ Ya empezó. " : sch.past ? "⏳ La hora ya pasó y todavía no transmites. " : "📅 Programado: " + sch.label + ". ")
        + sch.reminders + (sch.reminders === 1 ? " persona pidió recordatorio. " : " personas pidieron recordatorio. ")
        + runTxt(sch.hourRun, "Aviso de 1 h antes") + runTxt(sch.startRun, "Aviso «Empezó»");
    }
    paintSchImg();
    const subs = $("dr-mail-subs");
    subs.hidden = !(sch && sch.reminders);
    if (sch && sch.reminders) subs.textContent = "ℹ️ Las " + sch.reminders + " personas que pidieron recordatorio ya reciben su aviso automático al empezar; este botón avisa a los demás y no les repite el correo.";
  }
  async function loadSched() { try { renderSched(await call("GET", "/schedule")); } catch (err) { smsg(err.message); } }

  async function load() {
    wire();
    loadSched();
    try { render(await call("GET", "/config")); msg(""); } catch (err) { msg(err.message); }
    refreshStatus();
    clearInterval(timer); timer = setInterval(refreshStatus, 5000);
  }

  function wire() {
    if (wired) return;
    wired = true;
    document.querySelectorAll("#dr-modes .dr-mode").forEach(b => {
      b.addEventListener("click", async () => {
        const want = b.dataset.mode;
        if (want === cfg.mode) return;
        if (want === "all" && !confirm("¿Transmitir para todos? Se verá el banner «EN VIVO» en la tienda y se aplicarán los precios de directo.")) return;
        try { render(await call("POST", "/mode", { mode: want })); loadSched(); msg("", true); if (want === "off") linkMsg("", ""); }
        catch (err) { msg(err.message); }
      });
    });
    $("dr-mail-btn").addEventListener("click", sendMail);
    $("dr-mail-test").addEventListener("click", async () => {
      const t = $("dr-mail-test-msg"), b = $("dr-mail-test"); t.hidden = false;
      const to = $("dr-mail-test-to").value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { t.textContent = "Escribe un correo válido."; return; }
      b.disabled = true; t.textContent = "Enviando prueba…";
      try { await call("POST", "/mail/test", { to }); t.textContent = "Prueba enviada. Revisa tu bandeja (y spam)."; }
      catch (err) { t.textContent = err.message; }
      b.disabled = false;
    });
    $("dr-max-save").addEventListener("click", async () => {
      try { await call("POST", "/max", { max: parseInt($("dr-max").value, 10) }); msg("Tope guardado.", true); refreshStatus(); } catch (err) { msg(err.message); }
    });
    $("dr-link-new").addEventListener("click", async () => {
      msg("");
      try {
        const r = await call("POST", "/links");
        link = { id: r.id, url: r.url, expiresAt: r.expiresAt, state: "pending" };
        $("dr-link-url").textContent = r.url; $("dr-link-box").hidden = false;
        tickLink();
      } catch (err) { msg(err.message); }
    });
    $("dr-link-copy").addEventListener("click", async () => {
      const b = $("dr-link-copy");
      try { await navigator.clipboard.writeText($("dr-link-url").textContent); b.textContent = "¡Copiado!"; } catch { b.textContent = "Selecciona y copia"; }
      setTimeout(() => { b.textContent = "Copiar"; }, 1500);
    });
    $("dr-link-revoke").addEventListener("click", async () => {
      if (!confirm("¿Anular TODOS los links de prueba? Quien esté mirando con uno se corta al instante.")) return;
      try { await call("POST", "/links/revoke"); link = null; linkMsg("Todos los links fueron anulados.", "ok"); $("dr-link-box").hidden = true; } catch (err) { msg(err.message); }
    });
    $("dr-add-btn").addEventListener("click", () => {
      const v = $("dr-add-sel").value; if (!v) return;
      items.push({ platform: v, price: 0 }); paintItems(); paintSelect();
    });
    $("ds-img-btn").addEventListener("click", () => $("ds-file").click());
    $("ds-file").addEventListener("change", async () => {
      const f = $("ds-file").files[0]; $("ds-file").value = "";
      if (!f) return;
      smsg("Subiendo imagen…", true);
      try { schImg = await uploadBanner(f); paintSchImg(); smsg("Imagen lista. Toca «Programar» para guardar.", true); } catch (err) { smsg(err.message); }
    });
    $("ds-img-del").addEventListener("click", () => { schImg = ""; paintSchImg(); });
    $("ds-save").addEventListener("click", async () => {
      smsg("");
      try {
        renderSched(await call("PUT", "/schedule", { title: $("ds-title").value, description: $("ds-desc").value, bannerUrl: schImg, startsAtLocal: $("ds-when").value }));
        smsg("Guardado. La tienda ya muestra «Próximo directo».", true);
      } catch (err) { smsg(err.message); }
    });
    $("ds-cancel").addEventListener("click", async () => {
      if (!confirm("¿Cancelar el directo programado? Se quitan los recordatorios pedidos y la lámina de la tienda.")) return;
      try { renderSched(await call("DELETE", "/schedule")); smsg("Directo programado cancelado.", true); } catch (err) { smsg(err.message); }
    });
    $("dr-banner-btn").addEventListener("click", () => $("dr-banner-file").click());
    $("dr-banner-file").addEventListener("change", async () => {
      const f = $("dr-banner-file").files[0]; $("dr-banner-file").value = "";
      if (!f) return;
      msg("Subiendo imagen…", true);
      try { cfg.bannerUrl = await uploadBanner(f); paintBanner(); msg("Imagen lista. Toca «Guardar».", true); } catch (err) { msg(err.message); }
    });
    $("dr-banner-del").addEventListener("click", () => { cfg.bannerUrl = ""; paintBanner(); });
    $("dr-save").addEventListener("click", async () => {
      msg("");
      try {
        render(await call("PUT", "/config", { title: $("dr-title").value, description: $("dr-desc").value, bannerUrl: cfg.bannerUrl, items, passPrice: $("dr-pass-price").value }));
        msg("Guardado.", true);
      } catch (err) { msg(err.message); }
    });
    $("dr-regen").addEventListener("click", async () => {
      if (!confirm("¿Regenerar la clave? La anterior dejará de funcionar y tendrás que ponerla de nuevo en OBS.")) return;
      try { render(await call("POST", "/regenerate-key")); msg("Clave nueva lista. Cópiala a OBS.", true); } catch (err) { msg(err.message); }
    });
    $("dr-preview").addEventListener("click", () => { window.open("/directo-preview", "_blank", "noopener"); });
    document.querySelectorAll("#config-section-directos [data-copy]").forEach(b => {
      b.addEventListener("click", async () => {
        const t = $(b.dataset.copy).textContent;
        try { await navigator.clipboard.writeText(t); b.textContent = "¡Copiado!"; } catch { b.textContent = "Selecciona y copia"; }
        setTimeout(() => { b.textContent = "Copiar"; }, 1500);
      });
    });
  }

  window.LiordarkDirectos = { load };
})();
