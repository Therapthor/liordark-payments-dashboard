// Lámina de la portada: «EN VIVO · Ver ahora» si el directo está activo, o «PRÓXIMO DIRECTO»
// (portada, fecha, cuenta regresiva y «🔔 Recordarme») si hay uno programado y aún no se transmite.
(function () {
  "use strict";
  const IMG_RE = /^(\/[A-Za-z0-9_\-./%]+|https:\/\/[^\s"'<>]+)$/;
  const $ = id => document.getElementById(id);
  let tick = null, poll = null, skew = 0, startsAt = 0;

  function countText(ms) {
    if (ms <= 0) return "¡Empezamos en unos minutos!";
    const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
    const p = n => String(n).padStart(2, "0");
    return "Empieza en " + (d > 0 ? d + (d === 1 ? " día " : " días ") + h + " h " + m + " min" : p(h) + ":" + p(m) + ":" + p(ss));
  }
  function paintCount() { const e = $("sched-count"); if (e) e.textContent = countText(startsAt - (Date.now() + skew)); }
  function paintRemind(on) {
    const b = $("sched-remind"); if (!b) return;
    b.classList.toggle("is-on", !!on); b.setAttribute("aria-pressed", on ? "true" : "false");
    b.querySelector(".sched-remind-t").textContent = on ? "Recordatorio activado ✓" : "Recordarme";
  }

  function show(d) {
    const live = $("live-banner"), sch = $("sched-banner");
    if (d && d.active) {
      if (sch) sch.hidden = true;
      if (!live) return;
      $("live-banner-title").textContent = d.title || "Directo de Manguitope";
      const img = $("live-banner-img");
      if (d.bannerUrl && IMG_RE.test(d.bannerUrl)) { img.src = d.bannerUrl; img.hidden = false; }
      live.hidden = false;
      return;
    }
    if (live) live.hidden = true;
    const s = d && d.scheduled;
    if (!s || !sch) { if (sch) sch.hidden = true; return; }
    $("sched-title").textContent = s.title || "Directo de Manguitope";
    const ds = $("sched-desc"); ds.textContent = s.description || ""; ds.hidden = !s.description;
    $("sched-when").textContent = "📅 " + s.label + " (hora de Lima)";
    const img = $("sched-img");
    if (s.bannerUrl && IMG_RE.test(s.bannerUrl)) { img.src = s.bannerUrl; img.hidden = false; } else img.hidden = true;
    startsAt = s.startsAt; skew = (s.now || Date.now()) - Date.now();
    paintCount(); clearInterval(tick); tick = setInterval(paintCount, 1000);
    paintRemind(window.LiordarkRemind && window.LiordarkRemind.isOn());
    sch.hidden = false;
  }

  function load() {
    return fetch("/api/live/public", { credentials: "same-origin" })
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) show(d); return d; })
      .catch(() => null);
  }

  document.addEventListener("live-remind", e => paintRemind(e.detail && e.detail.on));
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-remind]");
    if (!b || b.id !== "sched-remind") return;
    if (window.LiordarkRemind) window.LiordarkRemind.toggle(); else location.href = "/#recordar-directo";
  });

  // La portada ya trae el estado del directo: la lámina sale con el primer dibujo (sin empujar la página después).
  try { const d = JSON.parse(document.getElementById("boot-data").textContent).live; if (d) show(d); } catch { /* sin datos: espera a load() */ }
  load();
  // Se actualiza sola (empezó la transmisión o se canceló/cambió la programación) sin recargar.
  poll = setInterval(() => { if (!document.hidden) load(); }, 20000);
})();
