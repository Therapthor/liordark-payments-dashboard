// Configuración › 🥭 Manguito Pro › 🎨 Motores de imagen y video.
// Varias claves de OpenAI y de Gemini; se reparten por turnos y, si una se
// queda sin créditos, pasa a la siguiente. Ver routes/manguito-media.routes.ts.
// Las claves nunca vuelven al navegador: solo sus últimos 4 caracteres.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ago = ms => {
    if (!ms) return "";
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };
  const MODELS = [
    ["openaiImage", "OpenAI · imagen"], 
    ["geminiImage", "Gemini · imagen"], ["geminiRead", "Gemini · lectura (audio/video)"], ["geminiVideo", "Gemini · video"],
  ];
  const msg = t => { const m = $("mgm-msg"); if (m) m.textContent = t || ""; };

  async function call(method, path, body) {
    const res = await fetch("/api/manguito-admin/media" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo guardar.");
    return data;
  }

  function rowHtml(k) {
    const chip = k.state === "ok" ? `<span class="mgp-chip ok">✅ Activa</span>`
      : k.state === "paused" ? `<span class="mgp-chip warn">⏸️ ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""} (se reintenta sola)</span>`
      : `<span class="mgp-chip off">Pausada</span>`;
    return `<li data-id="${esc(k.id)}"><div class="mgp-key-main">
        <b>${k.provider === "openai" ? "OpenAI" : "Gemini"} · ${esc(k.label)}</b>
        <small>Clave ••••${esc(k.tail)}${k.lastOkAt ? " · última vez bien " + ago(k.lastOkAt) : ""}</small> ${chip}
      </div><div class="mgp-key-btns">
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="toggle" data-on="${k.enabled ? 1 : 0}">${k.enabled ? "Pausar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Borrar</button></div></li>`;
  }

  function render(v) {
    const list = $("mgm-keys");
    list.innerHTML = v.keys.length ? v.keys.map(rowHtml).join("") : `<li class="text-muted">Todavía no hay claves: el botón de imagen y video dirá «Motor no disponible ahora».</li>`;
    $("mgm-status").textContent = v.keys.some(k => k.state === "ok") ? `${v.keys.filter(k => k.state === "ok").length} clave(s) activa(s)` : "Sin motores activos";
    const c = v.cfg;
    $("mgm-imageUsd").value = c.imageUsd; $("mgm-imageHdUsd").value = c.imageHdUsd; $("mgm-videoUsd").value = c.videoUsd; $("mgm-videoSeconds").value = c.videoSeconds;
    $("mgm-readInPerM").value = c.readInPerM; $("mgm-readOutPerM").value = c.readOutPerM;
    for (const [f] of MODELS) $("mgm-m-" + f).value = c.models[f];
  }

  function mount() {
    const sec = $("config-section-manguito");
    if (!sec || $("mgm-card")) return;
    const card = document.createElement("div");
    card.className = "mlc-card"; card.id = "mgm-card";
    card.innerHTML = `
      <div class="mlc-card-head"><span class="mlc-logo" aria-hidden="true">🎨</span><div><b>Motores de imagen y video</b><small id="mgm-status">Cargando…</small></div></div>
      <p class="text-muted mgp-help">Agrega varias claves de OpenAI y de Gemini: se reparten por turnos y, si una se queda sin créditos, Manguito pasa sola a la siguiente (la deja en pausa un rato). Dónde sacarlas: OpenAI en platform.openai.com › API keys (con saldo cargado; una cuenta normal de ChatGPT no se puede conectar, hace falta la API) y Gemini en aistudio.google.com › Get API key (con facturación activa). Se guardan en el servidor y nunca se vuelven a mostrar completas.</p>
      <ul class="mgp-keys" id="mgm-keys"></ul>
      <form id="mgm-add" autocomplete="off">
        <label class="mgp-label" for="mgm-provider">Agregar clave</label>
        <div class="mgp-add-row">
          <select id="mgm-provider"><option value="openai">OpenAI (imágenes y video)</option><option value="gemini">Gemini (imágenes, video y lectura)</option></select>
          <input id="mgm-label" type="text" maxlength="40" placeholder="Nombre (ej. Cuenta 1)" />
          <input id="mgm-key" type="password" placeholder="Clave de la API" spellcheck="false" autocomplete="new-password" />
        </div>
        <button class="btn-primary" type="submit">Agregar clave</button>
      </form>
      <form id="mgm-cfg" autocomplete="off">
        <label class="mgp-label">Precios para el cliente (en soles, S/)</label>
        <div class="mgp-add-row">
          <label>Imagen normal <input id="mgm-imageUsd" type="number" step="0.01" min="0.01" /></label>
          <label>Imagen HD <input id="mgm-imageHdUsd" type="number" step="0.01" min="0.01" /></label>
          <label>Video (por clip) <input id="mgm-videoUsd" type="number" step="0.01" min="0.01" /></label>
          <label>Segundos por video <input id="mgm-videoSeconds" type="number" step="1" min="2" max="30" /></label>
        </div>
        <label class="mgp-label">Lectura de audio/video con Gemini: COSTO REAL (US$ por millón de tokens; al cliente se le cobra × multiplicador)</label>
        <div class="mgp-add-row">
          <label>Entrada <input id="mgm-readInPerM" type="number" step="0.01" min="0" /></label>
          <label>Salida <input id="mgm-readOutPerM" type="number" step="0.01" min="0" /></label>
        </div>
        <label class="mgp-label">Modelos (editables: si un proveedor cambia el nombre, cámbialo aquí)</label>
        ${MODELS.map(([f, n]) => `<label>${n} <input id="mgm-m-${f}" type="text" maxlength="80" spellcheck="false" /></label>`).join("")}
        <button class="btn-secondary" type="submit">Guardar precios y modelos</button>
      </form>
      <p class="mgp-msg" id="mgm-msg" role="status"></p>`;
    sec.appendChild(card);

    $("mgm-add").addEventListener("submit", async e => {
      e.preventDefault(); msg("Guardando…");
      try {
        render(await call("POST", "/keys", { provider: $("mgm-provider").value, label: $("mgm-label").value, key: $("mgm-key").value }));
        $("mgm-key").value = ""; $("mgm-label").value = ""; msg("✅ Clave agregada.");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    $("mgm-cfg").addEventListener("submit", async e => {
      e.preventDefault(); msg("Guardando…");
      const models = {}; for (const [f] of MODELS) models[f] = $("mgm-m-" + f).value;
      try {
        render(await call("POST", "/config", {
          imageUsd: $("mgm-imageUsd").value, imageHdUsd: $("mgm-imageHdUsd").value, videoUsd: $("mgm-videoUsd").value, videoSeconds: $("mgm-videoSeconds").value,
          readInPerM: $("mgm-readInPerM").value, readOutPerM: $("mgm-readOutPerM").value, models,
        }));
        msg("✅ Guardado.");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    $("mgm-keys").addEventListener("click", async e => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      const id = b.closest("li").dataset.id, act = b.dataset.act;
      try {
        if (act === "test") { msg("Probando…"); const r = await call("POST", `/keys/${id}/test`); render(r.view); msg(r.ok ? `✅ «${r.label}» funciona (${(r.ms / 1000).toFixed(1)} s).` : "⚠️ " + r.message); }
        else if (act === "delete") { if (!confirm("¿Borrar esta clave?")) return; render(await call("DELETE", `/keys/${id}`)); msg("Clave borrada."); }
        else if (act === "reset") { render(await call("PATCH", `/keys/${id}`, { resetPause: true })); msg("Pausa quitada."); }
        else if (act === "toggle") { render(await call("PATCH", `/keys/${id}`, { enabled: b.dataset.on !== "1" })); msg(""); }
      } catch (err) { msg("⚠️ " + err.message); }
    });
    call("GET", "").then(render).catch(err => { $("mgm-status").textContent = "⚠️ " + err.message; });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
