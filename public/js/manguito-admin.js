// Configuración › 🥭 Manguito Pro — claves de la API (varias, en orden, con
// cambio automático si una se queda sin saldo), quién puede usarlo, topes y
// gasto. Ver routes/manguito-admin.routes.ts. Las claves nunca vuelven al
// navegador: solo se ven sus últimos 4 caracteres.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pen = n => "S/ " + (Number(n) || 0).toFixed(2);
  const usd = n => "US$ " + (Number(n) || 0).toFixed(Number(n) < 1 ? 4 : 2);
  const ago = ms => {
    if (!ms) return "";
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
  };
  const TIER_NAMES = { rapido: "⚡ Rápido (Haiku)", equilibrado: "🧠 Equilibrado (Sonnet)", experto: "🏆 Experto (Opus)", router: "🧭 Selector de modelo", compact: "📦 Compactar conversaciones", memory: "🧠 Memoria de clientes", test: "🔌 Pruebas de conexión", pdfpage: "🖼️ Describir páginas de PDF", digest: "📖 Lectura de archivos" };

  const msg = (text, id) => { $(id || "mgp-msg").textContent = text || ""; };

  function keyRow(k, i, n) {
    const chip = k.state === "ok" ? `<span class="mgp-chip ok">✅ Activa</span>`
      : k.state === "paused" ? `<span class="mgp-chip warn">⏸️ En pausa: ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""}</span>`
      : `<span class="mgp-chip off">Desactivada</span>`;
    return `<li data-id="${esc(k.id)}">
      <div class="mgp-key-main">
        <b>${i + 1}. ${esc(k.label)}</b>
        <small>${k.kind === "authToken" ? "Token" : "Clave"} ••••${esc(k.tail)}${k.baseUrl ? " · " + esc(k.baseUrl) : ""} · este mes ${usd(k.monthUsd)}${k.lastOkAt ? " · respondió " + ago(k.lastOkAt) : ""}</small>
        ${chip}${k.reader ? ` <span class="mgp-chip ok" title="Lee los archivos adjuntos (Haiku). No responde chats; solo es el último respaldo si las demás claves fallan.">📖 Lector de archivos</span>` : ""}
      </div>
      <div class="mgp-key-btns">
        <button type="button" class="btn-secondary btn-sm" data-act="up" ${i === 0 ? "disabled" : ""} title="Usar antes">↑</button>
        <button type="button" class="btn-secondary btn-sm" data-act="down" ${i === n - 1 ? "disabled" : ""} title="Usar después">↓</button>
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="reader" title="Leer archivos (lector, Haiku)">${k.reader ? "Quitar de lector" : "Usar de lector"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="toggle">${k.enabled ? "Desactivar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Borrar</button>
      </div>
    </li>`;
  }

  function render(v) {
    const keys = v.credentials || [];
    const active = keys.filter(k => k.state === "ok").length;
    $("mgp-status").textContent = !keys.length ? "Sin claves: agrega la primera abajo."
      : `${keys.length} clave${keys.length > 1 ? "s" : ""} · ${active} lista${active === 1 ? "" : "s"} para usar`;
    $("mgp-keys").innerHTML = keys.map((k, i) => keyRow(k, i, keys.length)).join("");
    $("mgp-phones").value = (v.phones || []).join("\n");
    $("mgp-phone-caps").value = v.phoneCaps || "";
    $("mgp-free-paused").checked = !!v.freePaused;
    $("mgp-burst").value = v.burstMessages;
    $("mgp-pauses").value = v.pausesPerDay;
    $("mgp-daily").value = v.dailyCap;
    $("mgp-client-monthly").value = v.clientMonthlyCap;
    $("mgp-monthly").value = v.monthlyCap;
    const u = v.usage || { today: {}, month: {}, byTier: [] };
    $("mgp-usage").innerHTML =
      `<div class="mgp-stats"><div><b>${usd(u.today.usd)}</b><span>Hoy (costo real; cobrado ${pen(u.today.chargedPen)}) · ${u.today.messages || 0} mensajes</span></div>` +
      `<div><b>${usd(u.month.usd)}</b><span>Este mes (costo real; cobrado ${pen(u.month.chargedPen)}) · ${u.month.messages || 0} mensajes</span></div>` +
      `<div><b>${usd(v.monthlyCap)}</b><span>Tope del mes</span></div></div>` +
      (u.byTier.length
        ? `<table class="mgp-table"><thead><tr><th>Modelo</th><th>Usos</th><th>Gasto</th></tr></thead><tbody>` +
          u.byTier.map(r => `<tr><td>${esc(TIER_NAMES[r.tier] || r.tier)}</td><td>${r.calls}</td><td>${usd(r.usd)}</td></tr>`).join("") +
          `</tbody></table>`
        : `<p class="text-muted">Todavía no hay uso este mes.</p>`);
    renderBlocks(v.keyBlocks || []);
    renderStore(v);
    renderOwnerKeys(v);
  }

  // ── Conexiones bloqueadas por probar keys ──
  function renderBlocks(list) {
    if (!$("mgp-blocks")) return;
    const left = ms => { const m = Math.ceil((ms - Date.now()) / 60000); return m < 60 ? `${Math.max(1, m)} min` : `${Math.ceil(m / 60)} h`; };
    $("mgp-blocks").innerHTML = !list.length ? `<p class="text-muted">Ninguna conexión bloqueada.</p>`
      : `<table class="mgp-table"><thead><tr><th>Código</th><th>Conexión</th><th>Bloqueo</th><th>Fallos</th><th></th></tr></thead><tbody>` +
        list.map(b => `<tr><td><b>${esc(b.code)}</b></td><td>${esc(b.conn)}</td>` +
          `<td>${b.permanent ? "⛔ Permanente" : "⏳ " + esc(left(b.lockedUntil))}</td><td>${Number(b.totalFails) || 0}</td>` +
          `<td><button type="button" class="btn-secondary btn-sm" data-unblock="${Number(b.id)}">Quitar</button></td></tr>`).join("") +
        `</tbody></table>`;
  }
  async function unblock(id) {
    msg("Quitando…", "mgp-msg3");
    try { render(await call("DELETE", `/key-blocks/${encodeURIComponent(id)}`)); msg("✅ Desbloqueada: ya puede volver a entrar con su key.", "mgp-msg3"); }
    catch (err) { msg("⚠️ " + err.message, "mgp-msg3"); }
  }

  // ── Venta (solo paquetes de créditos) ──
  const PACK_ROWS = 5;
  // ── Keys del dueño y accesos retirados ──
  let lastView = null;
  function renderOwnerKeys(v) {
    lastView = v;
    if (!$("mgk-form")) return;
    const st = v.store || { packs: [] };
    const cur = $("mgk-pack").value;
    $("mgk-pack").innerHTML = `<option value="">— a mano —</option>` +
      (st.packs || []).map((p, i) => `<option value="${i}">S/ ${esc(p.priceSoles)} · saldo S/ ${esc(p.usd)}</option>`).join("");
    $("mgk-pack").value = cur;
    const keys = v.ownerKeys || [];
    $("mgk-list").innerHTML = keys.length ? keys.map(k => {
      const chip = k.blocked ? `<span class="mgp-chip bad">🚫 Retirado</span>` : `<span class="mgp-chip ok">✅ Activa</span>`;
      return `<li data-id="${k.id}"><b>${esc(k.label || "Key #" + k.id)}</b> ${chip}` +
        `<small> · ${esc(k.key)} · saldo ${pen(k.credits)}${k.saleSoles ? " · cobrado S/ " + esc(k.saleSoles) : ""} · último uso ${k.lastLoginAt ? esc(String(k.lastLoginAt).slice(0, 16)) : "nunca"}</small>` +
        `<div class="mgp-actions"><button type="button" class="btn-secondary" data-kact="recharge">Recargar</button>` +
        `<button type="button" class="btn-secondary" data-kact="rotate">Cambiar key</button>` +
        `<button type="button" class="btn-secondary" data-kact="${k.blocked ? "restore" : "revoke"}">${k.blocked ? "Restaurar acceso" : "🚫 Retirar acceso"}</button></div></li>`;
    }).join("") : `<li class="text-muted">Todavía no generaste keys.</li>`;
    const rv = v.revoked || [];
    $("mgk-revoked").innerHTML = rv.length ? rv.map((r, i) =>
      `<li data-i="${i}">🚫 ${esc(r.name)} <button type="button" class="btn-secondary" data-kact="restore-r">Restaurar acceso</button></li>`).join("") : "";
  }

  function showCreated(k) {
    const text = `Tu acceso a Manguito Pro: entra a liordark.com/manguito/ y pega esta key: ${k.key}`;
    const box = $("mgk-created");
    box.hidden = false;
    box.innerHTML = `<p class="mgp-label">Key generada (cópiala ahora, no se vuelve a mostrar completa)</p>` +
      `<p><code id="mgk-full">${esc(k.key)}</code> <button type="button" class="btn-secondary" id="mgk-copy-key">Copiar key</button></p>` +
      `<p class="text-muted">${esc(text)}</p><button type="button" class="btn-primary" id="mgk-copy-wa">Copiar texto para WhatsApp</button>`;
    const cp = (id, val) => $(id).addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(val); $(id).textContent = "✅ Copiado"; } catch { $(id).textContent = "Selecciona y copia a mano"; }
    });
    cp("mgk-copy-key", k.key); cp("mgk-copy-wa", text);
  }

  function renderStore(v) {
    const st = v.store;
    if (!st || !$("mgs-form")) return;
    $("mgs-enabled").checked = !!st.enabled;
    $("mgs-rate").value = st.rate;
    $("mgs-mult").value = st.multiplier;
    let rows = "";
    for (let i = 0; i < PACK_ROWS; i++) {
      const p = st.packs[i] || { priceSoles: "", usd: "" };
      rows += `<div class="mgp-pack-row"><input type="number" min="0" step="0.1" placeholder="Precio S/" data-pack="${i}" data-f="priceSoles" value="${esc(p.priceSoles)}" />` +
        `<input type="number" min="0" step="0.5" placeholder="Saldo S/" data-pack="${i}" data-f="usd" value="${esc(p.usd)}" /><small class="mgp-calc" id="mgs-pc-${i}"></small></div>`;
    }
    $("mgs-packs").innerHTML = rows;
    calcStore();
    const o = v.outstanding || { credits: 0 };
    const rate = Number(st.rate) || 3.75;
    const mo = v.month || { soles: 0, sales: 0, costUsd: 0 };
    const owed = o.credits;
    const soles = n => "S/ " + (Number(n) || 0).toFixed(2);
    const subs = v.subscribers || [];
    const subsHtml = subs.length
      ? `<table class="mgp-table"><thead><tr><th>Cliente</th><th>Tiene</th><th>Pagó</th><th>Cobrado (costo real)</th><th>Ganancia</th><th>Este mes</th><th>Último uso</th></tr></thead><tbody>` +
        subs.map(r => {
          const has = r.credits > 0 ? "Saldo " + pen(r.credits) : "Sin saldo";
          const cost = (r.costUsd ?? r.spentUsd) * rate;
          const gain = r.paidSoles - cost;
          return `<tr><td>${esc(r.phone)}${r.wholesaler ? " 🏪" : ""}</td><td>${esc(has)}</td><td>${soles(r.paidSoles)}${r.giftsUsd ? ` <small>+ 🎁 ${pen(r.giftsUsd)}</small>` : ""}</td>` +
            `<td>${pen(r.spentUsd)} <small>(real ${soles(cost)})</small></td><td class="${gain >= 0 ? "mgp-good" : "mgp-bad"}">${soles(gain)}</td><td>${pen(r.monthUsd)}</td>` +
            `<td>${r.lastAt ? esc(String(r.lastAt).slice(0, 16)) : "—"}</td></tr>`;
        }).join("") + `</tbody></table>`
      : `<p class="text-muted">Todavía no hay suscriptores.</p>`;
    const sales = v.purchases || [];
    $("mgs-stats").innerHTML =
      `<p class="mgp-label">Control del mes</p>` +
      `<div class="mgp-stats"><div><b>${soles(mo.soles)}</b><span>Vendido este mes · ${mo.sales} venta(s)</span></div>` +
      `<div><b>${usd(mo.costUsd)}</b><span>Costo real este mes (≈ ${soles(mo.costUsd * rate)}) · cobrado a clientes ${pen(mo.chargedPen)}</span></div>` +
      `<div><b class="${mo.soles - mo.costUsd * rate >= 0 ? "mgp-good" : "mgp-bad"}">${soles(mo.soles - mo.costUsd * rate)}</b><span>Ganancia del mes</span></div></div>` +
      `<div class="mgp-stats"><div><b>${pen(owed)}</b><span>Saldo de créditos vendido aún sin usar</span></div></div>` +
      `<p class="mgp-label">Suscriptores</p>` + subsHtml +
      `<p class="mgp-label">Últimas ventas</p>` +
      (sales.length
        ? `<table class="mgp-table"><thead><tr><th>Fecha</th><th>Cliente</th><th>Qué</th><th>Pagó</th><th>Saldo</th></tr></thead><tbody>` +
          sales.map(p => `<tr><td>${esc(String(p.paidAt || p.createdAt).slice(0, 16))}</td><td>${esc(p.phone)}</td><td>${p.kind === "plan" ? "Plan mensual (antes)" : p.kind === "gift" ? (String(p.orderName || "").startsWith("conversion-mensual") ? "🔁 Mensual → créditos" : String(p.orderName || "").startsWith("ajuste-") ? "➖ Ajuste (acceso retirado)" : "🎁 Regalo") : "Créditos"}</td><td>${p.kind === "gift" ? "—" : "S/ " + esc(p.amountSoles)}</td><td>${pen(p.usd)}</td></tr>`).join("") +
          `</tbody></table>`
        : `<p class="text-muted">Todavía no hay ventas.</p>`);
  }

  // Ganancia o pérdida si el cliente usa TODO su saldo.
  function margin(priceSoles, usdAmount) {
    const rate = Number($("mgs-rate").value) || 3.75;
    const mult = Number($("mgs-mult") && $("mgs-mult").value) || 5;
    const cost = usdAmount / mult; // el saldo (en S/) se gasta a «veces el costo real»
    return { cost, diff: priceSoles - cost };
  }
  function calcLine(el, price, amount, extra) {
    if (!el) return;
    if (!(price > 0 && amount > 0)) { el.textContent = ""; el.className = "mgp-calc"; return; }
    const m = margin(price, amount);
    el.textContent = `Si lo usa todo te cuesta ≈ S/ ${m.cost.toFixed(2)} → ${m.diff >= 0 ? "ganas" : "pierdes"} S/ ${Math.abs(m.diff).toFixed(2)}${extra || ""}`;
    el.className = "mgp-calc " + (m.diff >= 0 ? "good" : "bad");
  }
  function calcStore() {
    for (let i = 0; i < PACK_ROWS; i++) {
      const pr = document.querySelector(`[data-pack="${i}"][data-f="priceSoles"]`), us = document.querySelector(`[data-pack="${i}"][data-f="usd"]`);
      if (pr && us) calcLine($("mgs-pc-" + i), Number(pr.value), Number(us.value));
    }
  }

  async function call(method, path, body) {
    const res = await fetch("/api/manguito-admin" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo guardar.");
    return data;
  }

  async function load() {
    try { render(await call("GET", "")); } catch (err) { $("mgp-status").textContent = "⚠️ " + err.message; }
  }

  function showTest(r) {
    if (r.view) render(r.view);
    msg(r.ok ? `✅ Funciona: «${r.label}» respondió con ${r.model} en ${(r.ms / 1000).toFixed(1)} s.` : "⚠️ " + r.message);
  }

  function init() {
    if (!$("mgp-add")) return;
    if ($("mgs-form")) {
      $("mgs-form").addEventListener("input", calcStore);
      $("mgs-form").addEventListener("submit", async e => {
        e.preventDefault();
        msg("Guardando…", "mgs-msg");
        const packs = [];
        for (let i = 0; i < PACK_ROWS; i++) {
          const pr = document.querySelector(`[data-pack="${i}"][data-f="priceSoles"]`).value, us = document.querySelector(`[data-pack="${i}"][data-f="usd"]`).value;
          if (pr || us) packs.push({ priceSoles: pr, usd: us });
        }
        try {
          render(await call("POST", "/store", {
            enabled: $("mgs-enabled").checked, rate: $("mgs-rate").value, multiplier: $("mgs-mult").value, packs,
          }));
          msg("✅ Guardado.", "mgs-msg");
        } catch (err) { msg("⚠️ " + err.message, "mgs-msg"); }
      });
      $("mgs-gift").addEventListener("submit", async e => {
        e.preventDefault();
        msg("Regalando…", "mgs-msg2");
        try {
          render(await call("POST", "/gift", { phone: $("mgs-g-phone").value, usd: $("mgs-g-usd").value }));
          $("mgs-g-phone").value = ""; $("mgs-g-usd").value = "";
          msg("✅ Listo, ya lo tiene en su Manguito Pro.", "mgs-msg2");
        } catch (err) { msg("⚠️ " + err.message, "mgs-msg2"); }
      });
    }
    if ($("mgk-form")) {
      $("mgk-form").addEventListener("submit", async e => {
        e.preventDefault();
        msg("Generando…", "mgk-msg");
        try {
          const body = { label: $("mgk-label").value, soles: $("mgk-soles").value, phone: $("mgk-phone").value };
          if ($("mgk-pack").value !== "") body.pack = $("mgk-pack").value; else body.usd = $("mgk-usd").value;
          const d = await call("POST", "/owner-keys", body);
          render(d); showCreated(d.created);
          ["mgk-label", "mgk-usd", "mgk-soles", "mgk-phone"].forEach(id => { $(id).value = ""; });
          msg("✅ Key lista. Cópiala abajo.", "mgk-msg");
        } catch (err) { msg("⚠️ " + err.message, "mgk-msg"); }
      });
      $("mgk-list").addEventListener("click", async e => {
        const b = e.target.closest("[data-kact]");
        if (!b) return;
        const id = b.closest("li").dataset.id, act = b.dataset.kact;
        try {
          if (act === "recharge") {
            const v = prompt("¿Cuánto saldo en S/ agregar? (ej. 20)");
            if (!v) return;
            const s = prompt("¿Cuánto cobraste en S/? (opcional, solo registro)") || "";
            render(await call("POST", `/owner-keys/${id}/recharge`, { usd: v, soles: s })); msg("✅ Recargada.", "mgk-msg");
          } else if (act === "rotate") {
            if (!confirm("¿Cambiar la key? La anterior deja de servir; el historial y el saldo siguen.")) return;
            const d = await call("POST", `/owner-keys/${id}/rotate`); render(d); showCreated(d.created);
          } else if (act === "revoke") {
            if (!confirm("¿Retirar el acceso de esta key? No podrá usar Manguito Pro (sus conversaciones se guardan).")) return;
            render(await call("POST", "/access", { keyId: id, allowed: false, zero: confirm("¿Poner también su saldo en 0?") })); msg("🚫 Acceso retirado.", "mgk-msg");
          } else if (act === "restore") {
            render(await call("POST", "/access", { keyId: id, allowed: true })); msg("✅ Acceso restaurado.", "mgk-msg");
          }
        } catch (err) { msg("⚠️ " + err.message, "mgk-msg"); }
      });
      $("mgk-access").addEventListener("submit", async e => {
        e.preventDefault();
        const phone = $("mgk-a-phone").value;
        if (!phone.trim()) { msg("⚠️ Escribe el celular.", "mgk-msg2"); return; }
        if (!confirm("¿Retirar el acceso a Manguito Pro de este cliente? Ya no podrá usarlo.")) return;
        try {
          render(await call("POST", "/access", { phone, allowed: false, zero: $("mgk-a-zero").checked }));
          $("mgk-a-phone").value = ""; $("mgk-a-zero").checked = false;
          msg("🚫 Acceso retirado.", "mgk-msg2");
        } catch (err) { msg("⚠️ " + err.message, "mgk-msg2"); }
      });
      $("mgk-revoked").addEventListener("click", async e => {
        const b = e.target.closest("[data-kact]");
        if (!b) return;
        const r = (lastView.revoked || [])[Number(b.closest("li").dataset.i)];
        if (!r) return;
        try { render(await call("POST", "/access", { keyId: r.keyId, phone: r.phone, allowed: true })); msg("✅ Acceso restaurado.", "mgk-msg2"); }
        catch (err) { msg("⚠️ " + err.message, "mgk-msg2"); }
      });
    }
    $("mgp-add").addEventListener("submit", async e => {
      e.preventDefault();
      const body = { label: $("mgp-label").value, baseUrl: $("mgp-base").value, reader: $("mgp-reader").checked };
      if ($("mgp-key").value.trim()) body.apiKey = $("mgp-key").value.trim();
      else if ($("mgp-token").value.trim()) body.authToken = $("mgp-token").value.trim();
      else { msg("⚠️ Pega la clave de la API (o el token)."); return; }
      msg("Guardando…");
      try {
        render(await call("POST", "/keys", body));
        ["mgp-label", "mgp-key", "mgp-token", "mgp-base"].forEach(id => { $(id).value = ""; });
        $("mgp-reader").checked = false;
        msg("✅ Clave agregada. Tócale «Probar» para confirmar que tiene saldo.");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    if ($("mgp-unblock")) {
      $("mgp-unblock").addEventListener("submit", async e => {
        e.preventDefault();
        const c = $("mgp-unblock-code").value.trim().toUpperCase().replace(/^MG-?/, "");
        if (!/^\d{1,9}$/.test(c)) { msg("⚠️ Escribe el código que le sale al cliente, ej. MG-12.", "mgp-msg3"); return; }
        await unblock(c);
        $("mgp-unblock-code").value = "";
      });
      $("mgp-blocks").addEventListener("click", e => {
        const b = e.target.closest("[data-unblock]");
        if (b && confirm("¿Quitar el bloqueo de esta conexión?")) unblock(b.dataset.unblock);
      });
    }
    $("mgp-test").addEventListener("click", async () => {
      msg("Probando…");
      try { showTest(await call("POST", "/test")); } catch (err) { msg("⚠️ " + err.message); }
    });
    $("mgp-keys").addEventListener("click", async e => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const id = btn.closest("li").dataset.id;
      const act = btn.dataset.act;
      try {
        if (act === "test") { msg("Probando…"); showTest(await call("POST", `/keys/${id}/test`)); return; }
        if (act === "delete") {
          if (!confirm("¿Borrar esta clave de la lista?")) return;
          render(await call("DELETE", `/keys/${id}`)); msg("Clave borrada."); return;
        }
        const enabled = btn.textContent.trim() === "Activar";
        const body = act === "up" || act === "down" ? { move: act } : act === "reset" ? { reset: true }
          : act === "reader" ? { reader: btn.textContent.trim() === "Usar de lector" } : { enabled };
        render(await call("PATCH", `/keys/${id}`, body));
        msg("");
      } catch (err) { msg("⚠️ " + err.message); }
    });
    $("mgp-form").addEventListener("submit", async e => {
      e.preventDefault();
      msg("Guardando…", "mgp-msg2");
      try {
        render(await call("POST", "", {
          phones: $("mgp-phones").value, phoneCaps: $("mgp-phone-caps").value, freePaused: $("mgp-free-paused").checked, burstMessages: $("mgp-burst").value, pausesPerDay: $("mgp-pauses").value, dailyCap: $("mgp-daily").value,
          clientMonthlyCap: $("mgp-client-monthly").value, monthlyCap: $("mgp-monthly").value,
        }));
        msg("✅ Guardado.", "mgp-msg2");
      } catch (err) { msg("⚠️ " + err.message, "mgp-msg2"); }
    });
  }

  window.LiordarkManguito = { load };
  document.addEventListener("DOMContentLoaded", init);
})();
