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
  const PROV = {
    openai: { box: "mg2-ai-openai", title: "🎨 ChatGPT (imágenes)", help: "Crea las imágenes. Hace falta una clave de la API de OpenAI con saldo (una cuenta normal de ChatGPT no sirve).",
      links: ["https://platform.openai.com/api-keys", "https://platform.openai.com/settings/organization/billing/overview"], hint: "Pega la clave (sk-…)" },
    gemini: { box: "mg2-ai-gemini", title: "✨ Gemini (videos y lectura)", help: "Crea los videos y lee audio y video. Clave de Google AI Studio con facturación activa.",
      links: ["https://aistudio.google.com/apikey", "https://aistudio.google.com/apikey"], hint: "Pega la clave (AIza…)", billing: "Cargar saldo (Set up billing)" },
  };
  let last = null;
  const say = (prov, t) => { const m = $("mgi-msg-" + prov); if (m) m.textContent = t || ""; };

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
    const chip = k.state === "ok" ? `<span class="mgp-chip ok">✅ Funciona</span>`
      : k.state === "paused" ? `<span class="mgp-chip bad">❌ Falla: ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""} (se reintenta sola)</span>`
      : `<span class="mgp-chip off">— Pausada</span>`;
    return `<li data-id="${esc(k.id)}"><div class="mgp-key-main">
        <b>${esc(k.label)}</b>
        <small>Clave ••••${esc(k.tail)}${k.lastOkAt ? " · última vez bien " + ago(k.lastOkAt) : ""}</small> ${chip}
      </div><div class="mgp-key-btns">
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="toggle" data-on="${k.enabled ? 1 : 0}">${k.enabled ? "Pausar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Quitar</button></div></li>`;
  }

  function render(v) {
    last = v;
    for (const prov of Object.keys(PROV)) {
      const P = PROV[prov], box = $(P.box);
      if (!box) continue;
      const keys = v.keys.filter(k => k.provider === prov);
      const head = !keys.length ? `<span class="mgp-chip off">— Sin clave</span>` : keys.some(k => k.state === "ok") ? `<span class="mgp-chip ok">✅ Funciona</span>` : `<span class="mgp-chip bad">❌ Falla</span>`;
      box.innerHTML = `<div class="mg2-conn-head"><b>${P.title}</b>${head}</div><p class="text-muted mgp-help">${esc(P.help)}</p>` +
        (keys.length ? `<ul class="mgp-keys">${keys.map(rowHtml).join("")}</ul>` : "") +
        `<form class="mg2-keyform" data-prov="${prov}" autocomplete="off"><input type="password" placeholder="${esc(P.hint)}" spellcheck="false" autocomplete="new-password" />` +
        `<button class="btn-primary btn-sm" type="submit">${keys.length ? "Cambiar clave" : "Guardar clave"}</button></form>` +
        `<div class="mg2-links"><a href="${P.links[0]}" target="_blank" rel="noopener">🔗 Crear clave</a><a href="${P.links[1]}" target="_blank" rel="noopener">💳 ${esc(P.billing || "Cargar saldo")}</a></div>` +
        `<div class="mg2-bal" data-bal="${prov}"></div>` +
        `<p class="text-muted mg2-cmsg" id="mgi-msg-${prov}" role="status"></p>`;
    }
    const c = v.cfg;
    if (!$("mgi-imageUsd")) return;
    $("mgi-imageUsd").value = c.imageUsd; $("mgi-imageHdUsd").value = c.imageHdUsd; $("mgi-videoUsd").value = c.videoUsd; $("mgi-videoSeconds").value = c.videoSeconds;
    $("mgi-readInPerM").value = c.readInPerM; $("mgi-readOutPerM").value = c.readOutPerM;
    for (const [f] of MODELS) $("mgi-m-" + f).value = c.models[f];
  }

  function mount() {
    const host = $("mg2-media");
    if (!host || $("mgi-cfg")) return;
    host.innerHTML = `
      <form id="mgi-cfg" autocomplete="off">
        <label class="mgp-label">Precios para el cliente (en soles, S/)</label>
        <div class="mgp-caps">
          <label>Imagen normal <input id="mgi-imageUsd" type="number" step="0.01" min="0.01" /></label>
          <label hidden>Imagen HD <input id="mgi-imageHdUsd" type="number" step="0.01" min="0.01" /></label>
          <label>Video (por clip) <input id="mgi-videoUsd" type="number" step="0.01" min="0.01" /></label>
          <label>Segundos por video <input id="mgi-videoSeconds" type="number" step="1" min="2" max="30" /></label>
        </div>
        <label class="mgp-label">Lectura de audio/video con Gemini: COSTO REAL (US$ por millón de tokens; al cliente se le cobra × multiplicador)</label>
        <div class="mgp-caps">
          <label>Entrada <input id="mgi-readInPerM" type="number" step="0.01" min="0" /></label>
          <label>Salida <input id="mgi-readOutPerM" type="number" step="0.01" min="0" /></label>
        </div>
        <details class="mgp-more"><summary>Opciones avanzadas (modelos)</summary>
          <p class="text-muted mgp-help">Si un proveedor cambia el nombre de un modelo, cámbialo aquí.</p>
          ${MODELS.map(([f, n]) => `<label>${n} <input id="mgi-m-${f}" type="text" maxlength="80" spellcheck="false" /></label>`).join("")}
        </details>
        <div class="mgp-actions"><button class="btn-secondary" type="submit">Guardar precios y modelos</button></div>
      </form>
      <p class="text-muted" id="mgi-msg" role="status"></p>`;
    const gm = t => { $("mgi-msg").textContent = t || ""; };

    $("mgi-cfg").addEventListener("submit", async e => {
      e.preventDefault(); gm("Guardando…");
      const models = {}; for (const [f] of MODELS) models[f] = $("mgi-m-" + f).value;
      try {
        render(await call("POST", "/config", {
          imageUsd: $("mgi-imageUsd").value, imageHdUsd: $("mgi-imageHdUsd").value, videoUsd: $("mgi-videoUsd").value, videoSeconds: $("mgi-videoSeconds").value,
          readInPerM: $("mgi-readInPerM").value, readOutPerM: $("mgi-readOutPerM").value, models,
        }));
        gm("✅ Guardado.");
      } catch (err) { gm("⚠️ " + err.message); }
    });

    for (const prov of Object.keys(PROV)) {
      const box = $(PROV[prov].box);
      if (!box) continue;
      box.addEventListener("submit", async e => {
        const f = e.target.closest("form[data-prov]"); if (!f) return;
        e.preventDefault();
        const input = f.querySelector("input"), key = input.value.trim();
        if (!key) { say(prov, "⚠️ Pega la clave."); return; }
        const old = (last ? last.keys : []).filter(k => k.provider === prov);
        say(prov, "Guardando…");
        try {
          let d = await call("POST", "/keys", { provider: prov, label: old.length ? (prov === "openai" ? "ChatGPT " : "Gemini ") + (old.length + 1) : (prov === "openai" ? "ChatGPT" : "Gemini"), key });
          if (old.length === 1) d = await call("DELETE", `/keys/${old[0].id}`); // cambiar clave: reemplaza la única que había
          render(d);
          say(prov, old.length === 1 ? "✅ Clave cambiada. Toca «Probar»." : "✅ Clave agregada. Toca «Probar».");
        } catch (err) { say(prov, "⚠️ " + err.message); }
      });
      box.addEventListener("click", async e => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        const id = b.closest("li").dataset.id, act = b.dataset.act;
        try {
          if (act === "test") { say(prov, "Probando…"); const r = await call("POST", `/keys/${id}/test`); render(r.view); say(prov, r.ok ? `✅ Funciona (${(r.ms / 1000).toFixed(1)} s)${r.label && r.label.includes("modelo") ? " · " + r.label.split(" · ").pop() : ""}.` : "❌ Falla: " + r.message); }
          else if (act === "delete") { if (!confirm("¿Quitar esta clave?")) return; render(await call("DELETE", `/keys/${id}`)); say(prov, "Clave quitada."); }
          else if (act === "reset") { render(await call("PATCH", `/keys/${id}`, { resetPause: true })); say(prov, "Pausa quitada."); }
          else if (act === "toggle") { render(await call("PATCH", `/keys/${id}`, { enabled: b.dataset.on !== "1" })); }
        } catch (err) { say(prov, "⚠️ " + err.message); }
      });
    }
    call("GET", "").then(render).catch(err => { gm("⚠️ " + err.message); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
