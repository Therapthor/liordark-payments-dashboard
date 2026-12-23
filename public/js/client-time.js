// 📅 Corregir tiempo de un cliente (Accesos): se le puso de más o de menos.
// Elige el plan que pidió, suma o resta, o pon la fecha exacta. Se ve el
// antes y el después, y el último cambio se puede deshacer.
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DAY = 86400e3, ms = d => Date.parse(d + "T00:00:00Z");
  const add = (d, n) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
  const diff = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
  const fmt = d => (d ? new Date(ms(d)).toLocaleDateString("es-PE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(".", "") : "sin fecha");
  const dias = n => `${Math.abs(n)} ${Math.abs(n) === 1 ? "día" : "días"}`;
  const plan = (v, m) => (v.plans.find(p => p.months === m) || {}).label || (m === 12 ? "1 año" : m === 1 ? "1 mes" : `${m} meses`);

  async function api(id, body) {
    const r = await fetch(`/api/access/profiles/${id}/client-time`, { cache: "no-store", ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || "No se pudo. Intenta de nuevo.");
    return d;
  }

  async function open(profileId, after) {
    let v;
    try { v = await api(profileId); } catch (e) { alert(e.message); return; }
    const old = document.getElementById("client-time-modal"); if (old) old.remove();
    const box = document.createElement("div");
    box.id = "client-time-modal"; box.className = "modal-backdrop";
    const base = v.date || v.today, cur = v.plans.find(p => p.months === (v.months || 1)) || v.plans[0];
    // Desde cuándo se le contó: su fecha menos los días de su plan (nunca después de hoy).
    const start = [add(base, -cur.days), v.today].sort()[0];
    let date = base, months = null;
    box.innerHTML = `<form class="modal-card ct" role="dialog" aria-modal="true" aria-labelledby="ct-title">
      <div class="modal-head"><h3 id="ct-title">📅 Corregir tiempo</h3><button type="button" class="modal-x" data-x aria-label="Cerrar">✕</button></div>
      <p class="ct-who"><b>${esc(v.platform)}</b> · cliente …${esc(v.phoneTail)}${v.months ? " · plan de " + esc(plan(v, v.months)) : ""}</p>
      ${v.undo ? `<div class="ct-undo"><span>Último cambio: ${esc(fmt(v.undo.from))} → <b>${esc(fmt(v.undo.to))}</b></span><button type="button" class="btn-secondary btn-sm" data-undo>↩️ Deshacer</button></div>` : ""}
      <div class="ct-lab">¿Cuánto pidió en realidad?</div>
      <div class="co-months ct-plans">${v.plans.map(p => `<button type="button" data-m="${p.months}">${esc(p.label)}</button>`).join("")}</div>
      <p class="ct-hint">Se cuenta desde el ${esc(fmt(start))}.</p>
      <div class="ct-lab">O suma y resta</div>
      <div class="co-months ct-steps">${[[-30, "−1 mes"], [-1, "−1 día"], [1, "+1 día"], [30, "+1 mes"]].map(([n, t]) => `<button type="button" data-n="${n}">${t}</button>`).join("")}</div>
      <label class="ct-date">O la fecha exacta<input type="date" id="ct-date" min="${v.today}" max="${add(v.today, 800)}" required></label>
      <div class="ct-prev" aria-live="polite"><div><small>Antes</small><b>${esc(fmt(v.date))}</b></div><i>→</i><div><small>Queda</small><b id="ct-new"></b></div><em id="ct-diff"></em></div>
      <p class="ct-hint">Al cliente no le llega aviso: solo verá su fecha nueva.</p>
      <p class="form-error" id="ct-err" role="alert" hidden></p>
      <div class="modal-actions"><button type="button" class="btn-secondary" data-x>Cancelar</button><button type="submit" class="btn-primary" id="ct-ok">Guardar</button></div></form>`;
    document.body.appendChild(box);
    const $ = s => box.querySelector(s), input = $("#ct-date"), err = $("#ct-err"), ok = $("#ct-ok");
    const close = () => { box.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);

    function paint() {
      if (input.value !== date) input.value = date;
      box.querySelectorAll("[data-m]").forEach(b => { const on = Number(b.dataset.m) === months; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(date), past = valid && date < v.today, d = valid ? diff(base, date) : 0, same = date === v.date && (months === null || months === v.months);
      $("#ct-new").textContent = valid ? fmt(date) : "—";
      const left = valid ? diff(v.today, date) : 0;
      $("#ct-diff").textContent = !valid ? "" : (d ? `${dias(d)} ${d < 0 ? "menos" : "más"} · ` : "") + (past ? "ya pasó" : left === 0 ? "vence hoy" : `le quedan ${dias(left)}`);
      $(".ct-prev").classList.toggle("less", d < 0); $(".ct-prev").classList.toggle("more", d > 0);
      err.hidden = !past; if (past) err.textContent = "Esa fecha ya pasó. Si el cliente ya no sigue, usa 🗑 para liberarlo.";
      ok.disabled = !valid || past || same;
    }
    async function send(body, msg) {
      box.querySelectorAll("button").forEach(b => { b.disabled = true; });
      try {
        const r = await api(profileId, body); close();
        if (window.MP && MP.toast) MP.toast(`✅ ${msg} ${fmt(r.date)}`);
        if (after) after();
      } catch (e) { box.querySelectorAll("button").forEach(b => { b.disabled = false; }); paint(); err.textContent = e.message; err.hidden = false; }
    }
    box.addEventListener("click", e => {
      if (e.target === box || e.target.closest("[data-x]")) return close();
      const m = e.target.closest("[data-m]"), n = e.target.closest("[data-n]");
      if (m) { months = Number(m.dataset.m); date = add(start, v.plans.find(p => p.months === months).days); paint(); }
      else if (n) { months = null; date = add(date || base, Number(n.dataset.n)); paint(); }
      else if (e.target.closest("[data-undo]")) send({ undo: true }, "Deshecho: vence el");
    });
    input.addEventListener("input", () => { months = null; date = input.value; paint(); });
    $("form").addEventListener("submit", e => { e.preventDefault(); if (!ok.disabled) send({ date, months, expected: v.date }, "Ahora vence el"); });
    paint();
    $("[data-m]").focus({ preventScroll: true });
  }
  window.LiordarkClientTime = { open };
})();
