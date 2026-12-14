// Configuración › 💸 Prorrateo. Servidor: routes/prorrateo.routes.ts (/api/prorrateo).
// Da de baja una cuenta de un cliente de la tienda y le deja SALDO a favor (nunca dinero).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const soles = n => "S/ " + Number(n || 0).toFixed(2);
  let wired = false, found = null, defaultReason = "";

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
      found = null; msg(""); loadHistory();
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
      found = null; msg(""); loadHistory();
    } catch (e) { msg(e.message); }
  }

  async function openWa(id, url) {
    window.open(url, "_blank", "noopener");
    try { await call("POST", "/" + id + "/whatsapp-enviado"); loadHistory(); } catch (e) { msg(e.message); }
  }

  async function loadHistory() {
    const box = $("pr-history");
    try {
      const { items, usos = [] } = await call("GET", "/historial");
      const usosHtml = usos.length ? `<h3 style="margin:16px 0 6px;font-size:14px">Uso del saldo en compras</h3><div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="text-align:left"><th>Fecha</th><th>Celular</th><th>Detalle</th><th>Monto</th></tr></thead><tbody>` +
        usos.map(u => `<tr style="border-top:1px solid var(--mp-line,#eee)"><td>${esc(String(u.createdAt).slice(0, 16))}</td>
          <td>${/^000\d{8}$/.test(u.phone) ? "solo-correo" : esc(u.phone)}</td>
          <td>${u.kind === "uso" ? (u.note === "Compra pagada con saldo" ? "💰 Compra pagada con saldo" : "🥭 Descuento en compra") : "↩️ " + esc(u.note)}${u.orderName ? ` <small>${esc(u.orderName)}</small>` : ""}</td>
          <td>${soles(u.amount)}</td></tr>`).join("") + `</tbody></table></div>` : "";
      if (!items.length) { box.innerHTML = `<p class="panel-hint">Todavía no hay prorrateos.</p>` + usosHtml; return; }
      box.innerHTML = `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="text-align:left"><th>Fecha</th><th>Tipo</th><th>Celular</th><th>Plataforma</th><th>Días</th><th>Monto</th><th>WhatsApp</th></tr></thead><tbody>` +
        items.map(p => `<tr data-id="${p.id}" data-url="${esc(p.waUrl)}" style="border-top:1px solid var(--mp-line,#eee)">
          <td>${esc(String(p.createdAt).slice(0, 10))}</td><td>${p.wholesalerId != null ? "Mayorista " + esc(p.wholesalerName) : p.platform === "Manguito Pro" ? "Manguito Pro" : "Tienda"}</td><td>${/^000\d{8}$/.test(p.phone) ? "solo-correo" : esc(p.phone)}</td>
          <td>${esc(p.platform)}</td><td>${p.daysLeft}</td><td>${soles(p.amount)}</td>
          <td>${p.waUrl ? `${p.waSentAt ? "✅ Enviado" : "⏳ Pendiente"} <button type="button" class="btn-secondary btn-sm" data-act="wa">💬</button>` : "🔔 Campanita"}</td></tr>`).join("") +
        `</tbody></table></div>` + usosHtml;
    } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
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
    $("pr-history").addEventListener("click", e => {
      const btn = e.target.closest('[data-act="wa"]'); const tr = e.target.closest("tr[data-id]");
      if (btn && tr) openWa(tr.dataset.id, tr.dataset.url);
    });
    $("pr-adj-go").addEventListener("click", async () => {
      const phone = $("pr-adj-phone").value.trim(), amount = Number($("pr-adj-amount").value), note = $("pr-adj-note").value.trim();
      if (!phone || !Number.isFinite(amount) || amount === 0) return msg("Escribe el celular y un monto distinto de 0.");
      if (!confirm(`¿Ajustar ${soles(amount)} al saldo de ese cliente?`)) return;
      try {
        const r = await call("POST", "/ajuste", { phone, amount, note });
        msg("Listo. Saldo nuevo: " + soles(r.balance), true);
        $("pr-adj-amount").value = ""; $("pr-adj-note").value = "";
      } catch (e) { msg(e.message); }
    });
  }

  function load() { wire(); loadHistory(); }
  window.LiordarkProrrateo = { load };
})();
