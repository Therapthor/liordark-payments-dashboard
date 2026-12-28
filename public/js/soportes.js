(() => {
  "use strict";

  // ─────────────────────────────────────────────────────────────
  // SOPORTES — la bandeja (lista + chat) vive en soporte-inbox.js. Este archivo
  // guarda lo que comparten los reportes: acciones rápidas (en revisión, listo,
  // restablecer códigos…), el aviso flotante y la ventana «Reemplazar cuenta»
  // (también la usa Accesos › Cambiar cuenta con window.LiordarkReplace).
  //  · 🔎 En revisión, ✅ Tiene suscripción y 🎉 Listo le avisan al cliente solo
  //    en su campanita de la web; 🔁 Reemplazar cuenta además da el mensaje con los datos.
  // ─────────────────────────────────────────────────────────────

  const $ = (id) => document.getElementById(id);
  let current = null;     // reporte abierto en el modal de reemplazo
  let replaceMode = "fresh";
  let replaceData = { fresh: [], shared: [] };
  let pickedAccountId = null;

  async function api(path, options) {
    const res = await fetch("/api/support" + path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function localPhone(phone) {
    const d = String(phone ?? "").replace(/\D/g, "");
    return d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
  }

  function fmtDay(iso) {
    if (!iso) return "—";
    const [y, m, d] = String(iso).slice(0, 10).split("-");
    return d && m && y ? `${d}/${m}/${y}` : iso;
  }

  function toast(text) {
    const el = document.createElement("div");
    el.className = "soporte-toast";
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  // Refresca la bandeja (lista + chat abierto).
  function refresh() { if (window.LiordarkInbox) window.LiordarkInbox.refresh(); }

  // Avisos solo por la web (campanita del cliente en liordark.com).
  const QUICK_CONFIRM = {
    active: "¿Avisarle que su cuenta SÍ tiene suscripción y cerrar el reporte?",
    solved: "¿Avisarle que su problema ya está solucionado y cerrar el reporte?",
    reactivated: "¿Avisarle que reactivaste su cuenta (ya tiene suscripción de nuevo) y cerrar el reporte?",
    "reset-codes": "¿Restablecer las consultas de códigos de hoy de esta cuenta? Podrá volver a pedir su código.",
    "provider-renewed": "¿Ya la renovaste con tu proveedor? Se le suman los días al cliente y le avisamos que está renovada.",
  };
  const QUICK_DONE = {
    review: "🔎 Le avisamos que su cuenta está en revisión.",
    active: "✅ Le avisamos que su cuenta tiene suscripción.",
    solved: "🎉 Le avisamos que su problema está solucionado.",
    reactivated: "♻️ Le avisamos que su cuenta fue reactivada.",
    "reset-codes": "🔑 Límite de códigos restablecido.",
    "provider-renewed": "✅ Renovación activada: le sumamos los días y le avisamos.",
  };

  // `t` = el reporte tal como llega de la bandeja (id, kind, wholesalerId…).
  async function quickAction(t, act) {
    if (t.kind !== "system" && QUICK_CONFIRM[act] && !confirm(QUICK_CONFIRM[act])) return false;
    try {
      await api(`/tickets/${t.id}/${act}`, { method: "POST" });
      toast(t.kind === "system" ? "✅ Listo" : QUICK_DONE[act] + (t.wholesalerId ? " (en su campanita del panel mayorista)" : " (en su campanita de liordark.com)"));
    } catch (err) {
      alert(err.message || "No se pudo guardar.");
      return false;
    } finally {
      refresh();
    }
    return true;
  }

  async function replyToTicket(t, text) {
    await api(`/tickets/${t.id}/reply`, { method: "POST", body: JSON.stringify({ text }) });
    toast(t.wholesalerId ? "💬 Respuesta enviada a la campanita del mayorista" : "💬 Respuesta enviada a su campanita y correo");
    refresh();
  }

  // ── Reemplazo ──

  function renderReplaceOptions() {
    const box = $("soporte-replace-options");
    const items = replaceMode === "fresh" ? replaceData.fresh : replaceData.shared;
    const full = !!replaceData.full;
    const single = !!replaceData.single;
    $("soporte-replace-hint").textContent = replaceMode === "fresh"
      ? (full
        ? "Compró una cuenta completa: pasa a la cuenta ENTERA que elijas (todos sus perfiles libres) y conserva su fecha de vencimiento."
        : single
          ? "Pasa a otra cuenta libre de esta plataforma y conserva su fecha de vencimiento."
          : "Compró un perfil: pasa a un perfil libre de la cuenta que elijas y conserva su fecha de vencimiento.")
      : "Uso de una cuenta que ya usan otros clientes: se le asigna un perfil (si hay uno libre lo ocupa; si no, entra como invitado temporal) y conserva su fecha.";
    fillProfileSelect();
    if (!items.length) {
      box.innerHTML = `<p class="feed-empty">${replaceMode === "fresh"
        ? (single
          ? "No hay cuentas de esta plataforma enteras libres. Prueba «Ya en uso» o agrega una en Accesos."
          : "No hay cuentas de esta plataforma con perfiles libres. Prueba «Ya en uso» o agrega una en Accesos.")
        : "No hay otras cuentas vigentes de esta plataforma."}</p>`;
      return;
    }
    // «Mejor opción» (regla mejor hueco): arriba, solo en «cuenta libre».
    const b = replaceMode === "fresh" ? replaceData.best : null;
    // La mejor opción queda marcada de entrada; el dueño puede elegir otra de la lista.
    if (b && pickedAccountId == null && items.some(a => a.id === b.id)) {
      pickedAccountId = b.id;
      $("soporte-replace-confirm").disabled = false;
    }
    const bestHtml = b
      ? `<p class="soporte-replace-best"><b>Mejor opción:</b> cuenta …${escapeHtml(b.tail)} · ${b.daysLeft == null ? "sin fecha" : `vence en ${b.daysLeft} día${b.daysLeft === 1 ? "" : "s"}`}${b.clientDays != null ? (b.covers ? ` · cubre los ${b.clientDays} días del cliente` : ` · no alcanza los ${b.clientDays} días del cliente`) : ""}${b.isNew ? " · ⚠️ nueva (se pierde para venta)" : ""} <button type="button" class="btn-primary" data-replace-best="${b.id}">⚡ Usar mejor opción</button></p>`
      : "";
    box.innerHTML = bestHtml + items.map(a => `
      <label class="soporte-replace-option">
        <input type="radio" name="soporte-replace-target" value="${a.id}"${pickedAccountId === a.id ? " checked" : ""}>
        <span><b>${escapeHtml(a.email)}</b>${replaceMode === "fresh" && a.isNew ? " <small>⚠️ nueva (se pierde para venta)</small>" : ""}<br>
          <small>Vence ${escapeHtml(fmtDay(a.expiresAt))} · ${a.usedCount}/${a.totalCount || a.usedCount} en uso${a.freeCount ? ` · ${a.freeCount} libre${a.freeCount === 1 ? "" : "s"}` : ""} · ${a.codes ? "🔑 Código ✓" : "sin 🔑 Código"}</small>
        </span>
      </label>`).join("");
  }

  // «Ya en uso»: el perfil es obligatorio; se preselecciona el mejor (uno libre, o el de menos invitados).
  function fillProfileSelect() {
    const wrap = $("soporte-replace-profile-wrap");
    const sel = $("soporte-replace-profile");
    const acc = replaceMode === "shared" && pickedAccountId != null ? (replaceData.shared || []).find(a => a.id === pickedAccountId) : null;
    wrap.hidden = !acc;
    if (!acc) { sel.innerHTML = ""; return; }
    const ps = acc.profiles || [];
    if (!ps.length) { sel.innerHTML = `<option value="">Cuenta sin perfiles</option>`; return; }
    sel.innerHTML = ps.map(p => `<option value="${escapeHtml(p.name)}"${p.name === acc.suggestedProfile ? " selected" : ""}>${escapeHtml(p.name || "(sin nombre)")} · ${p.free ? "libre" : `${p.guests} invitado${p.guests === 1 ? "" : "s"} temporal${p.guests === 1 ? "" : "es"}`}${p.name === acc.suggestedProfile ? " ⭐ mejor" : ""}</option>`).join("");
  }

  function setReplaceMode(mode) {
    replaceMode = mode;
    pickedAccountId = null;
    $("soporte-replace-confirm").disabled = true;
    document.querySelectorAll("[data-replace-mode]").forEach(b => b.classList.toggle("active", b.dataset.replaceMode === mode));
    renderReplaceOptions();
  }

  // Origen del reemplazo: un reporte (Soportes) o un cliente de Accesos.
  let replaceCtx = null;
  async function apiAbs(url, options) {
    const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...options });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }

  function openReplace(t) {
    return openReplaceFor({
      info: `${t.platformTag} · ${t.accountEmail} · cliente ${localPhone(t.clientPhone)}`,
      phone: t.clientPhone,
      optionsUrl: `/api/support/tickets/${t.id}/replace-options`,
      replaceUrl: `/api/support/tickets/${t.id}/replace`,
      after: refresh,
      ticket: t,
    });
  }

  async function openReplaceFor(ctx) {
    replaceCtx = ctx;
    current = ctx.ticket || { clientPhone: ctx.phone };
    $("soporte-replace-info").textContent = ctx.info;
    $("soporte-replace-error").hidden = true;
    $("soporte-replace-result").hidden = true;
    $("soporte-replace-result").innerHTML = "";
    $("soporte-replace-options").innerHTML = `<p class="feed-empty">Cargando cuentas…</p>`;
    $("soporte-replace-profile").innerHTML = "";
    $("soporte-replace-profile-wrap").hidden = true;
    $("soporte-replace-confirm").hidden = false;
    $("soporte-replace-cancel").textContent = "Cancelar";
    document.querySelector("#soporte-replace-modal .config-subnav").hidden = false;
    $("soporte-replace-hint").hidden = false;
    $("soporte-replace-modal").hidden = false;
    try {
      replaceData = await apiAbs(ctx.optionsUrl);
    } catch (err) {
      replaceData = { fresh: [], shared: [] };
      $("soporte-replace-error").textContent = err.message;
      $("soporte-replace-error").hidden = false;
    }
    setReplaceMode(replaceData.fresh.length ? "fresh" : "shared");
  }

  // ↩️ Reversa: regresa al cliente a la cuenta anterior (último cambio, hasta 7 días).
  async function undoChange(undoId, who, after) {
    if (!confirm(`¿Regresar a ${who || "este cliente"} a la cuenta anterior?`)) return false;
    try {
      const data = await apiAbs(`/api/access/account-changes/${encodeURIComponent(undoId)}/undo`, { method: "POST", body: "{}" });
      toast("↩️ " + (data.message || "Cliente regresado a su cuenta anterior"));
      if (typeof after === "function") after();
      return true;
    } catch (err) {
      alert(err.message || "No se pudo regresar al cliente.");
      return false;
    }
  }

  function closeReplace() {
    $("soporte-replace-modal").hidden = true;
    current = null;
    replaceCtx = null;
  }

  async function confirmReplace() {
    if (!replaceCtx || !pickedAccountId) return;
    const picked = (replaceData.shared || []).find(a => a.id === pickedAccountId);
    if (replaceMode === "shared" && picked && (picked.profiles || []).length && $("soporte-replace-profile").selectedIndex < 0) {
      $("soporte-replace-error").textContent = "Elige el perfil que usará el cliente.";
      $("soporte-replace-error").hidden = false;
      return;
    }
    const btn = $("soporte-replace-confirm");
    btn.disabled = true;
    btn.textContent = "Reemplazando…";
    $("soporte-replace-error").hidden = true;
    try {
      const data = await apiAbs(replaceCtx.replaceUrl, {
        method: "POST",
        body: JSON.stringify({ mode: replaceMode, targetAccountId: pickedAccountId, profileName: replaceMode === "shared" ? $("soporte-replace-profile").value : "" }),
      });
      $("soporte-replace-options").innerHTML = "";
      $("soporte-replace-profile-wrap").hidden = true;
      document.querySelector("#soporte-replace-modal .config-subnav").hidden = true;
      $("soporte-replace-hint").hidden = true;
      // Sin WhatsApp: el aviso con los datos nuevos le llega por la web
      // (campanita del cliente o del mayorista).
      $("soporte-replace-result").innerHTML = `
        <p>✅ Listo. ${(data && data.toWholesaler) || replaceCtx.wholesaler || (current && current.wholesalerId) ? "El cliente ya tiene su cuenta nueva y al mayorista le llegó el aviso con los datos a la campanita de su panel." : "El cliente ya tiene su cuenta nueva y le llegó el aviso con sus datos a su campanita en la web."}</p>
        ${data && data.undoId ? `<p><button type="button" class="btn-secondary btn-sm" data-undo-change="${data.undoId}">↩️ Reversa</button></p>` : ""}
        ${data && data.codesWarning ? `<p class="form-error">⚠️ ${escapeHtml(data.codesWarning)}</p>` : ""}`;
      $("soporte-replace-result").hidden = false;
      btn.hidden = true;
      $("soporte-replace-cancel").textContent = "Cerrar";
      if (typeof replaceCtx.after === "function") replaceCtx.after();
    } catch (err) {
      $("soporte-replace-error").textContent = err.message;
      $("soporte-replace-error").hidden = false;
      btn.disabled = false;
    } finally {
      btn.textContent = "Reemplazar";
    }
  }

  // ── Desbloqueos: pedidos de clientes bloqueados (los botones Aprobar/Rechazar están en el chat) ──
  async function unlockCall(method, path) {
    const res = await fetch("/api/customers/unlock-requests" + path, { method, credentials: "include", headers: { "Content-Type": "application/json" } });
    // Nunca se recarga la página por un 401 (antes de iniciar sesión daría un bucle).
    if (res.status === 401) throw new Error("Sesión vencida: vuelve a entrar.");
    const data = await res.json().catch(() => (res.ok ? {} : null));
    if (!res.ok || data === null) throw new Error((data && data.message) || "No disponible");
    return data;
  }

  async function decideUnlock(id, approve) {
    if (approve && !confirm("¿Desbloquear a este cliente?")) return false;
    try {
      await unlockCall("POST", `/${encodeURIComponent(id)}/${approve ? "approve" : "reject"}`);
      toast(approve ? "🔓 Cliente desbloqueado" : "Pedido rechazado");
    } catch (err) {
      alert(err.message || "No se pudo completar.");
      return false;
    } finally {
      refresh();
    }
    return true;
  }

  // Se llama desde boot() (ya con sesión).
  function init() {
    document.querySelectorAll("[data-replace-mode]").forEach(b => {
      b.addEventListener("click", () => setReplaceMode(b.dataset.replaceMode));
    });
    $("soporte-replace-options").addEventListener("change", (e) => {
      if (e.target.name !== "soporte-replace-target") return;
      pickedAccountId = Number(e.target.value);
      $("soporte-replace-confirm").disabled = !pickedAccountId;
      fillProfileSelect();
    });
    $("soporte-replace-confirm").addEventListener("click", confirmReplace);
    // «⚡ Usar mejor opción»: mismo camino que «Reemplazar», con esa cuenta.
    $("soporte-replace-options").addEventListener("click", (e) => {
      const bb = e.target.closest && e.target.closest("[data-replace-best]");
      if (!bb) return;
      pickedAccountId = Number(bb.dataset.replaceBest);
      confirmReplace();
    });
    $("soporte-replace-result").addEventListener("click", async (e) => {
      const ub = e.target.closest && e.target.closest("[data-undo-change]");
      if (!ub) return;
      const ok = await undoChange(ub.dataset.undoChange, localPhone(current && current.clientPhone || ""), replaceCtx && replaceCtx.after);
      if (ok) closeReplace();
    });
    $("soporte-replace-cancel").addEventListener("click", closeReplace);
    $("soporte-replace-close").addEventListener("click", closeReplace);
    $("soporte-replace-modal").addEventListener("click", (e) => { if (e.target.id === "soporte-replace-modal") closeReplace(); });
    if (window.LiordarkInbox) window.LiordarkInbox.start();
  }

  window.LiordarkSoportes = {
    init, load: refresh, refreshBadge: () => {}, loadUnlocks: refresh, onUnlockEvent: refresh,
    // Lo usa la bandeja (soporte-inbox.js)
    actions: { quickAction, replyToTicket, openReplace, undoChange, refresh, decideUnlock, toast, localPhone, escapeHtml },
  };
  // «Cambiar cuenta» desde Accesos usa esta misma ventana.
  window.LiordarkReplace = { open: openReplaceFor, undo: undoChange };
})();
