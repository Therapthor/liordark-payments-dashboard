// ─────────────────────────────────────────────────────────────
// 📣 PRIMER MASIVO (Pagos › Renovaciones) — aviso de una sola vez por
// campanita + correo. El avance sale del servidor (sobrevive a recargar).
// Ver src/services/masivo.service.ts.
// ─────────────────────────────────────────────────────────────
(function () {
  const $ = (id) => document.getElementById(id);
  let timer = null;
  let counts = null;
  let drafted = false;
  let previewTimer = null;

  async function api(path, options = {}) {
    const res = await fetch("/api/masivo" + path, {
      credentials: "include",
      headers: options.body ? { "Content-Type": "application/json" } : {},
      ...options,
    });
    if (res.status === 401) { location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n = (v) => Number(v || 0).toLocaleString("es-PE");
  function fmtDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Lima" }) + " " +
      d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", timeZone: "America/Lima" });
  }
  function chips(p) {
    return `<span class="ok">✅ Enviados: ${n(p.sent)}</span><span class="${p.failed ? "bad" : ""}">❌ Fallidos: ${n(p.failed)}</span><span>⏳ Pendientes: ${n(p.pending)}</span>`;
  }

  function renderCounts() {
    if (!counts) return;
    const w = $("masivo-wholesalers").checked;
    const campanita = counts.customers + (w ? counts.wholesalers : 0);
    const emails = w ? counts.emailsWithWholesalers : counts.customersWithEmail;
    $("masivo-counts").innerHTML =
      `<span>🔔 Campanita: ${n(campanita)} (${n(counts.customers)} clientes${w ? ` + ${n(counts.wholesalers)} mayoristas` : ""})</span>` +
      `<span>📧 Correos: ${n(emails)} (sin repetir)</span>` +
      `<span>⏱ ~${Math.max(1, Math.ceil(emails * 0.6 / 60))} min en enviarse</span>`;
  }

  async function refreshPreview() {
    const subject = $("masivo-subject").value, message = $("masivo-message").value;
    try {
      const r = await api("/preview", { method: "POST", body: JSON.stringify({ subject, message }) });
      $("masivo-preview").srcdoc = r.html;
      $("masivo-error").hidden = true;
    } catch (err) { $("masivo-error").textContent = err.message; $("masivo-error").hidden = false; }
  }
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(refreshPreview, 350); }

  function render(o) {
    $("masivo-loading").hidden = true;
    const st = o.state, p = o.progress;
    $("masivo-form").hidden = st.status !== "idle";
    $("masivo-run").hidden = !(st.status === "running" || st.status === "paused");
    $("masivo-done").hidden = st.status !== "done";
    clearTimeout(timer);
    if (st.status === "idle") {
      counts = o.counts;
      if (!drafted) {
        drafted = true;
        $("masivo-subject").value = o.defaults.subject;
        $("masivo-message").value = o.defaults.message;
        refreshPreview();
      }
      renderCounts();
      $("masivo-send-btn").disabled = !o.emailConfigured;
      if (!o.emailConfigured) { $("masivo-error").textContent = "Falta configurar el servicio de correo (Resend): sin eso no se puede enviar."; $("masivo-error").hidden = false; }
    } else if (st.status === "done") {
      $("masivo-done-text").textContent = `🔒 Enviado el ${fmtDate(st.finishedAt)} a ${n(st.notified + st.wholesalersNotified)} clientes · ${n(p.sent)} correos`;
      $("masivo-done-progress").innerHTML = chips(p) + (st.wholesalersNotified ? `<span>Incluye ${n(st.wholesalersNotified)} mayoristas</span>` : "");
    } else {
      const total = p.sent + p.failed + p.pending;
      $("masivo-run-title").textContent = st.status === "paused" ? "⏸ Envío en pausa" : "📤 Enviando correos en segundo plano…";
      $("masivo-bar-fill").style.width = (total ? Math.round(100 * (p.sent + p.failed) / total) : 0) + "%";
      $("masivo-progress").innerHTML = chips(p);
      $("masivo-pause-reason").hidden = !st.pauseReason;
      $("masivo-pause-reason").textContent = st.pauseReason || "";
      const d = o.daily || { cap: 0, sentToday: 0, quotaHit: false };
      const waiting = st.status === "running" && st.waitUntil && Date.parse(st.waitUntil) > Date.now();
      if (waiting) $("masivo-run-title").textContent = "🌙 Tanda de hoy lista: sigue solo mañana a las 6 am";
      $("masivo-daily").textContent = `Hoy salieron ${n(d.sentToday)} correos en total (${n(d.masivoToday || 0)} del masivo). El masivo se detiene al llegar a ${n(d.cap)} en el día.` + (d.quotaHit ? " El servicio de correo avisó que se acabó el cupo de hoy." : "");
      if (document.activeElement !== $("masivo-cap-input")) $("masivo-cap-input").value = d.cap || "";
      $("masivo-pause-btn").hidden = st.status !== "running";
      $("masivo-resume-btn").hidden = st.status !== "paused";
      if (st.status === "running") timer = setTimeout(load, waiting ? 60000 : 2000);
    }
  }

  async function load() {
    if (!$("masivo-card")) return;
    try { render(await api("")); }
    catch (err) { $("masivo-loading").hidden = false; $("masivo-loading").textContent = err.message; }
  }

  function init() {
    if (!$("masivo-card")) return;
    $("masivo-subject").addEventListener("input", schedulePreview);
    $("masivo-message").addEventListener("input", schedulePreview);
    $("masivo-wholesalers").addEventListener("change", renderCounts);
    $("masivo-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const w = $("masivo-wholesalers").checked;
      const campanita = counts.customers + (w ? counts.wholesalers : 0);
      const emails = w ? counts.emailsWithWholesalers : counts.customersWithEmail;
      // 1.ª confirmación
      if (!confirm(`Vas a avisar a ${n(campanita)} personas por campanita y a ${n(emails)} por correo.\n\nSolo se puede hacer UNA vez y no se puede deshacer. ¿Seguir?`)) return;
      // 2.ª confirmación
      const word = prompt("Para confirmar, escribe ENVIAR (en mayúsculas):");
      if (word === null) return;
      if (word.trim() !== "ENVIAR") { alert("No se envió nada: tenías que escribir ENVIAR."); return; }
      const btn = $("masivo-send-btn");
      btn.disabled = true;
      try {
        render(await api("/send", { method: "POST", body: JSON.stringify({
          subject: $("masivo-subject").value, message: $("masivo-message").value, includeWholesalers: w, confirm: "ENVIAR",
        }) }));
      } catch (err) { $("masivo-error").textContent = err.message; $("masivo-error").hidden = false; btn.disabled = false; load(); }
    });
    $("masivo-pause-btn").addEventListener("click", async () => { try { render(await api("/pause", { method: "POST" })); } catch (err) { alert(err.message); } });
    $("masivo-cap-save").addEventListener("click", async () => {
      try { render(await api("/daily-cap", { method: "POST", body: JSON.stringify({ cap: Number($("masivo-cap-input").value) }) })); }
      catch (err) { alert(err.message); }
    });
    $("masivo-resume-btn").addEventListener("click", async () => { try { render(await api("/resume", { method: "POST" })); } catch (err) { alert(err.message); } });
  }

  document.addEventListener("DOMContentLoaded", init);
  window.LiordarkMasivo = { load };
})();
