/* ═══════════════════════════════════════════════════════════════
   Configuración › Correos — conectar Outlook/Hotmail (inicio de sesión
   oficial de Microsoft con código) y Gmail (contraseña de aplicación)
   para leer los códigos de inicio de sesión. Probar y desconectar.
   ═══════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(path, options = {}) {
    const res = await fetch("/api/mail" + path, {
      credentials: "include",
      headers: options.body ? { "Content-Type": "application/json" } : {},
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "No se pudo conectar. Intenta de nuevo.");
    return data;
  }

  function ago(sqlite) {
    if (!sqlite) return "";
    const d = new Date(String(sqlite).replace(" ", "T") + "Z");
    const min = Math.round((Date.now() - d.getTime()) / 60000);
    if (Number.isNaN(min)) return "";
    if (min < 1) return "hace un momento";
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    return h < 24 ? `hace ${h} h` : d.toLocaleDateString("es-PE", { day: "numeric", month: "short" });
  }

  let state = null;

  function paintClient() {
    const id = state.microsoftClientId || "";
    $("mlc-ms-id").value = id;
    $("mlc-ms-connect").disabled = !id;
    $("mlc-ms-note").textContent = id
      ? "✓ Listo. Ya puedes conectar tus Outlook."
      : "Primero pega aquí el «ID de la aplicación» (se crea una sola vez en Microsoft; te guío paso a paso).";
  }

  function rowHtml(c) {
    const ok = c.status === "ok";
    return `<div class="mlc-item" data-id="${c.id}">
      <span class="mlc-logo ${c.provider === "gmail" ? "g" : "ms"}" aria-hidden="true">${c.provider === "gmail" ? "G" : "O"}</span>
      <div class="mlc-item-txt">
        <b>${esc(c.email)}</b>
        <small class="${ok ? "" : "bad"}">${ok ? "Conectado" + (c.lastOkAt ? " · usado " + esc(ago(c.lastOkAt)) : "") : "Con error: " + esc(c.lastError)}</small>
        <small class="mlc-test" hidden></small>
      </div>
      <div class="mlc-item-acts">
        <button class="btn-secondary btn-sm" data-act="test" type="button">Probar</button>
        <button class="btn-secondary btn-sm mlc-off" data-act="off" type="button">Desconectar</button>
      </div>
    </div>`;
  }

  function render() {
    paintClient();
    const list = state.connections || [];
    $("mlc-list").innerHTML = list.length
      ? list.map(rowHtml).join("")
      : `<p class="panel-hint">Todavía no conectaste ningún correo.</p>`;
  }

  // Diagnóstico: correos de los últimos 7 días por tipo (solo totales).
  async function loadStats() {
    const box = $("mail-stats");
    if (!box) return;
    try {
      const r = await api("/stats");
      const head = r.configured ? "" : `<p class="form-error">Falta configurar el servicio de correo (Resend): ningún correo sale.</p>`;
      const rows = r.rows.length
        ? `<table class="mail-stats-table"><thead><tr><th>Tipo</th><th>Enviados</th><th>Fallidos</th></tr></thead><tbody>` +
          r.rows.map(x => `<tr><td>${esc(x.label)}</td><td>${x.sent}</td><td${x.failed ? ' class="bad"' : ""}>${x.failed}</td></tr>`).join("") +
          `<tr class="total"><td>Total</td><td>${r.sent}</td><td${r.failed ? ' class="bad"' : ""}>${r.failed}</td></tr></tbody></table>`
        : `<p class="panel-hint">Todavía no salió ningún correo en estos 7 días.</p>`;
      box.innerHTML = head + rows;
    } catch (err) { box.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  }

  // Estado de entrega: el secreto del webhook nunca vuelve (solo «configurado · …últimos 4»).
  function paintWebhook(r) {
    $("rw-status").textContent = r.configured ? `✓ Configurado · …${r.tail}` : "Sin configurar: la tienda solo mostrará «enviado».";
    $("rw-url").textContent = r.url;
    const t = r.totals || {};
    $("rw-totals").innerHTML = r.configured
      ? `<table class="mail-stats-table"><thead><tr><th>Últimos 7 días</th><th>Correos</th></tr></thead><tbody>
          <tr><td>Entregados</td><td>${t.delivered || 0}</td></tr>
          <tr><td>Rebotados</td><td${t.bounced ? ' class="bad"' : ""}>${t.bounced || 0}</td></tr>
          <tr><td>Demorados</td><td>${t.delayed || 0}</td></tr>
          <tr><td>Marcados como spam</td><td${t.complained ? ' class="bad"' : ""}>${t.complained || 0}</td></tr>
          <tr><td>Bloqueados por Resend</td><td${t.suppressed ? ' class="bad"' : ""}>${t.suppressed || 0}</td></tr></tbody></table>`
      : "";
  }
  async function loadWebhook() {
    if (!$("rw-card")) return;
    try { paintWebhook(await api("/resend-webhook")); } catch (err) { $("rw-status").textContent = err.message; }
  }
  if ($("rw-form")) $("rw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const note = $("rw-note");
    const secret = $("rw-secret").value.trim();
    if (!secret) { note.textContent = "Pega el secreto (whsec_…)."; return; }
    try {
      paintWebhook(await api("/resend-webhook", { method: "PUT", body: JSON.stringify({ secret }) }));
      $("rw-secret").value = "";
      note.textContent = "✓ Guardado. Desde ahora la tienda sabrá si el correo llegó.";
    } catch (err) { note.textContent = err.message; }
  });

  async function load() {
    loadStats();
    loadWebhook();
    try { state = await api(""); render(); }
    catch (err) { $("mlc-list").innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  }

  $("mlc-ms-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/microsoft", { method: "PUT", body: JSON.stringify({ clientId: $("mlc-ms-id").value }) });
      state.microsoftClientId = r.microsoftClientId;
      paintClient();
    } catch (err) { $("mlc-ms-note").textContent = err.message; }
  });

  // Outlook: código de Microsoft + espera a que el dueño inicie sesión.
  let pollTimer = null;
  $("mlc-ms-connect").addEventListener("click", async () => {
    const btn = $("mlc-ms-connect");
    btn.disabled = true;
    clearTimeout(pollTimer);
    try {
      const r = await api("/outlook/start", { method: "POST" });
      $("mlc-device").hidden = false;
      $("mlc-device-code").textContent = r.userCode;
      $("mlc-device-link").href = r.verificationUri;
      $("mlc-device-link").textContent = r.verificationUri.replace(/^https?:\/\//, "");
      $("mlc-device-state").innerHTML = `<span class="mlc-spin" aria-hidden="true"></span>Esperando que inicies sesión…`;
      const poll = async () => {
        try {
          const st = await api("/outlook/status/" + encodeURIComponent(r.pendingId));
          if (st.state === "waiting") { pollTimer = setTimeout(poll, 3000); return; }
          if (st.state === "done") {
            $("mlc-device-state").innerHTML = `✅ Conectado: <b>${esc(st.email)}</b>`;
            setTimeout(() => { $("mlc-device").hidden = true; }, 4000);
            btn.disabled = false;
            load();
            return;
          }
          $("mlc-device-state").textContent = "❌ " + st.message;
          btn.disabled = false;
        } catch (err) {
          $("mlc-device-state").textContent = "❌ " + err.message;
          btn.disabled = false;
        }
      };
      pollTimer = setTimeout(poll, 3000);
    } catch (err) {
      $("mlc-device").hidden = false;
      $("mlc-device-code").textContent = "—";
      $("mlc-device-state").textContent = "❌ " + err.message;
      btn.disabled = false;
    }
  });

  $("mlc-device-code").addEventListener("click", async (e) => {
    const code = e.currentTarget.textContent.trim();
    if (!code || code === "—") return;
    try { await navigator.clipboard.writeText(code); e.currentTarget.classList.add("copied"); setTimeout(() => e.currentTarget.classList.remove("copied"), 1200); } catch { /* sin portapapeles */ }
  });

  $("mlc-g-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("mlc-g-error");
    err.hidden = true;
    const btn = $("mlc-g-btn");
    btn.disabled = true; btn.textContent = "Conectando…";
    try {
      await api("/gmail", { method: "POST", body: JSON.stringify({ email: $("mlc-g-email").value, appPassword: $("mlc-g-pass").value }) });
      $("mlc-g-email").value = ""; $("mlc-g-pass").value = "";
      await load();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    btn.disabled = false; btn.textContent = "+ Conectar Gmail";
  });

  $("mlc-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const item = btn.closest(".mlc-item");
    const id = item.dataset.id;
    if (btn.dataset.act === "off") {
      const email = item.querySelector("b").textContent;
      if (!confirm(`¿Desconectar ${email}? El panel deja de leer sus códigos al instante.`)) return;
      btn.disabled = true;
      try { await api("/" + id, { method: "DELETE" }); await load(); } catch (ex) { btn.disabled = false; alert(ex.message); }
      return;
    }
    btn.disabled = true; btn.textContent = "Probando…";
    const out = item.querySelector(".mlc-test");
    try {
      const r = await api("/" + id + "/test", { method: "POST" });
      out.hidden = false; out.className = "mlc-test " + (r.ok ? "ok" : "bad"); out.textContent = r.message;
    } catch (ex) { out.hidden = false; out.className = "mlc-test bad"; out.textContent = ex.message; }
    btn.disabled = false; btn.textContent = "Probar";
  });

  window.LiordarkMail = { load };
})();
