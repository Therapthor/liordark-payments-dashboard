// Configuración › 💸 Prorrateo. Servidor: routes/prorrateo.routes.ts (/api/prorrateo).
// Pestañas: Por cliente · Por plataforma (prorrateo masivo) · Ajuste manual · Historial.
// Da de baja una cuenta de un cliente de la tienda y le deja SALDO a favor (nunca dinero).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const soles = n => "S/ " + Number(n || 0).toFixed(2);
  let wired = false, found = null, defaultReason = "", platData = null, platBatch = "", histData = null;
  const newId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2, 12)).replace(/[^A-Za-z0-9_-]/g, "");

  async function call(method, path, body) {
    const res = await fetch("/api/prorrateo" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }
  function msg(text, ok) {
    const el = $("pr-msg");
    el.hidden = !text; el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }

  function renderResult() {
    const box = $("pr-result");
    if (!found) { box.innerHTML = ""; return; }
    const w = found.wholesaler;
    const head = w
      ? `<p style="margin:12px 0 6px"><b>🏪 Mayorista: ${esc(w.name)}</b> (${esc(found.phone)}) · saldo mayorista: <b>${soles(w.balance)}</b></p>`
      : `<p style="margin:12px 0 6px"><b>${esc(found.label || "Cliente " + found.phone)}</b> · saldo actual: <b>${soles(found.balance)}</b></p>`;
    const m = found.manguito;
    const mHtml = m ? `
      <div class="panel" style="margin:8px 0;padding:12px" data-mg="${m.customerId}">
        <div><b>🥭 Manguito Pro</b> · pagó ${soles(m.paidSoles)} · desde ${esc(m.startedAt || "-")} · ${m.endsAt ? "vence " + esc(m.endsAt) + " (" + m.daysLeft + " día(s))" : "créditos sin vencimiento"}</div>
        <div class="panel-hint">Créditos sin usar: US$ ${Number(m.credits).toFixed(2)} · reembolso proporcional: <b>${soles(m.suggested)}</b> (se abona como saldo y el plan termina ahora)</div>
        <button type="button" class="btn-danger btn-sm" data-act="mg" style="margin-top:8px">Prorratear</button>
      </div>` : "";
    if (!found.accounts.length) { box.innerHTML = head + mHtml + (m ? "" : `<p class="panel-hint">Este cliente no tiene cuentas activas.</p>`); return; }
    box.innerHTML = head + mHtml + found.accounts.map((a, i) => `
      <div class="panel" style="margin:8px 0;padding:12px" data-i="${i}">
        ${a.wholesalerId != null ? `<div>🏪 Mayorista: <b>${esc(a.wholesalerName)}</b> · saldo mayorista: <b>${soles(a.currentBalance)}</b>${a.clientPhone ? ` · cliente final …${esc(a.clientPhone.slice(-3))}` : ""}</div>` : `<div class="panel-hint">Saldo de tienda: ${soles(a.currentBalance)}</div>`}
        <div><b>${esc(a.platform)}</b> · ${esc(a.accountEmail)} · perfil ${esc(a.profileName || "-")}</div>
        <div class="panel-hint">Vence ${esc(a.expiresAt || "sin fecha")} · le quedan ${a.daysLeft} día(s) · sugerido ${soles(a.suggested)} (${soles(a.priceBase)} por ${a.periodDays} días${a.wholesalerId != null ? ", precio mayorista" : ""})</div>
        <button type="button" class="btn-secondary btn-sm" data-act="pick" style="margin-top:8px">Elegir esta cuenta</button>
        <div data-form hidden style="margin-top:10px">
          <label class="panel-hint">Monto de saldo (S/)</label>
          <input type="number" step="0.1" min="0" max="1000" data-k="amount" value="${a.suggested.toFixed(2)}" style="width:140px" />
          <label class="panel-hint" style="display:block;margin-top:8px">Motivo</label>
          <input type="text" data-k="reason" value="${esc(defaultReason)}" style="width:100%" />
          <button type="button" class="btn-danger" data-act="apply" style="margin-top:10px">Dar de baja y dar saldo</button>
        </div>
      </div>`).join("");
  }

  async function search() {
    msg("");
    const phone = $("pr-phone").value.trim();
    if (!phone) return msg("Escribe el celular del cliente.");
    try {
      const d = await call("GET", "/buscar?phone=" + encodeURIComponent(phone));
      found = d; defaultReason = d.defaultReason || ""; renderResult();
    } catch (e) { found = null; renderResult(); msg(e.message); }
  }

  async function apply(i, card) {
    const a = found.accounts[i];
    const amount = Number(card.querySelector('[data-k="amount"]').value);
    const reason = card.querySelector('[data-k="reason"]').value;
    if (!Number.isFinite(amount) || amount < 0 || amount > 1000) return msg("El monto debe estar entre 0 y 1000.");
    if (!confirm(`¿Dar de baja ${a.platform} (${a.accountEmail}) y dar ${soles(amount)} de saldo ${a.wholesalerId != null ? "al mayorista " + a.wholesalerName : "al cliente"}?\nLa cuenta se libera y no se puede deshacer.`)) return;
    try {
      const r = await call("POST", "/aplicar", { profileId: a.profileId, amount, reason });
      $("pr-result").innerHTML = `<div class="panel" style="margin:12px 0;padding:12px">
        <p><b>Listo.</b> Se dio de baja la cuenta y se sumaron ${soles(r.prorrateo.amount)}. Saldo nuevo ${a.wholesalerId != null ? "del mayorista" : "del cliente"}: <b>${soles(r.balance)}</b>.</p>
        <button type="button" class="btn-primary" id="pr-wa-now">💬 Avisar por WhatsApp</button></div>`;
      $("pr-wa-now").addEventListener("click", () => openWa(r.prorrateo.id, r.waUrl));
      found = null; msg(""); refreshAll();
    } catch (e) { msg(e.message); }
  }

  async function applyMg(m) {
    if (!m) return;
    if (!confirm(`¿Terminar Manguito Pro y dar ${soles(m.suggested)} de saldo al cliente?\nSe quitan los créditos sin usar y no se puede deshacer.`)) return;
    try {
      const r = await call("POST", "/manguito", { customerId: m.customerId });
      $("pr-result").innerHTML = `<div class="panel" style="margin:12px 0;padding:12px">
        <p><b>Listo.</b> Manguito Pro terminado y se sumaron ${soles(r.prorrateo.amount)}. Saldo nuevo del cliente: <b>${soles(r.balance)}</b>.</p>
        ${r.waUrl ? `<button type="button" class="btn-primary" id="pr-wa-now">💬 Avisar por WhatsApp</button>` : `<p class="panel-hint">Cliente solo-correo: se le avisó por la campanita.</p>`}</div>`;
      if (r.waUrl) $("pr-wa-now").addEventListener("click", () => openWa(r.prorrateo.id, r.waUrl));
      found = null; msg(""); refreshAll();
    } catch (e) { msg(e.message); }
  }

  async function openWa(id, url) {
    window.open(url, "_blank", "noopener");
    try { await call("POST", "/" + id + "/whatsapp-enviado"); refreshAll(); } catch (e) { msg(e.message); }
  }

  const TAGS = { Tienda: "t-tienda", Mayorista: "t-mayorista", "Manguito Pro": "t-manguito", "Plataforma retirada": "t-plataforma", Uso: "t-uso", "Devolución": "t-devolucion" };
  const tag = t => `<span class="pr-tag ${TAGS[t] || ""}">${esc(t)}</span>`;
  const tailTxt = (tail, internal) => internal ? "solo-correo" : "…" + esc(tail);

  async function loadKpis() {
    try {
      const k = await call("GET", "/resumen");
      $("pr-k-del").textContent = soles(k.delivered); $("pr-k-used").textContent = soles(k.used); $("pr-k-pend").textContent = soles(k.pending);
    } catch (e) { /* los indicadores no bloquean */ }
  }

  async function loadBalances() {
    const box = $("pr-balances");
    try {
      const { items } = await call("GET", "/saldos");
      box.innerHTML = items.length ? items.map(b => `<div class="pr-item">
        <div class="pr-main"><b>${tailTxt(b.tail, b.internal)}</b><small>${b.internal ? "🔔 Campanita y correo" : "Cliente de la tienda"}</small></div>
        <div class="pr-meta">Saldo a favor</div><div class="pr-amt">${soles(b.balance)}</div>
        <div class="pr-act"><button type="button" class="btn-secondary btn-sm" data-act="ver" data-ref="${esc(b.ref)}">Ver cuentas</button></div></div>`).join("")
        : `<p class="panel-hint">Ningún cliente tiene saldo todavía.</p>`;
    } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }

  // ── Por plataforma ──
  async function loadPlatforms() {
    try {
      const { items } = await call("GET", "/plataformas");
      const sel = $("pr-plat"), cur = sel.value;
      sel.innerHTML = `<option value="">Elige una plataforma…</option>` + items.map(p => `<option value="${esc(p.platform)}">${esc(p.title)} · ${p.clients} cliente(s)${p.active ? "" : " · venta pausada"}</option>`).join("");
      sel.value = cur;
    } catch (e) { msg(e.message); }
  }

  const rowChannel = r => r.channel === "mayorista" ? `<span class="pr-tag t-mayorista">Mayorista</span> ${esc(r.wholesalerName)}` : r.channel === "campanita" ? `<span class="pr-tag t-tienda">Tienda</span> 🔔 solo-correo` : `<span class="pr-tag t-tienda">Tienda</span> 💬 WhatsApp manual`;

  function platSelected() {
    return platData ? platData.rows.filter(r => { const c = document.querySelector(`#pr-plat-body [data-pid="${r.profileId}"]`); return c && c.checked; }) : [];
  }
  function updatePlatTotal() {
    if (!platData) return;
    const sel = platSelected(), total = sel.reduce((a, r) => a + r.suggested, 0);
    $("pr-plat-total").textContent = soles(total);
    $("pr-plat-go").textContent = `Prorratear a todos (${sel.length} cliente${sel.length === 1 ? "" : "s"} · ${soles(total)})`;
    $("pr-plat-go").disabled = !sel.length;
    document.querySelectorAll("#pr-plat-body .pr-item").forEach(el => { const c = el.querySelector("[data-pid]"); el.classList.toggle("off", !!c && !c.checked); });
  }

  async function loadPlatform() {
    const name = $("pr-plat").value, box = $("pr-plat-body");
    platData = null; msg("");
    if (!name) { box.innerHTML = ""; return; }
    box.innerHTML = `<p class="panel-hint">Calculando…</p>`;
    try {
      platData = await call("GET", "/plataforma?name=" + encodeURIComponent(name));
      platBatch = newId();
      if (!platData.rows.length) { box.innerHTML = `<p class="panel-hint">Esta plataforma no tiene clientes activos.</p>`; return; }
      box.innerHTML = `<div class="pr-total"><div><small>Total a devolver (${esc(platData.title)})</small><b id="pr-plat-total"></b></div>
          <button type="button" class="btn-danger" id="pr-plat-go"></button></div>
        <div class="pr-list">` + platData.rows.map(r => `<div class="pr-item pr-chk">
          <input type="checkbox" data-pid="${r.profileId}" checked aria-label="Incluir" />
          <div class="pr-main"><b>${esc(r.profileName || "Cuenta completa")} · ${esc(r.accountEmail)}</b><small>${rowChannel(r)} · …${esc(r.tail)}</small></div>
          <div class="pr-meta">Vence ${esc(r.expiresAt || "sin fecha")} · ${r.daysLeft} día(s)</div>
          <div class="pr-amt">${soles(r.suggested)}</div></div>`).join("") + `</div>`;
      updatePlatTotal();
    } catch (e) { box.innerHTML = ""; msg(e.message); }
  }

  function askPlatform() {
    const sel = platSelected(); if (!sel.length) return;
    const total = sel.reduce((a, r) => a + r.suggested, 0);
    const back = document.createElement("div"); back.className = "pr-dlg-back";
    back.innerHTML = `<div class="pr-dlg" role="dialog" aria-modal="true">
      <h3>Retirar ${esc(platData.title)}</h3>
      <p>Se dará de baja a <b>${sel.length}</b> cliente(s) y se les abonará <b>${soles(total)}</b> en total como saldo. No se puede deshacer. Les llegará aviso por campanita y correo.</p>
      <label class="pr-check"><input type="checkbox" id="pr-dlg-pause" checked /> Pausar la venta de esta plataforma en la tienda</label>
      <label class="pr-label" for="pr-dlg-name">Escribe «${esc(platData.title)}» para confirmar</label>
      <input type="text" id="pr-dlg-name" autocomplete="off" />
      <p class="form-error" id="pr-dlg-err" hidden></p>
      <div class="pr-acts"><button type="button" class="btn-secondary" id="pr-dlg-no">Cancelar</button><button type="button" class="btn-danger" id="pr-dlg-ok">Confirmar y prorratear</button></div></div>`;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.querySelector("#pr-dlg-no").addEventListener("click", close);
    back.querySelector("#pr-dlg-ok").addEventListener("click", async () => {
      const err = back.querySelector("#pr-dlg-err"), typed = back.querySelector("#pr-dlg-name").value.trim();
      if (typed.toUpperCase() !== platData.title.trim().toUpperCase() && typed.toUpperCase() !== platData.platform.trim().toUpperCase()) { err.hidden = false; err.textContent = "El nombre no coincide."; return; }
      back.querySelector("#pr-dlg-ok").disabled = true;
      try {
        const r = await call("POST", "/plataforma/aplicar", { platform: platData.platform, profileIds: sel.map(x => x.profileId), batchId: platBatch, pause: back.querySelector("#pr-dlg-pause").checked, confirm: typed });
        close();
        $("pr-plat-body").innerHTML = `<div class="pr-card"><p><b>Listo.</b> ${r.repeated ? "Esta operación ya se había hecho (no se duplicó nada). " : ""}Se prorratearon ${r.count} cliente(s) por ${soles(r.total)}${r.paused ? " y la venta quedó pausada en la tienda" : ""}.</p>
          <p class="panel-hint">Los clientes de WhatsApp quedan en el Historial con botón para avisarles.</p></div>`;
        platData = null; platBatch = ""; loadPlatforms(); refreshAll();
      } catch (e) { err.hidden = false; err.textContent = e.message; back.querySelector("#pr-dlg-ok").disabled = false; }
    });
  }

  // ── Historial ──
  async function loadHistory() {
    const box = $("pr-history");
    try {
      const { items, usos = [] } = await call("GET", "/historial");
      const rows = [];
      for (const p of items) {
        const t = p.batchId ? "Plataforma retirada" : p.wholesalerId != null ? "Mayorista" : p.platform === "Manguito Pro" ? "Manguito Pro" : "Tienda";
        rows.push({ kind: "p", t, date: String(p.createdAt).slice(0, 10), tail: p.tail, internal: p.internal, title: p.platform, sub: (p.wholesalerId != null ? p.wholesalerName + " · " : "") + p.daysLeft + " día(s)", amount: p.amount, p });
      }
      for (const u of usos) {
        const dev = u.kind !== "uso";
        rows.push({ kind: "u", t: dev ? "Devolución" : "Uso", date: String(u.createdAt).slice(0, 10), tail: u.tail, internal: u.internal, title: dev ? u.note : (u.note === "Compra pagada con saldo" ? "Compra pagada con saldo" : "Descuento en compra"), sub: u.orderName || "", amount: u.amount });
      }
      rows.sort((a, b) => b.date.localeCompare(a.date));
      histData = rows; renderHistory();
    } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }

  function renderHistory() {
    const box = $("pr-history"); if (!histData) return;
    const q = $("pr-h-q").value.trim().toLowerCase(), ty = $("pr-h-type").value, f = $("pr-h-from").value, to = $("pr-h-to").value;
    const rows = histData.filter(r => (!ty || r.t === ty) && (!f || r.date >= f) && (!to || r.date <= to) &&
      (!q || (r.tail + " " + r.title + " " + r.sub + " " + r.t).toLowerCase().includes(q)));
    if (!rows.length) { box.innerHTML = `<p class="panel-hint">No hay movimientos con esos filtros.</p>`; return; }
    box.innerHTML = rows.slice(0, 300).map(r => {
      const p = r.p;
      const act = p ? (p.waUrl ? `<button type="button" class="btn-secondary btn-sm" data-act="wa" data-id="${p.id}" data-url="${esc(p.waUrl)}">💬 ${p.waSentAt ? "Enviado" : "Avisar"}</button>` : `<span class="pr-meta">🔔 Campanita</span>`) : "";
      return `<div class="pr-item"><div class="pr-main"><b>${esc(r.title)}</b><small>${tag(r.t)} ${tailTxt(r.tail, r.internal)} · ${esc(r.sub)}</small></div>
        <div class="pr-meta">${esc(r.date)}</div>
        <div class="pr-amt ${r.kind === "u" && r.t === "Uso" ? "neg" : ""}">${r.t === "Uso" ? "−" : ""}${soles(Math.abs(r.amount))}</div><div class="pr-act">${act}</div></div>`;
    }).join("");
  }

  function refreshAll() { loadKpis(); loadBalances(); loadHistory(); }

  function showTab(name) {
    document.querySelectorAll("[data-pr-tab]").forEach(b => b.classList.toggle("active", b.dataset.prTab === name));
    document.querySelectorAll("[data-pr-pane]").forEach(p => { p.hidden = p.dataset.prPane !== name; });
    if (name === "plataforma") loadPlatforms();
  }

  function wire() {
    if (wired) return; wired = true;
    $("pr-search").addEventListener("click", search);
    $("pr-phone").addEventListener("keydown", e => { if (e.key === "Enter") search(); });
    $("pr-result").addEventListener("click", e => {
      const btn = e.target.closest("[data-act]"); const card = e.target.closest("[data-i]");
      if (btn && btn.dataset.act === "mg") return applyMg(found.manguito);
      if (!btn || !card) return;
      if (btn.dataset.act === "pick") { card.querySelector("[data-form]").hidden = false; btn.hidden = true; }
      else if (btn.dataset.act === "apply") apply(Number(card.dataset.i), card);
    });
    document.querySelectorAll("[data-pr-tab]").forEach(b => b.addEventListener("click", () => showTab(b.dataset.prTab)));
    $("pr-history").addEventListener("click", e => {
      const btn = e.target.closest('[data-act="wa"]');
      if (btn) openWa(btn.dataset.id, btn.dataset.url);
    });
    $("pr-balances").addEventListener("click", e => {
      const btn = e.target.closest('[data-act="ver"]');
      if (btn) { $("pr-phone").value = btn.dataset.ref; search(); $("pr-phone").scrollIntoView({ behavior: "smooth", block: "center" }); }
    });
    ["pr-h-q", "pr-h-type", "pr-h-from", "pr-h-to"].forEach(id => $(id).addEventListener("input", renderHistory));
    $("pr-plat").addEventListener("change", loadPlatform);
    $("pr-plat-body").addEventListener("change", e => { if (e.target.matches("[data-pid]")) updatePlatTotal(); });
    $("pr-plat-body").addEventListener("click", e => { if (e.target.closest("#pr-plat-go")) askPlatform(); });
    $("pr-adj-go").addEventListener("click", async () => {
      const phone = $("pr-adj-phone").value.trim(), amount = Number($("pr-adj-amount").value), note = $("pr-adj-note").value.trim();
      if (!phone || !Number.isFinite(amount) || amount === 0) return msg("Escribe el celular y un monto distinto de 0.");
      if (!confirm(`¿Ajustar ${soles(amount)} al saldo de ese cliente?`)) return;
      try {
        const r = await call("POST", "/ajuste", { phone, amount, note });
        msg("Listo. Saldo nuevo: " + soles(r.balance), true);
        $("pr-adj-amount").value = ""; $("pr-adj-note").value = ""; refreshAll();
      } catch (e) { msg(e.message); }
    });
  }

  function load() { wire(); refreshAll(); }
  window.LiordarkProrrateo = { load };
})();
