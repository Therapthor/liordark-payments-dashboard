(() => {
  "use strict";

  // ─────────────────────────────────────────────────────────────
  // CLIENTES DE LA TIENDA WEB (liordark.com) — lista de cuentas
  // registradas, con su contraseña (guardada en texto plano, igual
  // que las cuentas de streaming en Accesos) para poder reenviarla,
  // cuántas cuentas se le entregaron, y acciones de suspender/banear.
  // ─────────────────────────────────────────────────────────────

  async function api(path, options) {
    const res = await fetch("/api/customers" + path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Celular interno «000…»: cliente que entra solo con correo. No es un número real (nunca WhatsApp ni SMS).
  const isInternal = (phone) => /^000\d{8}$/.test(String(phone ?? "").replace(/\D/g, ""));

  function waLink(phone, text) {
    if (isInternal(phone)) return "#";
    let digits = String(phone).replace(/\D/g, "");
    if (digits.length === 9) digits = "51" + digits;
    return "https://api.whatsapp.com/send?phone=" + digits + "&text=" + encodeURIComponent(text);
  }

  // SQLite guarda created_at como "YYYY-MM-DD HH:MM:SS" (UTC, sin
  // indicarlo) — sin la "Z" el navegador lo toma como hora LOCAL y la
  // muestra corrida (5h antes/después según el huso). Se normaliza a
  // ISO con "Z" antes de parsearla.
  function formatDate(iso) {
    try {
      const isoUtc = /[Zz]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso.replace(" ", "T") + "Z";
      return new Date(isoUtc).toLocaleString("es-PE", { dateStyle: "medium", timeStyle: "short" });
    } catch {
      return iso;
    }
  }

  // En la lista se ve solo el número (9 dígitos), sin el 51.
  function localPhone(phone) {
    const d = String(phone ?? "").replace(/\D/g, "");
    if (isInternal(d)) return "solo correo";
    return d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
  }

  function renderRow(c) {
    const div = document.createElement("div");
    div.className = "web-customer-row";
    div.dataset.id = c.id === null ? "" : c.id;
    div.dataset.email = c.email || "";
    div.dataset.phone = c.phone || "";

    const purchaseLabel = c.purchaseCount === 1 ? "1 compra" : `${c.purchaseCount} compras`;

    // id === null = registro general — no tiene cuenta real en este
    // panel (nunca se registró en liordark.com), solo existe porque
    // alguna vez le asignaron una cuenta en Accesos. No hay contraseña
    // ni se puede suspender/banear algo que no es una cuenta de login.
    if (c.id === null) {
      div.innerHTML = `
        <div class="web-customer-main">
          <span class="web-customer-phone">${escapeHtml(localPhone(c.phone))}</span>
          <span class="web-customer-status">📋 Registro general</span>
        </div>
        <div class="web-customer-sub">${formatDate(c.createdAt)} · ${purchaseLabel}</div>
        <div class="web-customer-actions">
          <button class="btn-secondary btn-sm web-customer-message-btn" type="button" title="Escribirle por correo o WhatsApp">📣 Mensaje</button>
          <button class="btn-secondary btn-sm web-customer-access-btn" type="button">🔑 Dar acceso web (link por WhatsApp)</button>
          <button class="btn-danger btn-sm web-customer-fraud-btn" type="button">🚨 Fraude</button>
        </div>`;
      return div;
    }

    const originBadge = c.isGuest
      ? `<span class="web-customer-badge web-customer-badge-guest">Automática</span>`
      : `<span class="web-customer-badge web-customer-badge-own">Registro propio</span>`;

    const statusBadge = c.suspended
      ? `<span class="web-customer-status web-customer-status-suspended">⏸ Suspendida hasta ${formatDate(c.suspendedUntil)}</span>`
      : `<span class="web-customer-status">✅ Cuenta creada</span>`;

    const emailArea = c.email
      ? `<span class="web-customer-email">✉️ ${escapeHtml(c.email)}</span>
         <button class="btn-secondary btn-sm web-customer-email-btn" type="button">✏️ Cambiar correo</button>`
      : `<span class="web-customer-email web-customer-email-none">Sin correo de aviso</span>
         <button class="btn-secondary btn-sm web-customer-email-btn" type="button">✉️ Agregar correo</button>`;

    // Cuentas registradas antes de guardar password_plain no tienen
    // contraseña visible (quedó solo como hash) — se les puede generar
    // una nueva en vez de mostrar un envío vacío.
    const passwordArea = c.password
      ? `
        <span class="web-customer-password">${escapeHtml(c.password)}</span>
        <a class="btn-secondary btn-sm" href="${waLink(c.phone, `Hola! Estos son tus accesos a Manguitope 🥭\n\nCelular: ${localPhone(c.phone)}\nContraseña: ${c.password}\n\nEntrá en https://liordark.com para comprar.`)}" target="_blank" rel="noopener">📲 Enviar accesos</a>`
      : `
        <span class="web-customer-password web-customer-password-none">${c.pinRecovery === "not_found" ? "Clave antigua (no es PIN de 4 números)" : "Buscando su PIN…"}</span>
        <button class="btn-secondary btn-sm web-customer-reset-btn" type="button">🔑 Generar contraseña</button>`;

    // Bloqueo por intentos fallidos de PIN (3+ fallos: 1 a 15 min).
    const blockedBadge = c.blocked ? `<span class="web-customer-status web-customer-status-locked">🚫 Bloqueado</span>` : "";
    const lockBadge = c.lockedUntil
      ? `<span class="web-customer-status web-customer-status-locked">🔒 Bloqueada por intentos · hasta ${escapeHtml(formatDate(c.lockedUntil))}</span>`
      : "";
    // Con bloqueo a la vista: «Quitar bloqueo» primero y resaltado. Sin
    // bloqueo ya no aparece afuera (confundía: seguía ahí después de
    // quitarlo); queda en «⋯» como «Dejar entrar ya» por si la conexión
    // que comparte está bloqueada por otros y el panel no lo ve.
    const isLocked = !!(c.lockedUntil || c.blocked);
    const unlockBtn = isLocked
      ? `<button class="btn-primary btn-sm web-customer-unlock-btn" type="button" title="Quita el bloqueo de su número y de su conexión: entra al instante (24 h sin bloqueos por conexión)">🔓 Quitar bloqueo</button>`
      : "";
    const letInBtn = isLocked
      ? ""
      : `<button class="btn-secondary btn-sm web-customer-unlock-btn" type="button" title="Limpia su número y su conexión: entra al instante (24 h sin bloqueos por conexión)">🔓 Dejar entrar ya</button>`;

    div.innerHTML = `
      <div class="web-customer-main">
        <span class="web-customer-phone">${escapeHtml(localPhone(c.phone))}</span>
        ${originBadge}
        ${statusBadge}
        ${blockedBadge}
        ${lockBadge}
      </div>
      <div class="web-customer-sub">${formatDate(c.createdAt)} · ${purchaseLabel}</div>
      ${typeof c.badEmail === "string" ? `<div class="web-customer-bad"><span>⚠️ A <b>${escapeHtml(c.email)}</b> no le llegan los correos</span>
        <button class="btn-primary btn-sm web-customer-fixmail-btn" type="button" data-sug="${escapeHtml(c.badEmail)}">✏️ Corregir y reenviar</button></div>` : ""}
      <div class="web-customer-actions">
        ${unlockBtn}
        ${passwordArea}
        <button class="btn-secondary btn-sm web-customer-message-btn" type="button" title="Escribirle por correo o WhatsApp">📣 Mensaje</button>
        <button class="btn-secondary btn-sm web-customer-pinlink-btn" type="button">🔑 Link cambio de PIN</button>
        <button class="btn-secondary btn-sm web-customer-resetpin-btn" type="button">♻️ Resetear PIN y cerrar sesión</button>
        ${emailArea}
        <button class="${isInternal(c.phone) ? "btn-primary" : "btn-secondary"} btn-sm web-customer-merge-btn"${isInternal(c.phone) ? " data-mp-main" : ""} type="button" title="Une este registro con otro del mismo cliente (el de celular real con el «solo correo»)">🔗 Unir con otro registro</button>
        ${letInBtn}
        <button class="btn-secondary btn-sm web-customer-suspend-btn" type="button">⏸ Suspender</button>
        <button class="btn-danger btn-sm web-customer-ban-btn" type="button">🚫 Banear</button>
        <button class="btn-danger btn-sm web-customer-fraud-btn" type="button" title="Borra su cuenta, bloquea el número y libera todas sus cuentas">🚨 Fraude</button>
      </div>`;
    return div;
  }

  async function suspend(id, row) {
    if (!confirm("¿Suspender esta cuenta por 3 días? El cliente no va a poder iniciar sesión hasta entonces.")) return;
    try {
      await api(`/${id}/suspend`, { method: "POST" });
      await load();
    } catch (err) {
      alert(err.message);
    }
  }

  async function resetPin(id) {
    if (!confirm("Se le pondrá un PIN nuevo y se cerrará su sesión en todos sus dispositivos. ¿Continuar?")) return;
    try {
      const r = await api(`/${id}/reset-pin`, { method: "POST" });
      alert("✅ PIN nuevo: " + r.pin + "\nSu sesión se cerró en todos sus dispositivos. Envíale el link de cambio de PIN si debe crear el suyo.");
      await load();
    } catch (err) { alert(err.message); }
  }

  // Número que ya compró pero no tiene acceso web: se crea y se le manda el
  // link de PIN a SU WhatsApp (solo el dueño real puede abrirlo).
  async function createAccess(phone) {
    try {
      const r = await api(`/create-access`, { method: "POST", body: JSON.stringify({ phone }) });
      await load();
      openPinLink(r.id, r.phone);
    } catch (err) { alert(err.message); }
  }

  // 🚨 Fraude: borra la cuenta, bloquea el número y libera todas sus cuentas.
  async function markFraud(phone) {
    if (!confirm(`¿Marcar ${localPhone(phone)} como FRAUDE?\n\nSe borra su cuenta web, se bloquea el número y se le quitan TODAS sus cuentas (los perfiles quedan libres).`)) return;
    try {
      const r = await api("/fraud", { method: "POST", body: JSON.stringify({ phone }) });
      const list = [...r.released.map(p => `• ${p.platform} · ${p.email}${p.profileName ? " · " + p.profileName : ""}`),
                    ...r.overridesRemoved.map(o => `• ${o.platform} · ${o.email} (reemplazo)`)];
      alert(list.length
        ? `Listo. Se liberaron ${list.length} cuenta(s) — cámbiales la contraseña:\n\n${list.join("\n")}`
        : "Listo. Cuenta borrada y número bloqueado (no tenía cuentas asignadas).");
      await load();
    } catch (err) { alert(err.message); }
  }

  // «🔁 Restablecer intentos» — consultas de «Códigos» de hoy (todas sus cuentas).
  async function unlock(id) {
    try {
      await api(`/${id}/unlock`, { method: "POST" });
      alert("✅ Desbloqueado: ya puede entrar. Se limpió su número y su conexión (24 h sin bloqueos por conexión).");
      await load();
    } catch (err) {
      alert(err.message);
    }
  }

  async function resetPassword(id) {
    if (!confirm("Esto le genera una contraseña NUEVA al cliente (la original no se puede recuperar). ¿Continuar?")) return;
    try {
      await api(`/${id}/reset-password`, { method: "POST" });
      await load();
    } catch (err) {
      alert(err.message);
    }
  }

  /** Guarda el correo bueno y reenvía todo. Si ya es de otro registro, pregunta antes de juntarlos. true = hecho. */
  window.LiordarkFixEmail = async (id, email) => {
    const call = async merge => {
      const res = await fetch(`/api/customers/${id}/email/fix`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, merge }) });
      return { res, d: await res.json().catch(() => ({})) };
    };
    let { res, d } = await call(false);
    if (d.taken) {
      if (!confirm(`${email} ya tiene otro registro en la tienda (seguro el cliente entró después con su correo correcto).\n\n¿Pasar ahí todas sus compras y reenviarle los correos?`)) return false;
      ({ res, d } = await call(true));
    }
    if (!res.ok) throw new Error(d.message || "Error de red");
    const t = d.sent ? `✅ Correo corregido: ${d.sent} correo(s) reenviado(s)` : "⚠️ Correo guardado, pero no se pudo reenviar. Intenta de nuevo en un minuto.";
    if (window.MP && MP.toast) MP.toast(t); else alert(t);
    return true;
  };

  async function fixMail(id, prefill) {
    const email = prompt("Escribe el correo correcto.\nSe guarda y se le reenvían su bienvenida y los datos de sus cuentas:", prefill || "");
    if (!email || !email.trim()) return;
    try { if (await window.LiordarkFixEmail(id, email.trim())) await load(); } catch (err) { alert(err.message); }
  }

  async function setEmail(id, currentEmail) {
    const email = prompt("Correo de aviso de vencimiento para este cliente:", currentEmail || "");
    if (email === null) return; // canceló
    if (!email.trim()) return alert("Escribe un correo.");
    try {
      if (!confirm(`¿Reenviar a ${email.trim()} su bienvenida y los datos de sus cuentas?\n\nAceptar: guarda el correo y reenvía.\nCancelar: solo guarda el correo.`)) {
        await api(`/${id}/email`, { method: "POST", body: JSON.stringify({ email: email.trim() }) });
      } else await window.LiordarkFixEmail(id, email.trim());
      await load();
    } catch (err) {
      alert(err.message);
    }
  }

  async function ban(id) {
    if (!confirm("Esto BORRA la cuenta y su contraseña de este panel. No se puede deshacer. ¿Continuar?")) return;
    if (!confirm("Confirmá de nuevo: ¿estás seguro de banear y borrar esta cuenta?")) return;
    try {
      await api(`/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      alert(err.message);
    }
  }

  // ─── Link para que el cliente cambie su PIN (10 min, un solo uso) ───
  let pinPoll = null;
  let pinTick = null;

  function closePinLink() {
    clearInterval(pinPoll); pinPoll = null;
    clearInterval(pinTick); pinTick = null;
    document.getElementById("pin-link-back").hidden = true;
  }

  async function openPinLink(id, phone) {
    const $ = (x) => document.getElementById(x);
    closePinLink();
    $("pin-link-back").hidden = false;
    $("pin-link-sub").textContent = localPhone(phone);
    $("pin-link-url").textContent = "Generando…";
    $("pin-link-wa").removeAttribute("href");
    $("pin-link-status").textContent = "Vale 10 min · se usa una sola vez";
    let link;
    try {
      link = await api(`/${id}/pin-link`, { method: "POST" });
    } catch (err) {
      $("pin-link-url").textContent = err.message;
      return;
    }
    $("pin-link-url").textContent = link.url;
    const text = `Hola! Para cambiar tu PIN de Manguitope entra aquí (vale ${link.minutes} min):\n${link.url}`;
    $("pin-link-wa").href = waLink(phone, text);
    $("pin-link-copy").onclick = () => {
      navigator.clipboard.writeText(link.url).then(() => {
        $("pin-link-copy").textContent = "Copiado";
        setTimeout(() => { $("pin-link-copy").textContent = "Copiar"; }, 1500);
      }).catch(() => {});
    };

    const expires = new Date(link.expiresAt).getTime();
    let state = { state: "active", openedAt: null };
    const draw = () => {
      const left = Math.max(0, Math.round((expires - Date.now()) / 1000));
      const st = $("pin-link-status");
      if (state.state === "used") { st.textContent = "✅ El cliente ya cambió su PIN"; return stop(); }
      if (state.state === "expired" || left <= 0) { st.textContent = "Link vencido"; return stop(); }
      const opened = state.openedAt ? "Abierto por el cliente" : "Aún no lo abre";
      st.textContent = `${opened} · vence en ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    };
    const stop = () => { clearInterval(pinPoll); pinPoll = null; clearInterval(pinTick); pinTick = null; };
    draw();
    pinTick = setInterval(draw, 1000);
    pinPoll = setInterval(async () => {
      try {
        state = await api(`/pin-link/${encodeURIComponent(link.token)}`);
        draw();
        if (state.state === "used") load();
      } catch { /* red momentánea */ }
    }, 5000);
  }

  document.getElementById("pin-link-close").addEventListener("click", closePinLink);
  document.getElementById("pin-link-back").addEventListener("click", (e) => {
    if (e.target.id === "pin-link-back") closePinLink();
  });

  function initRowActions(list) {
    list.addEventListener("click", (e) => {
      const row = e.target.closest(".web-customer-row");
      if (!row) return;
      const id = Number(row.dataset.id);
      if (e.target.closest(".web-customer-message-btn")) window.LiordarkMessage.open({ people: [{ phone: row.dataset.phone }] });
      if (e.target.closest(".web-customer-suspend-btn")) suspend(id, row);
      if (e.target.closest(".web-customer-reset-btn")) resetPassword(id);
      if (e.target.closest(".web-customer-email-btn")) setEmail(id, row.dataset.email);
      const fx = e.target.closest(".web-customer-fixmail-btn");
      if (fx) fixMail(id, fx.dataset.sug || row.dataset.email);
      if (e.target.closest(".web-customer-ban-btn")) ban(id);
      if (e.target.closest(".web-customer-unlock-btn")) unlock(id);
      if (e.target.closest(".web-customer-resetpin-btn")) resetPin(id);
      if (e.target.closest(".web-customer-access-btn")) createAccess(row.dataset.phone);
      if (e.target.closest(".web-customer-pinlink-btn")) openPinLink(id, row.dataset.phone);
      if (e.target.closest(".web-customer-fraud-btn")) markFraud(row.dataset.phone);
      if (e.target.closest(".web-customer-merge-btn")) openMerge(id);
    });
  }

  // Se guarda el último fetch para filtrar por celular sin golpear al
  // servidor en cada tecla — mismo patrón que "Pedidos pendientes". Se
  // divide en dos grupos: "Web" (tiene cuenta real en este panel —
  // registrada o automática por compra, con contraseña y acciones) y
  // "Registro" (sin cuenta real, solo existe en Accesos — id: null).
  let cachedCustomers = [];
  let webSearchDigits = "";
  let webSearchText = ""; // si escribe letras o @: busca por correo
  let registroSearchDigits = "";
  let webSort = "recent";
  let webFilter = "all"; // all | solo-compras

  function sortWebCustomers(list) {
    if (webSort === "purchases-desc") return [...list].sort((a, b) => b.purchaseCount - a.purchaseCount);
    if (webSort === "purchases-asc")  return [...list].sort((a, b) => a.purchaseCount - b.purchaseCount);
    return list; // "recent" — ya viene ordenado por fecha desde el servidor
  }

  function renderWebList() {
    const list  = document.getElementById("web-customers-list");
    const empty = document.getElementById("web-customers-empty");
    // «Solo-correo con compras»: registros sin celular real que ya tienen cuentas (el cliente suele ser de celular y no las ve).
    const webCustomers = cachedCustomers.filter(c => c.id !== null && (webFilter !== "solo-compras" || (isInternal(c.phone) && c.purchaseCount > 0)) && (webFilter !== "correo-malo" || typeof c.badEmail === "string"));
    const filtered = webSearchText
      ? webCustomers.filter(c => String(c.email || "").toLowerCase().includes(webSearchText))
      : webSearchDigits
      ? webCustomers.filter(c => window.LiordarkPhone.matches(c.phone, webSearchDigits))
      : webCustomers;

    list.innerHTML = "";
    if (filtered.length === 0) {
      empty.hidden = false;
      empty.textContent = webFilter === "correo-malo" ? "Ningún correo con problemas 🎉" : webFilter === "solo-compras"
        ? "Ningún registro «solo correo» tiene compras."
        : webSearchDigits
        ? "Sin resultados para ese número."
        : "Todavía no hay clientes con cuenta en liordark.com.";
    } else {
      empty.hidden = true;
      sortWebCustomers(filtered).forEach(c => list.appendChild(renderRow(c)));
    }
  }

  function renderRegistroList() {
    const list  = document.getElementById("registro-customers-list");
    const empty = document.getElementById("registro-customers-empty");
    const registroCustomers = cachedCustomers.filter(c => c.id === null);
    const filtered = registroSearchDigits
      ? registroCustomers.filter(c => window.LiordarkPhone.matches(c.phone, registroSearchDigits))
      : registroCustomers;

    list.innerHTML = "";
    if (filtered.length === 0) {
      empty.hidden = false;
      empty.textContent = registroSearchDigits
        ? "Sin resultados para ese número."
        : "Todavía no hay clientes solo en Accesos (sin cuenta en liordark.com).";
    } else {
      empty.hidden = true;
      filtered.forEach(c => list.appendChild(renderRow(c)));
    }
  }

  function initSearch() {
    const webInput    = document.getElementById("web-customers-search");
    const webClearBtn = document.getElementById("web-customers-search-clear");
    webInput.addEventListener("input", () => {
      const raw = webInput.value.trim().toLowerCase();
      webSearchText = /[a-z@]/.test(raw) ? raw : "";
      webSearchDigits = webSearchText ? "" : window.LiordarkPhone.digits(raw);
      webClearBtn.hidden = !raw;
      renderWebList();
    });
    webClearBtn.addEventListener("click", () => {
      webInput.value = "";
      webSearchDigits = "";
      webSearchText = "";
      webClearBtn.hidden = true;
      renderWebList();
    });

    document.getElementById("web-customers-filter").addEventListener("change", (e) => {
      webFilter = e.target.value;
      renderWebList();
    });

    document.getElementById("web-customers-sort").addEventListener("change", (e) => {
      webSort = e.target.value;
      renderWebList();
    });

    const registroInput    = document.getElementById("registro-customers-search");
    const registroClearBtn = document.getElementById("registro-customers-search-clear");
    registroInput.addEventListener("input", () => {
      registroSearchDigits = window.LiordarkPhone.digits(registroInput.value);
      registroClearBtn.hidden = !registroSearchDigits;
      renderRegistroList();
    });
    registroClearBtn.addEventListener("click", () => {
      registroInput.value = "";
      registroSearchDigits = "";
      registroClearBtn.hidden = true;
      renderRegistroList();
    });
  }

  function initCustomersSubnav() {
    document.querySelectorAll("[data-customers-section]").forEach(btn => {
      btn.addEventListener("click", () => {
        const section = btn.dataset.customersSection;
        document.querySelectorAll("[data-customers-section]").forEach(b => b.classList.toggle("active", b === btn));
        document.getElementById("customers-section-web").hidden     = section !== "web";
        document.getElementById("customers-section-registro").hidden = section !== "registro";
        document.getElementById("customers-section-blocked").hidden  = section !== "blocked";
        document.getElementById("customers-section-ventas").hidden   = section !== "ventas";
        if (section === "ventas" && window.LiordarkSaleLinks) window.LiordarkSaleLinks.open();
      });
    });
  }

  async function load() {
    const list = document.getElementById("web-customers-list");
    try {
      const { customers } = await api("/");
      cachedCustomers = customers || [];
      renderWebList();
      renderRegistroList();
      renderLockedList();
    } catch (err) {
      list.innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
    loadStats();
    loadBlocked();
    loadSecurity();
    loadLockedWholesalers();
    loadLoginCodes();
  }

  // ─── 🔗 Unir con otro registro ───
  // El que tiene celular real se queda; el «solo correo» se une a él (el servidor decide cuál es cuál).
  // Se busca entre los registros ya cargados (por correo o celular), se ve qué trae cada uno y se confirma.
  let mergeFrom = null; // id del registro desde donde se abrió
  let mergeTo = null;   // id del otro registro elegido

  const $m = (x) => document.getElementById(x);
  const mergeErr = (msg) => { const el = $m("merge-error"); el.hidden = !msg; el.textContent = msg || ""; };

  function openMerge(id) {
    const me = cachedCustomers.find(c => c.id === id);
    if (!me) return;
    mergeFrom = id; mergeTo = null;
    $m("merge-sub").textContent = isInternal(me.phone) ? "Registro solo correo" : localPhone(me.phone);
    $m("merge-hint").textContent = isInternal(me.phone)
      ? "Busca el registro con CELULAR REAL de este cliente (por su celular o por su correo antiguo)."
      : "Busca el registro «solo correo» de este cliente (por el correo con el que entró).";
    $m("merge-search").value = "";
    $m("merge-step-search").hidden = false;
    $m("merge-step-confirm").hidden = true;
    mergeErr("");
    renderMergeResults();
    $m("merge-back").hidden = false;
    setTimeout(() => $m("merge-search").focus(), 50);
  }
  function closeMerge() { $m("merge-back").hidden = true; mergeFrom = null; mergeTo = null; }

  function renderMergeResults() {
    const me = cachedCustomers.find(c => c.id === mergeFrom);
    const box = $m("merge-results");
    box.innerHTML = "";
    if (!me) return;
    const raw = $m("merge-search").value.trim().toLowerCase();
    const text = /[a-z@]/.test(raw) ? raw : "";
    const digits = text ? "" : window.LiordarkPhone.digits(raw);
    // Solo el «lado contrario»: a un solo-correo se le ofrecen los de celular real, y al revés.
    let list = cachedCustomers.filter(c => c.id !== null && c.id !== me.id && isInternal(c.phone) !== isInternal(me.phone));
    if (text) list = list.filter(c => String(c.email || "").toLowerCase().includes(text));
    else if (digits) list = list.filter(c => !isInternal(c.phone) && window.LiordarkPhone.matches(c.phone, digits));
    else list = list.slice(0, 6); // sin buscar: los más recientes
    if (!list.length) { box.innerHTML = `<p class="feed-empty">Sin resultados.</p>`; return; }
    list.slice(0, 8).forEach(c => {
      const row = document.createElement("div");
      row.className = "web-customer-row";
      row.innerHTML = `
        <div class="web-customer-main"><span class="web-customer-phone">${escapeHtml(localPhone(c.phone))}</span>
          <span class="web-customer-email">${c.email ? "✉️ " + escapeHtml(c.email) : "Sin correo"}</span></div>
        <div class="web-customer-sub">${formatDate(c.createdAt)} · ${c.purchaseCount === 1 ? "1 compra" : c.purchaseCount + " compras"}</div>
        <div class="web-customer-actions"><button class="btn-secondary btn-sm" type="button">Elegir</button></div>`;
      row.querySelector("button").addEventListener("click", () => pickMerge(c.id));
      box.appendChild(row);
    });
  }

  function mergeCardHtml(title, c) {
    const s = c.summary;
    return `<div class="web-customer-row">
      <div class="web-customer-main"><b>${title}</b></div>
      <div class="web-customer-main"><span class="web-customer-phone">${c.soloEmail ? "solo correo" : escapeHtml(localPhone(c.phone))}</span>
        <span class="web-customer-email">${c.email ? "✉️ " + escapeHtml(c.email) + (c.emailVerified ? " (verificado)" : "") : "Sin correo"}</span></div>
      <div class="web-customer-sub">${formatDate(c.createdAt)} · ${s.accounts} cuenta(s) · ${s.history} pedido(s) · ${s.tickets} soporte(s) · ${s.notifications} aviso(s) · ${s.other} otros</div>
    </div>`;
  }

  async function pickMerge(otherId) {
    mergeErr("");
    try {
      const r = await api(`/merge-preview?a=${encodeURIComponent(mergeFrom)}&b=${encodeURIComponent(otherId)}`);
      mergeTo = otherId;
      $m("merge-compare").innerHTML = mergeCardHtml("Se queda (celular real)", r.keep) + mergeCardHtml("Se une y desaparece (solo correo)", r.drop);
      $m("merge-explain").textContent = "Todo lo del registro «solo correo» pasa al de celular real y su correo verificado reemplaza al que tenía. Queda un respaldo del registro que se va.";
      $m("merge-step-search").hidden = true;
      $m("merge-step-confirm").hidden = false;
    } catch (err) { mergeErr(err.message); }
  }

  $m("merge-search")?.addEventListener("input", renderMergeResults);
  $m("merge-close")?.addEventListener("click", closeMerge);
  $m("merge-back")?.addEventListener("click", (e) => { if (e.target.id === "merge-back") closeMerge(); });
  $m("merge-back-btn")?.addEventListener("click", () => {
    mergeTo = null; mergeErr("");
    $m("merge-step-search").hidden = false; $m("merge-step-confirm").hidden = true;
  });
  $m("merge-confirm")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (mergeFrom == null || mergeTo == null) return;
    btn.disabled = true; mergeErr("");
    try {
      const r = await api("/merge", { method: "POST", body: JSON.stringify({ a: mergeFrom, b: mergeTo }) });
      closeMerge();
      alert(`✅ Registros unidos (${r.moved} filas movidas). El cliente ya ve todas sus cuentas con su correo.`);
      await load();
    } catch (err) { mergeErr(err.message); }
    finally { btn.disabled = false; }
  });

  // ─── Bloqueo temporal por intentos fallidos de PIN ───
  let blockedCounts = { codes: 0, locked: 0, phones: 0, ips: 0, wholesalers: 0 };
  function paintBlockedCount() {
    const n = blockedCounts.codes + blockedCounts.locked + blockedCounts.phones + blockedCounts.ips + blockedCounts.wholesalers;
    const el = document.getElementById("customers-blocked-count");
    if (el) el.textContent = n ? `(${n})` : "";
  }

  function renderLockedList() {
    const list = document.getElementById("locked-list");
    if (!list) return;
    const locked = cachedCustomers.filter(c => c.id !== null && c.lockedUntil);
    blockedCounts.locked = locked.length;
    paintBlockedCount();
    list.innerHTML = locked.length ? "" : `<p class="feed-empty">Nadie bloqueado por intentos.</p>`;
    locked.forEach(c => {
      const row = document.createElement("div");
      row.className = "web-customer-row";
      row.dataset.id = c.id;
      row.innerHTML = `
        <div class="web-customer-main">
          <span class="web-customer-phone">${escapeHtml(localPhone(c.phone))}</span>
          ${c.email ? `<span class="web-customer-email">📧 ${escapeHtml(c.email)}</span>` : ""}
          <span class="web-customer-status web-customer-status-locked">🔒 Hasta ${escapeHtml(formatDate(c.lockedUntil))}</span>
        </div>
        <div class="web-customer-actions">
          <button class="btn-secondary btn-sm web-customer-unlock-btn" type="button">🔓 Quitar bloqueo</button>
        </div>`;
      list.appendChild(row);
    });
  }

  // ─── 📧 Códigos para entrar: quién pidió código y no entró ───
  const hhmm = ms => new Date(ms).toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" });
  const agoMin = ms => { const m = Math.floor((Date.now() - ms) / 60000); return m < 1 ? "hace un momento" : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
  function codeState(c) {
    if (c.dead) return "📭 Su correo no recibe mensajes: pídele otro correo";
    if (c.state === "limit") return `🔒 Llegó al límite: no puede pedir otro hasta las ${hhmm(c.until)}`;
    if (c.state === "failed") return "❌ Falló el código 5 veces: necesita pedir otro";
    if (c.state === "expired") return "⌛ Se le venció el código: necesita pedir otro";
    return `⏳ Código vigente hasta las ${hhmm(c.until)}`;
  }
  async function loadLoginCodes() {
    const list = document.getElementById("login-codes-list");
    if (!list) return;
    try {
      const { codes } = await api("/login-codes/list");
      blockedCounts.codes = codes.filter(c => c.state === "limit").length; // solo los que de verdad no pueden pedir otro
      paintBlockedCount();
      list.innerHTML = codes.length ? "" : `<p class="feed-empty">Todos los que pidieron código ya entraron.</p>`;
      codes.forEach(c => {
        const row = document.createElement("div");
        row.className = "web-customer-row";
        row.innerHTML = `
          <div class="web-customer-main">
            <span class="web-customer-phone">📧 ${escapeHtml(c.email)}</span>
            <span class="web-customer-status${c.state === "waiting" && !c.dead ? "" : " web-customer-status-locked"}">${escapeHtml(codeState(c))}</span>
            ${c.isCustomer ? "" : `<span class="web-customer-badge">Sin cuenta: es nuevo o escribió mal su correo</span>`}
          </div>
          <div class="web-customer-sub">${c.phone && !isInternal(c.phone) ? escapeHtml(localPhone(c.phone)) + " · " : ""}Lo pidió ${agoMin(c.requestedAt)}${c.codes > 1 ? ` · ${c.codes} códigos en 24 h` : ""}</div>
          <div class="web-customer-actions">
            ${c.dead || c.state === "waiting" ? "" : `<button class="btn-primary btn-sm" data-code-send="${Number(c.id)}" type="button">📧 Enviarle código</button>`}
            ${c.state === "limit" ? `<button class="btn-secondary btn-sm" data-code-free="${Number(c.id)}" type="button">🔓 Dejarlo pedir otro</button>` : ""}
          </div>`;
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
  }
  document.getElementById("login-codes-refresh")?.addEventListener("click", loadLoginCodes);
  document.getElementById("login-codes-list")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-code-send], [data-code-free]");
    if (!btn) return;
    const send = !!btn.dataset.codeSend;
    btn.disabled = true;
    try {
      await api(`/login-codes/${btn.dataset.codeSend || btn.dataset.codeFree}/${send ? "send" : "free"}`, { method: "POST" });
      if (window.MP && MP.toast) MP.toast(send ? "📧 Código enviado: le dura 10 minutos" : "🔓 Listo: ya puede pedir otro código");
    } catch (err) { alert(err.message); }
    loadLoginCodes();
  });

  // ─── Desbloquear a todos: bloqueos temporales de una vez (los baneados no) ───
  function countText(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

  document.getElementById("unlock-all-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!confirm(
      "¿Desbloquear a todos?\n\n" +
      "Se quitan TODOS los bloqueos temporales: clientes y mayoristas bloqueados por intentos fallidos, " +
      "correos que llegaron al límite de códigos y las IPs bloqueadas (con sus intentos en cero). Entran al instante.\n\n" +
      "Los «🚫 Números bloqueados» NO se desbloquean: esos bloqueos son a propósito."
    )) return;
    const out = document.getElementById("unlock-all-result");
    btn.disabled = true;
    try {
      const r = await api("/unlock-all", { method: "POST" });
      const total = r.customers + r.wholesalers + r.ips + (r.codes || 0);
      out.textContent = total
        ? `✅ Desbloqueados: ${countText(r.customers, "cliente", "clientes")}, ${countText(r.wholesalers, "mayorista", "mayoristas")}, ${countText(r.codes || 0, "correo", "correos")} y ${countText(r.ips, "IP", "IPs")}. Los números bloqueados siguen igual.`
        : "✅ No había nadie con bloqueo temporal.";
      out.hidden = false;
      await load();
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // ─── Mayoristas que no pueden entrar (intentos fallidos en su panel) ───
  async function loadLockedWholesalers() {
    const list = document.getElementById("locked-wholesalers-list");
    if (!list) return;
    try {
      const { wholesalers } = await api("/wholesalers/locked");
      blockedCounts.wholesalers = wholesalers.length;
      paintBlockedCount();
      list.innerHTML = wholesalers.length ? "" : `<p class="feed-empty">Ningún mayorista bloqueado.</p>`;
      wholesalers.forEach(w => {
        const row = document.createElement("div");
        row.className = "web-customer-row";
        const state = w.lockedNow
          ? `🔒 Bloqueado hasta ${escapeHtml(formatDate(w.lockedUntil))}`
          : `⚠️ ${w.failedLoginCount} intentos fallidos: el próximo lo bloquea`;
        row.innerHTML = `
          <div class="web-customer-main">
            <span class="web-customer-phone">${escapeHtml(localPhone(w.phone))}</span>
            <span class="web-customer-badge">🏪 ${escapeHtml(w.displayName || "Mayorista")}</span>
            <span class="web-customer-status web-customer-status-locked">${state}</span>
          </div>
          <div class="web-customer-actions">
            <button class="btn-primary btn-sm" data-ws-unlock="${escapeHtml(String(w.id))}" type="button">🔓 Quitar bloqueo</button>
          </div>`;
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
  }

  document.getElementById("locked-wholesalers-list")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-ws-unlock]");
    if (!btn) return;
    btn.disabled = true;
    try {
      await api(`/wholesalers/${encodeURIComponent(btn.dataset.wsUnlock)}/unlock`, { method: "POST" });
      alert("✅ Desbloqueado: ya puede entrar a su panel de mayorista.");
      loadLockedWholesalers();
    } catch (err) {
      btn.disabled = false;
      alert(err.message);
    }
  });

  // ─── Intentos de ataque e IPs bloqueadas ───
  async function loadSecurity() {
    const list = document.getElementById("security-events");
    const ipsEl = document.getElementById("security-ips");
    if (!list || !ipsEl) return;
    try {
      const { events, ips } = await api("/security/events");
      list.innerHTML = "";
      if (!events.length) list.innerHTML = `<p class="feed-empty">Sin intentos de ataque detectados.</p>`;
      events.forEach(ev => {
        const row = document.createElement("div");
        row.className = "web-customer-row";
        row.innerHTML = `
          <div class="web-customer-main">
            <span class="web-customer-phone">${escapeHtml(localPhone(ev.phone))}</span>
            <span class="web-customer-status web-customer-status-locked">🚨 ${escapeHtml(ev.reason)}</span>
          </div>
          <div class="web-customer-sub">${formatDate(ev.createdAt)}${ev.ip ? " · IP " + escapeHtml(ev.ip) : ""} · ${escapeHtml(ev.action)}</div>
          <div class="blocked-evidence"></div>`;
        row.querySelector(".blocked-evidence").textContent = ev.evidence;
        list.appendChild(row);
      });
      blockedCounts.ips = ips.length;
      paintBlockedCount();
      ipsEl.innerHTML = ips.length ? "" : `<p class="feed-empty">No hay IPs bloqueadas.</p>`;
      ips.forEach(b => {
        const row = document.createElement("div");
        row.className = "web-customer-row";
        row.innerHTML = `
          <div class="web-customer-main"><span class="web-customer-phone">${escapeHtml(b.ip)}</span>
            <span class="web-customer-status web-customer-status-locked">${escapeHtml(b.reason)}</span></div>
          <div class="web-customer-sub">Hasta ${formatDate(b.expiresAt)}</div>
          <div class="web-customer-actions"><button class="btn-secondary btn-sm" data-unblock-ip="${escapeHtml(b.ip)}" type="button">Desbloquear IP</button></div>`;
        ipsEl.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
  }

  document.getElementById("security-ips")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-unblock-ip]");
    if (!btn || !confirm("¿Desbloquear esta IP?")) return;
    try { await api("/security/ips/unblock", { method: "POST", body: JSON.stringify({ ip: btn.dataset.unblockIp }) }); loadSecurity(); }
    catch (err) { alert(err.message); }
  });

  // ─── Números bloqueados (automático por enlaces/código en el chat o baneo) ───
  async function loadBlocked() {
    const list = document.getElementById("blocked-list");
    const empty = document.getElementById("blocked-empty");
    if (!list) return;
    try {
      const { blocked } = await api("/blocked/list");
      blockedCounts.phones = blocked.length;
      paintBlockedCount();
      empty.hidden = blocked.length > 0;
      list.innerHTML = "";
      blocked.forEach(b => {
        const row = document.createElement("div");
        row.className = "web-customer-row";
        row.innerHTML = `
          <div class="web-customer-main">
            <span class="web-customer-phone">${escapeHtml(localPhone(b.phone))}</span>
            <span class="web-customer-status web-customer-status-locked">🚫 ${escapeHtml(b.reason)}</span>
            <span class="web-customer-badge">${b.source === "auto" ? "Automático" : "Baneado por ti"}</span>
          </div>
          <div class="web-customer-sub">${formatDate(b.createdAt)}${b.ip ? " · IP " + escapeHtml(b.ip) : ""}</div>
          ${b.evidence ? `<div class="blocked-evidence"></div>` : ""}
          <div class="web-customer-actions">
            <button class="btn-secondary btn-sm" data-unblock="${escapeHtml(b.phone)}" type="button">Desbloquear</button>
          </div>`;
        // La evidencia es lo que escribió el atacante: siempre como texto.
        const ev = row.querySelector(".blocked-evidence");
        if (ev) ev.textContent = b.evidence;
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<p class="feed-empty">${escapeHtml(err.message)}</p>`;
    }
  }

  document.getElementById("blocked-list")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-unblock]");
    if (!btn) return;
    if (!confirm("¿Desbloquear este número? Podrá volver a entrar.")) return;
    try {
      const r = await api(`/blocked/${encodeURIComponent(btn.dataset.unblock)}/unblock`, { method: "POST" });
      alert(r && r.createdPin
        ? `✅ Desbloqueado. Su acceso web se había borrado al banearlo: se creó de nuevo con PIN ${r.createdPin}. Envíale ese PIN o el «Link cambio de PIN» (pestaña Web).`
        : "✅ Desbloqueado: ya puede entrar (también se limpió su conexión).");
      load();
    } catch (err) { alert(err.message); }
  });

  // ─────────────────────────────────────────────────────────────
  // RESUMEN + CURVA — total de clientes y registros por día del mes,
  // para ver de un vistazo si el tráfico de la web sube o baja.
  // ─────────────────────────────────────────────────────────────

  let statsChart = null;

  function fmtDayShort(dateStr) {
    const parts = dateStr.split("-");
    return `${parts[2]}/${parts[1]}`;
  }

  let chartObserver = null;
  let chartSig = "";
  async function loadStats() {
    try {
      const { totalCustomers, customersWithEmail, registrationsThisMonth } = await api("/stats");
      document.getElementById("web-customers-total").textContent = totalCustomers;
      document.getElementById("web-customers-with-email").textContent = customersWithEmail;

      const canvas = document.getElementById("chart-web-customers");
      if (!canvas || typeof Chart === "undefined") return;

      const labels    = registrationsThisMonth.map(r => fmtDayShort(r.date));
      const counts    = registrationsThisMonth.map(r => r.count);
      // Se refresca cada 20 s: si los números no cambiaron, el gráfico no se
      // vuelve a dibujar (antes se redibujaba igual y daba un tirón).
      const sig = labels.join(",") + "|" + counts.join(",");
      if (sig === chartSig && (statsChart || chartObserver)) return;
      chartSig = sig;
      const todayIdx  = registrationsThisMonth.length - 1;
      const barColors = registrationsThisMonth.map((_, i) => i === todayIdx ? "#FFB21A" : "rgba(255,201,60,0.6)");

      const chartConfig = {
        type: "bar",
        data: {
          labels,
          datasets: [{ label: "Registros", data: counts, backgroundColor: barColors, borderRadius: 4, maxBarThickness: 22 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: { label: (ctx) => ctx.parsed.y + (ctx.parsed.y === 1 ? " registro" : " registros") },
            },
          },
          scales: {
            x: { grid: { display: false }, ticks: { color: "#9a9a9a", font: { size: 11 } } },
            y: { beginAtZero: true, ticks: { color: "#9a9a9a", font: { size: 11 }, precision: 0 }, grid: { color: "#efefef" } },
          },
        },
      };

      if (statsChart) { statsChart.destroy(); statsChart = null; }
      if (chartObserver) { chartObserver.disconnect(); chartObserver = null; }
      const draw = () => { statsChart = new Chart(canvas.getContext("2d"), chartConfig); };
      // Se dibuja recién cuando el gráfico está por verse (va al final de la
      // vista): abrir Clientes no espera a pintar un gráfico que no se ve.
      if ("IntersectionObserver" in window) {
        chartObserver = new IntersectionObserver((entries) => {
          if (!entries.some((en) => en.isIntersecting)) return;
          chartObserver.disconnect(); chartObserver = null;
          draw();
        }, { rootMargin: "150px" });
        chartObserver.observe(canvas);
      } else {
        draw();
      }
    } catch { /* no crítico — la lista de clientes ya se mostró igual */ }
  }

  initRowActions(document.getElementById("web-customers-list"));
  initRowActions(document.getElementById("registro-customers-list"));
  initRowActions(document.getElementById("locked-list"));
  initSearch();
  initCustomersSubnav();

  // "En tiempo real" — mientras esta pestaña esté abierta, se refresca
  // sola cada 20s (sin recargar la página) para reflejar registros
  // nuevos o asignaciones manuales recién hechas en Accesos.
  const LIVE_POLL_MS = 20_000;
  setInterval(() => {
    const view = document.getElementById("view-web-customers");
    if (view && !view.hidden) load();
  }, LIVE_POLL_MS);

  window.LiordarkWebCustomers = { load };
})();
