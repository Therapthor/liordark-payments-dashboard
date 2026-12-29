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
  const TIER_NAMES = { rapido: "⚡ Rápido (Haiku)", equilibrado: "🧠 Equilibrado (Sonnet)", experto: "🏆 Experto (Opus)", router: "🧭 Selector de modelo", compact: "📦 Compactar conversaciones", memory: "🧠 Memoria de clientes", test: "🔌 Pruebas de conexión", pdfpage: "🖼️ Describir páginas de PDF", digest: "📖 Lectura de archivos", web: "🌐 Búsquedas en internet" };

  const msg = (text, id) => { const el = $(id || "mg2-msg"); if (el) el.textContent = text || ""; };
  const soles = n => "S/ " + (Number(n) || 0).toFixed(2);
  let V = null;                       // última vista del servidor
  const ui = { filter: "all", q: "", open: new Set(), tab: "clientes" };

  // ── Diálogo propio (usa el modal del panel) ──
  function ask({ title, body, ok = "Aceptar", danger = false, fields = "", cancel = "Cancelar", onOpen }) {
    return new Promise(resolve => {
      const bd = document.createElement("div");
      bd.className = "modal-backdrop";
      bd.innerHTML = `<form class="modal-card mg2-dialog"><div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="modal-x" data-x>✕</button></div>` +
        `<div class="mg2-dialog-body">${body || ""}</div>${fields}` +
        `<div class="mgp-actions"><button type="submit" class="${danger ? "btn-danger mg2-danger" : "btn-primary"}">${esc(ok)}</button>` +
        (cancel ? `<button type="button" class="btn-secondary" data-x>${esc(cancel)}</button>` : "") + `</div></form>`;
      document.body.appendChild(bd);
      const done = v => { bd.remove(); resolve(v); };
      bd.addEventListener("click", e => { if (e.target === bd || e.target.closest("[data-x]")) done(null); });
      bd.querySelector("form").addEventListener("submit", e => {
        e.preventDefault();
        const o = {};
        bd.querySelectorAll("input,select").forEach(i => { if (i.name) o[i.name] = i.type === "checkbox" ? i.checked : i.value; });
        done(o);
      });
      if (onOpen) onOpen(bd);
      const f = bd.querySelector("input:not([type=checkbox])");
      if (f) f.focus(); else bd.querySelector("button[type=submit]").focus();
    });
  }
  const confirmAsk = (title, body, ok, danger) => ask({ title, body: `<p>${body}</p>`, ok: ok || "Sí, continuar", danger });
  const copyBtn = (id, val) => { const b = $(id); if (b) b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(val); b.textContent = "✅ Copiado"; } catch { b.textContent = "Selecciona y copia a mano"; } }); };

  // ── Panel «Conexiones de IA» › Claude (oficial) y antiguas ──
  const stateChip = k => k.state === "ok" ? `<span class="mgp-chip ok">✅ Funciona</span>`
    : k.state === "paused" ? `<span class="mgp-chip bad">❌ Falla: ${esc(k.reason)}${k.failedAt ? " · " + ago(k.failedAt) : ""}</span>`
    : `<span class="mgp-chip off">— Desactivada</span>`;
  const LINKS = {
    claude: ["https://platform.claude.com/settings/keys", "https://platform.claude.com/settings/billing"],
  };

  function keyRow(k, i, n, legacy) {
    return `<li data-id="${esc(k.id)}">
      <div class="mgp-key-main">
        <b>${esc(k.label)}</b>
        <small>${k.kind === "authToken" ? "Token" : "Clave"} ••••${esc(k.tail)}${legacy && k.baseUrl ? " · " + esc(k.baseUrl) : ""} · este mes ${usd(k.monthUsd)}${k.lastOkAt ? " · respondió " + ago(k.lastOkAt) : ""}</small>
        ${stateChip(k)}
      </div>
      <div class="mgp-key-btns">
        ${legacy ? "" : `<button type="button" class="btn-secondary btn-sm" data-act="up" ${i === 0 ? "disabled" : ""} title="Usar antes">↑</button><button type="button" class="btn-secondary btn-sm" data-act="down" ${i === n - 1 ? "disabled" : ""} title="Usar después">↓</button>`}
        <button type="button" class="btn-secondary btn-sm" data-act="test">Probar</button>
        ${k.state === "paused" ? `<button type="button" class="btn-secondary btn-sm" data-act="reset">Quitar pausa</button>` : ""}
        <button type="button" class="btn-secondary btn-sm" data-act="toggle">${k.enabled ? "Desactivar" : "Activar"}</button>
        <button type="button" class="btn-secondary btn-sm" data-act="delete">Quitar</button>
      </div>
    </li>`;
  }

  function renderConnections(v) {
    const all = v.credentials || [];
    const official = all.filter(k => !k.baseUrl && k.kind !== "authToken");
    const legacy = all.filter(k => k.baseUrl || k.kind === "authToken");
    const host = $("mg2-ai-claude");
    if (host) {
      const okN = official.filter(k => k.state === "ok").length;
      const head = !official.length ? `<span class="mgp-chip off">— Sin clave</span>` : okN ? `<span class="mgp-chip ok">✅ Funciona</span>` : `<span class="mgp-chip bad">❌ Falla</span>`;
      host.innerHTML = `<div class="mg2-conn-head"><b>🤖 Claude (oficial)</b>${head}</div>` +
        `<p class="text-muted mgp-help">Responde los mensajes de los clientes.</p>` +
        (official.length ? `<ul class="mgp-keys" id="mgp-keys">${official.map((k, i) => keyRow(k, i, official.length, false)).join("")}</ul>` : "") +
        `<form class="mg2-keyform" id="mg2-claude-form" autocomplete="off"><input id="mg2-claude-key" type="password" placeholder="Pega la clave (sk-ant-…)" spellcheck="false" autocomplete="new-password" />` +
        `<button class="btn-primary btn-sm" type="submit">${official.length ? "Cambiar clave" : "Guardar clave"}</button></form>` +
        `<div class="mg2-links"><a href="${LINKS.claude[0]}" target="_blank" rel="noopener">🔗 Crear clave</a><a href="${LINKS.claude[1]}" target="_blank" rel="noopener">💳 Cargar saldo</a></div>` +
        `<div class="mg2-bal" data-bal="claude"></div>` +
        `<p class="text-muted mg2-cmsg" id="mg2-claude-msg" role="status"></p>`;
    }
    const lh = $("mg2-legacy");
    if (lh) {
      lh.innerHTML = legacy.length
        ? `<div class="mg2-conn mg2-legacy"><div class="mg2-conn-head"><b>🕰️ Antigua (intermediario)</b></div><p class="text-muted mgp-help">Claves con dirección propia. Solo quedan de respaldo: se usan cuando las oficiales fallan o están en pausa. Quítalas cuando ya no las necesites.</p>` +
          `<ul class="mgp-keys" id="mg2-legacy-keys">${legacy.map((k, i) => keyRow(k, i, legacy.length, true)).join("")}</ul><p class="text-muted mg2-cmsg" id="mg2-legacy-msg" role="status"></p></div>`
        : "";
    }
  }


  function render(v) {
    V = v;
    renderConnections(v);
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
        : `<p class="text-muted">Todavía no hay uso este mes.</p>`) +
      (u.ratings && u.ratings.length
        ? `<p class="text-muted">Opinión de los clientes (30 días): ${u.ratings.map(r => `${esc(TIER_NAMES[r.tier] || r.tier || "🎨 Imágenes")} <b>👍 ${Number(r.up)} · 👎 ${Number(r.down)}</b>`).join(" &nbsp; ")}</p>`
        : "");
    renderBlocks(v.keyBlocks || []);
    renderStore(v);
    renderOwnerKeys(v);
    renderTop(v);
    renderClients();
  }

  function renderTop(v) {
    const rate = Number(v.store && v.store.rate) || 3.8;
    const mo = v.month || { soles: 0, costUsd: 0 };
    const cost = mo.costUsd * rate, gain = mo.soles - cost;
    $("mg2-sold").textContent = soles(mo.soles);
    $("mg2-cost").textContent = soles(cost);
    $("mg2-gain").textContent = soles(gain);
    $("mg2-gain").className = gain >= 0 ? "mgp-good" : "mgp-bad";
  }

  // ── Clientes: una sola tabla (suscriptores + keys del dueño + retirados) ──
  function buildRows(v) {
    const rate = Number(v.store && v.store.rate) || 3.8;
    const rows = new Map();
    let extra = 0;
    for (const s of v.subscribers || []) {
      rows.set(s.id, { id: s.id, name: s.email || s.phone || ("Cliente #" + s.id), email: s.email || "", isKey: s.id < 0, wholesaler: !!s.wholesaler, credits: s.credits, images: s.images, paid: s.paidSoles, gifts: s.giftsUsd,
        cost: (s.costUsd ?? s.spentUsd) * rate, refund: s.refundSoles || 0, last: s.lastAt, blocked: !!s.blocked, phone: s.id > 0 ? s.phone : "", ownerKey: null });
    }
    for (const k of v.ownerKeys || []) {
      const id = k.email ? k.customerId : -k.id;
      const r = rows.get(id) || { id, name: "", isKey: true, wholesaler: false, credits: k.credits, paid: Number(k.saleSoles) || 0, gifts: 0, cost: 0, refund: 0, last: null, blocked: false, phone: "", ownerKey: null };
      r.ownerKey = k; r.name = k.label || k.email || ("Key #" + k.id); r.email = k.email || ""; r.isKey = !k.email; r.blocked = !!k.blocked; r.last = r.last || k.lastLoginAt || null;
      if (!rows.has(id)) r.credits = k.credits;
      rows.set(id, r);
    }
    for (const x of v.revoked || []) {
      let r = rows.get(x.id);
      if (!r) { r = { id: x.id, name: x.name, isKey: x.id < 0, wholesaler: false, credits: 0, paid: 0, gifts: 0, cost: 0, refund: 0, last: null, blocked: true, phone: x.phone || "", ownerKey: null }; rows.set(x.id, r); }
      r.blocked = true;
    }
    return [...rows.values()];
  }
  const rowName = r => (r.isKey ? (r.ownerKey ? "🔑 " : "🏪 ") : r.wholesaler ? "🏪 " : "") + String(r.name).replace(/^🔑\s*/, "");
  const lastTxt = r => { if (!r.last) return "—"; const t = Date.parse(String(r.last).replace(" ", "T") + "Z"); return isFinite(t) ? ago(t) : String(r.last).slice(0, 16); };

  function renderClients() {
    const host = $("mg2-clients");
    if (!host || !V) return;
    const all = buildRows(V);
    const q = ui.q.trim().toLowerCase();
    const list = all.filter(r => {
      if (ui.filter === "bal" && !(r.credits > 0 && !r.blocked)) return false;
      if (ui.filter === "nobal" && !(r.credits <= 0 && !r.blocked)) return false;
      if (ui.filter === "rev" && !r.blocked) return false;
      return !q || (r.name + " " + (r.phone || "") + " " + (r.email || "")).toLowerCase().includes(q);
    }).sort((a, b) => (a.blocked - b.blocked) || ((b.credits > 0) - (a.credits > 0)) || String(b.last || "").localeCompare(String(a.last || "")));
    $("mg2-tabbtn-clientes").textContent = "Clientes · " + all.length;
    if (!list.length) { host.innerHTML = `<p class="text-muted mg2-empty">${all.length ? "Nadie coincide con ese filtro." : "Todavía no hay clientes."}</p>`; return; }
    host.innerHTML = `<div class="mg2-row mg2-hrow"><span>Cliente</span><span>Saldo</span><span>Pagó</span><span>Gastó (costo real)</span><span>Ganancia</span><span>Último uso</span><span></span></div>` +
      list.map(r => {
        const gain = r.paid - r.refund - r.cost;
        const open = ui.open.has(r.id);
        return `<div class="mg2-item${r.blocked ? " off" : ""}" data-id="${r.id}"><div class="mg2-row">` +
          `<span class="c-name"><b>${esc(rowName(r))}</b>${r.blocked ? ` <em class="mg2-tag bad">retirado</em>` : (r.isKey && !r.ownerKey) || (!r.isKey && r.wholesaler) ? ` <em class="mg2-tag">mayorista</em>` : ""}` +
          (r.email && r.email !== r.name ? `<small class="m-mail">${esc(r.email)}</small>` : "") + `<small class="m-sub">Pagó ${soles(r.paid)} · ${esc(lastTxt(r))}</small></span>` +
          `<span class="c-bal ${r.credits > 0 ? "mgp-good" : "mg2-zero"}"><b>${soles(r.credits)}</b>${r.images ? ` <small>🎨 ${esc(r.images)}</small>` : ""}</span>` +
          `<span class="c-paid">${soles(r.paid)}${r.refund ? ` <small>− 💸 ${soles(r.refund)}</small>` : ""}</span>` +
          `<span class="c-cost">${soles(r.cost)}</span>` +
          `<span class="c-gain ${gain >= 0 ? "mgp-good" : "mgp-bad"}">${soles(gain)}</span>` +
          `<span class="c-last">${esc(lastTxt(r))}</span>` +
          `<span class="c-menu"><button type="button" class="mg2-dots" data-menu="${r.id}" aria-label="Acciones" aria-haspopup="menu">⋯</button></span></div>` +
          (open ? `<div class="mg2-purch">${purchasesHtml(r)}</div>` : "") + `</div>`;
      }).join("");
  }

  function purchaseKind(p) {
    return p.kind === "plan" ? "Plan mensual (antes)"
      : p.kind === "gift" ? (String(p.orderName || "").startsWith("conversion-mensual") ? "🔁 Mensual → créditos" : String(p.orderName || "").startsWith("ajuste-") ? "➖ Ajuste (acceso retirado)" : "🎁 Regalo") : p.kind === "images" ? `🎨 ${esc(p.images)} imágenes` : "Créditos";
  }
  function purchasesHtml(r) {
    const list = (V.purchases || []).filter(p => p.customerId === r.id);
    const refs = (V.refunds || []).filter(x => x.customerId === r.id);
    if (!list.length && !refs.length) return `<p class="text-muted">Sin compras en las últimas registradas.</p>`;
    return `<table class="mgp-table"><thead><tr><th>Fecha</th><th>Qué</th><th>Pagó</th><th>Saldo</th></tr></thead><tbody>` +
      refs.map(x => `<tr><td>${esc(String(x.createdAt).slice(0, 16))}</td><td>💸 Reembolso</td><td>− ${soles(x.soles)}</td><td>—</td></tr>`).join("") +
      list.map(p => `<tr><td>${esc(String(p.paidAt || p.createdAt).slice(0, 16))}</td><td>${purchaseKind(p)}</td><td>${p.kind === "gift" ? "—" : "S/ " + esc(p.amountSoles)}</td><td>${(p.kind === "images" ? esc(p.images) + " imágenes" : pen(p.usd))}</td></tr>`).join("") +
      `</tbody></table>`;
  }

  // Menú «⋯» flotante
  let menuEl = null, menuAt = 0;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  function openMenu(btn, r) {
    closeMenu();
    const items = [];
    if (r.ownerKey || (!r.isKey && r.phone)) items.push(["recharge", "➕ Recargar saldo"]);
    items.push(["purchases", ui.open.has(r.id) ? "🧾 Ocultar compras" : "🧾 Ver compras"]);
    if (r.ownerKey && r.isKey) items.push(["rotate", "🔁 Cambiar key"]);
    if (r.ownerKey && r.ownerKey.canFix) items.push(["fix", "✉️ Corregir correo"]);
    items.push("-");
    items.push(["refund", "💸 Reembolso proporcional"]);
    items.push([r.blocked ? "restore" : "revoke", r.blocked ? "✅ Restaurar acceso" : "🚫 Quitar acceso", !r.blocked]);
    menuAt = Date.now();
    menuEl = document.createElement("div");
    menuEl.className = "mg2-menu"; menuEl.setAttribute("role", "menu");
    menuEl.innerHTML = items.map(i => i === "-" ? `<hr>` : `<button type="button" role="menuitem" data-ma="${i[0]}"${i[2] ? ` class="bad"` : ""}>${i[1]}</button>`).join("");
    document.body.appendChild(menuEl);
    const b = btn.getBoundingClientRect(), w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    menuEl.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, b.right - w)) + "px";
    menuEl.style.top = (b.bottom + h + 12 > window.innerHeight ? Math.max(8, b.top - h - 4) : b.bottom + 4) + "px";
    menuEl.addEventListener("click", e => { const m = e.target.closest("[data-ma]"); if (m) { closeMenu(); clientAction(m.dataset.ma, r); } });
  }

  async function clientAction(act, r) {
    const rowOf = () => rowName(r);
    try {
      if (act === "purchases") { ui.open.has(r.id) ? ui.open.delete(r.id) : ui.open.add(r.id); renderClients(); return; }
      if (act === "recharge") {
        const owner = !!r.ownerKey;
        const o = await ask({ title: "➕ Recargar saldo", ok: "Recargar",
          body: `<p>${esc(rowOf())} tiene ${soles(r.credits)}.</p>`,
          fields: `<label class="mgp-label">¿Cuánto saldo agregar? (S/)<input name="usd" type="number" min="0" step="0.5" placeholder="Ej.: 20" /></label>` +
            (owner ? `<label class="mgp-label">¿Cuánto cobraste? (S/, opcional, solo registro)<input name="soles" type="number" min="0" step="0.1" /></label>` : "") });
        if (!o || !o.usd) return;
        msg("Recargando…");
        render(owner ? await call("POST", `/owner-keys/${r.ownerKey.id}/recharge`, { usd: o.usd, soles: o.soles || "" }) : await call("POST", "/gift", { phone: r.phone, usd: o.usd }));
        msg("✅ Saldo recargado.");
      } else if (act === "fix") {
        await fixEmail(r.ownerKey.id, r.ownerKey.email);
      } else if (act === "rotate") {
        if (!await confirmAsk("🔁 Cambiar key", "La key anterior deja de servir; el historial y el saldo siguen.", "Cambiar key")) return;
        const d = await call("POST", `/owner-keys/${r.ownerKey.id}/rotate`); render(d); showCreated(d.created);
        const text = `Tu acceso a Manguito Pro: entra a liordark.com/manguito/#key y pega esta key: ${d.created.key}`;
        await ask({ title: "Key nueva", cancel: "", ok: "Listo", body: `<p>Cópiala ahora, no se vuelve a mostrar completa.</p><p><code>${esc(d.created.key)}</code></p><div class="mgp-actions"><button type="button" class="btn-secondary" id="mg2-ck">Copiar key</button><button type="button" class="btn-secondary" id="mg2-cw">Copiar texto para WhatsApp</button></div>`,
          onOpen: () => { copyBtn("mg2-ck", d.created.key); copyBtn("mg2-cw", text); } });
      } else if (act === "revoke") {
        const o = await ask({ title: "🚫 Quitar acceso", ok: "Quitar acceso", danger: true,
          body: `<p>${esc(rowOf())} ya no podrá usar Manguito Pro (sus conversaciones se guardan).</p>`,
          fields: `<label class="mgp-check"><input name="zero" type="checkbox" /> Poner su saldo en 0 (queda registrado como ajuste)</label>` });
        if (!o) return;
        render(await call("POST", "/access", r.id < 0 ? { keyId: -r.id, allowed: false, zero: !!o.zero } : { phone: r.phone, allowed: false, zero: !!o.zero }));
        msg("🚫 Acceso retirado.");
      } else if (act === "restore") {
        render(await call("POST", "/access", r.id < 0 ? { keyId: -r.id, phone: r.phone, allowed: true } : { phone: r.phone, allowed: true }));
        msg("✅ Acceso restaurado.");
      } else if (act === "refund") {
        const q = await call("GET", `/refund/${r.id}`);
        const calc = `Pagó ${soles(q.paidSoles - 0)}${q.alreadyRefunded ? ` (ya devuelto ${soles(q.alreadyRefunded)})` : ""} · le quedan ${soles(q.saldo)} de ${soles(q.recibido)} → devolver <b>${soles(q.soles)}</b>`;
        if (!await ask({ title: "💸 Reembolso proporcional", ok: "Quitar acceso y registrar reembolso", danger: true,
          body: `<p>${esc(rowOf())}</p><p>${calc}</p><p class="text-muted">Al confirmar: se quita el acceso, el saldo queda en 0 y se anota el reembolso. El dinero lo devuelves tú por Yape.</p>` })) return;
        const d = await call("POST", "/refund", { customerId: r.id });
        render(d);
        await ask({ title: "Reembolso registrado", cancel: "", ok: "Listo", body: `<p class="mg2-big">Devuélvele ${soles(d.refund.soles)} por Yape</p><p class="text-muted">${esc(rowOf())} ya no tiene acceso y su saldo quedó en 0.</p>` });
      }
    } catch (err) { msg("⚠️ " + err.message); }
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
  const PACK_ROWS = 6;
  // ── Ventas del dueño por correo (y sus keys antiguas) y accesos retirados ──
  /** Corregir el correo de una venta (mientras el cliente no haya entrado). */
  async function fixEmail(id, current) {
    let email = current, hint = "", sure = false;
    for (;;) {
      const o = await ask({ title: "✉️ Corregir correo", ok: "Guardar", body: hint ? `<p>⚠️ ${esc(hint)}</p>` : `<p>El saldo pasa al correo correcto y le llega el aviso para entrar.</p>`,
        fields: `<label class="mgp-label">Correo del cliente<input name="email" type="email" value="${esc(email)}" /></label>` });
      if (!o) return;
      const v = String(o.email || "").trim().toLowerCase();
      try { const d = await call("POST", `/owner-keys/${id}/email`, { email: v, sure: sure && v === email }); render(d); msg("✅ Correo corregido."); msg("✅ Correo corregido.", "mgk-msg"); return; }
      catch (err) { email = v; sure = !!err.suggest; hint = err.message + (err.suggest ? " Si está bien como lo escribiste, toca Guardar otra vez." : ""); }
    }
  }
  let lastView = null;
  function renderOwnerKeys(v) {
    lastView = v;
    if (!$("mgk-form")) return;
    const st = v.store || { packs: [] };
    const cur = $("mgk-pack").value;
    $("mgk-pack").innerHTML = `<option value="">— a mano —</option>` +
      (st.packs || []).map((p, i) => `<option value="${i}">S/ ${esc(p.priceSoles)} · saldo S/ ${esc(p.usd)}</option>`).join("");
    $("mgk-pack").value = $("mgk-pack").dataset.on ? cur : (st.packs || []).length ? "0" : "";
    $("mgk-pack").dataset.on = "1";
    $("mgk-hand").hidden = $("mgk-pack").value !== "";
    const keys = v.ownerKeys || [];
    $("mgk-list").innerHTML = keys.length ? keys.map(k => {
      const chip = k.blocked ? `<span class="mgp-chip bad">🚫 Retirado</span>` : `<span class="mgp-chip ok">✅ Activa</span>`;
      return `<li data-id="${k.id}"><b>${esc(k.label || k.email || "Key #" + k.id)}</b> ${chip}` +
        (k.email ? `<small>${k.label ? esc(k.email) + " · " : ""}saldo ${pen(k.credits)}${k.conversations === 0 ? " · aún no lo usa" : ""}</small>` : `<small> · key ${esc(k.key)} · saldo ${pen(k.credits)}${k.saleSoles ? " · cobrado S/ " + esc(k.saleSoles) : ""} · último uso ${k.lastLoginAt ? esc(String(k.lastLoginAt).slice(0, 16)) : "nunca"}</small>`) +
        `<div class="mgp-actions"><button type="button" class="btn-secondary" data-kact="recharge">Recargar</button>` +
        (k.email ? (k.canFix ? `<button type="button" class="btn-secondary" data-kact="fix">Corregir correo</button>` : "") : `<button type="button" class="btn-secondary" data-kact="rotate">Cambiar key</button>`) +
        `<button type="button" class="btn-secondary" data-kact="${k.blocked ? "restore" : "revoke"}">${k.blocked ? "Restaurar acceso" : "🚫 Retirar acceso"}</button></div></li>`;
    }).join("") : `<li class="text-muted">Todavía no vendiste ninguno.</li>`;
    const rv = v.revoked || [];
    $("mgk-revoked").innerHTML = rv.length ? rv.map((r, i) =>
      `<li data-i="${i}">🚫 ${esc(r.name)} <button type="button" class="btn-secondary" data-kact="restore-r">Restaurar acceso</button></li>`).join("") : "";
  }

  function showCreated(k) {
    const text = k.email ? `🥭 Tu Manguito Pro está listo. Entra a https://liordark.com/manguito/, pon tu correo ${k.email} y escribe el código de 4 dígitos que te llega ahí.`
      : `Tu acceso a Manguito Pro: entra a liordark.com/manguito/#key y pega esta key: ${k.key}`;
    const box = $("mgk-created");
    box.hidden = false;
    if (k.email) {
      box.innerHTML = `<p class="mgp-label">Le enviamos un correo a ${esc(k.email)} para que inicie sesión y lo use.</p><button type="button" class="btn-secondary" id="mgk-copy-wa">Copiar pasos para WhatsApp</button>`;
      copyBtn("mgk-copy-wa", text); return;
    }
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
    $("mgs-web").value = st.webPrice;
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
    const sales = (v.purchases || []).slice(0, 30);
    const refs = v.refunds || [];
    $("mgs-stats").innerHTML =
      `<p class="mgp-label">Control del mes</p>` +
      `<div class="mgp-stats"><div><b>${soles(mo.soles)}</b><span>Vendido este mes · ${mo.sales} venta(s)${mo.refunds ? ` · ya restado reembolso ${soles(mo.refunds)}` : ""}</span></div>` +
      `<div><b>${usd(mo.costUsd)}</b><span>Costo real este mes (≈ ${soles(mo.costUsd * rate)}) · cobrado a clientes ${pen(mo.chargedPen)}</span></div>` +
      `<div><b class="${mo.soles - mo.costUsd * rate >= 0 ? "mgp-good" : "mgp-bad"}">${soles(mo.soles - mo.costUsd * rate)}</b><span>Ganancia del mes</span></div></div>` +
      `<div class="mgp-stats"><div><b>${pen(owed)}</b><span>Saldo de créditos vendido aún sin usar</span></div></div>` +
      `<p class="mgp-label">Últimas ventas</p>` +
      (sales.length || refs.length
        ? `<table class="mgp-table"><thead><tr><th>Fecha</th><th>Cliente</th><th>Qué</th><th>Pagó</th><th>Saldo</th></tr></thead><tbody>` +
          [...sales.map(p => ({ at: String(p.paidAt || p.createdAt).slice(0, 16), html: `<tr><td>${esc(String(p.paidAt || p.createdAt).slice(0, 16))}</td><td>${esc(p.phone)}</td><td>${purchaseKind(p)}</td><td>${p.kind === "gift" ? "—" : "S/ " + esc(p.amountSoles)}</td><td>${(p.kind === "images" ? esc(p.images) + " imágenes" : pen(p.usd))}</td></tr>` })),
            ...refs.map(x => ({ at: String(x.createdAt).slice(0, 16), html: `<tr><td>${esc(String(x.createdAt).slice(0, 16))}</td><td>${esc(x.phone)}</td><td>💸 Reembolso</td><td>− ${soles(x.soles)}</td><td>—</td></tr>` }))]
            .sort((a, b) => b.at.localeCompare(a.at)).map(x => x.html).join("") +
          `</tbody></table>`
        : `<p class="text-muted">Todavía no hay ventas.</p>`);
  }

  // Ganancia o pérdida si el cliente usa TODO su saldo.
  function margin(priceSoles, usdAmount) {
    const rate = Number($("mgs-rate").value) || 3.75;
    const mult = Number($("mgs-mult") && $("mgs-mult").value) || 3;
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
    if (!res.ok) throw Object.assign(new Error(data.message || "No se pudo guardar."), { suggest: data.suggest || "" });
    return data;
  }

  async function load() {
    try { render(await call("GET", "")); } catch (err) { msg("⚠️ " + err.message); }
  }


  async function claudeAct(e) {
    const btn = e.target.closest("[data-act]");
    // ChatGPT y Gemini viven dentro de la misma caja pero tienen sus propios botones.
    if (!btn || btn.closest("#mg2-ai-openai, #mg2-ai-gemini")) return;
    const li = btn.closest("li"), id = li && li.dataset.id, act = btn.dataset.act;
    if (!id) return;
    const legacy = !!btn.closest("#mg2-legacy-keys"), mid = legacy ? "mg2-legacy-msg" : "mg2-claude-msg";
    const say = t => { const el = $(mid); if (el) el.textContent = t || ""; };
    try {
      if (act === "test") {
        say("Probando…");
        const r = await call("POST", `/keys/${id}/test`);
        if (r.view) render(r.view);
        say(r.ok ? `✅ Funciona: respondió con ${r.model} en ${(r.ms / 1000).toFixed(1)} s.` : "❌ Falla: " + r.message);
        return;
      }
      if (act === "delete") {
        if (!await confirmAsk("Quitar clave", legacy ? "¿Quitar esta conexión antigua (intermediario)? Ya no servirá de respaldo." : "¿Quitar esta clave de la lista?", "Quitar", true)) return;
        render(await call("DELETE", `/keys/${id}`)); say("Clave quitada."); return;
      }
      const body = act === "up" || act === "down" ? { move: act } : act === "reset" ? { reset: true } : { enabled: btn.textContent.trim() === "Activar" };
      render(await call("PATCH", `/keys/${id}`, body));
    } catch (err) { say("⚠️ " + err.message); }
  }

  function initUi() {
    // Pestañas
    document.querySelectorAll("[data-mg2-tab]").forEach(b => b.addEventListener("click", () => {
      ui.tab = b.dataset.mg2Tab;
      document.querySelectorAll("[data-mg2-tab]").forEach(x => x.classList.toggle("on", x === b));
      ["clientes", "ventas", "ajustes"].forEach(t => { $("mg2-pane-" + t).hidden = t !== ui.tab; });
    }));
    $("mg2-filters").addEventListener("click", e => {
      const b = e.target.closest("[data-f]"); if (!b) return;
      ui.filter = b.dataset.f;
      $("mg2-filters").querySelectorAll(".mg2-chip").forEach(x => x.classList.toggle("on", x === b));
      renderClients();
    });
    $("mg2-search").addEventListener("input", e => { ui.q = e.target.value; renderClients(); });
    $("mg2-clients").addEventListener("click", e => {
      const b = e.target.closest("[data-menu]");
      if (!b) return;
      e.stopPropagation();
      if (menuEl && menuEl.dataset.for === b.dataset.menu) { closeMenu(); return; }
      const r = buildRows(V).find(x => String(x.id) === b.dataset.menu);
      if (r) { openMenu(b, r); menuEl.dataset.for = b.dataset.menu; }
    });
    document.addEventListener("click", e => { if (menuEl && !e.target.closest(".mg2-menu")) closeMenu(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
    window.addEventListener("scroll", () => { if (Date.now() - menuAt > 600) closeMenu(); }, true);
    window.addEventListener("resize", closeMenu);
    // Contenedores de conexiones (Claude aquí; ChatGPT y Gemini los llena manguito-media-admin.js)
    $("mg2-ai").innerHTML = `<div class="mg2-conn" id="mg2-ai-claude"></div><div class="mg2-conn" id="mg2-ai-openai"></div><div class="mg2-conn" id="mg2-ai-gemini"></div>`;
    $("mg2-ai").addEventListener("click", claudeAct);
    $("mg2-ai").addEventListener("submit", async e => {
      if (e.target.id !== "mg2-claude-form") return;
      e.preventDefault();
      const key = $("mg2-claude-key").value.trim(), say = t => { $("mg2-claude-msg").textContent = t; };
      if (!key) { say("⚠️ Pega la clave de la API."); return; }
      const official = (V.credentials || []).filter(k => !k.baseUrl && k.kind !== "authToken");
      say("Guardando…");
      try {
        let d = await call("POST", "/keys", { label: official.length ? "Claude " + (official.length + 1) : "Claude", apiKey: key });
        // Cambiar clave: si había una sola oficial, la nueva la reemplaza.
        if (official.length === 1) d = await call("DELETE", `/keys/${official[0].id}`);
        render(d);
        $("mg2-claude-msg").textContent = official.length === 1 ? "✅ Clave cambiada. Toca «Probar» para confirmar que tiene saldo." : "✅ Clave agregada. Toca «Probar» para confirmar que tiene saldo.";
      } catch (err) { say("⚠️ " + err.message); }
    });
    $("mg2-legacy").addEventListener("click", claudeAct);
  }

  function init() {
    if (!$("mg2")) return;
    initUi();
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
            enabled: $("mgs-enabled").checked, rate: $("mgs-rate").value, multiplier: $("mgs-mult").value, webPrice: $("mgs-web").value, packs,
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
      let sure = "", busy = false; // sure = correo confirmado aunque parezca mal escrito
      const fixBtn = $("mgk-fix");
      $("mgk-pack").addEventListener("change", () => { $("mgk-hand").hidden = $("mgk-pack").value !== ""; });
      $("mgk-email").addEventListener("input", () => { fixBtn.hidden = true; });
      fixBtn.addEventListener("click", () => { $("mgk-email").value = fixBtn.dataset.v; fixBtn.hidden = true; msg("", "mgk-msg"); });
      $("mgk-form").addEventListener("submit", async e => {
        e.preventDefault();
        if (busy) return;
        const email = $("mgk-email").value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg("⚠️ Escribe el correo de tu cliente.", "mgk-msg"); $("mgk-email").focus(); return; }
        busy = true; msg("Cargando saldo…", "mgk-msg");
        try {
          const body = { email, sure: sure === email, label: $("mgk-label").value, soles: $("mgk-soles").value };
          if ($("mgk-pack").value !== "") body.pack = $("mgk-pack").value; else body.usd = $("mgk-usd").value;
          const d = await call("POST", "/owner-keys", body);
          render(d); showCreated(d.created);
          ["mgk-email", "mgk-label", "mgk-usd", "mgk-soles"].forEach(id => { $(id).value = ""; });
          fixBtn.hidden = true; msg("✅ Listo.", "mgk-msg");
        } catch (err) {
          if (err.suggest) { sure = email; fixBtn.dataset.v = err.suggest; fixBtn.textContent = "Usar " + err.suggest; fixBtn.hidden = false; }
          msg("⚠️ " + err.message + (err.suggest ? " Si está bien como lo escribiste, toca otra vez el botón." : ""), "mgk-msg");
        } finally { busy = false; }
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
          } else if (act === "fix") {
            await fixEmail(id, ((V && V.ownerKeys) || []).find(k => String(k.id) === String(id)).email);
          } else if (act === "rotate") {
            if (!confirm("¿Cambiar la key? La anterior deja de servir; el historial y el saldo siguen.")) return;
            const d = await call("POST", `/owner-keys/${id}/rotate`); render(d); showCreated(d.created);
          } else if (act === "revoke") {
            if (!confirm("¿Retirar el acceso de este cliente? No podrá usar Manguito Pro (sus conversaciones se guardan).")) return;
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
