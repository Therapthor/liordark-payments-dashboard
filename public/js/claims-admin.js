/* ═══════════════════════════════════════════════════════════════
   Configuración › Reclamaciones — Libro de Reclamaciones virtual.
   Lista las hojas (pendientes primero) y deja responderlas: la respuesta
   se guarda y se envía por correo al consumidor.
   ═══════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(path, options = {}) {
    const res = await fetch("/api/claims" + path, {
      credentials: "include",
      headers: options.body ? { "Content-Type": "application/json" } : {},
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "No se pudo conectar. Intenta de nuevo.");
    return data;
  }

  // Fecha AAAA-MM-DD → plazo de 15 días hábiles (lunes a viernes; feriados aparte).
  function deadline(isoDate) {
    const d = new Date(isoDate + "T12:00:00");
    let n = 0;
    while (n < 15) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) n++; }
    return d.toLocaleDateString("es-PE", { day: "numeric", month: "short" });
  }

  function rowHtml(c) {
    const pend = c.status === "pendiente";
    const who = `${esc(c.name)} · ${esc(c.docType)} ${esc(c.docNumber)}`;
    const guardian = c.isMinor ? `<div class="clm-meta">Menor de edad · apoderado: ${esc(c.guardianName)} (${esc(c.guardianDocType)} ${esc(c.guardianDocNumber)})</div>` : "";
    return `<div class="clm-item ${pend ? "clm-pend" : ""}" data-id="${c.id}">
      <div class="clm-top"><span class="clm-num">${esc(c.number)} · ${c.kind === "queja" ? "Queja" : "Reclamo"}</span>
        <span class="clm-chip ${pend ? "clm-chip-pend" : "clm-chip-ok"}">${pend ? "Pendiente" : "Respondido"}</span></div>
      <div class="clm-meta">${who}<br>${esc(c.email)} · ${esc(c.phone)}<br>${esc(c.address)}</div>
      ${guardian}
      <div class="clm-meta">${c.itemKind === "servicio" ? "Servicio" : "Producto"}: ${esc(c.itemDesc)}${c.amount ? " · S/ " + esc(c.amount) : ""}</div>
      <p class="clm-txt"><b>Detalle</b>${esc(c.detail)}</p>
      <p class="clm-txt"><b>Pedido del consumidor</b>${esc(c.request)}</p>
      <div class="clm-meta">Recibida ${esc(c.claimDate)}${pend ? " · responder antes del " + deadline(c.claimDate) : ""}</div>
      ${pend ? `<div class="clm-reply">
          <textarea maxlength="4000" placeholder="Tu respuesta (le llega por correo al consumidor)"></textarea>
          <p class="form-error" hidden></p>
          <button class="btn-primary btn-sm" data-act="respond">Enviar respuesta</button>
        </div>`
        : `<div class="clm-done"><b>Tu respuesta</b>\n${esc(c.response)}</div>`}
    </div>`;
  }

  function setBadge(n) {
    const b = $("claims-pending-badge");
    if (!b) return;
    b.textContent = String(n);
    b.hidden = !n;
  }

  let data = null;
  function render() {
    setBadge(data.pending);
    const list = $("clm-list");
    list.innerHTML = data.claims.length
      ? data.claims.map(rowHtml).join("")
      : `<p class="panel-hint">Todavía no hay hojas de reclamación.</p>`;
  }

  async function load() {
    try { data = await api(""); render(); }
    catch (err) { $("clm-list").innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  }

  async function refresh() {
    const section = $("config-section-claims");
    if (section && !section.hidden) { load(); return; }
    try { const d = await api(""); setBadge(d.pending); } catch { /* no crítico */ }
  }

  $("clm-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act='respond']");
    if (!btn) return;
    const item = btn.closest(".clm-item");
    const ta = item.querySelector("textarea");
    const err = item.querySelector(".form-error");
    err.hidden = true;
    btn.disabled = true;
    try {
      const r = await api("/" + item.dataset.id + "/respond", { method: "POST", body: JSON.stringify({ response: ta.value }) });
      if (!r.emailSent) alert("La respuesta quedó guardada, pero el correo no salió. Escríbele por otro medio.");
      await load();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });

  window.LiordarkClaims = { load, refresh };
  if (window.LiordarkBooted) setTimeout(refresh, 600);
  else document.addEventListener("liordark:booted", () => setTimeout(refresh, 600), { once: true });
})();
