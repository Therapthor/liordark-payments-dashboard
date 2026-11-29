(() => {
  "use strict";

  // ─────────────────────────────────────────────────────────────
  // SOPORTES — pestañas «Reportes», «Chats IA» (soporte-ia-admin.js) y
  // «Desbloqueos». Reportes que mandan los clientes desde liordark.com;
  // 💬 Responder manda un mensaje a su campanita (y correo).
  // 🔎 En revisión, ✅ Tiene suscripción y
  // 🎉 Listo le avisan al cliente solo en su campanita de la web;
  // 🔁 Reemplazar cuenta además da el mensaje con los datos para WhatsApp.
  // ─────────────────────────────────────────────────────────────

  const $ = (id) => document.getElementById(id);
  let tickets = [];
  let filter = "open";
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
    if (res.status === 401) { location.reload(); throw new Error("No autenticado"); }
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

  function waUrl(phone, text) {
    let digits = String(phone).replace(/\D/g, "");
    if (digits.length === 9) digits = "51" + digits;
    return "https://api.whatsapp.com/send?phone=" + digits + (text ? "&text=" + encodeURIComponent(text) : "");
  }

  function fmtDateTime(sqlite) {
    if (!sqlite) return "";
    try {
      const iso = /[Zz]$/.test(sqlite) ? sqlite : String(sqlite).replace(" ", "T") + "Z";
      return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit" });
    } catch { return sqlite; }
  }

  function fmtDay(iso) {
    if (!iso) return "—";
    const [y, m, d] = String(iso).slice(0, 10).split("-");
    return d && m && y ? `${d}/${m}/${y}` : iso;
  }

  // Píldora de estado: Nuevo (rojo) · En revisión (mango) · resuelto (verde)
  function statusPill(t) {
    if (t.status === "pending") return `<span class="sp-pill is-new">Nuevo</span>`;
    if (t.status === "seen") return `<span class="sp-pill is-review">En revisión</span>`;
    const label = t.resolution === "replaced" ? "Cuenta reemplazada"
      : t.resolution === "reactivated" ? "Reactivada"
      : t.resolution === "solved" ? "Solucionado" : "Tenía suscripción";
    return `<span class="sp-pill is-done">${label}</span>`;
  }

  // «hace 5 min» / «hace 3 h» / «28 nov»: fecha corta
  function shortWhen(sqlite) {
    if (!sqlite) return "";
    const iso = /[Zz]$/.test(sqlite) ? sqlite : String(sqlite).replace(" ", "T") + "Z";
    const ms = Date.now() - new Date(iso).getTime();
    if (!isFinite(ms)) return "";
    const m = Math.round(ms / 60000);
    if (m < 1) return "recién";
    if (m < 60) return `hace ${m} min`;
    if (m < 1440) return `hace ${Math.round(m / 60)} h`;
    try { return new Date(iso).toLocaleDateString("es-PE", { timeZone: "America/Lima", day: "numeric", month: "short" }); } catch { return ""; }
  }

  function repliesHtml(t) {
    const list = t.replies || [];
    if (!list.length) return "";
    return `<div class="sp-thread">${list.map(r => `
      <div class="sp-bubble"><span>Tú · ${escapeHtml(fmtDateTime(r.createdAt))}</span><p>${escapeHtml(r.text).replace(/\n/g, "<br>")}</p></div>`).join("")}</div>`;
  }

  function replyFormHtml(t) {
    return `<form class="sp-reply" data-reply-form hidden>
      <textarea maxlength="600" rows="2" placeholder="${t.wholesalerId ? "Mensaje para el mayorista…" : "Mensaje para el cliente…"}" data-reply-text></textarea>
      <div class="sp-reply-foot"><small data-reply-count>0/600</small>
        <span><button type="button" class="btn-secondary btn-sm" data-act="reply-cancel">Cancelar</button>
        <button type="submit" class="sp-btn-ink sp-btn-sm">Enviar</button></span></div>
      <small class="sp-reply-hint">Le llega a su campanita${t.wholesalerId ? "" : " y a su correo (si tiene)"}, no por WhatsApp.</small>
    </form>`;
  }

  // Datos de la cuenta, plegados («Ver cuenta»).
  function accountStrip(t) {
    if (!t.accountEmail && !t.accountPassword) return "";
    return `<button type="button" class="sp-link" data-act="toggle-account" aria-expanded="false">Ver cuenta ▾</button>
      <div class="sp-account" hidden>
        <div><span>Correo</span><code>${escapeHtml(t.accountEmail)}</code></div>
        <div><span>Contraseña</span><code>${escapeHtml(t.accountPassword)}</code></div>
        ${t.profileName ? `<div><span>Perfil</span><code>${escapeHtml(t.profileName)}</code></div>` : ""}
        ${t.provider ? `<div><span>Proveedor</span><code>${escapeHtml(t.provider)}</code></div>` : ""}
      </div>`;
  }

  // Incidencia automática del sistema (ej. Manguito Pro sin saldo en la API).
  function renderSystemCard(t) {
    const open = t.status !== "attended";
    return `
      <article class="sp-card is-system${open ? "" : " is-done"}" data-id="${t.id}">
        <div class="sp-card-top">
          <span class="sp-card-title"><b>⚠️ ${escapeHtml(t.platformTag)}</b><span class="sp-problem">${escapeHtml(t.problem)}</span></span>
          ${open ? statusPill(t) : `<span class="sp-pill is-done">Resuelto</span>`}
        </div>
        <div class="sp-card-meta">🤖 Automático · ${open ? "detectado" : "resuelto"} ${escapeHtml(shortWhen(open ? t.createdAt : t.attendedAt))}</div>
        <button type="button" class="sp-link" data-act="toggle-account" aria-expanded="false">Ver detalle ▾</button>
        <pre class="soporte-details" hidden>${escapeHtml(t.details || "")}</pre>
        ${open ? `<div class="sp-actions">
          <button class="sp-btn-ink sp-btn-sm" data-act="solved" type="button">🎉 Ya lo arreglé</button>
          <button class="sp-more" data-act="more" type="button" aria-label="Más acciones" title="Más acciones">⋯</button>
        </div>` : ""}
      </article>`;
  }

  function renderCard(t) {
    if (t.kind === "system") return renderSystemCard(t);
    const open = t.status !== "attended";
    const codes = t.kind === "codes";
    const phone = localPhone(t.clientPhone);
    const who = t.wholesalerId
      ? `🏪 Cliente de ${escapeHtml(t.wholesalerName || "mayorista")}: <b>${escapeHtml(phone)}</b>`
      : `📱 <b>${escapeHtml(phone)}</b>`;
    const primary = !open ? "" : codes
      ? `<button class="sp-btn-ink sp-btn-sm" data-act="reset-codes" type="button">🔑 Restablecer límite</button>`
      : `<button class="sp-btn-ink sp-btn-sm" data-act="replace" type="button">🔁 Reemplazar cuenta</button>`;
    return `
      <article class="sp-card${open ? "" : " is-done"}${t.status === "pending" ? " is-new" : ""}" data-id="${t.id}">
        <div class="sp-card-top">
          <span class="sp-card-title"><b>${codes ? "🔑" : "📺"} ${escapeHtml(t.platformTag)}</b><span class="sp-problem">${escapeHtml(t.problem || "Sin suscripción")}</span></span>
          ${statusPill(t)}
        </div>
        <div class="sp-card-meta"><span>${who}</span><span class="sp-dot">·</span><span>${escapeHtml(shortWhen(t.createdAt))}</span></div>
        ${accountStrip(t)}
        ${repliesHtml(t)}
        <div class="sp-actions">
          ${primary}
          <button class="btn-secondary btn-sm" data-act="reply-open" type="button">💬 Responder</button>
          <button class="sp-more" data-act="more" type="button" aria-label="Más acciones" title="Más acciones">⋯</button>
        </div>
        ${replyFormHtml(t)}
      </article>`;
  }

  // Menú «⋯»: el resto de las acciones de cada reporte.
  function menuItems(t) {
    const open = t.status !== "attended";
    const seenItem = { label: t.status === "seen" ? "En revisión ✓" : "En revisión", icon: "🔎", disabled: t.status === "seen", act: "review" };
    const items = [];
    if (t.kind === "system") return [seenItem];
    if (open && t.kind !== "codes") {
      items.push(seenItem);
      items.push({ label: "Reactivada (misma cuenta)", icon: "♻️", act: "reactivated" });
      items.push({ label: "Tiene suscripción", icon: "✅", act: "active" });
      items.push({ label: "Listo", icon: "🎉", act: "solved" });
    } else if (open) {
      items.push(seenItem);
    }
    if (items.length) items.push({ separator: true });
    // Reportes del panel mayorista: se le escribe al mayorista, no al cliente final.
    const waPhone = t.wholesalerId ? (t.wholesalerPhone || t.clientPhone) : t.clientPhone;
    items.push({ label: t.wholesalerId ? "WhatsApp al mayorista" : "WhatsApp", icon: "💬", href: waUrl(waPhone, "") });
    return items;
  }

  function openMore(t, btn) {
    const items = menuItems(t).map(it => it.separator ? it : ({
      label: it.label, icon: it.icon, disabled: it.disabled,
      onClick: () => it.href ? window.open(it.href, "_blank", "noopener") : quickAction(t, it.act),
    }));
    if (window.MP && typeof window.MP.menu === "function") window.MP.menu(btn, items, { title: "Más acciones" });
  }

  function render() {
    const list = $("soportes-list");
    const shown = tickets.filter(t => filter === "all" || (filter === "open" ? t.status !== "attended" : t.status === "attended"));
    // No pisar lo que el dueño está escribiendo ni lo que tiene abierto.
    if (list.querySelector("[data-reply-text]:focus")) return;
    const kept = new Map();
    list.querySelectorAll(".sp-card").forEach(c => {
      const form = c.querySelector("[data-reply-form]");
      const acc = c.querySelector(".sp-account, .soporte-details");
      kept.set(c.dataset.id, { reply: form && !form.hidden ? form.querySelector("textarea").value : null, acc: !!acc && !acc.hidden });
    });
    list.innerHTML = shown.map(renderCard).join("");
    list.querySelectorAll(".sp-card").forEach(c => {
      const st = kept.get(c.dataset.id);
      if (!st) return;
      if (st.reply !== null) { const f = c.querySelector("[data-reply-form]"); if (f) { f.hidden = false; f.querySelector("textarea").value = st.reply; updateCount(f); } }
      if (st.acc) setAccountOpen(c, true);
    });
    $("soportes-empty").hidden = shown.length > 0;
    $("soportes-empty").textContent = filter === "open" ? "No hay reportes pendientes 🎉" : "Todavía no hay reportes aquí.";
  }

  function setAccountOpen(card, on) {
    const box = card.querySelector(".sp-account, .soporte-details");
    const btn = card.querySelector('[data-act="toggle-account"]');
    if (box) box.hidden = !on;
    if (btn) { btn.setAttribute("aria-expanded", on ? "true" : "false"); btn.textContent = (box && box.classList.contains("soporte-details") ? "Ver detalle " : "Ver cuenta ") + (on ? "▴" : "▾"); }
  }

  function updateCount(form) {
    form.querySelector("[data-reply-count]").textContent = `${form.querySelector("textarea").value.length}/600`;
  }

  let reportsCount = 0;
  let unlocksPending = 0;
  // La insignia de «Soportes» suma los reportes pendientes y los chats que esperan a una persona.
  function setBadge(count) {
    if (typeof count === "number") reportsCount = count;
    const total = reportsCount + (window.LiordarkChatsWaiting || 0) + unlocksPending;
    const badge = $("soportes-badge");
    badge.textContent = String(total);
    badge.hidden = !total;
    $("soportes-open-count").textContent = reportsCount ? `(${reportsCount})` : "";
    const rc = $("sp-count-reports"); if (rc) { rc.textContent = String(reportsCount); rc.hidden = !reportsCount; }
    const uc = $("sp-count-unlocks"); if (uc) { uc.textContent = String(unlocksPending); uc.hidden = !unlocksPending; }
  }

  async function load() {
    try {
      const data = await api("/tickets");
      tickets = data.tickets || [];
      setBadge(data.pendingCount || 0);
      render();
    } catch (err) {
      $("soportes-list").innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
  }

  // Avisos solo por la web (campanita del cliente en liordark.com).
  const QUICK_CONFIRM = {
    active: "¿Avisarle que su cuenta SÍ tiene suscripción y cerrar el reporte?",
    solved: "¿Avisarle que su problema ya está solucionado y cerrar el reporte?",
    reactivated: "¿Avisarle que reactivaste su cuenta (ya tiene suscripción de nuevo) y cerrar el reporte?",
    "reset-codes": "¿Restablecer las consultas de códigos de hoy de esta cuenta? Podrá volver a pedir su código.",
  };
  const QUICK_DONE = {
    review: "🔎 Le avisamos que su cuenta está en revisión.",
    active: "✅ Le avisamos que su cuenta tiene suscripción.",
    solved: "🎉 Le avisamos que su problema está solucionado.",
    reactivated: "♻️ Le avisamos que su cuenta fue reactivada.",
    "reset-codes": "🔑 Límite de códigos restablecido.",
  };

  function toast(text) {
    const el = document.createElement("div");
    el.className = "soporte-toast";
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  async function quickAction(t, act) {
    if (t.kind !== "system" && QUICK_CONFIRM[act] && !confirm(QUICK_CONFIRM[act])) return;
    try {
      await api(`/tickets/${t.id}/${act}`, { method: "POST" });
      toast(t.kind === "system" ? "✅ Listo" : QUICK_DONE[act] + (t.wholesalerId ? " (en su campanita del panel mayorista)" : " (en su campanita de liordark.com)"));
    } catch (err) {
      alert(err.message || "No se pudo guardar.");
    }
    load();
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
      : "Uso temporal: se le pasan los datos de una cuenta que ya usan otros clientes (no ocupa perfil) y conserva su fecha.";
    $("soporte-replace-profile-wrap").hidden = replaceMode !== "shared";
    if (!items.length) {
      box.innerHTML = `<p class="feed-empty">${replaceMode === "fresh"
        ? (single
          ? "No hay cuentas de esta plataforma enteras libres. Prueba «Ya en uso» o agrega una en Accesos."
          : "No hay cuentas de esta plataforma con perfiles libres. Prueba «Ya en uso» o agrega una en Accesos.")
        : "No hay otras cuentas vigentes de esta plataforma."}</p>`;
      return;
    }
    box.innerHTML = items.map(a => `
      <label class="soporte-replace-option">
        <input type="radio" name="soporte-replace-target" value="${a.id}"${pickedAccountId === a.id ? " checked" : ""}>
        <span><b>${escapeHtml(a.email)}</b><br>
          <small>Vence ${escapeHtml(fmtDay(a.expiresAt))} · ${a.usedCount}/${a.totalCount || a.usedCount} en uso${a.freeCount ? ` · ${a.freeCount} libre${a.freeCount === 1 ? "" : "s"}` : ""} · ${a.codes ? "🔑 Código ✓" : "sin 🔑 Código"}</small>
        </span>
      </label>`).join("");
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
    if (res.status === 401) { location.reload(); throw new Error("No autenticado"); }
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }

  function openReplace(t) {
    return openReplaceFor({
      info: `${t.platformTag} · ${t.accountEmail} · cliente ${localPhone(t.clientPhone)}`,
      phone: t.clientPhone,
      optionsUrl: `/api/support/tickets/${t.id}/replace-options`,
      replaceUrl: `/api/support/tickets/${t.id}/replace`,
      after: load,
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
    $("soporte-replace-profile").value = "";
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

  function closeReplace() {
    $("soporte-replace-modal").hidden = true;
    current = null;
    replaceCtx = null;
  }

  async function confirmReplace() {
    if (!replaceCtx || !pickedAccountId) return;
    const btn = $("soporte-replace-confirm");
    btn.disabled = true;
    btn.textContent = "Reemplazando…";
    $("soporte-replace-error").hidden = true;
    try {
      const data = await apiAbs(replaceCtx.replaceUrl, {
        method: "POST",
        body: JSON.stringify({ mode: replaceMode, targetAccountId: pickedAccountId, profileName: $("soporte-replace-profile").value }),
      });
      $("soporte-replace-options").innerHTML = "";
      $("soporte-replace-profile-wrap").hidden = true;
      document.querySelector("#soporte-replace-modal .config-subnav").hidden = true;
      $("soporte-replace-hint").hidden = true;
      // Sin WhatsApp: el aviso con los datos nuevos le llega por la web
      // (campanita del cliente o del mayorista).
      $("soporte-replace-result").innerHTML = `
        <p>✅ Listo. El cliente ya tiene su cuenta nueva y le llegó el aviso con sus datos a su campanita en la web.</p>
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

  // ── Desbloqueos: pedidos de clientes bloqueados ──
  // El servidor lo hace otra persona; si el endpoint aún no existe se muestra «Sin pedidos».
  let unlocks = [];
  let unlockFilter = "pending";

  async function unlockCall(method, path) {
    const res = await fetch("/api/customers/unlock-requests" + path, { method, credentials: "include", headers: { "Content-Type": "application/json" } });
    // Nunca se recarga la página por un 401 (antes de iniciar sesión daría un bucle).
    if (res.status === 401) throw new Error("Sesión vencida: vuelve a entrar.");
    const data = await res.json().catch(() => (res.ok ? {} : null));
    if (!res.ok || data === null) throw new Error((data && data.message) || "No disponible");
    return data;
  }

  function renderUnlocks() {
    const box = $("unlocks-list");
    if (!box) return;
    const shown = unlockFilter === "pending" ? unlocks.filter(u => u.status === "pending") : unlocks;
    box.innerHTML = shown.map(u => {
      const pending = u.status === "pending";
      const pill = pending ? `<span class="sp-pill is-new">Pendiente</span>`
        : u.status === "approved" ? `<span class="sp-pill is-done">Desbloqueado</span>` : `<span class="sp-pill is-review">Rechazado</span>`;
      return `<article class="sp-card${pending ? " is-new" : " is-done"}" data-unlock="${escapeHtml(u.id)}">
        <div class="sp-card-top">
          <span class="sp-card-title"><b>📱 ${escapeHtml(localPhone(u.phone))}</b>${u.customerName ? `<span class="sp-sub">${escapeHtml(u.customerName)}</span>` : ""}</span>
          ${pill}
        </div>
        ${u.note ? `<p class="sp-note">${escapeHtml(u.note)}</p>` : ""}
        <div class="sp-card-meta"><span>${escapeHtml(shortWhen(pending ? u.createdAt : (u.decidedAt || u.createdAt)))}</span>${u.hasEmail ? `<span class="sp-dot">·</span><span>tiene correo</span>` : ""}</div>
        ${pending ? `<div class="sp-actions">
          <button class="sp-btn-ink sp-btn-sm" data-unlock-act="approve" type="button">🔓 Desbloquear</button>
          <button class="btn-secondary btn-sm" data-unlock-act="reject" type="button">Rechazar</button>
        </div>` : ""}
      </article>`;
    }).join("");
    $("unlocks-empty").hidden = shown.length > 0;
  }

  async function loadUnlocks() {
    try {
      const data = await unlockCall("GET", "?status=all");
      unlocks = Array.isArray(data) ? data : (Array.isArray(data.requests) ? data.requests : []);
    } catch { unlocks = []; }
    unlocksPending = unlocks.filter(u => u.status === "pending").length;
    setBadge();
    renderUnlocks();
  }

  function initUnlocks() {
    document.querySelectorAll("[data-unlocks-filter]").forEach(btn => btn.addEventListener("click", () => {
      unlockFilter = btn.dataset.unlocksFilter;
      document.querySelectorAll("[data-unlocks-filter]").forEach(b => b.classList.toggle("active", b === btn));
      renderUnlocks();
    }));
    $("unlocks-list").addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-unlock-act]");
      if (!btn) return;
      const id = btn.closest("[data-unlock]").dataset.unlock;
      const approve = btn.dataset.unlockAct === "approve";
      if (approve && !confirm("¿Desbloquear a este cliente?")) return;
      btn.disabled = true;
      try {
        await unlockCall("POST", `/${encodeURIComponent(id)}/${approve ? "approve" : "reject"}`);
        toast(approve ? "🔓 Cliente desbloqueado" : "Pedido rechazado");
      } catch (err) {
        alert(err.message || "No se pudo completar.");
      }
      loadUnlocks();
    });
    // Se llama desde boot() (ya con sesión); consulta de fondo, sin recargar nunca.
    loadUnlocks();
    setInterval(() => { if (!document.hidden) loadUnlocks(); }, 60_000);
  }

  function init() {
    document.querySelectorAll("[data-soportes-filter]").forEach(btn => {
      btn.addEventListener("click", () => {
        filter = btn.dataset.soportesFilter;
        document.querySelectorAll("[data-soportes-filter]").forEach(b => b.classList.toggle("active", b === btn));
        render();
      });
    });
    const list = $("soportes-list");
    list.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const card = btn.closest(".sp-card");
      const t = card && tickets.find(x => String(x.id) === card.dataset.id);
      if (!t) return;
      const act = btn.dataset.act;
      if (act === "more") openMore(t, btn);
      else if (act === "toggle-account") { const box = card.querySelector(".sp-account, .soporte-details"); setAccountOpen(card, !!box && box.hidden); }
      else if (act === "reply-open") { const f = card.querySelector("[data-reply-form]"); f.hidden = !f.hidden; if (!f.hidden) f.querySelector("textarea").focus(); }
      else if (act === "reply-cancel") { const f = card.querySelector("[data-reply-form]"); f.querySelector("textarea").value = ""; f.hidden = true; updateCount(f); }
      else if (act === "replace") openReplace(t);
      else quickAction(t, act);
    });
    list.addEventListener("input", (e) => { const f = e.target.closest("[data-reply-form]"); if (f) updateCount(f); });
    list.addEventListener("submit", async (e) => {
      const f = e.target.closest("[data-reply-form]");
      if (!f) return;
      e.preventDefault();
      const card = f.closest(".sp-card");
      const t = tickets.find(x => String(x.id) === card.dataset.id);
      const ta = f.querySelector("textarea");
      const text = ta.value.trim();
      if (!t || !text) return;
      const send = f.querySelector('button[type="submit"]');
      send.disabled = true;
      try {
        await api(`/tickets/${t.id}/reply`, { method: "POST", body: JSON.stringify({ text }) });
        ta.value = ""; f.hidden = true;
        toast(t.wholesalerId ? "💬 Respuesta enviada a la campanita del mayorista" : "💬 Respuesta enviada a su campanita y correo");
        await load();
      } catch (err) {
        alert(err.message || "No se pudo enviar.");
      }
      send.disabled = false;
    });
    initUnlocks();
    document.querySelectorAll("[data-replace-mode]").forEach(b => {
      b.addEventListener("click", () => setReplaceMode(b.dataset.replaceMode));
    });
    $("soporte-replace-options").addEventListener("change", (e) => {
      if (e.target.name !== "soporte-replace-target") return;
      pickedAccountId = Number(e.target.value);
      $("soporte-replace-confirm").disabled = !pickedAccountId;
    });
    $("soporte-replace-confirm").addEventListener("click", confirmReplace);
    $("soporte-replace-cancel").addEventListener("click", closeReplace);
    $("soporte-replace-close").addEventListener("click", closeReplace);
    $("soporte-replace-modal").addEventListener("click", (e) => { if (e.target.id === "soporte-replace-modal") closeReplace(); });
    load();
    setInterval(load, 60_000);
  }

  window.LiordarkSoportes = {
    init, load, refreshBadge: () => setBadge(),
    loadUnlocks, onUnlockEvent: () => loadUnlocks(), onTab: (t) => { if (t === "unlocks") loadUnlocks(); },
  };
  // «Cambiar cuenta» desde Accesos usa esta misma ventana.
  window.LiordarkReplace = { open: openReplaceFor };
})();
