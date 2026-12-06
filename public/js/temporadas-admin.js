// Configuración › 🎨 Banners de la tienda. Servidor: routes/temporadas.routes.ts (/api/temporadas).
// Las vistas previas usan el MISMO motor que la tienda (public-store/js/temporadas.js, servido como /tp/temporadas.js).
// No pide nada hasta que se abre la sección (load).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];
  const CLASSIC = { id: "clasico", name: "Clásico", emoji: "🥭", designs: ["Naranja mango"] };
  let state = null, wired = false, mobile = false, engine = null, io = null;
  const killers = new Map();

  async function call(method, path, body) {
    const res = await fetch("/api/temporadas" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo guardar.");
    return data;
  }
  function msg(text, ok) {
    const el = $("tp-msg");
    if (!el) return;
    el.hidden = !text; el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }
  // Carga el motor una sola vez (sin que se meta a la banda de la tienda: aquí no hay).
  function loadEngine() {
    if (engine) return engine;
    engine = new Promise((resolve, reject) => {
      window.TEMPORADAS_NO_INIT = true;
      const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/tp/temporadas.css"; document.head.appendChild(l);
      const s = document.createElement("script"); s.src = "/tp/temporadas.js";
      s.onload = () => resolve(window.Temporadas); s.onerror = () => { engine = null; reject(new Error("No se pudo cargar el motor de banners.")); };
      document.head.appendChild(s);
    });
    return engine;
  }
  const dm = ([d, m]) => `${d} de ${MONTHS[m - 1]}`;
  const nameOf = (id) => { const e = state.events.find(x => id.startsWith(x.id + "-")); return e ? `${e.emoji} ${e.name} · ${e.designs[+id.slice(-1) - 1]}` : "🥭 Clásico · Naranja mango"; };

  function head() {
    const a = state.active;
    $("tp-now").innerHTML = `Ahora se ve: <b>${esc(a.event ? state.events.find(e => e.id === a.event).emoji : "🥭")} ${esc(a.eventName)} · ${esc(a.designName)}</b> <span class="tp-tag">${a.source === "manual" ? "elegido a mano" : "automático por fecha"}</span>`;
    const auto = state.config.mode === "auto";
    $("tp-mode-auto").classList.toggle("active", auto);
    $("tp-mode-manual").classList.toggle("active", !auto);
    $("tp-mode-help").textContent = auto
      ? "La tienda cambia sola según el calendario de abajo (hora de Lima). Elige cuál de los 3 diseños usa cada evento."
      : "La tienda muestra siempre el diseño que elijas con «Usar este», sin importar la fecha.";
    document.querySelectorAll(".tp-cal-note").forEach(n => { n.hidden = auto; });
  }

  function dateRow(e) {
    const r = e.range;
    const mopts = (sel) => MONTHS.map((m, i) => `<option value="${i + 1}"${i + 1 === sel ? " selected" : ""}>${m}</option>`).join("");
    return `<div class="tp-dates" data-ev="${e.id}">
      <span class="tp-dl">Desde</span><input type="number" min="1" max="31" value="${r.from[0]}" data-k="fd" aria-label="Día de inicio"><select data-k="fm" aria-label="Mes de inicio">${mopts(r.from[1])}</select>
      <span class="tp-dl">hasta</span><input type="number" min="1" max="31" value="${r.to[0]}" data-k="td" aria-label="Día de fin"><select data-k="tm" aria-label="Mes de fin">${mopts(r.to[1])}</select>
      <button class="btn-secondary btn-sm" type="button" data-act="save-range" disabled>Guardar fechas</button>
      ${e.custom ? `<button class="btn-secondary btn-sm" type="button" data-act="reset-one">Restablecer</button>` : ""}
      <label class="tp-en"><input type="checkbox" data-act="enabled"${e.enabled ? " checked" : ""}> Usar en automático</label>
      ${e.dynamic && !e.custom ? `<small class="tp-dyn">Fecha variable: se calcula cada año (este año ${dm(r.from)} al ${dm(r.to)}).</small>` : ""}
    </div>`;
  }

  function designCard(evId, n, name) {
    const did = `${evId}-${n}`;
    const isActive = state.active.design === did;
    const ev = state.events.find(x => x.id === evId);
    const isAuto = ev && ev.autoDesign === n;
    return `<div class="tp-card${isActive ? " on" : ""}" data-d="${did}">
      <div class="tp-prevhost" data-prev="${did}"></div>
      <div class="tp-card-foot">
        <div class="tp-card-name"><b>${n}</b> ${esc(name)}${isActive ? ' <span class="tp-badge now">En uso ahora</span>' : ""}${isAuto ? ' <span class="tp-badge auto">Automático</span>' : ""}</div>
        <div class="tp-card-btns">
          <button class="btn-primary btn-sm" type="button" data-act="use" data-d="${did}"${state.config.mode === "manual" && state.config.manual === did ? " disabled" : ""}>${state.config.mode === "manual" && state.config.manual === did ? "✔ En uso" : "Usar este"}</button>
          ${ev ? `<button class="btn-secondary btn-sm" type="button" data-act="auto" data-ev="${evId}" data-n="${n}"${isAuto ? " disabled" : ""}>${isAuto ? "✔ Para el automático" : "Usar en automático"}</button>` : ""}
        </div>
      </div></div>`;
  }

  function render() {
    head();
    const classicActive = state.active.design === "clasico-1";
    const classic = `<section class="tp-ev"><div class="tp-ev-head"><h3>🥭 Clásico <small>naranja de siempre, sin temporada</small></h3></div>
      <div class="tp-grid">${designCard("clasico", 1, "Naranja mango").replace('data-act="auto"', 'data-act="auto" hidden')}</div></section>`;
    const evs = state.events.map(e => `<section class="tp-ev${e.enabled ? "" : " off"}" id="tp-ev-${e.id}">
        <div class="tp-ev-head"><h3>${e.emoji} ${esc(e.name)}${state.active.event === e.id && state.active.source === "auto" ? ' <span class="tp-badge now">Hoy</span>' : ""}</h3>${e.season ? '<span class="tp-tag">estación</span>' : '<span class="tp-tag ev">evento (le gana a las estaciones)</span>'}</div>
        ${dateRow(e)}
        <div class="tp-grid">${e.designs.map((nm, i) => designCard(e.id, i + 1, nm)).join("")}</div>
      </section>`).join("");
    $("tp-list").innerHTML = classic + evs;
    // el «clásico» no tiene botón de automático
    $("tp-list").querySelectorAll('[data-act="auto"][hidden]').forEach(b => b.remove());
    mountPreviews();
  }

  async function mountPreviews() {
    killers.forEach(k => k()); killers.clear();
    if (io) io.disconnect();
    const T = await loadEngine();
    io = new IntersectionObserver(es => es.forEach(en => {
      if (!en.isIntersecting) return;
      const host = en.target; io.unobserve(host);
      killers.set(host, T.preview(host, host.dataset.prev, { mobile }));
    }), { rootMargin: "120px" });
    $("tp-list").querySelectorAll(".tp-prevhost").forEach(h => { h.style.aspectRatio = mobile ? "390 / 277" : "1280 / 400"; io.observe(h); });
  }

  async function patch(body, okText) {
    try { state = await call("PUT", "", body); msg(okText || "Guardado ✔", true); render(); }
    catch (e) { msg(e.message); }
  }

  function wire() {
    if (wired) return; wired = true;
    $("tp-mode-auto").addEventListener("click", () => patch({ mode: "auto" }));
    $("tp-mode-manual").addEventListener("click", () => patch({ mode: "manual" }));
    $("tp-view-desk").addEventListener("click", () => setView(false));
    $("tp-view-mob").addEventListener("click", () => setView(true));
    $("tp-reset").addEventListener("click", async () => {
      if (!confirm("¿Volver todas las fechas a las que vienen por defecto?")) return;
      try { state = await call("POST", "/reset-ranges"); msg("Fechas restablecidas ✔", true); render(); } catch (e) { msg(e.message); }
    });
    const list = $("tp-list");
    list.addEventListener("click", e => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      const act = b.dataset.act;
      if (act === "use") patch({ mode: "manual", manual: b.dataset.d }, "Listo: la tienda muestra este diseño ✔");
      else if (act === "auto") patch({ auto: { [b.dataset.ev]: +b.dataset.n } }, "Elegido para el automático ✔");
      else if (act === "save-range") {
        const row = b.closest(".tp-dates"), v = k => +row.querySelector(`[data-k="${k}"]`).value;
        patch({ ranges: { [row.dataset.ev]: { from: [v("fd"), v("fm")], to: [v("td"), v("tm")] } } }, "Fechas guardadas ✔");
      } else if (act === "reset-one") patch({ ranges: { [b.closest(".tp-dates").dataset.ev]: null } }, "Fechas restablecidas ✔");
    });
    list.addEventListener("input", e => { const row = e.target.closest(".tp-dates"); const sb = row && row.querySelector('[data-act="save-range"]'); if (sb && e.target.dataset.k) sb.disabled = false; });
    list.addEventListener("change", e => { if (e.target.dataset.act === "enabled") patch({ enabled: { [e.target.closest(".tp-dates").dataset.ev]: e.target.checked } }, e.target.checked ? "Evento activado ✔" : "Evento desactivado: no se usará en automático"); });
  }
  function setView(m) {
    mobile = m;
    $("tp-view-desk").classList.toggle("active", !m); $("tp-view-mob").classList.toggle("active", m);
    if (state) mountPreviews();
  }

  async function load() {
    wire();
    const tab = document.querySelector('.config-subnav-item[data-config-section="temporadas"]');
    const bar = tab && tab.parentElement;
    if (bar && bar.scrollWidth > bar.clientWidth) bar.scrollLeft += tab.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - tab.offsetWidth) / 2;
    try { state = await call("GET", ""); msg(""); render(); }
    catch (e) { $("tp-list").innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }
  window.LiordarkTemporadas = { load };
})();
