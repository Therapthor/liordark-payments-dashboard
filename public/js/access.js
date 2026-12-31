(() => {
  "use strict";

  // ─────────────────────────────────────────────────────────────
  // HELPERS (propios — este archivo no depende de app.js)
  // ─────────────────────────────────────────────────────────────

  async function api(path, options = {}) {
    const res = await fetch("/api/access" + path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.message || "Error de red");
      err.data = data;
      throw err;
    }
    // Se guardó algo: la lista «Sin stock» de la barra se revisa ya (app.js).
    if (options.method && options.method !== "GET") document.dispatchEvent(new CustomEvent("liordark:stock-saved"));
    return data;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }


  function fmtDateLong(ymd) {
    if (!ymd) return "—";
    const [y, m, d] = ymd.split("-");
    return `${d}/${m}/${y}`;
  }

  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());
  }

  function addDaysISO(dateISO, days) {
    const [y, m, d] = dateISO.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  }

  // Estado de la CUENTA — compartido por todos sus clientes/perfiles.
  const STATUS_LABEL = { activo: "Activo", por_vencer: "Por vencer", vencido: "Vencido", sin_fecha: "Sin fecha" };
  const STATUS_CLASS = { activo: "matched", por_vencer: "pending", vencido: "expired", sin_fecha: "libre" };

  function daysLabel(status, days) {
    if (status === "sin_fecha" || days == null) return "—";
    if (days === 0) return "Vence hoy";
    if (days < 0) return Math.abs(days) + "d vencido";
    return days + "d restantes";
  }

  // ─────────────────────────────────────────────────────────────
  // MENSAJES DE WHATSAPP — mismo formato/emojis de siempre, para no
  // romper la costumbre de los clientes.
  // ─────────────────────────────────────────────────────────────

  // Celulares de Perú son siempre 9 dígitos — si viene sin el prefijo "51"
  // (dato guardado antes del fix, o cargado a mano sin el prefijo),
  // WhatsApp no puede abrir el chat correcto con solo esos 9 dígitos. Se
  // agrega acá para que los links funcionen ya mismo, sin esperar a
  // corregir el dato guardado.
  function waLink(phone, text) {
    let digits = String(phone).replace(/\D/g, "");
    if (digits.length === 9) digits = "51" + digits;
    return "https://api.whatsapp.com/send?phone=" + digits + "&text=" + encodeURIComponent(text);
  }

  // Link permanente del panel de códigos del cliente (liordark.com/mis-codigos/<token>).
  // Si falla, el mensaje sale sin esa línea.
  async function panelUrlFor(body) {
    try {
      const res = await fetch("/api/code-panels", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      return res.ok && data.url ? String(data.url) : "";
    } catch { return ""; }
  }
  // Abre WhatsApp con el mensaje + el link del panel. La ventana se abre al
  // instante (antes de esperar al servidor) para que el navegador no la bloquee.
  async function sendEntrega(phone, ctx, body) {
    const w = window.open("", "_blank");
    const url = await panelUrlFor(body);
    const link = waLink(phone, msgEntrega(ctx, url));
    if (w) w.location = link; else window.open(link, "_blank");
  }

  function msgEntrega(p, panelUrl) {
    // El PIN solo llega si la cuenta usa PIN (en ventas, el servidor ya lo
    // manda vacío si no; en filas del panel viene pinMode).
    const perfilLine = (p.profileName ? `\n👤 Perfil: *${p.profileName}*` : "") + (p.pin && p.pinMode !== false ? `\n🔐 PIN: *${p.pin}*` : "");
    return `✅ *${p.platform}*\n\n📧 Correo: ${p.email}\n🔑 Contraseña: *${p.password}*${perfilLine}\n⏳ Vencimiento: *${fmtDateLong(p.expiresAt)}*` + (panelUrl ? `\n\n🔢 Tus códigos aquí: ${panelUrl}` : "");
  }
  function msgResumen(items, urls) {
    const lines = items.map((it, i) => {
      const perfilLine = (it.profileName ? `\n👤 Perfil: ${it.profileName}` : "") + (it.pin ? `\n🔐 PIN: ${it.pin}` : "");
      return `${i + 1}️⃣ *${it.platform}*${perfilLine}\n📧 Correo: ${it.email}\n🔑 Contraseña: ${it.password}\n⏳ Vence: ${fmtDateLong(it.expiresAt)} (${daysLabel(it.status, it.daysLeft)})` + (urls && urls[i] ? `\n🔢 Tus códigos aquí: ${urls[i]}` : "");
    }).join("\n\n");
    return `📋 *Resumen de tus cuentas*\n\n${lines}`;
  }

  function daysPhrase(daysLeft) {
    if (daysLeft == null) return "pronto";
    if (daysLeft === 1) return "mañana";
    if (daysLeft === 0) return "hoy";
    if (daysLeft < 0) return "ya venció";
    return "en " + daysLeft + " días";
  }

  /** Datos de perfil + cuenta combinados, tal como los necesitan los mensajes de WhatsApp. */
  function profileCtx(account, p) {
    // Cerebro: el cliente tiene su propia fecha (la de la cuenta es la del proveedor).
    const own = account.brain && p.clientExpiresAt ? p.clientExpiresAt : account.expiresAt;
    return {
      id: p.id, accountId: account.id, platform: account.platform,
      email: account.email, password: account.password,
      profileName: p.profileName || "", clientPhone: p.clientPhone,
      expiresAt: own, daysLeft: own ? daysBetweenToday(own) : account.daysLeft, status: account.status,
      brain: !!account.brain, pinMode: !!account.pinMode, pin: p.pin || "", planMonths: p.planMonths || null,
    };
  }

  // Días desde hoy (Lima) hasta una fecha AAAA-MM-DD.
  function daysBetweenToday(ymd) {
    const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
    return Math.round((Date.parse(ymd) - Date.parse(today)) / 86400e3);
  }

  function planLabel(m) {
    const n = Number(m) || 1;
    return n === 12 ? "12m" : n + "m";
  }

  // Etiquetas por plan de los clientes de la cuenta: «12m×2 · 1m×3».
  function planTags(account) {
    const counts = {};
    for (const p of account.profiles) {
      if (!p.clientPhone || p.sharedOf) continue;
      const k = planLabel(p.planMonths);
      counts[k] = (counts[k] || 0) + 1;
    }
    const order = ["12m", "6m", "3m", "1m"];
    return Object.keys(counts).sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map(k => `<span class="badge access-plan-tag access-plan-${k}">${k}×${counts[k]}</span>`).join("");
  }

  // ─────────────────────────────────────────────────────────────
  // ESTADO EN MEMORIA
  // ─────────────────────────────────────────────────────────────

  let currentProfileForModal   = null;
  let editingAccountId         = null;
  let editingAccountPlatform   = null;
  let editPlatformTouched = false; // el admin cambió la plataforma a propósito
  // Correo/contraseña al abrir "Editar cuenta" — si cambian, se ofrece
  // avisar a los clientes con suscripción vigente.
  let editingOriginalCredentials = null;
  let platformCatalog          = [];
  let providerCatalog          = [];

  async function loadCatalog() {
    if (platformCatalog.length) return platformCatalog;
    try {
      const { platforms } = await api("/platforms-catalog?all=1");
      platformCatalog = platforms;
    } catch {
      platformCatalog = [];
    }
    return platformCatalog;
  }

  /** Planes (1/3/6/12 meses) de la plataforma, del catálogo ya cargado. */
  function cachedCatalogPlans(platform) {
    const p = platformCatalog.find(x => String(x.platform).toUpperCase() === String(platform).toUpperCase());
    return p && Array.isArray(p.plans) && p.plans.length ? p.plans : null;
  }

  async function loadProviderCatalog() {
    if (providerCatalog.length) return providerCatalog;
    try {
      const { providers } = await api("/providers-catalog");
      providerCatalog = providers;
    } catch {
      providerCatalog = [];
    }
    return providerCatalog;
  }

  function populateProviderSelect(select, selected) {
    const options = providerCatalog.map(p =>
      `<option value="${escapeHtml(p.name)}" ${p.name === selected ? "selected" : ""}>${escapeHtml(p.name)}</option>`
    ).join("");
    select.innerHTML = `<option value="">— Sin proveedor —</option>` + options;
    if (selected && !providerCatalog.some(p => p.name === selected)) {
      select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`);
    }
  }

  function providerWhatsapp(name) {
    const found = providerCatalog.find(p => p.name.trim().toUpperCase() === String(name).trim().toUpperCase());
    return found?.whatsapp || "";
  }

  // Las plataformas prendidas en el Catálogo + la que ya tiene la cuenta
  // (aunque esté apagada o no exista en el Catálogo): así nunca queda
  // elegida otra por descuido (antes una cuenta de CLAUDE, apagado, se
  // guardaba como ADOBE, la primera de la lista).
  function populatePlatformSelect(select, selected) {
    const want = String(selected || "").trim().toUpperCase();
    const list = platformCatalog.filter(p => p.active !== false || String(p.platform).toUpperCase() === want);
    if (want && !list.some(p => String(p.platform).toUpperCase() === want)) list.unshift({ platform: want, active: false });
    select.innerHTML = list.length
      ? list.map(p => {
          const up = String(p.platform).toUpperCase();
          return `<option value="${escapeHtml(up)}" ${up === want ? "selected" : ""}>${escapeHtml(up)}${p.active === false ? " (apagado en el Catálogo)" : ""}</option>`;
        }).join("")
      : `<option value="">No se pudo cargar el catálogo del bot</option>`;
  }

  // ─────────────────────────────────────────────────────────────
  // CARGA Y RENDER — plataformas / cuentas / perfiles
  // ─────────────────────────────────────────────────────────────

  let activePlatformDetail   = null; // plataforma cuyo detalle está abierto (o null)
  let activePlatformAccounts  = [];   // últimas cuentas cargadas para esa plataforma, para poder reordenar sin pedir de nuevo
  let platformSortDir        = "desc"; // "asc" = vencen primero, "desc" = más nuevas primero — se resetea a "desc" en openPlatformDetail()
  let platformOnlyEmpty      = false;  // filtro «Vacías»: solo cuentas sin ningún cliente (se recuerda por plataforma)
  let focusAccountId         = null;   // si hay valor, el detalle muestra solo esa cuenta
  let openPlatformAccountIds = new Set(); // qué cuentas están abiertas — independiente del orden en que se dibujen
  let cachedPlatformSummaries = [];

  async function load() {
    loadProviderCatalog(); // se necesita para el botón 🔑 de soporte — no bloquea el render
    loadCatalog(); // para marcar las cuentas completas (plataforma con perfiles, cuenta sin perfiles)
    document.getElementById("access-client-summary").hidden = true;
    document.getElementById("access-search-results").hidden = true;
    document.getElementById("access-platform-detail").hidden = true;
    document.getElementById("access-platforms").hidden = false;
    activePlatformDetail = null;

    const { platforms } = await api("/platforms");
    cachedPlatformSummaries = platforms;
    renderAccessKpis(platforms);
    const container = document.getElementById("access-platforms");
    const empty = document.getElementById("access-empty");

    if (platforms.length === 0) {
      container.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    container.innerHTML = platforms.map(p => renderPlatformCard(p)).join("");
    container.querySelectorAll(".access-platform-card").forEach(card => {
      card.addEventListener("click", () => openPlatformDetail(card.dataset.platform));
    });
  }

  // Tiras de números arriba (Mango Pro): cuentas, perfiles libres,
  // clientes y plataformas sin stock (sin contar las de activación a mano
  // ni los productos apagados en el Catálogo).
  function renderAccessKpis(platforms) {
    const box = document.getElementById("access-kpis");
    if (!box) return;
    const sum = (k) => platforms.reduce((n, p) => n + (Number(p[k]) || 0), 0);
    const accounts = sum("accountCount");
    const free = sum("sellableCount");
    const clients = sum("occupiedCount");
    const noStock = platforms.filter(p => !p.sellableCount && p.active !== false && !/canva|gemini|youtube/i.test(p.platform || "")).length;
    box.innerHTML = `
      <div class="mp-kpi"><b>${accounts}</b><span>Cuentas</span></div>
      <div class="mp-kpi is-green"><b>${free}</b><span>Perfiles libres</span></div>
      <div class="mp-kpi is-blue"><b>${clients}</b><span>Clientes</span></div>
      <div class="mp-kpi ${noStock ? "is-peach" : "is-soft"}"><b>${noStock}</b><span>Sin stock</span></div>`;
    if (window.MP && window.MP.band) window.MP.band.setEyebrow("access", `${accounts} cuentas · ${free} perfiles libres`);
  }

  function renderPlatformCard(p) {
    const free = p.sellableCount;
    return `
      <button type="button" class="access-platform-card" data-platform="${escapeHtml(p.platform)}">
        <span class="access-platform-card-name">${escapeHtml(p.platform)}</span>
        <span class="access-platform-count ${free > 0 ? "has-stock" : "no-stock"}">${free} disponible(s)</span>
        <span class="access-platform-card-stats">
          <span class="access-platform-card-stat">${p.accountCount} cuenta(s)</span>
          <span class="access-platform-card-stat">${p.occupiedCount} cliente(s)</span>
          ${p.pinPendingCount ? `<span class="access-platform-card-stat" title="Libres, pero no se venden hasta cambiar o dejar igual su PIN (Pagos › Renovaciones › Tareas)">🔐 ${p.pinPendingCount} PIN por cambiar</span>` : ""}
          ${p.oldFreeCount ? `<span class="access-platform-card-stat" title="Libres en cuentas con menos de ${p.floorDays} días: no se venden">⏳ ${p.oldFreeCount} en cuentas viejas${p.sellableCount ? "" : " (agotado)"}</span>` : ""}
        </span>
      </button>
    `;
  }

  // Detalle de UNA plataforma — todas sus cuentas y clientes, ya abiertos
  // (antes había que ir abriendo cuenta por cuenta), con un botón para
  // compactar todo de nuevo y ver más de un vistazo.
  // opts.accountId: muestra SOLO esa cuenta (con «Ver todas» para quitar el filtro).
  async function openPlatformDetail(platform, opts) {
    activePlatformDetail = platform;
    focusAccountId = opts && opts.accountId != null ? Number(opts.accountId) : null;
    platformSortDir = "desc";
    document.getElementById("access-platforms").hidden = true;
    document.getElementById("access-platform-detail").hidden = false;
    document.getElementById("access-platform-detail-title").textContent = platform;
    document.getElementById("access-platform-compact-toggle").textContent = "🗜 Compactar todo";
    updateSortToggleLabel();
    platformOnlyEmpty = readEmptyFilter(platform);

    const target = document.getElementById("access-platform-detail-accounts");
    target.innerHTML = `<p class="feed-empty">Cargando…</p>`;
    const { accounts } = await api("/platforms/" + encodeURIComponent(platform) + "/accounts");
    activePlatformAccounts = accounts;
    openPlatformAccountIds = new Set(accounts.map(a => String(a.id))); // abiertas por defecto, como antes
    renderPlatformAccounts();
  }

  // Vencen primero (asc) = las que hay que atender ya; más nuevas primero
  // (desc) = las que se acaban de agregar (suelen ser las que vencen más
  // lejos, por eso sirve el mismo orden invertido para las dos vistas).
  function sortedPlatformAccounts() {
    const sign = platformSortDir === "asc" ? 1 : -1;
    return [...activePlatformAccounts].sort((a, b) => {
      if (!a.expiresAt && !b.expiresAt) return 0;
      if (!a.expiresAt) return 1;
      if (!b.expiresAt) return -1;
      return sign * a.expiresAt.localeCompare(b.expiresAt);
    });
  }

  // «Vacías» = cuentas sin ningún cliente (ni perfil con cliente ni perfil
  // reservado a un mayorista). Libres = perfiles que se pueden vender.
  const isEmptyAccount = a => a.canDelete || a.profiles.every(p => !p.clientPhone && p.wholesalerId == null);
  const freeProfileCount = a => a.profiles.filter(p => !p.clientPhone && p.wholesalerId == null).length;
  const EMPTY_KEY = "access-empty-filter";
  function readEmptyFilter(platform) {
    try { return !!(JSON.parse(localStorage.getItem(EMPTY_KEY) || "{}")[platform]); } catch { return false; }
  }
  function saveEmptyFilter(platform, on) {
    try {
      const all = JSON.parse(localStorage.getItem(EMPTY_KEY) || "{}");
      if (on) all[platform] = 1; else delete all[platform];
      localStorage.setItem(EMPTY_KEY, JSON.stringify(all));
    } catch { /* sin almacenamiento: queda solo para esta vista */ }
  }
  function updateEmptyToggleLabel() {
    const btn = document.getElementById("access-platform-empty-toggle");
    if (!btn) return;
    const n = activePlatformAccounts.filter(isEmptyAccount).length;
    btn.textContent = `Vacías (${n})`;
    btn.setAttribute("aria-pressed", platformOnlyEmpty ? "true" : "false");
    btn.classList.toggle("is-active", platformOnlyEmpty);
  }
  function togglePlatformEmpty() {
    platformOnlyEmpty = !platformOnlyEmpty;
    if (activePlatformDetail) saveEmptyFilter(activePlatformDetail, platformOnlyEmpty);
    renderPlatformAccounts();
  }
  // Una fila compacta por cuenta: correo, plataforma, vencimiento y perfiles libres.
  function renderEmptyRow(a) {
    const total = a.profiles.length, free = freeProfileCount(a);
    const hasOverrides = (a.overrides || []).length > 0; // reemplazos «en uso»: no está vacía de verdad
    return `<div class="access-empty-row" data-account-id="${a.id}">
      <span class="access-empty-email">📧 ${escapeHtml(a.email)}</span>
      <span class="access-empty-plat">${escapeHtml(a.platform)}</span>
      <span class="access-empty-exp" title="${a.brain ? "Vence con el proveedor" : "Vencimiento de la cuenta"}">${a.brain ? "Proveedor: " : ""}${fmtDateLong(a.expiresAt)} · ${daysLabel(a.status, a.daysLeft)}</span>
      <span class="access-empty-free">${a.hasProfiles ? `${free}/${total} libres` : "🟢 Libre"}</span>
      ${hasOverrides ? `<span class="access-empty-actions text-muted">🔄 Con reemplazos en uso</span>` : `<span class="access-empty-actions">
        <button type="button" class="btn-secondary btn-sm access-empty-reset" data-account-id="${a.id}" title="Que venza en 30 días desde hoy">↺ 30 días</button>
        <button type="button" class="btn-secondary btn-sm access-empty-del" data-account-id="${a.id}" title="Borrar la cuenta (puedes deshacer unos segundos)">🗑 Borrar</button>
      </span>`}
    </div>`;
  }

  // ── Cuentas vacías: «↺ 30 días» y «🗑 Borrar» (sin confirmar, con «Deshacer») ──
  async function deleteEmpty(btn) {
    btn.disabled = true;
    const id = Number(btn.dataset.accountId);
    const redraw = async () => { if (activePlatformDetail) renderPlatformAccounts(); if (activeQuery) await refresh(); };
    try {
      const { token } = await api("/accounts/" + id + "/empty-delete", { method: "POST" });
      const gone = activePlatformAccounts.find(x => x.id === id);
      const card = btn.closest(".access-account");
      activePlatformAccounts = activePlatformAccounts.filter(x => x.id !== id);
      if (activeQuery && card) card.remove();
      if (activePlatformDetail) renderPlatformAccounts();
      if (gone) refreshPlatformSummaryText(gone.platform);
      showUndo("Borrada", async () => {
        const { account } = await api("/accounts/restore", { method: "POST", body: JSON.stringify({ token }) });
        if (activePlatformDetail && String(account.platform).toUpperCase() === String(activePlatformDetail).toUpperCase()) activePlatformAccounts.push(account);
        await redraw();
        refreshPlatformSummaryText(account.platform);
      });
    } catch (err) { btn.disabled = false; alert(err.message); }
  }

  function wireEmptyRows(target) {
    target.querySelectorAll(".access-empty-reset").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const { account } = await api("/accounts/" + btn.dataset.accountId + "/empty-reset", { method: "POST" });
          const idx = activePlatformAccounts.findIndex(x => x.id === account.id);
          if (idx >= 0) activePlatformAccounts[idx] = account;
          renderPlatformAccounts();
          if (window.MP && MP.toast) MP.toast("↺ Vence en 30 días");
        } catch (err) { btn.disabled = false; alert(err.message); }
      });
    });
    target.querySelectorAll(".access-empty-del").forEach(btn => btn.addEventListener("click", () => deleteEmpty(btn)));
  }

  // Aviso «Borrada · Deshacer» de ~6 s (abajo, sobre la barra del celular).
  function showUndo(label, onUndo) {
    let host = document.getElementById("access-undo-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "access-undo-host";
      host.className = "access-undo-host";
      host.setAttribute("role", "status");
      host.setAttribute("aria-live", "polite");
      document.body.appendChild(host);
    }
    const item = document.createElement("div");
    item.className = "access-undo";
    item.innerHTML = `<span>🗑 ${escapeHtml(label)}</span><button type="button" class="access-undo-btn">Deshacer</button>`;
    host.appendChild(item);
    const timer = setTimeout(() => item.remove(), 6000);
    item.querySelector("button").addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      clearTimeout(timer);
      try { await onUndo(); item.remove(); if (window.MP && MP.toast) MP.toast("↩ Cuenta restaurada"); }
      catch (err) { item.remove(); alert(err.message); }
    });
  }

  function updateSortToggleLabel() {
    const btn = document.getElementById("access-platform-sort-toggle");
    if (!btn) return;
    btn.textContent = platformSortDir === "asc" ? "↓ Vencen primero" : "↑ Más nuevas primero";
  }

  // Qué tarjetas quedan abiertas/cerradas es independiente del orden —
  // se guarda en openPlatformAccountIds (no se infiere del DOM) para que
  // reordenar no las vuelva a abrir ni las cierre solas.
  function syncFocusBar() {
    const bar = document.getElementById("access-platform-focus");
    const tools = document.querySelector("#access-platform-detail .mp-toolbar-tools");
    const acc = focusAccountId != null ? activePlatformAccounts.find(a => a.id === focusAccountId) : null;
    if (focusAccountId != null && !acc && activePlatformAccounts.length) focusAccountId = null; // la cuenta ya no está
    bar.hidden = focusAccountId == null;
    if (tools) tools.hidden = focusAccountId != null;
    if (acc) document.getElementById("access-platform-focus-text").textContent = "Mostrando solo: " + acc.email;
  }

  function clearAccountFocus() {
    focusAccountId = null;
    renderPlatformAccounts();
    const top = document.getElementById("access-platform-detail");
    if (top) top.scrollIntoView({ block: "start" });
  }

  function renderPlatformAccounts() {
    const target = document.getElementById("access-platform-detail-accounts");
    syncFocusBar();
    updateEmptyToggleLabel();
    if (focusAccountId != null) {
      const only = activePlatformAccounts.filter(a => a.id === focusAccountId);
      target.innerHTML = only.map(a => renderAccountCard(a, { open: true })).join("");
      wireAccountCardEvents(target);
      return;
    }
    if (platformOnlyEmpty) {
      const rows = sortedPlatformAccounts().filter(isEmptyAccount);
      target.innerHTML = rows.length
        ? `<div class="access-empty-list">${rows.map(renderEmptyRow).join("")}</div>`
        : `<p class="feed-empty">No hay cuentas vacías en esta plataforma.</p>`;
      wireEmptyRows(target);
      return;
    }
    target.innerHTML = sortedPlatformAccounts()
      .map(a => renderAccountCard(a, { open: openPlatformAccountIds.has(String(a.id)) }))
      .join("");
    target.querySelectorAll(".access-account").forEach(details => {
      details.addEventListener("toggle", () => {
        const id = details.dataset.accountId;
        if (details.open) openPlatformAccountIds.add(id);
        else openPlatformAccountIds.delete(id);
      });
    });
    wireAccountCardEvents(target);
  }

  function togglePlatformSort() {
    platformSortDir = platformSortDir === "asc" ? "desc" : "asc";
    updateSortToggleLabel();
    renderPlatformAccounts();
  }

  function closePlatformDetail() {
    load();
  }

  // Funciona sobre openPlatformAccountIds (no sobre el DOM) para que también
  // valga con «Vacías» activo: al volver a la vista normal se respeta.
  function togglePlatformCompact() {
    const anyOpen = openPlatformAccountIds.size > 0;
    if (anyOpen) openPlatformAccountIds.clear();
    else activePlatformAccounts.forEach(a => openPlatformAccountIds.add(String(a.id)));
    document.getElementById("access-platform-detail-accounts").querySelectorAll(".access-account").forEach(d => { d.open = !anyOpen; });
    document.getElementById("access-platform-compact-toggle").textContent =
      anyOpen ? "⬜ Expandir todo" : "🗜 Compactar todo";
  }

  // Reemplaza en el DOM solo la tarjeta de esta cuenta, sin recargar todo
  // el acordeón — recargar todo cerraba las plataformas que el admin tenía
  // abiertas cada vez que asignaba un cliente, liberaba un perfil, etc.
  async function refreshAccountInPlace(accountId, platformHint) {
    const container = activeQuery
      ? document.getElementById("access-search-results")
      : document.getElementById("access-platform-detail-accounts");
    const el = container.querySelector(`.access-account[data-account-id="${accountId}"]`);
    if (!el) { await refresh(); return; }
    const wasOpen = el.open;

    const { account } = await api("/accounts/" + accountId);
    const idx = activePlatformAccounts.findIndex(x => x.id === account.id);
    if (idx >= 0) activePlatformAccounts[idx] = account; // que «Vacías» y el orden usen el dato nuevo
    const wrapper = document.createElement("div");
    wrapper.innerHTML = renderAccountCard(account, { open: wasOpen }).trim();
    const newEl = wrapper.firstElementChild;
    el.replaceWith(newEl);
    wireAccountCardEvents(newEl);

    refreshPlatformSummaryText(platformHint || account.platform);
  }

  // Actualiza solo la tarjeta de la plataforma en la grilla (stock/cuentas/
  // clientes) sin recargar ni cerrar el detalle que esté abierto.
  async function refreshPlatformSummaryText(platform) {
    try {
      const { platforms } = await api("/platforms");
      cachedPlatformSummaries = platforms;
      const info = platforms.find(p => p.platform === platform);
      if (!info) return;
      const card = document.querySelector(`.access-platform-card[data-platform="${CSS.escape(platform)}"]`);
      if (card) card.outerHTML = renderPlatformCard(info);
      const newCard = document.querySelector(`.access-platform-card[data-platform="${CSS.escape(platform)}"]`);
      if (newCard) newCard.addEventListener("click", () => openPlatformDetail(newCard.dataset.platform));
    } catch { /* no crítico */ }
  }

  // Cada cuenta es un <details> propio, cerrado por defecto — antes se
  // mostraban todas las tarjetas completas (con tabla y botones) de una
  // vez, y con varias cuentas por plataforma eso llenaba la pantalla de
  // scroll. Ahora solo se ve una línea resumen por cuenta hasta que se
  // abre la que interesa.
  // Renovar en dos pasos: "Renovar" solo marca pendiente de pago; recién
  // "Confirmar pago" suma los 30 días de verdad. Así queda registro de que
  // el cliente pagó antes de extender la cuenta, en vez de fiarse del clic.
  function renderRenewControls(account) {
    // Cerebro: renovar la cuenta es solo pagarle al proveedor (cada cliente
    // ya tiene su fecha).
    if (account.brain) {
      return `<button class="${account.brainAction === "renew" ? "btn-primary" : "btn-secondary"} btn-sm access-provider-renewed" data-account-id="${account.id}" title="Ya le pagué al proveedor: la cuenta suma 30 días">✅ Ya la renové</button>`;
    }
    if (account.renewalPendingAt) {
      return `
        <button class="btn-primary btn-sm access-renew-confirm" data-account-id="${account.id}">✅ Confirmar pago</button>
        <button class="btn-secondary btn-sm access-renew-cancel" data-account-id="${account.id}">✕ Cancelar</button>
      `;
    }
    return `<button class="btn-secondary btn-sm access-renew-account" data-account-id="${account.id}">🔄 Renovar</button>`;
  }

  // «👤 Cuenta completa» solo en cuentas con perfiles y todos libres
  // (ni clientes ni stock de mayorista).
  /** Cuenta completa: la plataforma se vende por perfiles, pero esta cuenta va entera a un cliente. */
  function isFullAccountCard(account) {
    if (account.hasProfiles) return false;
    const p = platformCatalog.find(x => String(x.platform).toUpperCase() === String(account.platform).toUpperCase());
    return !!(p && p.hasProfiles);
  }

  function canGiveFullAccount(account) {
    return account.hasProfiles && account.profiles.length > 0 &&
      account.profiles.every(p => !p.clientPhone && p.wholesalerId == null);
  }

  // «📅 30 días» (resetear fecha): solo si le quedan menos de 30 días — en
  // cuentas de varios meses acortaría el plan.
  function canResetExpiry(account) {
    return account.daysLeft == null || account.daysLeft < 30;
  }

  // «21/11» de un datetime de SQLite (UTC) en hora de Lima.
  function ddmmFromSql(ts) {
    const t = Date.parse(String(ts || "").replace(" ", "T") + "Z");
    if (!Number.isFinite(t)) return "";
    const d = new Date(t - 5 * 3600e3);
    return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0");
  }

  /** ¿El cliente ve su reemplazo? (usuario web / aviso leído / mayorista) */
  function seenText(seen) {
    if (!seen) return "";
    if (seen.wholesaler) return `<span class="access-replaced-seen ok">🏪 Lo ve su mayorista</span>`;
    const web = seen.web
      ? `<span class="access-replaced-seen ok">👁 Lo ve en «Mis cuentas»</span>`
      : `<span class="access-replaced-seen warn" title="Este celular no tiene usuario en liordark.com">⚠️ Sin usuario web: no lo ve en «Mis cuentas»</span>`;
    const read = seen.read === true ? `<span class="access-replaced-seen ok">🔔 Aviso leído</span>`
      : seen.read === false ? `<span class="access-replaced-seen">🔔 Aviso sin leer</span>` : "";
    return web + read;
  }

  function replacedTag(by, from, at, seen) {
    const label = by === "cerebro" ? "🔀 Movido por el cerebro" : "🔄 Reemplazo";
    return `<div class="access-replaced"><span class="access-replaced-main">${label}${from ? ` · antes: <b>${escapeHtml(from)}</b>` : ""}${at ? " · " + ddmmFromSql(at) : ""}</span>${seenText(seen)}</div>`;
  }

  /** Reemplazos «en uso» que apuntan a esta cuenta (no ocupan perfil). */
  function renderOverrides(account) {
    const list = account.overrides || [];
    if (!list.length) return "";
    return `
      <div class="access-overrides">
        <div class="access-overrides-title">🔄 Reemplazos «en uso» en esta cuenta <span class="badge">${list.length}</span>
          <span class="text-muted">— no ocupan perfil; comparten uno ya usado</span></div>
        <ul>${list.map(o => `
          <li><b>${escapeHtml(o.clientPhone)}</b>${o.wholesalerId != null ? " 🏪" : ""}${o.profileName ? ` · ${escapeHtml(o.profileName)}` : ""}
            · desde ${ddmmFromSql(o.createdAt)}${o.expiresAt ? ` · vence ${fmtDateLong(o.expiresAt)}` : ""}
            ${o.replacedFrom ? `<div class="access-replaced-main">antes: <b>${escapeHtml(o.replacedFrom)}</b></div>` : ""}
            <div>${seenText(o.seen)}</div></li>`).join("")}</ul>
      </div>`;
  }

  /** Clientes de la tienda en esta cuenta (los de mayoristas los atiende su mayorista). */
  const msgPeople = (account) => account.profiles.filter(p => p.clientPhone && p.wholesalerId == null)
    .map(p => ({ phone: p.clientPhone, profile: account.hasProfiles ? p.profileName || "Perfil " + p.slotNumber : "" }));

  function renderAccountCard(account, opts) {
    const open = !!(opts && opts.open);
    // 🔗 Las filas compartidas (pocos días) van debajo de su perfil anfitrión y no cuentan en «N/M ocupado(s)».
    const ownProfiles = account.profiles.filter(p => !p.sharedOf);
    const sharedProfiles = account.profiles.filter(p => p.sharedOf);
    const rows = ownProfiles.map(p => renderProfileRow(account, p) + sharedProfiles.filter(s => s.sharedOf === p.id).map(s => renderProfileRow(account, s)).join("")).join("")
      + sharedProfiles.filter(s => !ownProfiles.some(p => p.id === s.sharedOf)).map(s => renderProfileRow(account, s)).join("");
    const occupiedCount = ownProfiles.filter(p => p.clientPhone).length;
    const accountAttr = JSON.stringify(account).replace(/"/g, "&quot;");
    const occupancyLabel = account.hasProfiles
      ? `${occupiedCount}/${ownProfiles.length} ocupado(s)`
      : (occupiedCount > 0 ? "🔒 Ocupada" : "🟢 Libre");

    return `
      <details class="access-account${isFullAccountCard(account) ? " is-full-account" : ""}" data-account-id="${account.id}" data-email="${escapeHtml(account.email)}" data-platform="${escapeHtml(account.platform)}"${open ? " open" : ""}>
        <summary class="access-account-summary">
          <span class="access-account-summary-email">📧 ${escapeHtml(account.email)}<button type="button" class="icon-btn-sm access-copy-email" data-email="${escapeHtml(account.email)}" title="Copiar correo">📋</button></span>
          <span class="access-account-meta">
            <span class="access-acc-provider">${account.provider ? `🏷 ${escapeHtml(account.provider)}` : ""}</span>
            <span class="access-acc-status"><span class="badge access-badge-${STATUS_CLASS[account.status]}">${STATUS_LABEL[account.status]}</span></span>
            <span class="access-acc-date"><span>${account.brain ? "Proveedor: " : ""}${fmtDateLong(account.expiresAt)}</span><i> · </i><b>${daysLabel(account.status, account.daysLeft)}</b></span>
            <span class="access-occupancy">${occupancyLabel}</span>
            <span class="access-sale-toggle" role="group" aria-label="Venta de esta cuenta">
              <button type="button" class="access-sale-btn${account.salePaused ? " is-on" : ""}" data-account-id="${account.id}" data-paused="1" title="Parar la venta: esta cuenta deja de ofrecerse (sus clientes siguen igual)">⏸</button>
              <button type="button" class="access-sale-btn${account.salePaused ? "" : " is-on"}" data-account-id="${account.id}" data-paused="0" title="Seguir vendiendo esta cuenta">▶</button>
            </span>
            <span class="access-acc-tags">
              ${isFullAccountCard(account) ? `<span class="badge access-badge-full" title="Cuenta entera para un solo cliente">👤 Cuenta completa</span>` : ""}
              ${account.renewalPendingAt ? `<span class="badge access-badge-pending" title="Renovar: pendiente de pago">⏳ Pendiente de pago</span>` : ""}
              ${account.salePaused ? `<span class="badge access-badge-paused" title="No se ofrece en la tienda, el bot ni a mayoristas. Solo queda en el panel.">⏸ Venta en pausa</span>` : ""}
              ${account.brain ? planTags(account) : ""}
              ${account.brain && account.brainAction === "renew" ? `<span class="badge access-badge-renew" title="El cerebro necesita esta cuenta: renuévala con el proveedor">🔁 Renovar</span>` : ""}
              ${account.brain && account.brainAction === "drop" ? `<span class="badge access-badge-drop" title="El cerebro movió a sus clientes: déjala vencer">⏹ Dejar vencer</span>` : ""}
              ${account.pinMode ? `<span class="badge access-badge-pin" title="Perfiles con PIN">🔒 PIN</span>` : ""}
            </span>
          </span>
          <span class="access-account-summary-actions">
            <button type="button" class="btn-secondary btn-sm access-open-code" data-account-id="${account.id}" data-platform="${escapeHtml(account.platform)}" data-email="${escapeHtml(account.email)}" title="Ver el código de este correo">🔢 Código</button>
            <button type="button" class="btn-secondary btn-sm access-provider-support" data-account="${accountAttr}" title="Pedir soporte al proveedor por WhatsApp">🔑 Soporte</button>
            ${canResetExpiry(account) ? `<button type="button" class="btn-secondary btn-sm access-reset-expiry" data-account-id="${account.id}" data-clients="${occupiedCount}" title="Resetear fecha: que venza en 30 días desde hoy">📅 30 días</button>` : ""}
            ${account.canDelete ? `<button type="button" class="btn-secondary btn-sm access-trash" data-account-id="${account.id}" title="Borrar esta cuenta vacía (puedes deshacer unos segundos)" aria-label="Borrar cuenta">🗑</button>` : ""}
            <button type="button" class="btn-secondary btn-sm access-duplicate" data-account-id="${account.id}" title="Crear otra cuenta igual, con todos los perfiles libres">⧉ Duplicar</button>
            <button type="button" class="btn-secondary btn-sm access-provider-renew-request" data-account="${accountAttr}" title="Pedir al proveedor que renueve esta cuenta">🔁 Renovar proveedor</button>
          </span>
        </summary>
        <div class="access-account-body">
          <div class="access-account-head">
            <div class="access-account-info">
              <div class="access-account-email">
                🔑 <span class="access-pw-mask">••••••••</span>
                <span class="access-pw-real" hidden>${escapeHtml(account.password)}</span>
                <button class="icon-btn-sm access-toggle-pw" title="Mostrar/ocultar contraseña">👁</button>
              </div>
            </div>
            <div class="access-account-actions">
              ${msgPeople(account).length ? `<button class="btn-secondary btn-sm access-message" data-msg="${escapeHtml(JSON.stringify({ platform: account.platform, people: msgPeople(account) }))}" title="Escribirles por correo o WhatsApp a los clientes de esta cuenta" aria-label="Mensaje a sus clientes">📣</button>` : ""}
              <button class="btn-secondary btn-sm access-copy-account" data-account="${accountAttr}">📋 Copiar datos</button>
              <button class="btn-secondary btn-sm access-copy-credentials" data-account="${accountAttr}">📋 Copiar cuenta</button>
              ${renderRenewControls(account)}
              ${canGiveFullAccount(account) ? `<button class="btn-secondary btn-sm access-full-client" data-account-id="${account.id}" title="Dar la cuenta entera (todos los perfiles) a un cliente">👤 Cuenta completa</button>` : ""}
              ${account.hasProfiles ? `<button class="btn-secondary btn-sm access-pin-mode" data-account-id="${account.id}" data-on="${account.pinMode ? 1 : 0}" title="Cada perfil con su PIN: el cliente solo entra al suyo">${account.pinMode ? "🔓 Quitar PIN" : "🔒 Perfiles con PIN"}</button>` : ""}
              ${account.chatgptGroup ? `<button class="btn-secondary btn-sm access-replace-all" data-account-id="${account.id}" title="La cuenta cayó: cambia el correo y la contraseña de todas las cuentas con este mismo correo">🔁 Reemplazar en todas (${account.chatgptGroup})</button>` : ""}
              ${account.profiles.some(p => p.clientPhone) || (account.overrides || []).length ? `<button class="btn-secondary btn-sm access-transfer" data-account-id="${account.id}" title="La cuenta cayó: pasa a todos sus clientes a otra cuenta libre">🚚 Traspasar cuenta</button>` : ""}
              <button class="btn-secondary btn-sm access-edit-account" data-account-id="${account.id}">✏️ Editar cuenta</button>
              <button class="btn-secondary btn-sm access-delete-account" data-account-id="${account.id}">🗑 Eliminar cuenta</button>
            </div>
          </div>
          ${account.hasProfiles && account.pinMode ? renderPinBar(account) : ""}
          ${renderOverrides(account)}
          <table class="access-table">
            <thead><tr>${account.hasProfiles ? "<th>Perfil</th>" : ""}<th>Teléfono</th><th title="¿Confirmó que renueva?">Renueva</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          ${account.hasProfiles && account.removedProfiles ? `<div class="access-removed-slots">✕ ${account.removedProfiles === 1 ? "1 perfil quitado" : account.removedProfiles + " perfiles quitados"} · no se ${account.removedProfiles === 1 ? "vende" : "venden"}
            <button type="button" class="row-action" data-act="restore-slot" data-ctx="${JSON.stringify({ accountId: account.id }).replace(/"/g, "&quot;")}">➕ Devolver</button></div>` : ""}
        </div>
      </details>
    `;
  }

  // Marcador de renovación — informativo, no toca el vencimiento. Cicla
  // sin marcar → renueva → no renueva → sin marcar, con un solo botón
  // chico para no ensuciar la fila.
  const RENEWAL_ICON = { "": "➖", yes: "✅", no: "❌" };
  const RENEWAL_NEXT = { "": "yes", yes: "no", no: "" };
  const RENEWAL_TITLE = { "": "Marcar si renueva", yes: "Renueva — clic para marcar que no", no: "No renueva — clic para dejar sin marcar" };

  function renderRenewalButton(p) {
    const status = p.renewalStatus || "";
    return `<button class="row-renewal renewal-${status || "unset"}" data-profile-id="${p.id}" data-status="${status}" title="${RENEWAL_TITLE[status]}">${RENEWAL_ICON[status]}</button>`;
  }

  function renderProfileRow(account, p) {
    const occupied       = !!p.clientPhone;
    // wholesalerId != null = ya es stock de un mayorista (ver
    // assignProfilesToWholesaler) — no se vende como retail aunque esté
    // "libre" de cliente todavía.
    const wholesaleOwned = p.wholesalerId != null;
    const ctx = JSON.stringify(profileCtx(account, p)).replace(/"/g, "&quot;");

    const pinBtn = account.pinMode ? `<button class="row-action" data-act="pin" data-ctx="${ctx}" title="Poner o cambiar el PIN de este perfil">🔐${p.pin ? "" : " PIN"}</button>` : "";
    const canRemove = account.hasProfiles && account.profiles.filter(x => !x.sharedOf).length > 1;
    const removeBtn = `<button class="row-action" data-act="remove-slot" data-mp-stay data-ctx="${ctx}" title="La cuenta no permite este perfil: quitarlo para que no se venda">✕ Quitar</button>`;
    let actions;
    if (!occupied && !wholesaleOwned && p.pinResetPending) {
      // Aviso opcional: el cliente anterior conoce el PIN. El admin decide.
      actions = `
        <button class="row-action row-action-warn" data-act="pin" data-ctx="${ctx}" title="El cliente anterior conoce el PIN: si quieres, ponle uno nuevo (y cierra sus dispositivos)">🔐 PIN nuevo</button>
        <button class="row-action" data-act="pin-keep" data-ctx="${ctx}" title="Dejar el mismo PIN">Dejar igual</button>
        <button class="row-action" data-act="edit" data-ctx="${ctx}" title="Asignar cliente">➕ Asignar</button>
        ${canRemove ? removeBtn : ""}
      `;
    } else if (occupied) {
      actions = `
        ${pinBtn}
        <button class="row-action" data-act="send" data-ctx="${ctx}" title="Enviar cuenta">📧</button>
        ${wholesaleOwned ? "" : `<button class="row-action" data-act="message" data-ctx="${ctx}" title="Mensaje o advertencia">📣</button>`}
        ${account.codeSource && !wholesaleOwned ? `<button class="row-action" data-act="codes-link" data-ctx="${ctx}" title="Enviarle su bandeja de códigos (dura toda su suscripción)">🔢</button>` : ""}
        <button class="row-action" data-act="renew-manual" data-ctx="${ctx}" title="Reno-manual — armar mensaje de renovación por WhatsApp">💬</button>
        <button class="row-action" data-act="replace" data-ctx="${ctx}" title="Cambiar a otra cuenta (nueva o en uso)">🔄</button>
        <button class="row-action" data-act="edit" data-ctx="${ctx}" title="Cambiar teléfono">✏️</button>
        <button class="row-action" data-act="release" data-ctx="${ctx}" title="Liberar perfil">🗑</button>
      `;
    } else if (wholesaleOwned) {
      actions = `${pinBtn}<span class="profile-wholesale-tag">🏪 Stock mayorista</span>`;
    } else {
      // Libre: también se le puede poner el PIN antes de venderlo.
      actions = `${pinBtn}<button class="row-action" data-act="edit" data-ctx="${ctx}" title="Asignar cliente">➕ Asignar</button>${canRemove ? removeBtn : ""}`;
    }

    const cells = [];
    const pinTxt = account.pinMode && p.pin ? ` <span class="access-pin">🔐 ${escapeHtml(p.pin)}</span>` : "";
    if (account.hasProfiles) {
      const nm = p.profileName || ("Perfil " + p.slotNumber);
      const until = p.clientExpiresAt ? " · hasta " + p.clientExpiresAt.slice(8, 10) + "/" + p.clientExpiresAt.slice(5, 7) : "";
      cells.push(p.sharedOf
        ? `<td><span class="access-shared-tag" title="Le quedan pocos días: comparte este perfil hasta que termine su suscripción. Al vencer, la fila desaparece.">🔗 Compartido con ${escapeHtml(nm)}${until}</span>${pinTxt}</td>`
        : `<td>${escapeHtml(nm)}${pinTxt}</td>`);
    }
    // Cerebro: debajo del celular, la fecha propia del cliente y su plan.
    let clientCell = occupied ? escapeHtml(p.clientPhone) : `<span class="text-muted">${p.pinResetPending && account.pinMode ? "Libre · ¿cambiar PIN?" : "Libre"}</span>`;
    if (occupied && account.brain && p.clientExpiresAt) {
      const left = daysBetweenToday(p.clientExpiresAt);
      clientCell += `<div class="access-client-date${left <= 3 ? " soon" : ""}">vence ${fmtDateLong(p.clientExpiresAt)} · ${left}d · ${planLabel(p.planMonths)}</div>`;
    }
    // 🔄 De qué cuenta viene (reemplazo o movido por el cerebro) y si el cliente lo ve.
    if (occupied && p.replacedAt) clientCell += replacedTag(p.replacedBy, p.replacedFrom, p.replacedAt, p.replacedSeen);
    cells.push(`<td>${clientCell}${!account.hasProfiles ? pinTxt : ""}</td>`);
    cells.push(`<td>${occupied ? (account.brain ? `<button class="row-action" data-act="extend" data-ctx="${ctx}" title="Renovación cobrada a mano: sumar días a este cliente">➕30</button>` : renderRenewalButton(p)) + `<button class="row-action" data-act="fix-time" data-ctx="${ctx}" title="Corregir sus meses o su fecha (si le pusiste de más o de menos)">📅</button>` : ""}</td>`);
    cells.push(`<td class="access-row-actions">${actions}</td>`);

    const rowClass = p.sharedOf ? ` class="access-shared-row"` : wholesaleOwned ? ` class="profile-row-wholesale"` : "";
    // Arrastrar a otra cuenta (ver mover.js): filas con cliente = se toman; libres = destino.
    const attr = o => escapeHtml(JSON.stringify(o)).replace(/"/g, "&quot;");
    const mv = occupied
      ? ` data-mv="${attr({ id: p.id, clientPhone: p.clientPhone, profileName: account.hasProfiles ? p.profileName || "Perfil " + p.slotNumber : "Cuenta completa", email: account.email, expiresAt: p.clientExpiresAt || account.expiresAt, renews: p.renewalStatus === "yes" })}"`
      : !wholesaleOwned ? ` data-mv-free="${escapeHtml(account.hasProfiles ? p.profileName || "Perfil " + p.slotNumber : "Cuenta completa")}"${account.pinMode && p.pinResetPending ? ` data-mv-pin="1"` : ""}` : "";
    return `<tr data-profile-id="${p.id}"${mv}${rowClass}>${cells.join("")}</tr>`;
  }

  function wireAccountCardEvents(target) {
    target.querySelectorAll(".access-toggle-pw").forEach(btn => {
      btn.addEventListener("click", () => {
        const cell = btn.closest(".access-account-email");
        const mask = cell.querySelector(".access-pw-mask");
        const real = cell.querySelector(".access-pw-real");
        const showing = !real.hidden;
        real.hidden = showing;
        mask.hidden = !showing;
        btn.textContent = showing ? "👁" : "🙈";
      });
    });

    target.querySelectorAll(".row-renewal").forEach(btn => {
      btn.addEventListener("click", async () => {
        const next = RENEWAL_NEXT[btn.dataset.status || ""];
        await api("/profiles/" + btn.dataset.profileId + "/renewal", { method: "POST", body: JSON.stringify({ status: next }) });
        btn.dataset.status = next;
        btn.className = "row-renewal renewal-" + (next || "unset");
        btn.title = RENEWAL_TITLE[next];
        btn.textContent = RENEWAL_ICON[next];
      });
    });

    target.querySelectorAll(".access-copy-account").forEach(btn => {
      btn.addEventListener("click", () => copyAccountData(btn, JSON.parse(btn.dataset.account.replace(/&quot;/g, '"'))));
    });

    target.querySelectorAll(".access-copy-credentials").forEach(btn => {
      btn.addEventListener("click", () => copyAccountCredentials(btn, JSON.parse(btn.dataset.account.replace(/&quot;/g, '"'))));
    });

    // Soporte / renovación con proveedor / código / copiar correo viven en
    // el <summary>, que no se cierra al compactar — sin preventDefault, el
    // clic en el botón también abriría/cerraría la tarjeta.
    // ⏸ / ▶ Venta (vive en el <summary>: sin abrir/cerrar la tarjeta).
    target.querySelectorAll(".access-sale-btn").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const paused = btn.dataset.paused === "1";
        if (btn.classList.contains("is-on")) return;
        if (paused && !confirm("¿Parar la venta de esta cuenta?\n\nDeja de ofrecerse en la tienda, el bot, a mayoristas y en «Agregar cliente», y el cerebro no mueve clientes a ella. Sus clientes actuales siguen igual.")) return;
        btn.disabled = true;
        try {
          await api("/accounts/" + btn.dataset.accountId + "/sale", { method: "POST", body: JSON.stringify({ paused }) });
          await refreshAccountInPlace(Number(btn.dataset.accountId));
          if (window.MP && MP.toast) MP.toast(paused ? "⏸ Venta en pausa" : "▶ Se vuelve a vender");
        } catch (err) { btn.disabled = false; alert(err.message); }
      });
    });

    target.querySelectorAll(".access-copy-email").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        copyToClipboard(btn, btn.dataset.email, "✅");
      });
    });

    target.querySelectorAll(".access-transfer").forEach(btn => btn.addEventListener("click", () => window.LiordarkTransfer.open(Number(btn.dataset.accountId))));
    target.querySelectorAll(".access-message").forEach(btn => btn.addEventListener("click", () => window.LiordarkMessage.open(JSON.parse(btn.dataset.msg))));

    target.querySelectorAll(".access-open-code").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openCodePopup(btn);
      });
    });

    target.querySelectorAll(".access-provider-support").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const account = JSON.parse(btn.dataset.account.replace(/&quot;/g, '"'));
        await loadProviderCatalog();
        if (!account.provider) {
          alert("Esta cuenta no tiene proveedor asignado. Edítala y elige uno primero.");
          return;
        }
        const phone = providerWhatsapp(account.provider);
        if (!phone) {
          alert(`No hay WhatsApp guardado para "${account.provider}". Agrégalo en Configuración > Proveedores.`);
          return;
        }
        const msg = providerSupportText(account);
        window.open(waLink(phone, msg), "_blank");
      });
    });

    target.querySelectorAll(".access-trash").forEach(btn => btn.addEventListener("click", (e) => { e.preventDefault(); deleteEmpty(btn); }));

    target.querySelectorAll(".access-reset-expiry").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const clients = Number(btn.dataset.clients) || 0;
        if (clients > 0 && !confirm(`Esta cuenta tiene ${clients} cliente(s): su vencimiento también pasará a 30 días desde hoy. ¿Seguir?`)) return;
        btn.disabled = true;
        try {
          await api("/accounts/" + btn.dataset.accountId + "/reset-expiry", { method: "POST" });
          await refreshAccountInPlace(Number(btn.dataset.accountId));
          if (window.MP && MP.toast) MP.toast("📅 Vence en 30 días");
        } catch (err) {
          btn.disabled = false;
          alert(err.message);
        }
      });
    });

    target.querySelectorAll(".access-duplicate").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!confirm("¿Duplicar esta cuenta? Se crea otra igual con todos los perfiles libres.")) return;
        const el = btn.closest(".access-account");
        try {
          const { account } = await api("/accounts/" + btn.dataset.accountId + "/duplicate", { method: "POST" });
          const wrapper = document.createElement("div");
          wrapper.innerHTML = renderAccountCard(account, { open: false }).trim();
          const newEl = wrapper.firstElementChild;
          if (el) { el.after(newEl); wireAccountCardEvents(newEl); } else await refresh();
          refreshPlatformSummaryText(account.platform);
          if (window.MP && MP.toast) MP.toast("⧉ Cuenta duplicada");
        } catch (err) {
          alert(err.message);
        }
      });
    });

    target.querySelectorAll(".access-provider-renew-request").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const account = JSON.parse(btn.dataset.account.replace(/&quot;/g, '"'));
        await loadProviderCatalog();
        if (!account.provider) {
          alert("Esta cuenta no tiene proveedor asignado. Edítala y elige uno primero.");
          return;
        }
        const phone = providerWhatsapp(account.provider);
        if (!phone) {
          alert(`No hay WhatsApp guardado para "${account.provider}". Agrégalo en Configuración > Proveedores.`);
          return;
        }
        const msg = `Hola! Necesito que renueves esta cuenta de *${account.platform}*.\n📧 Correo: ${account.email}\n🔑 Contraseña: ${account.password}`;
        window.open(waLink(phone, msg), "_blank");
      });
    });

    target.querySelectorAll(".access-renew-account").forEach(btn => {
      btn.addEventListener("click", async () => {
        const accountId = Number(btn.dataset.accountId);
        await api("/accounts/" + accountId + "/renewal-pending", { method: "POST" });
        refreshAccountInPlace(accountId);
      });
    });

    target.querySelectorAll(".access-renew-confirm").forEach(btn => {
      btn.addEventListener("click", async () => {
        const accountId = Number(btn.dataset.accountId);
        await api("/accounts/" + accountId + "/renew", { method: "POST" });
        refreshAccountInPlace(accountId);
      });
    });

    target.querySelectorAll(".access-renew-cancel").forEach(btn => {
      btn.addEventListener("click", async () => {
        const accountId = Number(btn.dataset.accountId);
        await api("/accounts/" + accountId + "/renewal-pending/cancel", { method: "POST" });
        refreshAccountInPlace(accountId);
      });
    });

    target.querySelectorAll(".access-provider-renewed").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!confirm("¿Ya le pagaste al proveedor? La cuenta suma 30 días (los clientes conservan su fecha).")) return;
        btn.disabled = true;
        try {
          await api("/accounts/" + btn.dataset.accountId + "/provider-renewed", { method: "POST" });
          refreshAccountInPlace(Number(btn.dataset.accountId));
          if (window.MP && MP.toast) MP.toast("✅ Cuenta renovada con el proveedor");
        } catch (err) { btn.disabled = false; alert(err.message); }
      });
    });

    target.querySelectorAll(".access-pins-row").forEach(btn => btn.addEventListener("click", () => pinsInRow(btn)));
    target.querySelectorAll(".access-pins-gen").forEach(btn => btn.addEventListener("click", () => pinsGenerate(btn)));

    target.querySelectorAll(".access-pin-mode").forEach(btn => {
      btn.addEventListener("click", async () => {
        const on = btn.dataset.on !== "1";
        const accountId = Number(btn.dataset.accountId);
        if (on && !confirm("Perfiles con PIN: cada cliente recibe el PIN de su perfil.\n\nDespués usa «🔢 Poner en fila» (escribes todos los PIN de una vez) o «🎲 Generar PIN».")) return;
        if (!on && !confirm("¿Quitar los PIN de esta cuenta? Los clientes dejan de ver su PIN.")) return;
        try {
          await api("/accounts/" + accountId + "/pin-mode", { method: "POST", body: JSON.stringify({ on }) });
          refreshAccountInPlace(accountId);
        } catch (err) { alert(err.message); }
      });
    });

    target.querySelectorAll(".access-full-client").forEach(btn => {
      btn.addEventListener("click", () => openFullClientModal(Number(btn.dataset.accountId)));
    });
    target.querySelectorAll(".access-replace-all").forEach(btn => {
      btn.addEventListener("click", () => openReplaceAllModal(Number(btn.dataset.accountId)));
    });

    target.querySelectorAll(".access-edit-account").forEach(btn => {
      btn.addEventListener("click", () => openEditModal(Number(btn.dataset.accountId)));
    });
    target.querySelectorAll(".access-delete-account").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!confirm("¿Eliminar esta cuenta y todos sus perfiles? Esta acción no se puede deshacer.")) return;
        const el = btn.closest(".access-account");
        const platform = el?.dataset.platform;
        await api("/accounts/" + btn.dataset.accountId, { method: "DELETE" });
        // Se quita solo esa tarjeta del DOM — recargar todo el acordeón
        // lo cerraba de nuevo, igual que pasaba con las otras acciones.
        el?.remove();
        if (platform) refreshPlatformSummaryText(platform);
      });
    });

    target.querySelectorAll(".row-action").forEach(btn => {
      btn.addEventListener("click", () => handleRowAction(btn.dataset.act, JSON.parse(btn.dataset.ctx.replace(/&quot;/g, '"'))));
    });
  }

  // "🔢 Código" — abre Códigos buscando ese correo. Si Códigos trae su
  // propio atajo (LiordarkCodes.openFor), se usa ese; si no, se cambia a
  // la vista y se usa el buscador por correo que ya existe ahí.
  // Desde Cuentas: ventana emergente con el código (misma consulta del visor),
  // sin salir de la vista. Cerrar con ✕, Esc o tocando fuera; «Copiar» el código.
  function openCodePopup(btn) {
    const id = Number(btn.dataset.accountId);
    if (window.LiordarkCodeViewer && id) {
      window.LiordarkCodeViewer.open({ id, platform: btn.dataset.platform || "", email: btn.dataset.email }, { modal: true });
      return;
    }
    openCodesFor(btn.dataset.email);
  }

  function openCodesFor(email) {
    if (window.LiordarkCodes && typeof window.LiordarkCodes.openFor === "function") {
      window.LiordarkCodes.openFor(email);
      return;
    }
    document.querySelector('.tab-btn[data-view="codes"]')?.click();
    document.querySelector('.cx-tab[data-cx-tab="accounts"]')?.click();
    const form  = document.getElementById("codes-search-form");
    const input = document.getElementById("codes-search-email");
    if (!form || !input) return;
    input.value = email;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }

  function handleRowAction(act, ctx) {
    if (act === "codes-link")   return window.LiordarkCodeViewer.share({ id: ctx.accountId, platform: ctx.platform, email: ctx.email, clientPhone: ctx.clientPhone });
    if (act === "message")      return window.LiordarkMessage.open({ platform: ctx.platform, people: [{ phone: ctx.clientPhone, profile: ctx.profileName }] });
    if (act === "send")         return sendEntrega(ctx.clientPhone, ctx, { profileId: ctx.id });
    if (act === "renew-manual") return sendRenewalManual(ctx);
    if (act === "edit")         return openProfileModal(ctx);
    if (act === "release")      return releaseProfile(ctx);
    if (act === "replace")      return openReplaceAccount(ctx.id, ctx.platform, ctx.email, ctx.clientPhone);
    if (act === "pin")          return setProfilePin(ctx);
    if (act === "remove-slot")  return changeSlots(ctx, "/profiles/" + ctx.id + "/remove", "✕ Perfil quitado: ya no se vende");
    if (act === "restore-slot") return changeSlots(ctx, "/accounts/" + ctx.accountId + "/restore-profile", "➕ Perfil devuelto: ya se puede vender");
    if (act === "pin-keep")     return keepProfilePin(ctx);
    if (act === "extend")       return extendClient(ctx);
    if (act === "fix-time")     return window.LiordarkClientTime.open(ctx.id, () => refreshAccountInPlace(ctx.accountId));
  }

  let slotBusy = false;
  async function changeSlots(ctx, url, done) {
    if (slotBusy) return; // doble toque: no quitar dos
    slotBusy = true;
    try {
      await api(url, { method: "POST" });
      if (window.MP && MP.toast) MP.toast(done);
    } catch (err) { alert(err.message); }
    finally { slotBusy = false; }
    await refreshAccountInPlace(ctx.accountId);
  }

  async function setProfilePin(ctx) {
    const pin = prompt(`PIN del perfil ${ctx.profileName || ""} (${ctx.platform}) — ${pinLen(ctx.platform) === 5 ? "5 números" : "4 números"}.\n\nSi cambió de dueño: cierra sesión en sus dispositivos y borra su historial antes.`, ctx.pin || "");
    if (pin === null) return;
    try {
      await api("/profiles/" + ctx.id + "/pin", { method: "POST", body: JSON.stringify({ pin: pin.trim() }) });
      refreshAccountInPlace(ctx.accountId);
    } catch (err) { alert(err.message); }
  }

  // ── PIN de todos los perfiles de una cuenta ──
  // Prime Video: 5 números; las demás: 4 (a mano se aceptan 4 a 6).
  function pinLen(platform) { return /amazon|prime/i.test(String(platform || "")) ? 5 : 4; }

  function renderPinBar(account) {
    const profiles = [...(account.profiles || [])].filter(p => !p.sharedOf).sort((a, b) => a.slotNumber - b.slotNumber);
    const missing = profiles.filter(p => !p.pin).length;
    const pins = profiles.map(p => p.pin || "-").join(" ");
    const data = `data-account-id="${account.id}" data-count="${profiles.length}" data-missing="${missing}" data-len="${pinLen(account.platform)}" data-pins="${escapeHtml(pins)}"`;
    return `
      <div class="access-pin-bar">
        <span class="access-pin-bar-label">🔒 PIN de perfiles${missing ? ` · <b>${missing} sin PIN</b>` : " · todos listos"}</span>
        <button type="button" class="btn-secondary btn-sm access-pins-row" ${data} title="Escribe todos los PIN en orden y se ponen al tiro">🔢 Poner en fila</button>
        <button type="button" class="btn-secondary btn-sm access-pins-gen" ${data} title="PIN al azar de ${pinLen(account.platform)} números">🎲 Generar PIN</button>
      </div>`;
  }

  // Lista para copiar y ponerlos en la app de la plataforma.
  async function showPinsResult(profiles, changed) {
    const list = profiles.map(p => `${p.name}: ${p.pin || "—"}`).join("\n");
    try { await navigator.clipboard.writeText(list); } catch { /* sin portapapeles */ }
    alert(`✅ ${changed} PIN guardado(s). Ponlos también en la app de la plataforma (ya están copiados):\n\n${list}`);
  }

  async function pinsInRow(btn) {
    const len = Number(btn.dataset.len);
    const raw = prompt(
      `Escribe los PIN en orden (Perfil 1, Perfil 2, …), separados por espacio o coma.\n` +
      `«-» = dejar ese perfil igual · ${len === 5 ? "Prime Video: 5 números" : "4 números"}.`,
      btn.dataset.pins || "");
    if (raw === null) return;
    const pins = raw.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
    if (!pins.length) return;
    btn.disabled = true;
    try {
      const r = await api("/accounts/" + btn.dataset.accountId + "/pins", { method: "POST", body: JSON.stringify({ pins }) });
      await refreshAccountInPlace(Number(btn.dataset.accountId));
      await showPinsResult(r.profiles, r.changed);
    } catch (err) { btn.disabled = false; alert(err.message); }
  }

  async function pinsGenerate(btn) {
    const len = Number(btn.dataset.len), missing = Number(btn.dataset.missing), count = Number(btn.dataset.count);
    let generate = "empty";
    if (missing === 0) {
      if (!confirm(`Todos los perfiles ya tienen PIN. ¿Generar PIN nuevos de ${len} números para los ${count}?\n\nA los clientes les llega su PIN nuevo por la campanita; cámbialos también en la app.`)) return;
      generate = "all";
    } else if (!confirm(`¿Generar PIN de ${len} números para los ${missing} perfil(es) sin PIN?`)) return;
    btn.disabled = true;
    try {
      const r = await api("/accounts/" + btn.dataset.accountId + "/pins", { method: "POST", body: JSON.stringify({ generate }) });
      await refreshAccountInPlace(Number(btn.dataset.accountId));
      await showPinsResult(r.profiles, r.changed);
    } catch (err) { btn.disabled = false; alert(err.message); }
  }

  async function keepProfilePin(ctx) {
    try {
      await api("/profiles/" + ctx.id + "/pin", { method: "POST", body: JSON.stringify({ keep: true }) });
      refreshAccountInPlace(ctx.accountId);
    } catch (err) { alert(err.message); }
  }

  async function extendClient(ctx) {
    const raw = prompt(`Renovación cobrada a mano — ¿cuántos días sumarle a ${ctx.clientPhone}?\nVence hoy: ${ctx.expiresAt || "—"}`, "30");
    if (raw === null) return;
    const days = Number(raw);
    if (!Number.isFinite(days) || days <= 0) { alert("Escribe un número de días."); return; }
    try {
      const r = await api("/profiles/" + ctx.id + "/client-date", { method: "POST", body: JSON.stringify({ addDays: days }) });
      refreshAccountInPlace(ctx.accountId);
      if (window.MP && MP.toast) MP.toast("✅ Vence " + r.expiresAt);
    } catch (err) { alert(err.message); }
  }

  // 🔄 Cambiar cuenta: si se cae una cuenta, el cliente pasa a otra nueva
  // (perfil libre) o a una en uso (temporal). Le llega el aviso a su
  // campanita y queda el mensaje listo para WhatsApp.
  function openReplaceAccount(profileId, platform, email, clientPhone) {
    if (!window.LiordarkReplace) { alert("No se pudo abrir el cambio de cuenta. Recarga la página."); return; }
    window.LiordarkReplace.open({
      info: `${platform} · ${email} · cliente ${String(clientPhone || "").replace(/\D/g, "").slice(-9)}`,
      phone: clientPhone,
      optionsUrl: `/api/access/profiles/${profileId}/replace-options`,
      replaceUrl: `/api/access/profiles/${profileId}/replace`,
      after: () => { refresh(); },
    });
  }

  // Botón 💬 Reno-manual — abre el modal del LINK DE PAGO: junta todas
  // las cuentas por vencer del cliente en un solo link (liordark.com/
  // renovar.html?pack=…) con el total; el cliente paga con Yape y se
  // confirma solo (ver renewal-pay-links.repository.ts). WhatsApp se abre
  // con el mensaje ya escrito (no hay API para mandarlo solo).
  let paylinkState = null;

  function sendRenewalManual(ctx) {
    openPayLinkModal(ctx.clientPhone, ctx.id);
  }

  const KEYCAPS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];
  // Mismo cálculo que priceSelection (renewal-pay-links.repository.ts):
  // 10% a las plataformas sueltas si son 2 o más; los combos van a su precio.
  const PAYLINK_DISCOUNT_MIN = 2;
  const PAYLINK_DISCOUNT_PCT = 10;

  function paylinkPricing(items) {
    const singles = items.filter(i => i.kind === "single");
    const singlesSum = singles.reduce((s, i) => s + parseFloat(i.price), 0);
    const combosSum = items.filter(i => i.kind === "combo").reduce((s, i) => s + parseFloat(i.price), 0);
    const discount = singles.length >= PAYLINK_DISCOUNT_MIN ? singlesSum * PAYLINK_DISCOUNT_PCT / 100 : 0;
    return { subtotal: singlesSum + combosSum, discount, total: singlesSum + combosSum - discount };
  }

  function paylinkMessage(link) {
    const lines = link.items.map((it, i) => {
      const n = KEYCAPS[i] || `${i + 1}.`;
      const perfil = it.profileName ? ` · Perfil: *${it.profileName}*` : "";
      return `${n} *${it.label}*${perfil}\n` +
        `      ⏰ vence ${daysPhrase(it.daysLeft)} (${fmtDateLong(it.expiresAt)}) · S/ ${it.price}`;
    }).join("\n");
    const intro = link.items.length > 1 ? "Estas cuentas tuyas vencen pronto:" : "Tu cuenta vence pronto:";
    const discountLine = parseFloat(link.discount) > 0
      ? `🎁 Descuento ${PAYLINK_DISCOUNT_PCT}% por renovar ${PAYLINK_DISCOUNT_MIN} o más: -S/ ${link.discount}\n`
      : `🎁 Renueva ${PAYLINK_DISCOUNT_MIN} o más plataformas juntas y te descontamos ${PAYLINK_DISCOUNT_PCT}%\n`;
    return `🥭 *Manguitope* — Renovación\n\n` +
      `Hola 👋 ${intro}\n\n${lines}\n\n` +
      discountLine +
      `💰 *Total: S/ ${link.total}*\n\n` +
      `👉 Elige qué renovar y paga aquí en 1 minuto — pagas con Yape y se confirma solo, no necesitas mandar captura:\n` +
      `${link.url}\n\n` +
      `⏳ El link vale solo hasta hoy a las 11:59 p. m.`;
  }

  function paylinkUpdateTotal() {
    const chosen = paylinkState.candidates.filter(c => paylinkState.selected.has(c.key));
    const p = paylinkPricing(chosen);
    document.getElementById("paylink-total").textContent = "S/ " + p.total.toFixed(2) +
      (p.discount > 0 ? `  (−S/ ${p.discount.toFixed(2)} por ${PAYLINK_DISCOUNT_MIN}+ plataformas)` : "");
    document.getElementById("paylink-create").disabled = paylinkState.selected.size === 0;
  }

  async function openPayLinkModal(clientPhone, clickedProfileId) {
    const modal = document.getElementById("paylink-modal");
    const list  = document.getElementById("paylink-list");
    const err   = document.getElementById("paylink-error");
    document.getElementById("paylink-step-pick").hidden = false;
    document.getElementById("paylink-step-ready").hidden = true;
    document.getElementById("paylink-info").textContent = "Cliente: " + clientPhone + " — cargando cuentas…";
    list.innerHTML = "";
    err.hidden = true;
    modal.hidden = false;

    let candidates = [];
    try {
      ({ candidates } = await api("/renewal-pay-link/candidates?phone=" + encodeURIComponent(clientPhone)));
    } catch (e) {
      err.textContent = e.message; err.hidden = false;
      return;
    }

    // Preselección: la cuenta del botón tocado + las que vencen en 3 días o menos.
    const selected = new Set(candidates
      .filter(c => c.eligible && (c.profileIds.includes(clickedProfileId) || (c.daysLeft !== null && c.daysLeft <= 3)))
      .map(c => c.key));
    paylinkState = { clientPhone, candidates, selected, link: null };

    document.getElementById("paylink-info").textContent =
      "Cliente: " + clientPhone + " — marca las cuentas que van en el link (el cliente luego elige cuáles paga).";
    list.innerHTML = candidates.length ? candidates.map((c, idx) => `
      <li>
        <label class="paylink-item ${c.eligible ? "" : "is-disabled"}">
          <input type="checkbox" data-idx="${idx}" ${selected.has(c.key) ? "checked" : ""} ${c.eligible ? "" : "disabled"}>
          <span class="paylink-item-main">
            <b>${escapeHtml(c.label)}${c.profileName ? " · " + escapeHtml(c.profileName) : ""}</b>
            <span class="paylink-item-sub">${escapeHtml(c.email)} · vence ${escapeHtml(daysPhrase(c.daysLeft))} (${fmtDateLong(c.expiresAt)})${c.kind === "combo" ? (c.priceSource === "paid" ? " · precio que pagó" : " · precio de catálogo") : ""}${c.eligible ? "" : " · ⚠️ " + escapeHtml(c.reason)}</span>
          </span>
          <span class="paylink-item-price">S/ ${escapeHtml(c.price)}</span>
        </label>
      </li>`).join("") : `<li class="text-muted">Este cliente no tiene cuentas.</li>`;

    list.querySelectorAll("input[type=checkbox]").forEach(cb => {
      cb.addEventListener("change", () => {
        const key = paylinkState.candidates[Number(cb.dataset.idx)].key;
        if (cb.checked) paylinkState.selected.add(key); else paylinkState.selected.delete(key);
        paylinkUpdateTotal();
      });
    });
    paylinkUpdateTotal();
  }

  async function createPayLinkFromModal() {
    const btn = document.getElementById("paylink-create");
    const err = document.getElementById("paylink-error");
    err.hidden = true;
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "Creando…";
    try {
      const link = await api("/renewal-pay-link", {
        method: "POST",
        body: JSON.stringify({ phone: paylinkState.clientPhone, keys: [...paylinkState.selected] }),
      });
      paylinkState.link = link;
      const text = paylinkMessage(link);
      document.getElementById("paylink-message").value = text;
      document.getElementById("paylink-wa").href = waLink(paylinkState.clientPhone, text);
      document.getElementById("paylink-step-pick").hidden = true;
      document.getElementById("paylink-step-ready").hidden = false;
      document.getElementById("paylink-info").textContent =
        `✅ Link listo — ${link.items.length} cuenta(s), total S/ ${link.total}. Revisa el mensaje y envíalo.`;
    } catch (e) {
      err.textContent = e.message; err.hidden = false;
    } finally {
      btn.textContent = original;
      btn.disabled = false;
    }
  }

  function initPayLinkModal() {
    document.getElementById("paylink-create").addEventListener("click", createPayLinkFromModal);
    // Si el admin edita el texto, el botón de WhatsApp manda lo editado.
    document.getElementById("paylink-message").addEventListener("input", (e) => {
      if (paylinkState) document.getElementById("paylink-wa").href = waLink(paylinkState.clientPhone, e.target.value);
    });
    document.getElementById("paylink-copy-msg").addEventListener("click", (e) => {
      copyToClipboard(e.currentTarget, document.getElementById("paylink-message").value);
    });
    document.getElementById("paylink-copy-link").addEventListener("click", (e) => {
      if (paylinkState?.link) copyToClipboard(e.currentTarget, paylinkState.link.url);
    });
  }

  // 🗑 saca al cliente de su perfil (y el perfil vuelve a venderse): siempre
  // se confirma — está al lado de 🔄 y ✏️ y un clic por error dejaba a un
  // cliente que ya pagó sin su cuenta, sin ningún aviso.
  function confirmRelease(platform, profileName, clientPhone) {
    const d = String(clientPhone || "").replace(/\D/g, "").slice(-9);
    const cel = d.length === 9 ? d.slice(0, 3) + " " + d.slice(3, 6) + " " + d.slice(6) : "este cliente";
    return confirm(`¿Sacar a ${cel} de ${platform || "esta cuenta"}${profileName ? " · " + profileName : ""}?\n\n`
      + "Se queda sin esta cuenta y el perfil vuelve a venderse. Úsalo solo si ya no la tiene (no renovó, reembolso…).");
  }

  async function releaseProfile(ctx) {
    if (!confirmRelease(ctx.platform, ctx.profileName, ctx.clientPhone)) return;
    await api("/profiles/" + ctx.id + "/release", { method: "POST" });
    refreshAccountInPlace(ctx.accountId);
  }

  // ─────────────────────────────────────────────────────────────
  // COPIAR DATOS DE CUENTA — para reportar al proveedor
  // ─────────────────────────────────────────────────────────────

  function accountDataText(account) {
    return `🛒 *${account.platform}*\n📧 Correo: ${account.email}\n🔑 Contraseña: ${account.password}\n⏳ Vencimiento: ${fmtDateLong(account.expiresAt)}`;
  }

  /** Mensaje de «🔑 Soporte» al proveedor: correo, contraseña y desde cuándo se tiene la cuenta. */
  function providerSupportText(account) {
    const t = Date.parse(String(account.enteredAt || account.createdAt || "").replace(" ", "T") + "Z");
    const since = Number.isFinite(t) ? new Date(t - 5 * 3600e3).toISOString().slice(0, 10) : ""; // hora de Lima
    return `Hola! Necesito soporte con una cuenta de *${account.platform}*.\n📧 Correo: ${account.email}`
      + (account.password ? `\n🔑 Contraseña: ${account.password}` : "")
      + (since ? `\n📅 Fecha de compra: ${fmtDateLong(since)}` : "");
  }

  // Solo correo:contraseña — para pegar directo donde haga falta ese
  // formato (ej. un login), sin el resto de datos de accountDataText.
  function accountCredentialsText(account) {
    return `${account.email}:${account.password}`;
  }

  function copyToClipboard(btn, text, doneLabel) {
    const done = () => {
      // Dos clics seguidos no deben dejar pegado el "✅" como texto original.
      if (btn.dataset.copyOriginal === undefined) btn.dataset.copyOriginal = btn.textContent;
      btn.textContent = doneLabel || "✅ Copiado";
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.textContent = btn.dataset.copyOriginal;
        delete btn.dataset.copyOriginal;
      }, 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => alert("No se pudo copiar:\n\n" + text));
    } else {
      alert("Copia manualmente:\n\n" + text);
    }
  }

  function copyAccountData(btn, account) {
    copyToClipboard(btn, accountDataText(account));
  }

  function copyAccountCredentials(btn, account) {
    copyToClipboard(btn, accountCredentialsText(account));
  }

  // ─────────────────────────────────────────────────────────────
  // MODAL — agregar cuentas en lote (correo:contraseña)
  // ─────────────────────────────────────────────────────────────

  // ── Código al agregar: el mismo tipo para todas las cuentas del lote. Se
  // sugiere según plataforma/proveedor (y lo último que elegiste con ese
  // proveedor); sin marcar nada, las cuentas quedan sin código. ──
  let bulkCodeTouched = false;
  const BULK_CODE_LINES_DEFAULT = "correo1@gmail.com:clave123\ncorreo2@gmail.com:clave456";

  function bulkCodeKey(provider, platform) {
    return "bulkCode:" + String(provider || "").trim().toUpperCase() + "|" + String(platform || "").trim().toUpperCase();
  }

  function suggestBulkCode(platform, provider) {
    try {
      const saved = localStorage.getItem(bulkCodeKey(provider, platform));
      if (saved !== null) return saved === "none" ? "" : saved;
    } catch { /* sin almacenamiento */ }
    const pl = String(platform || ""), pr = String(provider || "");
    if (/fran\s*korosu|korosu/i.test(pr) && /netflix/i.test(pl)) return "frankorosu_netflix";
    if (/juanpa/i.test(pr) && /prime|amazon/i.test(pl)) return "juanpa_prime";
    if (/juanpa/i.test(pr) && /hbo|max/i.test(pl)) return "juanpa_hbo";
    if (/ray[zs]en/i.test(pr) && /hbo|max/i.test(pl)) return "rayzen_hbo";
    if (/vega/i.test(pr) || /crunchy|prime|amazon/i.test(pl)) return "vegamig_web";
    if (/juanpa/i.test(pr) && /netflix/i.test(pl)) return "juanpa_bandeja";
    if (/juanpa/i.test(pr) && /disney/i.test(pl)) return "juanpa_disney";
    if (/jos[eé]/i.test(pr) && /netflix/i.test(pl)) return "joseb_netflix";
    if (/jos[eé]/i.test(pr) && /disney/i.test(pl)) return "joseb_disney";
    if (/streaming\s*market|nexbol/i.test(pr)) return "streaming_market_web";
    if (/kokoro/i.test(pr)) return "mailreader_bandeja";
    return "";
  }

  function populateBulkCodeSelect() {
    const select = document.getElementById("bulk-code-source");
    select.innerHTML = `<option value="">— Sin código —</option>` +
      (codeSources || []).map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(codeSourceOptionLabel(s))}</option>`).join("");
  }

  // Plataformas del cerebro: sin «Avisar renovación con proveedor» (lo maneja el cerebro).
  function syncBulkRenewalVisibility() {
    const plat = document.getElementById("bulk-platform").value;
    const brain = !!(cachedPlatformSummaries || []).find(p => p.platform === plat)?.brain;
    const box = document.getElementById("bulk-renewal-enabled");
    box.closest("label").hidden = brain;
    if (brain) { box.checked = false; document.getElementById("bulk-renewal-fields").hidden = true; }
  }

  function applyBulkCodeSuggestion() {
    if (bulkCodeTouched) return;
    const select = document.getElementById("bulk-code-source");
    const want = suggestBulkCode(document.getElementById("bulk-platform").value, document.getElementById("bulk-provider").value);
    select.value = [...select.options].some(o => o.value === want) ? want : "";
    syncBulkCodeHint();
  }

  function syncBulkCodeHint() {
    const select = document.getElementById("bulk-code-source");
    const hint = document.getElementById("bulk-code-hint");
    const lines = document.getElementById("bulk-lines");
    const label = document.getElementById("bulk-lines-label");
    const inbox = INBOX_LINK_SOURCES.includes(select.value);
    const totp  = select.value === TOTP_SOURCE_ID;
    const key   = KEY_SOURCES[select.value];
    hint.hidden = !select.value;
    hint.textContent = !select.value ? ""
      : totp ? "🔐 Cada cuenta lleva su propia clave 2FA: ponla después del primer espacio de su línea (puede ir con espacios o guiones). El código se calcula solo; el cliente nunca ve la clave."
      : key ? "🔑 Cada cuenta lleva " + key.own + ", al final de su línea, después de un espacio. Es privado: queda en el servidor y nadie lo vuelve a ver."
      : inbox ? "🔑 Cada cuenta lleva su link de bandeja: ponlo al final de su línea, después de un espacio. Es privado: el cliente nunca lo ve."
      : "🔑 Todas estas cuentas sacarán el código de: " + (select.selectedOptions[0]?.textContent || select.value) + ".";
    label.innerHTML = totp
      ? "Cuentas — una por línea: <code>correo:contraseña CLAVE2FA</code>"
      : key
      ? "Cuentas — una por línea: <code>correo:contraseña " + key.sample + "</code>"
      : inbox
      ? (select.value === "spotpre_bandeja"
        ? "Cuentas — una por línea: <code>correo:contraseña https://spotpre.com/inbox/…</code>"
        : select.value === "mailreader_bandeja"
        ? "Cuentas — una por línea: <code>correo:contraseña https://www.mailreader.tech/read_code?uuid=…</code>"
        : "Cuentas — una por línea: <code>correo:contraseña https://mibalu.fun/buzon/…</code>")
      : "Cuentas — una por línea: <code>correo:contraseña</code> o separados por espacio";
    lines.placeholder = totp
      ? "correo1@gmail.com:clave123 JBSWY3DPEHPK3PXP\ncorreo2@gmail.com:clave456 KRUG KZTB OBXW 6ZLT"
      : key
      ? key.placeholder
      : inbox
      ? (select.value === "spotpre_bandeja"
        ? "correo1@example.com:clave123 https://spotpre.com/inbox/xxxxxxxxxx\ncorreo2@example.com:clave456 https://spotpre.com/inbox/yyyyyyyyyy"
        : select.value === "mailreader_bandeja"
        ? "correo1@example.com:clave123 https://www.mailreader.tech/read_code?uuid=xxxx\ncorreo2@example.com:clave456 https://www.mailreader.tech/read_code?uuid=yyyy"
        : "correo1@juanpa.tel:clave123 https://mibalu.fun/buzon/xxxx\ncorreo2@juanpa.tel:clave456 https://mibalu.fun/buzon/yyyy")
      : BULK_CODE_LINES_DEFAULT;
  }

  // Ordena lo pegado como «correo:contraseña …»: acepta espacios, tabulación,
  // | ; , - → entre los dos, etiquetas («Correo: … Contraseña: …»), numeración
  // y la contraseña en la línea de abajo. Lo que no se entiende queda tal cual
  // (parseBulkLines avisa) y cada cuenta se queda en su misma línea.
  const MAIL_RE = /[^\s@:|;,<>()"'=]+@[^\s@:|;,<>()"'=]+\.[A-Za-z]{2,}/;
  function tidyAccountLines(text, codeSource) {
    const rows = String(text || "").replace(/[\u200b-\u200d\u2060\ufeff]/g, "").split("\n").map(l => l.trim());
    // Correo solo y su contraseña debajo: se juntan.
    for (let i = 0; i + 1 < rows.length; i++) {
      const m = rows[i].match(MAIL_RE);
      if (!m || /[^\s:]/.test(rows[i].slice(m.index + m[0].length)) || !rows[i + 1] || MAIL_RE.test(rows[i + 1])) continue;
      rows[i] = rows[i].replace(/[\s:]+$/, "") + " " + rows[i + 1];
      rows[i + 1] = "";
    }
    return rows.map(row => {
      const m = row.match(MAIL_RE);
      if (!m || !/^[^\p{L}\p{N}]*(\d{1,3}(\s*[.)\-:]\s*|\s+))?[^\p{L}\p{N}]*((correo|e-?mail|usuario|user|cuenta)\s*[:=]?\s*)?$/iu.test(row.slice(0, m.index))) return row;
      const after = row.slice(m.index + m[0].length);
      // Un solo separador: lo que siga ya es la contraseña (puede empezar con un signo).
      const sep = after.match(/^\s*(?::|\||;|,|-+>|=+>?|→|-{2,}|[-–—/](?=\s))?\s*/)[0];
      if (!sep) return row;
      let rest = after.slice(sep.length);
      if (/\s/.test(sep)) rest = rest.replace(/^[^\p{L}\p{N}\s]*\s*(contraseña|contrasena|clave|password|pass|pwd)\s*[:=]\s*/iu, "");
      if (codeSource) {
        // Detrás va además la clave o el link: también se acepta «correo | contraseña | link».
        rest = rest.replace(/\s+[|;,–—-]\s+/g, " ");
        if (!/\s/.test(rest)) rest = rest.replace(/\|(?=[^|]+$)/, " ");
      }
      return rest ? m[0] + ":" + rest : row;
    }).join("\n");
  }

  // Separa y revisa las líneas del lote ANTES de mandarlas — mismo criterio
  // que el servidor (POST /accounts/bulk), que las vuelve a revisar. Las
  // líneas se numeran como se ven en el cuadro, contando las vacías.
  function parseBulkLines(text, codeSource) {
    const totp  = codeSource === TOTP_SOURCE_ID;
    const inbox = INBOX_LINK_SOURCES.includes(codeSource);
    const key   = KEY_SOURCES[codeSource];
    const errors = [];
    let count = 0;
    String(text || "").split("\n").forEach((raw, i) => {
      let rest = raw.trim();
      if (!rest) return;
      count++;
      const line = i + 1;
      if (totp) {
        const sep = rest.search(/\s/);
        if (sep === -1) { errors.push({ line, message: "falta la clave 2FA después de un espacio (correo:contraseña CLAVE2FA)." }); return; }
        if (!normalizeTotpSecret(rest.slice(sep + 1))) { errors.push({ line, message: "la clave 2FA no es válida (mínimo 16 caracteres, solo letras A–Z y números 2–7)." }); return; }
        rest = rest.slice(0, sep).trim();
      } else if (key) {
        const m = rest.match(/\s+(\S+)$/);
        if (!m || m[1].length < 3) { errors.push({ line, message: "falta " + key.the + " al final (correo:contraseña " + key.format + ")." }); return; }
        rest = rest.slice(0, m.index).trim();
        if (key.mailbox) {
          const box = rest.match(/\s+[^\s@:]+@[^\s@:]+\.[^\s@:]+:?$/);
          if (box) rest = rest.slice(0, box.index).trim();
          else if (!/^[^\s@:]+@[^\s@:]+\.[^\s@:]+:.+/.test(m[1])) { errors.push({ line, message: "falta el correo del buzón de Rayzen (correo:contraseña correoDelBuzón:claveDelBuzón)." }); return; }
        }
      } else if (inbox) {
        const m = rest.match(/\s+(\S+)$/);
        if (!m || !looksLikeInboxUrl(m[1])) { errors.push({ line, message: "falta el link de la bandeja al final (correo:contraseña y el link de la bandeja)." }); return; }
        rest = rest.slice(0, m.index).trim();
      }
      const idx = rest.indexOf(":");
      if (idx === -1 || !rest.slice(0, idx).trim() || !rest.slice(idx + 1).trim()) {
        errors.push({ line, message: "falta el correo o la contraseña (correo:contraseña o correo contraseña)." });
      }
    });
    return { count, errors };
  }

  // Mismo criterio que normalizeInboxUrl (codes-lookup.service.ts).
  function looksLikeInboxUrl(raw) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:") return false;
      if (/^(www\.)?mailreader\.tech$/i.test(u.hostname)) return /^\/read_code\/?$/i.test(u.pathname) && /^[0-9a-f-]{36}/i.test(u.searchParams.get("uuid") || "");
      if (/^(www\.)?spotpre\.com$/i.test(u.hostname)) return /^\/inbox\/[A-Za-z0-9_-]{8,64}\/?$/.test(u.pathname);
      return /^\/buzon\/[A-Za-z0-9-]{8,80}\/?$/.test(u.pathname);
    } catch { return false; }
  }

  /** Deja el cuadro ordenado (así se ve lo que se entendió) y devuelve su texto. */
  function tidyBulkBox() {
    const box = document.getElementById("bulk-lines");
    const text = tidyAccountLines(box.value, document.getElementById("bulk-code-source").value);
    if (text !== box.value) box.value = text;
    return text;
  }

  function showBulkErrors(errors) {
    const errorEl = document.getElementById("bulk-error");
    errorEl.innerHTML = "Revisa estas líneas (no se creó ninguna cuenta):<br>" +
      errors.map(e => escapeHtml(`Línea ${e.line}: ${e.message}`)).join("<br>");
    errorEl.hidden = false;
  }

  // opts.platform (opcional): deja elegida esa plataforma — para abrir el
  // modal desde otras pantallas (LiordarkAccess.openBulkAdd).
  async function openBulkModal(opts) {
    await Promise.all([loadCatalog(), loadProviderCatalog(), loadCodeSources()]);
    document.getElementById("bulk-form").reset();
    document.getElementById("bulk-error").hidden = true;
    const wanted = opts && typeof opts.platform === "string" ? opts.platform.trim().toUpperCase() : "";
    populatePlatformSelect(document.getElementById("bulk-platform"), wanted);
    const platformSelect = document.getElementById("bulk-platform");
    if (wanted && [...platformSelect.options].some(o => o.value === wanted)) platformSelect.value = wanted;
    populateProviderSelect(document.getElementById("bulk-provider"));
    populateBulkCodeSelect();
    bulkCodeTouched = false;
    applyBulkCodeSuggestion();
    syncBulkRenewalVisibility();
    document.getElementById("bulk-expires").value = addDaysISO(todayISO(), 30);
    document.getElementById("bulk-expires").min = todayISO();
    document.getElementById("bulk-renewal-fields").hidden = true;
    document.getElementById("bulk-modal").hidden = false;
  }

  function initBulkModal() {
    document.getElementById("access-new-account-btn").addEventListener("click", () => openBulkModal());
    document.getElementById("bulk-cancel").addEventListener("click", () => { document.getElementById("bulk-modal").hidden = true; });

    document.getElementById("bulk-renewal-enabled").addEventListener("change", (e) => {
      document.getElementById("bulk-renewal-fields").hidden = !e.target.checked;
    });

    document.getElementById("bulk-platform").addEventListener("change", applyBulkCodeSuggestion);
    document.getElementById("bulk-platform").addEventListener("change", syncBulkRenewalVisibility);
    document.getElementById("bulk-provider").addEventListener("change", applyBulkCodeSuggestion);
    document.getElementById("bulk-lines").addEventListener("change", tidyBulkBox);
    document.getElementById("bulk-code-source").addEventListener("change", () => { bulkCodeTouched = true; syncBulkCodeHint(); });
    document.getElementById("bulk-lines").addEventListener("input", () => { document.getElementById("bulk-error").hidden = true; });

    document.getElementById("bulk-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const renewalEnabled = document.getElementById("bulk-renewal-enabled").checked;
      const body = {
        platform:  document.getElementById("bulk-platform").value,
        provider:  document.getElementById("bulk-provider").value,
        expiresAt: document.getElementById("bulk-expires").value,
        lines:     tidyBulkBox(),
        providerRenewalEnabled:    renewalEnabled,
        providerRenewalCost:       renewalEnabled ? document.getElementById("bulk-renewal-cost").value : "",
        providerRenewalCurrency:   document.getElementById("bulk-renewal-currency").value,
        providerRenewalNextDate:   renewalEnabled ? document.getElementById("bulk-renewal-next-date").value : null,
        codeSource:                document.getElementById("bulk-code-source").value || null,
      };
      const errorEl = document.getElementById("bulk-error");
      errorEl.hidden = true;
      const { count, errors } = parseBulkLines(body.lines, body.codeSource || "");
      if (errors.length > 0) { showBulkErrors(errors); return; }
      if (count === 0) {
        errorEl.textContent = "Pega al menos una línea correo:contraseña.";
        errorEl.hidden = false;
        return;
      }
      try {
        await api("/accounts/bulk", { method: "POST", body: JSON.stringify(body) });
        // Se recuerda lo elegido con este proveedor y plataforma para la próxima.
        try { localStorage.setItem(bulkCodeKey(body.provider, body.platform), body.codeSource || "none"); } catch { /* sin almacenamiento */ }
        document.getElementById("bulk-modal").hidden = true;
        refresh();
      } catch (err) {
        if (Array.isArray(err.data?.errors) && err.data.errors.length > 0) { showBulkErrors(err.data.errors); return; }
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // MODAL — editar cuenta existente
  // ─────────────────────────────────────────────────────────────

  // Huella del «🔑 Código» del modal: solo se guarda si cambió (se comparte
  // con las cuentas del mismo correo y no debe pisarlas al editar otra cosa).
  let editingOriginalCodes = "";
  function editCodesKey() {
    const enabled = document.getElementById("account-edit-codes-enabled").checked;
    const source  = document.getElementById("account-edit-code-source").value || "";
    return JSON.stringify(enabled ? [
      source,
      source === TOTP_SOURCE_ID ? document.getElementById("account-edit-totp-secret").value.trim() : "",
      INBOX_LINK_SOURCES.includes(source) ? document.getElementById("account-edit-inbox-url").value.trim() : "",
      KEY_SOURCES[source] ? document.getElementById("account-edit-tioj-key").value.trim() : "",
      KEY_SOURCES[source]?.mailbox ? document.getElementById("account-edit-mailbox").value.trim() : "",
    ] : []);
  }

  async function openEditModal(accountId) {
    await Promise.all([loadCatalog(), loadProviderCatalog()]);
    editingAccountId = accountId;
    document.getElementById("account-edit-form").reset();
    document.getElementById("account-edit-error").hidden = true;

    const { account, activeClientCount, codeSiblings } = await api("/accounts/" + accountId);
    editingAccountPlatform = account.platform;
    editPlatformTouched = false;
    editingOriginalCredentials = { email: account.email, password: account.password };
    populatePlatformSelect(document.getElementById("account-edit-platform"), account.platform);
    document.getElementById("account-edit-email").value = account.email;
    document.getElementById("account-edit-password").value = account.password;
    const activeCount = Number(activeClientCount) || 0;
    document.getElementById("account-edit-notify").checked = true;
    document.getElementById("account-edit-notify-text").textContent = activeCount > 1
      ? `Avisar a los ${activeCount} clientes con suscripción vigente`
      : "Avisar al cliente con suscripción vigente";
    syncEditNotify();
    populateProviderSelect(document.getElementById("account-edit-provider"), account.provider);
    document.getElementById("account-edit-expires").value = account.expiresAt || "";
    document.getElementById("account-edit-link").value = account.link || "";
    document.getElementById("account-edit-renewal-enabled").checked = !!account.providerRenewalEnabled && !account.brain;
    document.getElementById("account-edit-renewal-fields").hidden = !account.providerRenewalEnabled || !!account.brain;
    // Cerebro: el pago al proveedor se ve en Renovaciones › Pagos al proveedor.
    document.getElementById("account-edit-renewal-enabled").closest("label").hidden = !!account.brain;
    document.getElementById("account-edit-renewal-cost").value = account.providerRenewalCost || "";
    document.getElementById("account-edit-renewal-currency").value = account.providerRenewalCurrency || "USDT";
    document.getElementById("account-edit-renewal-next-date").value = account.providerRenewalNextDate || "";

    await loadCodeSources();
    document.getElementById("account-edit-codes-enabled").checked = !!account.codesEnabled;
    document.getElementById("account-edit-codes-fields").hidden = !account.codesEnabled;
    document.getElementById("account-edit-codes-unfiltered").checked = !!account.codesUnfiltered;
    document.getElementById("account-edit-code-source").value = account.totpSecret ? TOTP_SOURCE_ID : (account.codeSource || "");
    document.getElementById("account-edit-totp-secret").value = account.totpSecret || "";
    document.getElementById("account-edit-inbox-url").value = account.codeInboxUrl || "";
    // La clave del proveedor nunca llega al navegador: solo se sabe si hay una guardada.
    editingKeySource = account.hasCodeSourceSecret ? account.codeSource || "" : "";
    editingMailboxSeparate = !!account.codeMailboxSeparate;
    document.getElementById("account-edit-tioj-key").value = "";
    document.getElementById("account-edit-mailbox").value = "";
    syncTotpField();
    // «🔑 Código» compartido: se guarda en todas las cuentas con este correo.
    const siblings = Number(codeSiblings) || 0;
    const sharedEl = document.getElementById("account-edit-codes-shared");
    sharedEl.textContent = siblings > 0 ? `🔗 Se guarda también en las otras ${siblings} cuenta(s) con este correo.` : "";
    sharedEl.hidden = siblings === 0;
    editingOriginalCodes = editCodesKey();

    document.getElementById("account-edit-modal").hidden = false;
  }

  // ── "🔑 Código" — fuentes disponibles para sacar el código (ver
  // codes-lookup.service.ts) y guardado de los dos campos del modal. ──
  // 2FA (en el desplegable: "🔐 Código 2FA (clave secreta)"): no consulta ninguna página, el código
  // sale de una clave TOTP — el campo para pegarla solo aparece con esta opción.
  const TOTP_SOURCE_ID = "streaming_market_2fa";
  const TOTP_SOURCE_LABEL = "🔐 Código 2FA (clave secreta)";

  // Nombre que se ve en los desplegables de código (Agregar cuentas y Editar cuenta).
  function codeSourceOptionLabel(s) {
    return s.id === TOTP_SOURCE_ID ? TOTP_SOURCE_LABEL : s.label;
  }

  // Misma regla que normalizeTotpSecret (src/utils/totp.util.ts): sin
  // espacios ni guiones, en mayúsculas, solo A–Z y 2–7, al menos 16
  // caracteres y un largo que corresponda a bytes enteros. null = no sirve.
  function normalizeTotpSecret(raw) {
    const key = String(raw || "").replace(/[\s-]+/g, "").toUpperCase();
    if (!/^[A-Z2-7]+$/.test(key) || key.length < 16 || ![0, 2, 4, 5, 7].includes(key.length % 8)) return null;
    return key;
  }
  const TOTP_INVALID_MSG = "La clave 2FA no es válida: debe tener al menos 16 caracteres, solo letras A–Z y números 2–7 (los espacios y guiones se quitan solos). Revisa que la copiaste completa.";

  // Fuentes que leen la bandeja privada que da el proveedor (link por cuenta).
  const INBOX_LINK_SOURCES = ["juanpa_bandeja", "juanpa_disney", "juanpa_prime", "juanpa_hbo", "mailreader_bandeja", "spotpre_bandeja"];
  // Fuentes donde, en vez de un link de bandeja, cada cuenta lleva una clave que da el proveedor.
  const KEY_SOURCES = {
    tioj_xrecm: { the: "la clave de Tío J", format: "CLAVE", own: "su clave de Tío J", title: "Clave de Tío J", sample: "CLAVE_TÍO_J",
      input: "Pega la clave de esta cuenta", placeholder: "correo1@example.com:clave123 0000\ncorreo2@example.com:clave456 0000" },
    rayzen_hbo: { the: "el correo y la clave del buzón de Rayzen", format: "correoDelBuzón:claveDelBuzón", own: "el correo y la clave de su buzón de Rayzen", title: "Clave del buzón (Rayzen)", sample: "correoDelBuzón:claveDelBuzón", mailbox: true,
      input: "La contraseña con la que se entra a ese buzón", placeholder: "max1@example.com:clave buzon1@example.net:clave\nmax2@example.com:clave buzon2@example.net:clave" },
  };
  let editingMailboxSeparate = false; // el buzón guardado es otro correo, no el de la cuenta
  let editingKeySource = ""; // fuente de la clave ya guardada

  function syncTotpField() {
    const source = document.getElementById("account-edit-code-source").value;
    document.getElementById("account-edit-totp-fields").hidden = source !== TOTP_SOURCE_ID;
    document.getElementById("account-edit-inbox-fields").hidden = !INBOX_LINK_SOURCES.includes(source);
    const key = KEY_SOURCES[source];
    document.getElementById("account-edit-tioj-fields").hidden = !key;
    document.getElementById("account-edit-mailbox-field").hidden = !key?.mailbox;
    if (key) {
      document.getElementById("account-edit-key-title").textContent = key.title;
      document.getElementById("account-edit-tioj-key").placeholder = key.input;
    }
    document.getElementById("account-edit-tioj-saved").hidden = !key || editingKeySource !== source;
  }

  let codeSources = null;
  async function loadCodeSources() {
    if (codeSources) return codeSources;
    try {
      const { sources } = await api("/code-sources");
      codeSources = sources;
    } catch {
      codeSources = [];
    }
    const select = document.getElementById("account-edit-code-source");
    select.innerHTML = `<option value="">— Sin configurar —</option>` +
      codeSources.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(codeSourceOptionLabel(s))}</option>`).join("");
    return codeSources;
  }

  // Mismo criterio que accountNoticeFor (access.service.ts): el correo se
  // compara sin espacios ni mayúsculas; la contraseña, tal cual.
  function editCredentialsChanged() {
    if (!editingOriginalCredentials) return false;
    const email = document.getElementById("account-edit-email").value.trim().toLowerCase();
    const password = document.getElementById("account-edit-password").value;
    return email !== editingOriginalCredentials.email.trim().toLowerCase() || password !== editingOriginalCredentials.password;
  }

  function syncEditNotify() {
    document.getElementById("account-edit-notify-wrap").hidden = !editCredentialsChanged();
  }

  function initEditModal() {
    document.getElementById("account-edit-cancel").addEventListener("click", () => { document.getElementById("account-edit-modal").hidden = true; });
    document.getElementById("account-edit-email").addEventListener("input", syncEditNotify);
    document.getElementById("account-edit-password").addEventListener("input", syncEditNotify);

    document.getElementById("account-edit-renewal-enabled").addEventListener("change", (e) => {
      document.getElementById("account-edit-renewal-fields").hidden = !e.target.checked;
    });

    document.getElementById("account-edit-codes-enabled").addEventListener("change", (e) => {
      document.getElementById("account-edit-codes-fields").hidden = !e.target.checked;
    });

    document.getElementById("account-edit-code-source").addEventListener("change", syncTotpField);
    document.getElementById("account-edit-platform").addEventListener("change", () => { editPlatformTouched = true; });

    document.getElementById("account-edit-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const renewalEnabled = document.getElementById("account-edit-renewal-enabled").checked;
      const body = {
        // La plataforma solo se manda si el admin la cambió a propósito.
        platform:  editPlatformTouched ? document.getElementById("account-edit-platform").value : undefined,
        email:     document.getElementById("account-edit-email").value,
        password:  document.getElementById("account-edit-password").value,
        provider:  document.getElementById("account-edit-provider").value,
        expiresAt: document.getElementById("account-edit-expires").value,
        link:      document.getElementById("account-edit-link").value,
        providerRenewalEnabled:  renewalEnabled,
        providerRenewalCost:     renewalEnabled ? document.getElementById("account-edit-renewal-cost").value : "",
        providerRenewalCurrency: document.getElementById("account-edit-renewal-currency").value,
        providerRenewalNextDate: renewalEnabled ? document.getElementById("account-edit-renewal-next-date").value : null,
      };
      // Aviso automático (campanita) si cambió el correo o la contraseña.
      const credentialsChanged = editCredentialsChanged();
      const passwordChanged = !!editingOriginalCredentials && body.password !== editingOriginalCredentials.password;
      body.notifyClients = credentialsChanged && document.getElementById("account-edit-notify").checked;
      const codesEnabled = document.getElementById("account-edit-codes-enabled").checked;
      const codesUnfiltered = codesEnabled && document.getElementById("account-edit-codes-unfiltered").checked;
      const codeSource   = document.getElementById("account-edit-code-source").value || null;
      const totpSecret   = codeSource === TOTP_SOURCE_ID
        ? (document.getElementById("account-edit-totp-secret").value.trim() || null)
        : null;

      const needsInbox = codesEnabled && INBOX_LINK_SOURCES.includes(codeSource || "");
      const inboxUrl = document.getElementById("account-edit-inbox-url").value.trim();

      const needsTiojKey = codesEnabled && !!KEY_SOURCES[codeSource];
      const tiojKey = document.getElementById("account-edit-tioj-key").value.trim();
      const mailbox = needsTiojKey && KEY_SOURCES[codeSource].mailbox ? document.getElementById("account-edit-mailbox").value.trim().toLowerCase() : "";

      const errorEl = document.getElementById("account-edit-error");
      errorEl.hidden = true;
      if (needsTiojKey && !tiojKey && editingKeySource !== codeSource) {
        errorEl.textContent = "Pega " + KEY_SOURCES[codeSource].the + " de esta cuenta (te la da el proveedor).";
        errorEl.hidden = false;
        return;
      }
      if (mailbox && !/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(mailbox)) {
        errorEl.textContent = "El correo del buzón no está completo.";
        errorEl.hidden = false;
        return;
      }
      if (mailbox && !tiojKey) {
        errorEl.textContent = "Pega también la clave de ese buzón.";
        errorEl.hidden = false;
        return;
      }
      // El buzón era el mismo correo de la cuenta: con otro correo, la clave guardada ya no entra.
      if (needsTiojKey && !tiojKey && codeSource === "rayzen_hbo" && !editingMailboxSeparate && editingOriginalCredentials
        && body.email.trim().toLowerCase() !== editingOriginalCredentials.email.trim().toLowerCase()) {
        errorEl.textContent = "Cambiaste el correo: pega también la clave del buzón nuevo.";
        errorEl.hidden = false;
        return;
      }
      if (needsTiojKey && tiojKey && /\s/.test(tiojKey)) {
        errorEl.textContent = "La clave no debe tener espacios. Revisa que la copiaste completa.";
        errorEl.hidden = false;
        return;
      }
      if (needsInbox && !inboxUrl) {
        errorEl.textContent = "Pega el link de la bandeja (https://mibalu.fun/buzon/… o https://www.mailreader.tech/read_code?uuid=… o https://spotpre.com/inbox/…).";
        errorEl.hidden = false;
        return;
      }
      if (codesEnabled && totpSecret && !normalizeTotpSecret(totpSecret)) {
        errorEl.textContent = TOTP_INVALID_MSG;
        errorEl.hidden = false;
        return;
      }
      const codesChanged = editCodesKey() !== editingOriginalCodes;
      try {
        const saved = await api("/accounts/" + editingAccountId, { method: "PUT", body: JSON.stringify(body) });
        // Ya guardado (y avisado): si se vuelve a guardar, no se repite el aviso.
        editingOriginalCredentials = { email: body.email, password: body.password };
        syncEditNotify();
        // Después del PUT: si cambió el correo, el código va al grupo del correo nuevo.
        if (codesChanged) {
          if (needsInbox) {
            await api("/accounts/" + editingAccountId + "/code-inbox-url", { method: "POST", body: JSON.stringify({ url: inboxUrl }) });
          }
          await api("/accounts/" + editingAccountId + "/codes-enabled", { method: "POST", body: JSON.stringify({ enabled: codesEnabled }) });
          await api("/accounts/" + editingAccountId + "/code-source", { method: "POST", body: JSON.stringify({ codeSource: codesEnabled ? codeSource : null }) });
          await api("/accounts/" + editingAccountId + "/totp-secret", { method: "POST", body: JSON.stringify({ totpSecret: codesEnabled ? totpSecret : null }) });
          // Después de elegir la fuente (cambiar de fuente borra la clave vieja).
          if (needsTiojKey && tiojKey) {
            await api("/accounts/" + editingAccountId + "/code-source-secret", { method: "POST", body: JSON.stringify({ secret: mailbox ? mailbox + ":" + tiojKey : tiojKey }) });
            editingKeySource = codeSource;
            editingMailboxSeparate = !!mailbox;
            document.getElementById("account-edit-tioj-key").value = "";
            document.getElementById("account-edit-mailbox").value = "";
          }
          editingOriginalCodes = editCodesKey();
        }
        await api("/accounts/" + editingAccountId + "/codes-unfiltered", { method: "POST", body: JSON.stringify({ unfiltered: codesUnfiltered }) });
        document.getElementById("account-edit-modal").hidden = true;
        // Si cambió de plataforma, la tarjeta se mueve de acordeón — ahí sí
        // hace falta recargar todo. Si no, se actualiza sin cerrar nada.
        if (body.platform === undefined || String(body.platform).toUpperCase() === String(editingAccountPlatform).toUpperCase()) {
          await refreshAccountInPlace(editingAccountId, editingAccountPlatform);
        } else {
          await refresh();
        }
        // La contraseña nueva ya cumple "Cuentas por cambiar contraseña".
        if (passwordChanged) loadPasswordChangePending();
        if (body.notifyClients) {
          const n = Number(saved && saved.notified) || 0;
          alert(n > 0 ? `Se avisó a ${n} cliente(s)` : "No había clientes con suscripción vigente");
        }
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      }
    });
  }


  // ─────────────────────────────────────────────────────────────
  // MODAL — «🔁 Reemplazar en todas» (solo ChatGPT)
  // ─────────────────────────────────────────────────────────────
  let replaceAllId = null;
  async function openReplaceAllModal(accountId) {
    const { account, activeClientCount } = await api("/accounts/" + accountId);
    replaceAllId = accountId;
    const n = account.chatgptGroup || 1;
    document.getElementById("replace-all-form").reset();
    document.getElementById("replace-all-error").hidden = true;
    document.getElementById("replace-all-intro").textContent =
      `Se cambian las ${n} cuenta(s) de ${account.platform} que usan ${account.email}. Sus clientes, perfiles y fechas se quedan igual.`;
    document.getElementById("replace-all-notify-text").textContent = activeClientCount > 0
      ? "Avisar a los clientes con suscripción vigente (una sola vez a cada uno)"
      : "Avisar a los clientes (ahora no hay ninguno con suscripción vigente)";
    document.getElementById("replace-all-modal").hidden = false;
    document.getElementById("replace-all-email").focus();
  }

  /** Vuelve a cargar la plataforma abierta (cambiaron varias cuentas a la vez). */
  async function reloadOpenPlatform() {
    if (!activePlatformDetail) return refresh();
    const open = openPlatformAccountIds;
    const { accounts } = await api("/platforms/" + encodeURIComponent(activePlatformDetail) + "/accounts");
    activePlatformAccounts = accounts;
    openPlatformAccountIds = open;
    renderPlatformAccounts();
  }

  function initReplaceAllModal() {
    const modal = document.getElementById("replace-all-modal");
    document.getElementById("replace-all-cancel").addEventListener("click", () => { modal.hidden = true; });
    document.getElementById("replace-all-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errorEl = document.getElementById("replace-all-error");
      const submit = document.getElementById("replace-all-submit");
      errorEl.hidden = true;
      const totp = document.getElementById("replace-all-totp").value.trim();
      if (totp && !normalizeTotpSecret(totp)) { errorEl.textContent = TOTP_INVALID_MSG; errorEl.hidden = false; return; }
      submit.disabled = true;
      try {
        const res = await api("/accounts/" + replaceAllId + "/replace-all", { method: "POST", body: JSON.stringify({
          email: document.getElementById("replace-all-email").value,
          password: document.getElementById("replace-all-password").value,
          expiresAt: document.getElementById("replace-all-expires").value || null,
          totpSecret: totp,
          notifyClients: document.getElementById("replace-all-notify").checked,
        }) });
        modal.hidden = true;
        // Las tarjetas cambiaron de correo: se vuelve a cargar la plataforma abierta.
        await reloadOpenPlatform();
        loadPasswordChangePending();
        if (window.MP && MP.toast) MP.toast(`🔁 ${res.updated} cuenta(s) reemplazadas${res.merged ? ` (se juntaron ${res.merged} del otro grupo)` : ""} · ${res.notified} cliente(s) avisados`, 4200);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      } finally { submit.disabled = false; }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // MODAL — asignar/cambiar el teléfono de un perfil
  // ─────────────────────────────────────────────────────────────

  // ── «👤 Cuenta completa» para un cliente normal ──
  let fullClientAccountId = null;

  async function openFullClientModal(accountId) {
    let account;
    try { ({ account } = await api("/accounts/" + accountId)); }
    catch (err) { alert(err.message || "No se pudo abrir la cuenta."); return; }
    fullClientAccountId = accountId;
    document.getElementById("full-client-form").reset();
    document.getElementById("full-client-error").hidden = true;
    document.getElementById("full-client-info").textContent = account.platform + " · " + account.email;
    document.getElementById("full-client-expires").value = account.expiresAt || "";
    document.getElementById("full-client-modal").hidden = false;
    setTimeout(() => document.getElementById("full-client-phone").focus(), 60);
  }

  function initFullClientModal() {
    document.getElementById("full-client-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errorEl = document.getElementById("full-client-error");
      const submit = e.target.querySelector('button[type="submit"]');
      errorEl.hidden = true;
      submit.disabled = true;
      try {
        const saved = await api("/accounts/" + fullClientAccountId + "/full-client", {
          method: "POST",
          body: JSON.stringify({
            clientPhone: document.getElementById("full-client-phone").value,
            expiresAt:   document.getElementById("full-client-expires").value,
          }),
        });
        document.getElementById("full-client-modal").hidden = true;
        refreshAccountInPlace(fullClientAccountId);
        const extra = saved && saved.codesWarning ? "\n\n⚠️ " + saved.codesWarning : "";
        setTimeout(() => alert("✅ Cuenta completa asignada al cliente. Envíale los datos con 📧." + extra), 50);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
  }

  async function openProfileModal(ctx) {
    await loadCatalog();
    currentProfileForModal = ctx;
    document.getElementById("profile-form").reset();
    document.getElementById("profile-error").hidden = true;
    document.getElementById("profile-modal-title").textContent = ctx.clientPhone ? "Cambiar teléfono" : "Asignar cliente";
    document.getElementById("profile-client-phone").value = ctx.clientPhone || "";
    // Cerebro: cliente nuevo → elegir su plan (define su fecha).
    const planWrap = document.getElementById("profile-plan-wrap");
    const planSel = document.getElementById("profile-plan");
    const plans = (cachedCatalogPlans(ctx.platform) || [{ months: 1, label: "1 mes" }]);
    planWrap.hidden = !(ctx.brain && !ctx.clientPhone);
    planSel.innerHTML = plans.map(pl => `<option value="${pl.months}">${escapeHtml(pl.label)}</option>`).join("");
    document.getElementById("profile-modal").hidden = false;
  }

  function initProfileModal() {
    document.getElementById("profile-cancel").addEventListener("click", () => { document.getElementById("profile-modal").hidden = true; });

    document.getElementById("profile-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { clientPhone: document.getElementById("profile-client-phone").value };
      if (!document.getElementById("profile-plan-wrap").hidden) body.months = Number(document.getElementById("profile-plan").value) || 1;
      const errorEl = document.getElementById("profile-error");
      errorEl.hidden = true;
      try {
        const saved = await api("/profiles/" + currentProfileForModal.id, { method: "PUT", body: JSON.stringify(body) });
        document.getElementById("profile-modal").hidden = true;
        refreshAccountInPlace(currentProfileForModal.accountId);
        // Por qué el cliente no vería «Códigos» en liordark.com (si aplica).
        if (saved && saved.codesWarning) setTimeout(() => alert("✅ Cliente asignado.\n\n⚠️ " + saved.codesWarning), 50);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // BUSCADOR — cuenta por correo / cliente por teléfono
  // ─────────────────────────────────────────────────────────────

  let searchDebounce = null;
  let lastClientProfiles = [];
  // Reemplazos «en uso» (temporales) del cliente: no ocupan perfil.
  let lastClientOverrides = [];
  let activeQuery = "";

  /** Refresca la vista actual (búsqueda activa, o el acordeón completo). */
  function refresh() {
    return activeQuery ? runSearch(activeQuery) : load();
  }

  function initSearch() {
    const input = document.getElementById("access-search-input");
    const clearBtn = document.getElementById("access-search-clear");

    input.addEventListener("input", () => {
      clearTimeout(searchDebounce);
      const q = input.value.trim();
      clearBtn.hidden = !q;
      if (!q) { resetSearch(); return; }
      searchDebounce = setTimeout(() => runSearch(q), 300);
    });

    clearBtn.addEventListener("click", () => {
      input.value = "";
      clearBtn.hidden = true;
      resetSearch();
    });
  }

  function resetSearch() {
    activeQuery = "";
    document.getElementById("access-client-summary").hidden = true;
    document.getElementById("access-search-results").hidden = true;
    document.getElementById("access-platform-detail").hidden = true;
    document.getElementById("access-platforms").hidden = false;
    activePlatformDetail = null;
  }

  async function runSearch(q) {
    activeQuery = q;
    activePlatformDetail = null;
    document.getElementById("access-platform-detail").hidden = true;
    const result = await api("/search?q=" + encodeURIComponent(q));
    const summaryBox = document.getElementById("access-client-summary");
    const resultsBox = document.getElementById("access-search-results");
    const platformsBox = document.getElementById("access-platforms");

    if (result.mode === "phone") {
      lastClientProfiles = result.profiles.filter(p => p.clientPhone);
      lastClientOverrides = result.overrides || [];
      lastManguito = result.manguito || null;
      const sameWs = lastWholesaler && result.wholesaler && lastWholesaler.id === result.wholesaler.id;
      lastWholesaler = result.wholesaler || null;
      if (!sameWs) document.getElementById("access-client-filter").value = "";
      renderClientSummary(lastClientProfiles, lastClientOverrides, result.archived || []);
      // Buscado por el correo del cliente: se dice de quién son.
      const title = document.querySelector("#access-client-summary .panel-header h2");
      if (title) title.textContent = result.customer
        ? `Cuentas del cliente · ${result.customer.email}${String(result.customer.phone).replace(/\D/g, "") ? " · " + String(result.customer.phone).replace(/\D/g, "").slice(-9) : ""}`
        : lastWholesaler ? `🏪 Cuentas del mayorista · ${lastWholesaler.displayName} (${lastClientProfiles.length + lastClientOverrides.length})` : "Cuentas del cliente";
      // De un mayorista son muchas y de varios clientes: con filtro y sin «Enviar resumen» (va a un solo cliente).
      document.getElementById("access-client-tools").hidden = !lastWholesaler;
      document.getElementById("access-summary-send-btn").hidden = !!lastWholesaler;
      filterClientList();
      summaryBox.hidden = false;
      resultsBox.hidden = true;
      platformsBox.hidden = true;
      return;
    }

    // mode === "email" — cuentas que coinciden, con la misma tarjeta
    // que en el acordeón por plataforma (mismos botones de acción).
    summaryBox.hidden = true;
    platformsBox.hidden = true;
    resultsBox.hidden = false;

    const archived = result.archived || [];
    if (result.accounts.length === 0 && archived.length === 0) {
      resultsBox.innerHTML = `<p class="feed-empty">No se encontraron cuentas con ese correo.</p>`;
      return;
    }
    // Activas arriba; debajo, más opacas, las vencidas del historial.
    resultsBox.innerHTML = result.accounts.map(a =>
      `<div class="access-search-platform-label">${escapeHtml(a.platform)}</div>${renderAccountCard(a, { open: true })}`
    ).join("") + (archived.length ? `
      <div class="access-expired-section">
        <div class="access-expired-divider">🗄 Vencidas <span class="badge">${archived.length}</span></div>
        ${archived.map(renderArchivedAccount).join("")}
      </div>` : "");
    wireAccountCardEvents(resultsBox);
  }

  // Buscado por el celular de un mayorista: { id, displayName, phone }.
  let lastWholesaler = null;
  const nine = v => String(v || "").replace(/\D/g, "").slice(-9);
  const ownerLabel = p => lastWholesaler && p.wholesalerId === lastWholesaler.id
    ? (nine(p.clientPhone) === nine(lastWholesaler.phone) ? "🧑‍💼 Cuenta propia del mayorista" : "Cliente: " + escapeHtml(p.clientPhone))
    : escapeHtml(p.clientPhone) + (p.wholesalerId != null ? " 🏪" : "");
  // Los datos de una cuenta de mayorista se le mandan a él, no a su cliente.
  const sendTo = p => (lastWholesaler && p.wholesalerId === lastWholesaler.id ? lastWholesaler.phone : p.clientPhone);
  function filterClientList() {
    const q = lastWholesaler ? document.getElementById("access-client-filter").value.trim().toLowerCase() : "";
    document.querySelectorAll("#access-client-list > .access-client-item").forEach(li => {
      const info = li.firstElementChild;
      li.hidden = !!q && !(info ? info.textContent : "").toLowerCase().includes(q);
    });
  }

  const profileItemHtml = (p, idx, cls) => `
      <li class="access-client-item${isFullAccountCard(p) ? " is-full-account" : ""}${cls}">
        <div>
          ${isFullAccountCard(p) ? `<span class="badge access-badge-full" title="Cuenta entera para un solo cliente">👤 Cuenta completa</span> ` : ""}<b>${escapeHtml(p.platform)}</b>${p.profileName ? " — " + escapeHtml(p.profileName) : ""}
          <div class="text-muted access-client-email">📧 ${escapeHtml(p.email)}</div>
          <div class="text-muted">${ownerLabel(p)}${p.provider ? " · " + escapeHtml(p.provider) : ""}</div>
        </div>
        <div class="access-client-item-right">
          <span class="badge access-badge-${STATUS_CLASS[p.status]}">${STATUS_LABEL[p.status]}</span>
          <span>${fmtDateLong(p.expiresAt)} · ${daysLabel(p.status, p.daysLeft)}${p.planMonths ? " · " + planLabel(p.planMonths) : ""}</span>
          ${p.providerExpiresAt && p.providerExpiresAt !== p.expiresAt ? `<span class="text-muted" title="Hasta cuándo está pagada la cuenta al proveedor">Proveedor: ${fmtDateLong(p.providerExpiresAt)}</span>` : ""}
          <div class="access-client-item-actions">
            <button class="btn-secondary btn-sm client-view-account" data-idx="${idx}">👁 Ver cuenta</button>
            <button class="btn-secondary btn-sm client-send-account" data-idx="${idx}">📧 Enviar cuenta</button>
            ${p.wholesalerId != null ? "" : `<button class="btn-secondary btn-sm client-message" data-idx="${idx}" data-kind="p" title="Escribirle por correo o WhatsApp">📣 Mensaje</button>`}
            ${p.codesLink ? `<button class="btn-secondary btn-sm client-codes-link" data-idx="${idx}" data-kind="p" title="Enviarle su bandeja de códigos (dura toda su suscripción)">🔢 Enviar bandeja</button>` : ""}
            <button class="btn-secondary btn-sm client-fix-time" data-idx="${idx}" title="Corregir sus meses o su fecha (si le pusiste de más o de menos)">📅 Corregir tiempo</button>
            <button class="btn-secondary btn-sm client-replace-account${lastWholesaler ? " ws-main" : ""}" data-idx="${idx}">🔄 Cambiar cuenta</button>
            ${p.undoId ? `<button class="btn-secondary btn-sm client-undo-change" data-idx="${idx}" data-kind="p" title="Deshace el último cambio de cuenta de este cliente">↩️ Reversa</button>` : ""}
            ${lastWholesaler && p.wholesalerId != null ? "" : `<button class="btn-secondary btn-sm client-renew-manual" data-idx="${idx}">💬 Reno-manual</button>
            ${renderRenewalButton(p)}
            <button class="btn-secondary btn-sm client-release-profile" data-profile-id="${p.id}" data-idx="${idx}">🗑 Eliminar</button>`}
          </div>
        </div>
      </li>`;

  const overrideItemHtml = (o, idx, cls) => `
      <li class="access-client-item access-client-temp${cls}">
        <div>
          <span class="access-temp-tag">🔄 Temporal · cuenta en uso</span>
          <b>${escapeHtml(o.platform)}</b>${o.profileName ? " — " + escapeHtml(o.profileName) : ""}
          <div class="text-muted">📧 ${escapeHtml(o.email)}</div>
          <div class="text-muted">${ownerLabel(o)}${o.provider ? " · " + escapeHtml(o.provider) : ""}</div>
          ${o.replacedFrom ? `<div class="access-replaced-main">antes: <b>${escapeHtml(o.replacedFrom)}</b>${o.createdAt ? " · " + ddmmFromSql(o.createdAt) : ""}</div>` : ""}
          <div>${seenText(o.seen)}</div>
        </div>
        <div class="access-client-item-right">
          <span class="badge access-badge-${STATUS_CLASS[o.status]}">${STATUS_LABEL[o.status]}</span>
          <span>${fmtDateLong(o.expiresAt)} · ${daysLabel(o.status, o.daysLeft)}</span>
          ${o.accountId ? "" : `<span class="text-muted">La cuenta ya no está en Accesos</span>`}
          <div class="access-client-item-actions">
            ${o.accountId ? `<button class="btn-secondary btn-sm client-ov-view" data-idx="${idx}">👁 Ver cuenta</button>` : ""}
            <button class="btn-secondary btn-sm client-ov-send" data-idx="${idx}">📧 Enviar cuenta</button>
            ${o.wholesalerId != null ? "" : `<button class="btn-secondary btn-sm client-message" data-idx="${idx}" data-kind="o" title="Escribirle por correo o WhatsApp">📣 Mensaje</button>`}
            ${o.codesLink ? `<button class="btn-secondary btn-sm client-codes-link" data-idx="${idx}" data-kind="o" title="Enviarle su bandeja de códigos (dura toda su suscripción)">🔢 Enviar bandeja</button>` : ""}
            <button class="btn-secondary btn-sm client-ov-replace${lastWholesaler ? " ws-main" : ""}" data-idx="${idx}">🔄 Cambiar cuenta</button>
            ${o.undoId ? `<button class="btn-secondary btn-sm client-undo-change" data-idx="${idx}" data-kind="o" title="Deshace el último cambio de cuenta de este cliente">↩️ Reversa</button>` : ""}
          </div>
        </div>
      </li>`;

  // Cuenta ya archivada (venció y salió de Accesos): solo lectura.
  const archivedItemHtml = (a) => {
    const names = (a.profiles || []).map(p => p.profileName).filter(Boolean).join(", ");
    return `
      <li class="access-client-item access-client-expired">
        <div>
          <span class="access-archived-tag">🗄 Historial</span>
          <b>${escapeHtml(a.platform)}</b>${names ? " — " + escapeHtml(names) : ""}
          <div class="text-muted">📧 ${escapeHtml(a.email)}</div>
          <div class="text-muted">🔑 ${escapeHtml(a.password)}${a.provider ? " · " + escapeHtml(a.provider) : ""}</div>
        </div>
        <div class="access-client-item-right">
          <span class="badge access-badge-expired">Vencida</span>
          <span>Venció: ${fmtDateLong(a.expiresAt)}${a.archivedAt ? " · archivada " + ddmmFromSql(a.archivedAt) : ""}</span>
        </div>
      </li>`;
  };

  // Una sola búsqueda: arriba lo vigente; debajo, más opaco, lo vencido
  // (perfiles con fecha pasada y cuentas ya archivadas en el historial).
  let lastManguito = null;
  function manguitoCardHtml() {
    const m = lastManguito;
    if (!m) return "";
    const vence = m.endsAt ? `${escapeHtml(m.endsAt)} (${m.daysLeft} día(s))` : "sin vencimiento";
    return `<li class="access-client-item"><div><b>🥭 Manguito Pro</b></div>
      <div class="panel-hint">Plan: ${m.planActive ? "mensual" : "créditos"} · vence: ${vence} · créditos restantes: US$ ${Number(m.credits).toFixed(2)}${m.startedAt ? " · desde " + escapeHtml(m.startedAt) : ""}</div></li>`;
  }

  function renderClientSummary(profiles, overrides, archived) {
    const box = document.getElementById("access-client-summary");
    const list = document.getElementById("access-client-list");
    box.hidden = false;
    overrides = overrides || [];
    archived = archived || [];

    if (profiles.length === 0 && overrides.length === 0 && archived.length === 0) {
      list.innerHTML = manguitoCardHtml() + (lastManguito ? "" : `<li class="access-client-empty">${lastWholesaler ? "Este mayorista todavía no tiene cuentas." : "No se encontraron cuentas para ese número."}</li>`);
      return;
    }

    const live = [], dead = [];
    profiles.forEach((p, idx) => (p.status === "vencido" ? dead : live).push(profileItemHtml(p, idx, p.status === "vencido" ? " access-client-expired" : "")));
    overrides.forEach((o, idx) => (o.status === "vencido" ? dead : live).push(overrideItemHtml(o, idx, o.status === "vencido" ? " access-client-expired" : "")));
    archived.forEach(a => dead.push(archivedItemHtml(a)));

    list.innerHTML = manguitoCardHtml() + (live.length ? live.join("") : `<li class="access-client-empty">Sin cuentas vigentes.</li>`) +
      (dead.length ? `<li class="access-expired-divider">🗄 Vencidas <span class="badge">${dead.length}</span></li>` + dead.join("") : "");
  }

  // 👁 Ver cuenta de un reemplazo temporal: abre la plataforma y resalta la
  // tarjeta de la cuenta (con su recuadro «Reemplazos en uso»).
  async function viewOverrideAccount(o) {
    document.getElementById("access-search-input").value = "";
    document.getElementById("access-search-clear").hidden = true;
    resetSearch();
    await openPlatformDetail(o.platform, { accountId: o.accountId });
    const card = document.querySelector(`#access-platform-detail-accounts details.access-account[data-account-id="${o.accountId}"]`);
    if (!card) return;
    card.open = true;
    const spot = card.querySelector(".access-overrides") || card;
    spot.scrollIntoView({ behavior: "smooth", block: "center" });
    spot.classList.add("row-highlight-yellow");
    setTimeout(() => spot.classList.remove("row-highlight-yellow"), 4000);
  }

  function openReplaceFromOverride(o) {
    if (!window.LiordarkReplace) { alert("No se pudo abrir el cambio de cuenta. Recarga la página."); return; }
    window.LiordarkReplace.open({
      info: `${o.platform} · ${o.email} (temporal) · cliente ${String(o.clientPhone || "").replace(/\D/g, "").slice(-9)}`,
      phone: o.clientPhone,
      optionsUrl: `/api/access/overrides/${o.id}/replace-options`,
      replaceUrl: `/api/access/overrides/${o.id}/replace`,
      after: () => { runSearch(activeQuery); },
    });
  }

  // Abre el detalle de la plataforma (todas sus cuentas ya expandidas) y
  // resalta en amarillo la fila puntual de este cliente por 4 segundos,
  // para encontrarla de un vistazo entre todos los perfiles de la cuenta.
  async function viewClientAccountRow(p) {
    document.getElementById("access-search-input").value = "";
    document.getElementById("access-search-clear").hidden = true;
    resetSearch();
    await openPlatformDetail(p.platform, { accountId: p.accountId });

    const row = document.querySelector(
      `#access-platform-detail-accounts tr[data-profile-id="${p.id}"]`
    );
    if (row) {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.add("row-highlight-yellow");
      setTimeout(() => row.classList.remove("row-highlight-yellow"), 4000);
    }
  }

  // Delegado en la lista (se re-dibuja entera en cada búsqueda) — vuelve a
  // correr la misma búsqueda después de cada acción para reflejar el
  // cambio, en vez de tratar de actualizar la fila a mano.
  function initClientSummaryActions() {
    document.getElementById("access-client-filter").addEventListener("input", filterClientList);
    document.getElementById("access-client-list").addEventListener("click", async (e) => {
      const viewBtn    = e.target.closest(".client-view-account");
      const sendBtn    = e.target.closest(".client-send-account");
      const renewBtn   = e.target.closest(".client-renew-manual");
      const renewalBtn = e.target.closest(".row-renewal");
      const releaseBtn = e.target.closest(".client-release-profile");
      const replaceBtn = e.target.closest(".client-replace-account");
      const undoBtn = e.target.closest(".client-undo-change");
      if (undoBtn) {
        const item = (undoBtn.dataset.kind === "o" ? lastClientOverrides : lastClientProfiles)[Number(undoBtn.dataset.idx)];
        if (item && item.undoId && window.LiordarkReplace) {
          window.LiordarkReplace.undo(item.undoId, String(item.clientPhone || "").replace(/\D/g, "").slice(-9), () => runSearch(activeQuery));
        }
        return;
      }
      const msgBtn = e.target.closest(".client-message");
      if (msgBtn) {
        const c = (msgBtn.dataset.kind === "o" ? lastClientOverrides : lastClientProfiles)[Number(msgBtn.dataset.idx)];
        if (c) window.LiordarkMessage.open({ platform: c.platform, people: [{ phone: c.clientPhone, profile: c.profileName }] });
        return;
      }
      const codesBtn = e.target.closest(".client-codes-link");
      if (codesBtn) {
        const c = (codesBtn.dataset.kind === "o" ? lastClientOverrides : lastClientProfiles)[Number(codesBtn.dataset.idx)];
        if (c) window.LiordarkCodeViewer.share({ id: c.accountId, platform: c.platform, email: c.email, clientPhone: c.clientPhone });
        return;
      }
      const ovBtn = e.target.closest(".client-ov-view, .client-ov-send, .client-ov-replace");
      if (ovBtn) {
        const o = lastClientOverrides[Number(ovBtn.dataset.idx)];
        if (!o) return;
        if (ovBtn.classList.contains("client-ov-view")) viewOverrideAccount(o);
        else if (ovBtn.classList.contains("client-ov-send")) sendEntrega(sendTo(o), { ...o, pin: "" }, { platform: o.platform, email: o.email, clientPhone: o.clientPhone });
        else openReplaceFromOverride(o);
        return;
      }
      const timeBtn = e.target.closest(".client-fix-time");
      if (timeBtn) {
        const p = lastClientProfiles[Number(timeBtn.dataset.idx)];
        if (p) window.LiordarkClientTime.open(p.id, () => runSearch(activeQuery));
        return;
      }
      if (replaceBtn) {
        const p = lastClientProfiles[Number(replaceBtn.dataset.idx)];
        if (p) openReplaceAccount(p.id, p.platform, p.email, p.clientPhone);
        return;
      }

      if (viewBtn) {
        const p = lastClientProfiles[Number(viewBtn.dataset.idx)];
        if (p) viewClientAccountRow(p);
        return;
      }
      if (sendBtn) {
        const p = lastClientProfiles[Number(sendBtn.dataset.idx)];
        if (p) sendEntrega(sendTo(p), p, { profileId: p.id });
        return;
      }
      if (renewBtn) {
        const p = lastClientProfiles[Number(renewBtn.dataset.idx)];
        if (p) sendRenewalManual(p);
        return;
      }
      // Solo marca el check (renewal_status) — NO toca el vencimiento de
      // la cuenta. Renovar la cuenta de verdad es un proceso aparte que
      // hace el admin a mano (Accesos > la cuenta > 🔄 Renovar).
      if (renewalBtn) {
        const next = RENEWAL_NEXT[renewalBtn.dataset.status || ""];
        await api("/profiles/" + renewalBtn.dataset.profileId + "/renewal", { method: "POST", body: JSON.stringify({ status: next }) });
      } else if (releaseBtn) {
        const p = lastClientProfiles[Number(releaseBtn.dataset.idx)];
        if (!confirmRelease(p && p.platform, p && p.profileName, p && p.clientPhone)) return;
        await api("/profiles/" + releaseBtn.dataset.profileId + "/release", { method: "POST" });
      } else {
        return;
      }

      runSearch(activeQuery);
    });
  }

  function initClientSummarySend() {
    document.getElementById("access-summary-send-btn").addEventListener("click", async () => {
      const all = lastClientProfiles.concat(lastClientOverrides.map(o => ({ ...o, pin: "", isOverride: true })));
      if (all.length === 0) return;
      const phone = all[0].clientPhone;
      const w = window.open("", "_blank");
      const urls = await Promise.all(all.map(it => it.id && !it.isOverride ? panelUrlFor({ profileId: it.id }) : panelUrlFor({ platform: it.platform, email: it.email, clientPhone: it.clientPhone })));
      const link = waLink(phone, msgResumen(all, urls));
      if (w) w.location = link; else window.open(link, "_blank");
    });
  }

  // ─────────────────────────────────────────────────────────────
  // INIT
  // ─────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────
  // VENCIDAS (historial) — salen en la misma búsqueda, debajo de las
  // activas y más opacas. Solo lectura: ya se archivaron al vencer.
  // ─────────────────────────────────────────────────────────────

  function renderArchivedAccount(a) {
    const clients = a.profiles.filter(p => p.clientPhone);
    const clientsHtml = clients.length
      ? clients.map(p => `<li>${escapeHtml(p.clientPhone)}${p.profileName ? " · " + escapeHtml(p.profileName) : ""}</li>`).join("")
      : `<li class="text-muted">Sin clientes asignados al vencer</li>`;

    return `
      <details class="access-history-item">
        <summary>
          <span class="access-history-platform">${escapeHtml(a.platform)}</span>
          <span class="text-muted">${escapeHtml(a.email)}</span>
          <span class="text-muted">Venció: ${fmtDateLong(a.expiresAt)}</span>
        </summary>
        <div class="access-history-detail">
          <div>🔑 ${escapeHtml(a.password)}</div>
          ${a.provider ? `<div>🏷 ${escapeHtml(a.provider)}</div>` : ""}
          <div class="text-muted">Archivada: ${fmtDateLong(a.archivedAt.slice(0, 10))}</div>
          <div class="access-history-clients">
            <b>Clientes al momento de vencer:</b>
            <ul>${clientsHtml}</ul>
          </div>
        </div>
      </details>
    `;
  }


  // ─────────────────────────────────────────────────────────────
  // PEDIDO (combo) — vender varias plataformas de una vez al mismo
  // cliente y armar un solo mensaje de WhatsApp con todo, para no tener
  // que enviar cada cuenta por separado en pedidos combo.
  // ─────────────────────────────────────────────────────────────

  // Estado de la ventana: plataforma → { qty, months }
  let comboPlatforms = [];
  let comboSel = new Map();
  const COMBO_MONTHS = [1, 2, 3, 6, 12];
  const COMBO_COLORS = [["netflix", "#e0464f"], ["disney", "#3b6fd4"], ["max", "#7b4fc4"], ["hbo", "#7b4fc4"], ["prime", "#2fa4d6"], ["amazon", "#2fa4d6"], ["spotify", "#2aa655"], ["youtube", "#e0464f"], ["chatgpt", "#1d9b85"], ["openai", "#1d9b85"], ["claude", "#d6753b"], ["crunchy", "#e8801a"], ["vix", "#d9a400"], ["paramount", "#2d63c8"], ["apple", "#444b57"], ["canva", "#2bb5c8"], ["capcut", "#333b45"], ["office", "#d9531e"], ["microsoft", "#d9531e"], ["duolingo", "#58b32a"], ["star", "#3b6fd4"], ["iptv", "#6c5ce7"], ["gemini", "#4a7de0"], ["perplexity", "#1f8a9b"], ["tinder", "#e8506a"]];
  const COMBO_FALLBACK = ["#e0464f", "#3b6fd4", "#7b4fc4", "#2fa4d6", "#2aa655", "#1d9b85", "#d6753b", "#c4437a", "#6c5ce7", "#4f9a2f"];
  function comboColor(name) {
    const n = String(name).toLowerCase();
    for (const [k, c] of COMBO_COLORS) if (n.includes(k)) return c;
    let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return COMBO_FALLBACK[h % COMBO_FALLBACK.length];
  }
  function comboInitial(name) {
    const t = String(name).trim();
    if (/^disney/i.test(t)) return "D+";
    return (t[0] || "?").toUpperCase();
  }
  function comboDays(m) { return m === 12 ? 365 : m * 30; }
  function comboExpiry(m) {
    const ymd = addDaysISO(todayISO(), comboDays(m));
    const [y, mo, d] = ymd.split("-").map(Number);
    const mes = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][mo - 1];
    return `${String(d).padStart(2, "0")} ${mes} ${y}`;
  }
  function comboMaxOf(p) { return Math.max(1, Math.min(p.sellableCount, 10)); }

  // La grilla se arma UNA vez; después solo se cambian clases/textos (sin parpadeo).
  function renderComboGrid() {
    const grid = document.getElementById("combo-order-platforms");
    if (comboPlatforms.length === 0) { grid.innerHTML = `<p class="co-empty">No hay plataformas cargadas en Accesos.</p>`; return; }
    grid.innerHTML = comboPlatforms.map((p, i) => {
      const free = p.sellableCount;
      const stock = free > 0 ? `${free} ${free === 1 ? "libre" : "libres"}` : "Sin stock";
      return `<button type="button" class="co-tile" data-i="${i}" ${free > 0 ? "" : "disabled"} style="--c:${comboColor(p.platform)}" aria-pressed="false">
        <span class="co-badge">1</span>
        <span class="co-ic">${escapeHtml(comboInitial(p.platform))}</span>
        <span class="co-name">${escapeHtml(p.platform)}</span>
        <span class="co-stock${free > 0 && free <= 2 ? " low" : ""}">${stock}</span>
      </button>`;
    }).join("");
  }

  const comboRows = new Map(); // plataforma → nodo de su fila

  function comboCreateRow(p) {
    const row = document.createElement("div");
    row.className = "co-row co-enter";
    row.dataset.p = p.platform;
    row.innerHTML = `
      <div class="co-row-top">
        <span class="co-ic" style="--c:${comboColor(p.platform)}">${escapeHtml(comboInitial(p.platform))}</span>
        <div class="co-row-n"><b>${escapeHtml(p.platform)}</b><small class="co-exp"></small></div>
        <div class="co-qty"><button type="button" data-act="minus" aria-label="Menos">−</button><span class="co-qn"></span><button type="button" data-act="plus" aria-label="Más">+</button></div>
      </div>
      <div class="co-months">${COMBO_MONTHS.map(m => `<button type="button" data-m="${m}">${m}</button>`).join("")}</div>
      <div class="co-warn-wrap"><div class="co-warn"></div></div>`;
    row.addEventListener("animationend", () => row.classList.remove("co-enter"), { once: true });
    return row;
  }

  function comboFillRow(row, p, sel, animateQty) {
    row.querySelector(".co-exp").textContent = "vence " + comboExpiry(sel.months);
    const qn = row.querySelector(".co-qn");
    if (qn.textContent !== String(sel.qty)) {
      const up = Number(qn.textContent || 0) <= sel.qty;
      qn.textContent = String(sel.qty);
      if (animateQty && qn.animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        qn.animate([{ opacity: 0.2, transform: `translateY(${up ? 7 : -7}px)` }, { opacity: 1, transform: "none" }], { duration: 150, easing: "ease-out" });
      }
    }
    row.querySelectorAll(".co-months button").forEach(b => b.classList.toggle("on", Number(b.dataset.m) === sel.months));
    const w = row.querySelector(".co-warn-wrap");
    row.querySelector(".co-warn").textContent = sel.warn ? `⚠ Máximo ${comboMaxOf(p)} ${comboMaxOf(p) === 1 ? "perfil" : "perfiles"} (solo hay ${p.sellableCount} ${p.sellableCount === 1 ? "libre" : "libres"})` : row.querySelector(".co-warn").textContent;
    w.classList.toggle("show", !!sel.warn);
  }

  function comboRemoveRow(platform) {
    const row = comboRows.get(platform);
    if (!row) return;
    comboRows.delete(platform);
    row.classList.remove("co-enter");
    row.style.height = row.offsetHeight + "px";
    row.style.overflow = "hidden";
    void row.offsetHeight;
    row.classList.add("co-leave");
    row.style.height = "0px";
    const done = () => row.remove();
    row.addEventListener("transitionend", (e) => { if (e.propertyName === "height") done(); });
    setTimeout(done, 400);
  }

  // Actualiza solo lo que cambió: tarjeta, fila, aviso vacío y botón.
  function comboSync(p, mode) {
    const sel = comboSel.get(p.platform);
    const grid = document.getElementById("combo-order-platforms");
    const tile = grid.querySelector(`.co-tile[data-i="${comboPlatforms.indexOf(p)}"]`);
    if (tile) {
      tile.classList.toggle("on", !!sel);
      tile.setAttribute("aria-pressed", sel ? "true" : "false");
      if (sel) tile.querySelector(".co-badge").textContent = String(sel.qty);
    }
    const box = document.getElementById("combo-order-detail");
    if (mode === "add" && sel) {
      const old = comboRows.get(p.platform);
      if (old) { comboRows.delete(p.platform); old.remove(); }
      const row = comboCreateRow(p);
      comboFillRow(row, p, sel, false);
      // mantener el orden de la grilla
      const idx = comboPlatforms.indexOf(p);
      let before = null;
      for (let j = idx + 1; j < comboPlatforms.length && !before; j++) { const r = comboRows.get(comboPlatforms[j].platform); if (r) before = r; }
      box.insertBefore(row, before || document.getElementById("co-detail-empty"));
      comboRows.set(p.platform, row);
    } else if (mode === "remove") {
      comboRemoveRow(p.platform);
    } else if (sel) {
      const row = comboRows.get(p.platform);
      if (row) comboFillRow(row, p, sel, true);
    }
    let total = 0;
    comboSel.forEach(v => { total += v.qty; });
    document.getElementById("co-detail-empty").hidden = comboSel.size > 0;
    const submit = document.getElementById("combo-order-submit");
    submit.disabled = total === 0;
    submit.textContent = total ? `Asignar y enviar · ${total} ${total === 1 ? "perfil" : "perfiles"}` : "Asignar y enviar";
  }

  function comboResetDetail() {
    comboRows.clear();
    document.getElementById("combo-order-detail").innerHTML = `<p class="co-empty" id="co-detail-empty">Elige una o más plataformas.</p>`;
    const submit = document.getElementById("combo-order-submit");
    submit.disabled = true;
    submit.textContent = "Asignar y enviar";
  }

  async function openComboOrderModal() {
    document.getElementById("combo-order-form").reset();
    document.getElementById("combo-order-error").hidden = true;
    comboSel = new Map();
    comboPlatforms = [];
    document.getElementById("combo-order-platforms").innerHTML = `<p class="co-empty">Cargando plataformas…</p>`;
    comboResetDetail();
    document.getElementById("combo-order-modal").hidden = false;

    const { platforms } = await api("/platforms");
    comboPlatforms = platforms
      .map((p, i) => ({ ...p, _i: i }))
      .sort((a, b) => ((b.sellableCount > 0) - (a.sellableCount > 0)) || (a._i - b._i));
    renderComboGrid();
    comboResetDetail();
  }

  function buildComboMessage(sold, urls) {
    const bloques = sold.map((p, i) => msgEntrega(p, urls && urls[i])).join("\n\n———————————————\n\n");
    return bloques + "\n\n———————————————\n\n💜 *¡Gracias por tu compra!* <3";
  }

  function initComboOrderModal() {
    document.getElementById("combo-order-cancel").addEventListener("click", () => {
      document.getElementById("combo-order-modal").hidden = true;
    });

    document.getElementById("combo-order-platforms").addEventListener("click", (e) => {
      const tile = e.target.closest(".co-tile");
      if (!tile || tile.disabled) return;
      const p = comboPlatforms[Number(tile.dataset.i)];
      if (!p) return;
      tile.blur();
      if (comboSel.has(p.platform)) { comboSel.delete(p.platform); comboSync(p, "remove"); }
      else { comboSel.set(p.platform, { qty: 1, months: 1 }); comboSync(p, "add"); }
    });

    document.getElementById("combo-order-detail").addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    document.getElementById("combo-order-detail").addEventListener("click", (e) => {
      const row = e.target.closest(".co-row");
      if (!row || row.classList.contains("co-leave")) return;
      e.preventDefault();
      const p = comboPlatforms.find(x => x.platform === row.dataset.p);
      const sel = p && comboSel.get(p.platform);
      if (!sel) return;
      const act = e.target.closest("[data-act]")?.dataset.act;
      const m = Number(e.target.closest("[data-m]")?.dataset.m);
      if (act === "minus") { sel.qty = Math.max(1, sel.qty - 1); sel.warn = false; }
      else if (act === "plus") {
        if (sel.qty >= comboMaxOf(p)) sel.warn = true; else sel.qty++;
      } else if (m) { sel.months = m; sel.warn = false; }
      else return;
      comboSync(p, "update");
    });

    document.getElementById("combo-order-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errorEl = document.getElementById("combo-order-error");
      errorEl.hidden = true;

      const phone = document.getElementById("combo-order-phone").value.trim();
      const items = [];
      for (const p of comboPlatforms) {
        const sel = comboSel.get(p.platform);
        if (sel) items.push({ platform: p.platform, qty: sel.qty, months: sel.months });
      }
      if (!phone) { errorEl.textContent = "Falta el celular del cliente."; errorEl.hidden = false; return; }
      if (items.length === 0) { errorEl.textContent = "Elige al menos una plataforma."; errorEl.hidden = false; return; }

      // Ventana en blanco al instante (antes de esperar al servidor) para que el
      // navegador no bloquee WhatsApp; luego se le pone el mensaje con el enlace.
      const waWin = window.open("", "_blank");
      const submit = document.getElementById("combo-order-submit");
      submit.disabled = true;
      try {
        const { sold, failed } = await api("/combo-order", {
          method: "POST",
          body: JSON.stringify({ phone, items }),
        });

        if (sold.length === 0) {
          errorEl.textContent = "No se pudo vender ninguna plataforma (sin stock).";
          errorEl.hidden = false;
          if (waWin) waWin.close();
          return;
        }

        document.getElementById("combo-order-modal").hidden = true;
        const urls = await Promise.all(sold.map(p => p && (p.profileId || p.id) ? panelUrlFor({ profileId: p.profileId || p.id }) : ""));
        const comboLink = waLink(phone, buildComboMessage(sold, urls));
        if (waWin) waWin.location = comboLink; else window.open(comboLink, "_blank");

        if (failed.length > 0) {
          alert("Se vendieron " + sold.length + " perfil(es). Sin stock para: " + failed.join(", ") + ".");
        }

        await refresh();
      } catch (err) {
        if (waWin) waWin.close();
        errorEl.textContent = err.message || "No se pudo crear el pedido.";
        errorEl.hidden = false;
      } finally {
        submit.disabled = comboSel.size === 0;
      }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RENOVACIÓN CON PROVEEDOR (Pagos > Renovaciones)
  // Cuentas de Accesos marcadas con "avisar renovación con proveedor" —
  // se venden como plan anual pero se pagan mes a mes. Solo lectura acá;
  // se activa/edita desde el modal de la cuenta en Accesos.
  // ─────────────────────────────────────────────────────────────

  let cachedProviderRenewals = [];

  // Mismo umbral que accountStatus() del backend (WARNING_THRESHOLD_DAYS=3)
  // — para que el color acá signifique lo mismo que en el resto del panel.
  function providerRenewalDaysInfo(nextDate) {
    if (!nextDate) return { cls: "", text: "" };
    const days = Math.round((new Date(nextDate + "T00:00:00Z") - new Date(todayISO() + "T00:00:00Z")) / 86_400_000);
    if (days < 0) return { cls: "expired", text: Math.abs(days) + "d vencido" };
    if (days <= 3) return { cls: "pending", text: days === 0 ? "Vence hoy" : days + "d restantes" };
    return { cls: "matched", text: days + "d restantes" };
  }

  function renderProviderRenewal(a) {
    const li = document.createElement("li");
    li.className = "catalog-item";
    li.dataset.id = a.id;
    const daysInfo = providerRenewalDaysInfo(a.providerRenewalNextDate);
    li.innerHTML = `
      <div class="catalog-thumb catalog-thumb-empty">🔁</div>
      <div class="catalog-main">
        <div class="catalog-name">${escapeHtml(a.platform)} — ${escapeHtml(a.email)}</div>
        <div class="catalog-desc">
          ${a.providerRenewalCost ? `💰 ${escapeHtml(a.providerRenewalCost)} ${escapeHtml(a.providerRenewalCurrency)} ·` : ""}
          📅 Próxima renovación: ${a.providerRenewalNextDate ? fmtDateLong(a.providerRenewalNextDate) : "—"}
          ${daysInfo.text ? ` · <span class="feed-status ${daysInfo.cls}">${escapeHtml(daysInfo.text)}</span>` : ""}
        </div>
      </div>
      <div class="catalog-actions">
        <button class="btn-secondary btn-sm provider-renewal-support-btn" title="Pedir soporte al proveedor por WhatsApp">🔑 Soporte</button>
        <button class="btn-secondary btn-sm provider-renewal-renew-btn" title="Pedir al proveedor que renueve esta cuenta">🔁 Renovar</button>
        <button class="btn-secondary btn-sm provider-renewal-edit-btn" title="Editar cuenta (correo/contraseña)">✏️ Editar</button>
        <button class="icon-btn-sm provider-renewal-done-btn" title="Marcar como renovado (+1 mes)">✅</button>
      </div>
    `;
    return li;
  }

  function renderProviderRenewalList() {
    const list  = document.getElementById("provider-renewal-list");
    const empty = document.getElementById("provider-renewal-empty");
    if (!list) return;
    list.innerHTML = "";
    // Solo plataformas sin cerebro: si no hay ninguna, la sección no se muestra.
    const wrap = document.getElementById("provider-renewal-wrap");
    if (wrap) wrap.hidden = cachedProviderRenewals.length === 0;
    if (cachedProviderRenewals.length === 0) { empty.hidden = false; return; }
    empty.hidden = true;
    for (const a of cachedProviderRenewals) list.appendChild(renderProviderRenewal(a));
  }

  async function loadProviderRenewals() {
    const { accounts } = await api("/provider-renewals");
    cachedProviderRenewals = accounts;
    renderProviderRenewalList();
  }

  function initProviderRenewalListActions() {
    const list = document.getElementById("provider-renewal-list");
    if (!list) return;
    list.addEventListener("click", async (e) => {
      const li = e.target.closest(".catalog-item");
      if (!li) return;
      const id = Number(li.dataset.id);
      const account = cachedProviderRenewals.find(a => a.id === id);
      if (!account) return;

      if (e.target.closest(".provider-renewal-support-btn") || e.target.closest(".provider-renewal-renew-btn")) {
        await loadProviderCatalog();
        if (!account.provider) return alert("Esta cuenta no tiene proveedor asignado. Edítala y elige uno primero.");
        const phone = providerWhatsapp(account.provider);
        if (!phone) return alert(`No hay WhatsApp guardado para "${account.provider}". Agrégalo en Configuración > Proveedores.`);
        const isRenew = !!e.target.closest(".provider-renewal-renew-btn");
        const msg = isRenew
          ? `Hola! Necesito que renueves esta cuenta de *${account.platform}*.\n📧 Correo: ${account.email}\n🔑 Contraseña: ${account.password}`
          : providerSupportText(account);
        window.open(waLink(phone, msg), "_blank");
        return;
      }

      if (e.target.closest(".provider-renewal-edit-btn")) {
        openEditModal(id);
        return;
      }

      if (e.target.closest(".provider-renewal-done-btn")) {
        if (!confirm(`¿Marcar "${account.platform} — ${account.email}" como renovado? La próxima fecha se adelanta un mes.`)) return;
        try {
          await api("/accounts/" + id + "/provider-renewal/mark-renewed", { method: "POST" });
          await loadProviderRenewals();
        } catch (err) { alert(err.message || "No se pudo marcar como renovado."); }
      }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // CUENTAS POR CAMBIAR CONTRASEÑA — se sacó a algún cliente que no
  // renovó (ver runRenewalCutover en access.service.ts) y no debe poder
  // volver a entrar con la contraseña vieja.
  // ─────────────────────────────────────────────────────────────

  let cachedPasswordChangeAccounts = [];

  function renderPasswordChangeItem(a) {
    const li = document.createElement("li");
    li.className = "brain-row brain-task";
    li.dataset.id = a.id;
    li.innerHTML = `
      <div class="brain-row-main">
        <b>${escapeHtml(a.platform)}</b>
        <div class="brain-login">Correo: <b>${escapeHtml(a.email)}</b> · Contraseña actual: <b>${escapeHtml(a.password)}</b></div>
      </div>
      <div class="brain-row-actions">
        <button class="btn-secondary btn-sm password-change-edit-btn" type="button">✏️ Cambiar</button>
        <button class="btn-primary btn-sm password-change-done-btn" type="button">✅ Ya la cambié</button>
      </div>
    `;
    return li;
  }

  function renderPasswordChangeList() {
    const list  = document.getElementById("password-change-list");
    const empty = document.getElementById("password-change-empty");
    const badge = document.getElementById("password-change-count");
    if (!list) return;
    list.innerHTML = "";
    badge.textContent = String(cachedPasswordChangeAccounts.length);
    const wrap = document.getElementById("password-change-wrap");
    if (wrap) wrap.hidden = cachedPasswordChangeAccounts.length === 0;
    if (empty) empty.hidden = true;
    for (const a of cachedPasswordChangeAccounts) list.appendChild(renderPasswordChangeItem(a));
    // Renovaciones › Tareas: el contador y el «Nada pendiente» (ver brain.js).
    document.dispatchEvent(new CustomEvent("renewals:tasks"));
  }

  async function loadPasswordChangePending() {
    try {
      const { accounts } = await api("/password-change-pending");
      cachedPasswordChangeAccounts = accounts;
      renderPasswordChangeList();
    } catch { /* se reintenta en el próximo ciclo */ }
  }

  function initPasswordChangeListActions() {
    const list = document.getElementById("password-change-list");
    if (!list) return;
    list.addEventListener("click", async (e) => {
      const li = e.target.closest("li[data-id]");
      if (!li) return;
      const id = Number(li.dataset.id);

      if (e.target.closest(".password-change-edit-btn")) {
        openEditModal(id);
        return;
      }
      if (e.target.closest(".password-change-done-btn")) {
        if (!confirm("¿Ya cambiaste la contraseña de esta cuenta?\n\nSe le avisa la nueva contraseña a quien se quedó (por su campanita, no por WhatsApp).")) return;
        try {
          await api("/accounts/" + id + "/password-changed", { method: "POST" });
          await loadPasswordChangePending();
        } catch (err) { alert(err.message || "No se pudo marcar."); }
      }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // DISPARO MANUAL DEL CORTE DE RENOVACIÓN — automático a las 6am, esto
  // es para una gestión puntual sin esperar a la corrida diaria. Es
  // idempotente (ver runRenewalCutover), no pasa nada si se usa de más.
  // ─────────────────────────────────────────────────────────────

  function initRenewalCutoverButton() {
    const btn = document.getElementById("renewal-cutover-run-btn");
    const status = document.getElementById("renewal-cutover-status");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      status.hidden = true;
      try {
        const result = await api("/renewal-cutover/run", { method: "POST" });
        status.hidden = false;
        status.textContent =
          `✅ Procesado: ${result.cleaned.length} cuenta(s) con perfiles liberados · ` +
          `${result.relocated} cliente(s) movidos a otra cuenta · ${result.pendingNew} a Pendientes de cuenta nueva · ` +
          `${result.assignedPending} pendiente(s) asignados.`;
        await loadPasswordChangePending();
        if (window.LiordarkFullRenewals) window.LiordarkFullRenewals.load();
        await loadProviderRenewals();
      } catch (err) {
        status.hidden = false;
        status.textContent = "⚠️ " + (err.message || "No se pudo procesar.");
      } finally {
        btn.disabled = false;
      }
    });
  }

  let initialized = false;
  function init() {
    if (initialized) return;
    initialized = true;
    initBulkModal();
    initEditModal();
    initReplaceAllModal();
    initProfileModal();
    initFullClientModal();
    initSearch();
    initClientSummarySend();
    initPayLinkModal();
    initClientSummaryActions();
    initProviderRenewalListActions();
    initPasswordChangeListActions();
    initRenewalCutoverButton();
    initComboOrderModal();
    document.getElementById("access-platform-back").addEventListener("click", closePlatformDetail);
    document.getElementById("access-platform-focus-clear").addEventListener("click", clearAccountFocus);
    document.getElementById("access-platform-compact-toggle").addEventListener("click", togglePlatformCompact);
    document.getElementById("access-platform-sort-toggle").addEventListener("click", togglePlatformSort);
    document.getElementById("access-platform-empty-toggle").addEventListener("click", togglePlatformEmpty);
  }

  // openBulkAdd({ platform }) — abre "+ Agregar cuentas" desde otras pantallas.
  function openBulkAdd(opts) {
    init();
    return openBulkModal(opts);
  }

  // Stock en vivo: con Accesos a la vista en la grilla de plataformas (sin
  // detalle, búsqueda ni ventana abierta) los «N disponible(s)» se actualizan
  // solos. Si estás trabajando dentro de una plataforma no se toca nada.
  document.addEventListener("liordark:stock-changed", () => {
    const app = document.getElementById("app");
    if (!app || app.dataset.mpView !== "access" || document.hidden) return;
    if (activePlatformDetail !== null || activeQuery) return;
    if (!document.getElementById("access-client-summary").hidden) return;
    if (document.querySelector(".modal-backdrop:not([hidden])")) return;
    load().catch(() => {});
  });

  window.LiordarkAccess = {
    api, waLink,
    reloadOpenPlatform,
    async refreshAccounts(ids) { for (const id of new Set(ids)) await refreshAccountInPlace(id); },
    init, load, loadProviderRenewals, loadPasswordChangePending, openComboOrderModal, openBulkAdd };
})();
