// Configuración › 🎧 Soporte IA (claves, modelo, instrucciones, gasto). El chat de Soportes está en soporte-inbox.js.
// Servidor: routes/support-ai.routes.ts (/api/support-ai). Las claves nunca vuelven al navegador:
// solo sus últimos 4 caracteres. El cliente ve las respuestas de la persona en vivo (consulta cada ~3 s).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = n => "US$ " + (Number(n) || 0).toFixed(Number(n) < 1 ? 4 : 2);
  const ago = ms => {
    if (!ms) return "";
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };
  async function call(method, path, body, quiet) {
    const res = await fetch("/api/support-ai" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    // En consultas de fondo (contador) no se recarga la página: antes de iniciar sesión daría un bucle.
    if (res.status === 401) { if (!quiet && window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  // Soporte en la web: WhatsApp (chat en pausa) o chat con IA.
  async function loadWebMode() {
    try {
      const d = await call("GET", "/web-mode", undefined, true);
      document.querySelectorAll('input[name="sia-web-mode"]').forEach(r => { r.checked = r.value === d.mode; });
      const st = $("sia-web-mode-status");
      if (st) st.textContent = d.mode === "whatsapp" ? "Ahora: WhatsApp (+" + d.whatsapp.replace(/^51(\d{3})(\d{3})(\d{3})$/, "51 $1 $2 $3") + ")" : "Ahora: chat con IA en la web";
    } catch { /* sin sesión todavía */ }
  }
  document.addEventListener("change", async e => {
    const r = e.target.closest && e.target.closest('input[name="sia-web-mode"]');
    if (!r) return;
    try { await call("POST", "/web-mode", { mode: r.value }); loadWebMode(); }
    catch (err) { alert(err.message); loadWebMode(); }
  });
  const msg = (text, id) => { const el = $(id || "sia-msg"); if (el) el.textContent = text || ""; };

  // ───────────── Configuración ─────────────
  function keyRow(k, i, n) {
    const chip = k.state === "ok" ? `<span class="mgp-chip ok">✅ Activa</span>`
      : k.state === "paused" ? `<span class="mgp-chip warn">⏸️ En pausa: ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""}</span>`
      : `<span class="mgp-chip off">Desactivada</span>`;
    return `<li data-id="${esc(k.id)}">
      <div class="mgp-key-main">
        <b>${i + 1}. ${esc(k.label)}</b>
        <small>${k.kind === "authToken" ? "Token" : "Clave"} ••••${esc(k.tail)}${k.baseUrl ? " · " + esc(k.baseUrl) : ""} · este mes ${usd(k.monthUsd)}${k.lastOkAt ? " · respondió " + ago(k.lastOkAt) : ""}</small>
        ${chip}
      </div>
      <div class="mgp-key-btns">
        <button type="button" class="btn-secondary btn-sm" data-act="up" ${i === 0 ? "disabled" : ""} title="Usar antes">↑</button>
        <button type="button" class="btn-secondary btn-sm" data-act="down" ${i === n - 1 ? "disabled" : ""} title="Usar después">↓</button>
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="toggle">${k.enabled ? "Desactivar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Borrar</button>
      </div>
    </li>`;
  }
  function renderConfig(v) {
    const keys = v.credentials || [];
    const active = keys.filter(k => k.state === "ok").length;
    const av = v.available || {};
    $("sia-status").textContent = (!keys.length ? "Sin claves: agrega la primera abajo." : `${keys.length} clave${keys.length > 1 ? "s" : ""} · ${active} lista${active === 1 ? "" : "s"}`) +
      (av.ok ? " · IA respondiendo" : ` · IA no disponible (${av.why})`);
    $("sia-keys").innerHTML = keys.map((k, i) => keyRow(k, i, keys.length)).join("");
    $("sia-enabled").checked = !!v.enabled;
    $("sia-model").innerHTML = (v.models || []).map(m => `<option value="${esc(m.id)}"${m.id === v.model ? " selected" : ""}>${esc(m.label)}</option>`).join("");
    $("sia-cap").value = v.dailyCap;
    if (document.activeElement !== $("sia-extra")) $("sia-extra").value = v.extra || "";
    if ($("sia-knowledge") && document.activeElement !== $("sia-knowledge")) $("sia-knowledge").value = v.knowledge || "";
    const u = v.usage || { today: {}, month: {}, tokens: {} };
    const c = v.counts || {};
    $("sia-usage").innerHTML =
      `<div class="mgp-stats"><div><b>${usd(u.today.usd)}</b><span>Hoy · ${u.today.calls || 0} respuestas · ${u.today.chats || 0} chats</span></div>` +
      `<div><b>${usd(u.month.usd)}</b><span>Este mes · ${u.month.calls || 0} respuestas · ${u.month.chats || 0} chats</span></div>` +
      `<div><b>${Number(u.tokens.input || 0).toLocaleString("es-PE")} / ${Number(u.tokens.output || 0).toLocaleString("es-PE")}</b><span>Tokens del mes (entrada / salida)</span></div>` +
      `<div><b>${c.waiting || 0}</b><span>Chats esperando persona · ${c.active || 0} activos</span></div></div>`;
  }
  async function loadConfig() {
    try { renderConfig(await call("GET", "/config")); } catch (err) { $("sia-status").textContent = "⚠️ " + err.message; }
  }
  function showTest(r) {
    if (r.view) renderConfig(r.view);
    msg(r.ok ? `✅ Funciona: «${r.label}» respondió con ${r.model} en ${(r.ms / 1000).toFixed(1)} s.` : "⚠️ " + r.message);
  }
  function initConfig() {
    if (!$("sia-add")) return;
    $("sia-form").addEventListener("submit", async e => {
      e.preventDefault(); msg("Guardando…", "sia-msg2");
      try {
        renderConfig(await call("POST", "/config", { enabled: $("sia-enabled").checked, model: $("sia-model").value, dailyCap: $("sia-cap").value, extra: $("sia-extra").value, knowledge: $("sia-knowledge") ? $("sia-knowledge").value : undefined }));
        msg("✅ Guardado.", "sia-msg2");
      } catch (err) { msg("⚠️ " + err.message, "sia-msg2"); }
    });
    $("sia-add").addEventListener("submit", async e => {
      e.preventDefault();
      const body = { label: $("sia-label").value, baseUrl: $("sia-base").value };
      if ($("sia-key").value.trim()) body.apiKey = $("sia-key").value.trim();
      else if ($("sia-token").value.trim()) body.authToken = $("sia-token").value.trim();
      else { msg("⚠️ Pega la clave de la API (o el token)."); return; }
      msg("Guardando…");
      try {
        renderConfig(await call("POST", "/keys", body));
        ["sia-label", "sia-key", "sia-token", "sia-base"].forEach(id => { $(id).value = ""; });
        msg("✅ Clave agregada. Tócale «Probar» para confirmar que tiene saldo.");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    $("sia-test").addEventListener("click", async () => { msg("Probando…"); try { showTest(await call("POST", "/test")); } catch (err) { msg("⚠️ " + err.message); } });
    $("sia-keys").addEventListener("click", async e => {
      const btn = e.target.closest("[data-act]"); if (!btn) return;
      const id = btn.closest("li").dataset.id, act = btn.dataset.act;
      try {
        if (act === "test") { msg("Probando…"); showTest(await call("POST", `/keys/${id}/test`)); return; }
        if (act === "delete") { if (!confirm("¿Borrar esta clave de la lista?")) return; renderConfig(await call("DELETE", `/keys/${id}`)); msg("Clave borrada."); return; }
        const body = act === "up" || act === "down" ? { move: act } : act === "reset" ? { reset: true } : { enabled: btn.textContent.trim() === "Activar" };
        renderConfig(await call("PATCH", `/keys/${id}`, body)); msg("");
      } catch (err) { msg("⚠️ " + err.message); }
    });
  }

  // El chat de Soportes (bandeja única, imágenes, comandos «/», respuestas rápidas…) vive en
  // soporte-inbox.js; app.js sigue llamando a estas funciones, que solo reenvían.
  const inbox = () => window.LiordarkInbox;
  window.LiordarkSoporteIA = {
    loadConfig,
    onLive: evt => { if (inbox()) inbox().onLive(evt); },
    onShow: () => { if (inbox()) inbox().onShow(); },
    setTab: () => {},
    start: () => { if (inbox()) inbox().start(); loadWebMode(); },
  };
  document.addEventListener("DOMContentLoaded", () => { initConfig(); });
})();
