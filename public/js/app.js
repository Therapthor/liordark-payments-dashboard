(() => {
  "use strict";

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  function fmtMoney(n) {
    const num = Number(n) || 0;
    return "S/ " + num.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // ─────────────────────────────────────────────────────────────
  // OJITO — ocultar/mostrar montos (persiste entre sesiones)
  // ─────────────────────────────────────────────────────────────

  const MONEY_MASK = "***";
  let moneyHidden = localStorage.getItem("ldp_money_hidden") === "1";

  /** Reemplaza el número de un texto tipo "S/ 1,234.56" por ***, dejando el prefijo. */
  function maskMoneyText(rawText) {
    return String(rawText).replace(/[\d.,]+/g, MONEY_MASK);
  }

  /** Escribe un valor de dinero en un elemento existente, guardando el real para poder revelarlo. */
  function setMoneyText(el, rawText) {
    el.dataset.raw = rawText;
    el.textContent = moneyHidden ? maskMoneyText(rawText) : rawText;
  }

  /** HTML de un valor de dinero para usar dentro de innerHTML/templates. */
  function moneyValueHtml(rawText) {
    const shown = moneyHidden ? maskMoneyText(rawText) : rawText;
    return `<span class="money-value" data-raw="${escapeHtml(rawText)}">${escapeHtml(shown)}</span>`;
  }

  function refreshMoneyVisibility() {
    document.querySelectorAll("[data-raw]").forEach(el => {
      el.textContent = moneyHidden ? maskMoneyText(el.dataset.raw) : el.dataset.raw;
    });
    if (chart) chart.update(); // los ticks del eje Y también deben ocultarse/mostrarse
  }

  function initMoneyToggle() {
    const btn = document.getElementById("money-toggle");
    updateMoneyToggleBtn(btn);
    btn.addEventListener("click", () => {
      moneyHidden = !moneyHidden;
      localStorage.setItem("ldp_money_hidden", moneyHidden ? "1" : "0");
      refreshMoneyVisibility();
      updateMoneyToggleBtn(btn);
    });
  }
  function updateMoneyToggleBtn(btn) {
    btn.textContent = moneyHidden ? "🙈" : "👁";
    btn.title = moneyHidden ? "Mostrar montos" : "Ocultar montos";
    btn.classList.toggle("muted", moneyHidden);
  }

  function fmtDateLong(ymd) {
    const [y, m, d] = ymd.split("-");
    return `${d}/${m}/${y}`;
  }

  function fmtMonthName(yyyyMM) {
    const [y, m] = yyyyMM.split("-");
    const meses = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
    return meses[Number(m) - 1] + " " + y;
  }

  function pluralPagos(count) {
    return count + (count === 1 ? " pago" : " pagos");
  }

  // SQLite guarda "YYYY-MM-DD HH:MM:SS" en UTC pero sin decirlo — si se
  // parsea tal cual, el navegador lo toma como hora LOCAL suya, no UTC, y
  // todo sale corrido (en Perú, 5 horas adelantado). Se fuerza el sufijo
  // "Z" solo cuando el string no trae ya su propia zona horaria.
  function toUtcISOString(s) {
    if (typeof s !== "string") return s;
    if (/[Zz]|[+-]\d{2}:?\d{2}$/.test(s)) return s;
    return s.replace(" ", "T") + "Z";
  }

  function fmtTime(iso) {
    try {
      return new Date(toUtcISOString(iso)).toLocaleTimeString("es-PE", {
        timeZone: "America/Lima", hour: "2-digit", minute: "2-digit",
      });
    } catch { return ""; }
  }

  function todayLima() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());
  }

  async function api(path, options = {}) {
    const res = await fetch("/api" + path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (res.status === 401) {
      showLogin();
      throw new Error("No autenticado");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || "Error de red");
    return data;
  }

  // ─────────────────────────────────────────────────────────────
  // SONIDO — beep generado en el navegador, sin archivo de audio
  // ─────────────────────────────────────────────────────────────

  // Una nota por aviso, cada uno con su tono, para reconocerlos de oído:
  //   pago      → «ding» agudo y suave
  //   cliente   → nota grave y redonda
  //   código    → «tic» corto y muy agudo (solo tus búsquedas)
  //   manual    → alarma corta (Canva/Gemini por activar, pedido sin stock)
  //   soporte   → nota que baja (reporte de cliente o mayorista)
  // Nunca suenan encima: si llegan juntos, van uno tras otro (1,5 s), y si
  // el mismo aviso se repite en ese rato, suena una sola vez.
  let audioCtx = null;
  function tone(freq, opts) {
    const o = Object.assign({ type: "sine", dur: 0.35, vol: 0.18, at: 0, glideTo: null }, opts || {});
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = audioCtx.currentTime + o.at;
    const osc  = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = o.type;
    osc.frequency.setValueAtTime(freq, t0);
    if (o.glideTo) osc.frequency.exponentialRampToValueAtTime(o.glideTo, t0 + o.dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(o.vol, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + o.dur + 0.05);
  }
  const SOUNDS = {
    payment:  () => tone(1046, { dur: 0.45 }),
    customer: () => tone(523, { type: "triangle", dur: 0.4, vol: 0.2 }),
    code:     () => tone(1760, { dur: 0.18, vol: 0.14 }),
    manual:   () => { tone(740, { type: "square", dur: 0.16, vol: 0.09 }); tone(740, { type: "square", dur: 0.16, vol: 0.09, at: 0.22 }); },
    support:  () => tone(880, { type: "triangle", dur: 0.5, vol: 0.2, glideTo: 440 }),
  };
  const SOUND_GAP_MS = 1500;
  let lastSoundAt = 0;
  let lastSoundName = "";
  let soundTimer = null;
  const soundQueue = [];
  function soundMuted() {
    try { return localStorage.getItem("ldp_muted") === "1"; } catch { return false; }
  }
  function playNow(name) {
    lastSoundAt = Date.now();
    lastSoundName = name;
    try { SOUNDS[name](); } catch { /* navegador sin soporte de audio — no crítico */ }
  }
  function drainSounds() {
    if (soundTimer || !soundQueue.length) return;
    soundTimer = setTimeout(() => {
      soundTimer = null;
      const next = soundQueue.shift();
      if (next && !soundMuted()) playNow(next);
      drainSounds();
    }, Math.max(0, lastSoundAt + SOUND_GAP_MS - Date.now()));
  }
  function playSound(name) {
    if (!SOUNDS[name] || soundMuted()) return;
    const recent = Date.now() - lastSoundAt < SOUND_GAP_MS;
    if (recent && lastSoundName === name) return;  // el mismo aviso repetido
    if (soundQueue.includes(name)) return;
    if (!recent && !soundTimer) { playNow(name); return; }
    soundQueue.push(name);
    drainSounds();
  }

  function initSoundToggle() {
    const btn = document.getElementById("sound-toggle");
    const muted = localStorage.getItem("ldp_muted") === "1";
    updateSoundBtn(btn, muted);
    btn.addEventListener("click", () => {
      const nowMuted = localStorage.getItem("ldp_muted") === "1";
      localStorage.setItem("ldp_muted", nowMuted ? "0" : "1");
      updateSoundBtn(btn, !nowMuted);
      if (nowMuted) playSound("payment"); // feedback al reactivar
    });
  }
  function updateSoundBtn(btn, muted) {
    btn.textContent = muted ? "🔕" : "🔔";
    btn.classList.toggle("muted", muted);
    btn.title = muted ? "Sonido desactivado — clic para activar" : "Sonido activado — clic para silenciar";
  }

  // ─────────────────────────────────────────────────────────────
  // AUTH
  // ─────────────────────────────────────────────────────────────

  // Entrada solo con llave (hay llaves registradas): sin contraseña, un
  // solo botón grande «Entrar con llave de acceso» y una línea de ayuda.
  const passkeySupported = !!(window.LiordarkPasskey && window.LiordarkPasskey.supported());
  function setLoginMode(passkeyOnly) {
    const form = document.getElementById("login-form");
    const pwd = document.getElementById("login-password");
    const pk = document.getElementById("login-passkey");
    form.classList.toggle("login-passkey-only", passkeyOnly);
    pwd.hidden = passkeyOnly;
    pwd.disabled = passkeyOnly;
    form.querySelector('button[type="submit"]').hidden = passkeyOnly;
    document.getElementById("login-passkey-or").hidden = passkeyOnly || !passkeySupported;
    pk.hidden = !passkeyOnly && !passkeySupported;
    pk.classList.toggle("login-passkey-main", passkeyOnly);
    document.getElementById("login-passkey-hint").hidden = !passkeyOnly;
  }

  function showLogin(passkeyOnly) {
    if (typeof passkeyOnly === "boolean") setLoginMode(passkeyOnly);
    document.getElementById("login-screen").hidden = false;
    document.getElementById("app").hidden = true;
    // Conexión ya bloqueada: GAME OVER de entrada.
    fetch("/api/auth/login-status", { credentials: "include" })
      .then(r => r.json())
      .then(d => {
        if (d && typeof d.passkeyOnly === "boolean") setLoginMode(d.passkeyOnly);
        if (d && d.blocked && window.LiordarkGameOver) window.LiordarkGameOver.show(d.ip);
      })
      .catch(() => {});
  }
  function showApp() {
    document.getElementById("login-screen").hidden = true;
    document.getElementById("app").hidden = false;
  }

  async function checkAuth() {
    try {
      const { authenticated, passkeyOnly } = await api("/auth/me");
      if (authenticated) { showApp(); boot(); }
      else showLogin(!!passkeyOnly);
    } catch {
      showLogin();
    }
  }

  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = document.getElementById("login-password").value;
    const errorEl = document.getElementById("login-error");
    errorEl.hidden = true;
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      // Alguien registró una llave mientras esta pantalla estaba abierta.
      if (res.status === 403 && data?.passkeyOnly) {
        setLoginMode(true);
        errorEl.textContent = data.message;
        errorEl.hidden = false;
        return;
      }
      if (res.status === 403 && data?.blocked && window.LiordarkGameOver) {
        window.LiordarkGameOver.show(data.ip);
        errorEl.textContent = data.message || "Conexión bloqueada.";
        errorEl.hidden = false;
        return;
      }
      if (!res.ok) throw new Error(data?.message || "Contraseña incorrecta");
      showApp();
      boot();
    } catch (err) {
      errorEl.textContent = (err && err.message) || "Contraseña incorrecta";
      errorEl.hidden = false;
    }
  });

  // Entrar con llave de acceso (Face ID / huella). En «solo con llave» el
  // botón se muestra siempre (si el navegador no admite llaves, lo dice).
  (() => {
    const btn = document.getElementById("login-passkey");
    if (!btn || !window.LiordarkPasskey) return;
    if (passkeySupported) {
      btn.hidden = false;
      document.getElementById("login-passkey-or").hidden = false;
    }
    btn.addEventListener("click", async () => {
      const errorEl = document.getElementById("login-error");
      errorEl.hidden = true;
      btn.disabled = true;
      try {
        await window.LiordarkPasskey.login();
        showApp();
        boot();
      } catch (err) {
        errorEl.textContent = (err && err.message) || "No se pudo usar la llave de acceso.";
        errorEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  })();

  document.getElementById("logout-btn").addEventListener("click", async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    location.reload();
  });

  // ─────────────────────────────────────────────────────────────
  // TABS
  // ─────────────────────────────────────────────────────────────

  // "Pagos" es un desplegable con tres sub-vistas (En vivo / Historial /
  // Renovaciones); "Accesos" es un botón directo aparte.
  const ADMIN_VIEW_KEY = "ldp_admin_view";
  const VALID_VIEWS = ["resumen", "access", "codes", "wholesalers", "web-customers", "course", "history", "renewals", "config", "soportes"];

  // «Pagos» no es una vista: abre la última sub-vista usada (Historial o
  // Renovaciones). Así el mismo botón sirve en la barra lateral (PC) y en
  // la barra de pestañas de abajo (celular).
  const PAGOS_VIEW_KEY = "ldp_admin_pagos_view";
  function lastPagosView() {
    try {
      const v = localStorage.getItem(PAGOS_VIEW_KEY);
      if (v === "history" || v === "renewals") return v;
    } catch { /* localStorage bloqueado */ }
    return "history";
  }

  // Cada sección se queda como estaba (scroll, búsqueda, filtros, página) al
  // irse y volver: solo se carga la PRIMERA vez. Tocar otra vez la pestaña ya
  // activa (opts.reset) la deja como nueva: arriba, sin filtros y con datos frescos.
  let activeView = "resumen";
  const visitedViews = new Set(["resumen"]);
  const savedScroll = {};

  // Limpia buscadores/filtros de una sección y la vuelve a su primera pantalla.
  function resetViewState(view) {
    const root = document.getElementById(view === "resumen" ? "view-live" : "view-" + view);
    if (!root) return;
    root.querySelectorAll('input[type="text"], input[type="search"]').forEach(inp => {
      if (inp.closest(".modal-backdrop, [role='dialog']") || !inp.value) return;
      inp.value = "";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Sub-pestañas: vuelven a la primera.
    ["[data-customers-section]", ".cx-tab", "[data-sx-filter]"].forEach(sel => {
      const first = root.querySelector(sel);
      if (first && !first.classList.contains("active")) first.click();
    });
    if (view === "config") { try { localStorage.removeItem(ADMIN_CONFIG_SECTION_KEY); } catch { /* sin almacenamiento */ } }
  }

  function switchView(view, opts) {
    if (view === "pagos") view = lastPagosView();
    if (!VALID_VIEWS.includes(view)) return;
    const reset = !!(opts && opts.reset);
    const fresh = reset || !!(opts && opts.refresh) || !visitedViews.has(view);
    if (activeView) savedScroll[activeView] = window.scrollY;
    const previous = activeView;
    activeView = view;
    visitedViews.add(view);
    if (reset) resetViewState(view);
    try { localStorage.setItem(ADMIN_VIEW_KEY, view); } catch { /* localStorage bloqueado — no crítico */ }

    document.getElementById("view-live").hidden          = view !== "resumen";
    document.getElementById("view-access").hidden        = view !== "access";
    document.getElementById("view-codes").hidden         = view !== "codes";
    document.getElementById("view-wholesalers").hidden   = view !== "wholesalers";
    document.getElementById("view-web-customers").hidden = view !== "web-customers";
    document.getElementById("view-course").hidden        = view !== "course";
    document.getElementById("view-history").hidden       = view !== "history";
    document.getElementById("view-renewals").hidden      = view !== "renewals";
    document.getElementById("view-config").hidden        = view !== "config";
    document.getElementById("view-soportes").hidden      = view !== "soportes";

    const isPagos = view === "history" || view === "renewals";
    if (isPagos) { try { localStorage.setItem(PAGOS_VIEW_KEY, view); } catch { /* localStorage bloqueado */ } }
    // Todos los accesos a una vista (barra lateral, pestañas de abajo,
    // pantalla «Más», selector Historial | Renovaciones) se marcan igual.
    document.querySelectorAll("[data-view]").forEach(btn => {
      const on = btn.dataset.view === view || (btn.dataset.view === "pagos" && isPagos);
      btn.classList.toggle("active", on);
      if (on) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current");
    });

    document.dispatchEvent(new CustomEvent("mp:view", { detail: { view } }));

    // Volver a una sección ya abierta: solo mostrarla y poner el scroll donde estaba.
    const restore = () => window.scrollTo(0, reset ? 0 : (previous !== view ? (savedScroll[view] || 0) : window.scrollY));
    if (!fresh) {
      if (view === "codes" && window.LiordarkCodes && window.LiordarkCodes.onOpen) window.LiordarkCodes.onOpen();
      if (view === "soportes" && window.LiordarkSoporteIA) window.LiordarkSoporteIA.onShow();
      requestAnimationFrame(restore);
      return;
    }
    requestAnimationFrame(restore);
    if (reset && view === "resumen") { loadPendingOrders(); loadApprovedOrders(); }

    if (view === "history") { loadHistory(); loadChart(); }
    if (view === "renewals") {
      loadSmsDays();
      if (window.LiordarkAccess) {
        window.LiordarkAccess.loadProviderRenewals();
        if (window.LiordarkBrain) window.LiordarkBrain.load();
        window.LiordarkAccess.loadPasswordChangePending();
      }
      if (window.LiordarkMasivo) window.LiordarkMasivo.load();
      if (window.LiordarkFullRenewals) window.LiordarkFullRenewals.load();
    }
    if (view === "access" && window.LiordarkAccess) window.LiordarkAccess.load();
    if (view === "codes" && window.LiordarkCodes) window.LiordarkCodes.load();
    if (view === "codes" && window.LiordarkCodesInbox) window.LiordarkCodesInbox.open();
    // Búsqueda rápida: en PC, el cursor queda listo para pegar el correo.
    if (view === "codes" && window.LiordarkCodes && window.LiordarkCodes.onOpen) window.LiordarkCodes.onOpen();
    if (view === "wholesalers" && window.LiordarkWholesalers) window.LiordarkWholesalers.load();
    if (view === "web-customers" && window.LiordarkWebCustomers) window.LiordarkWebCustomers.load();
    if (view === "course" && window.LiordarkCourse) window.LiordarkCourse.load();
    if (view === "soportes" && window.LiordarkSoportes) window.LiordarkSoportes.load();
    if (view === "soportes" && window.LiordarkSoporteIA) window.LiordarkSoporteIA.onShow();
    if (view === "config") {
      let savedSection = "catalog";
      try {
        const stored = localStorage.getItem(ADMIN_CONFIG_SECTION_KEY);
        if (stored && VALID_CONFIG_SECTIONS.includes(stored)) savedSection = stored;
      } catch { /* localStorage bloqueado */ }
      switchConfigSection(savedSection);
    }
  }

  // Para que otras vistas abran una sección (ej. LiordarkCodes.openFor).
  window.LiordarkApp = Object.assign(window.LiordarkApp || {}, { switchView });

  // "Configuración" tiene su propio sub-menú (Catálogo / Métodos de pago /
  // Proveedores) — se maneja aparte del menú principal de arriba.
  const ADMIN_CONFIG_SECTION_KEY = "ldp_admin_config_section";
  const VALID_CONFIG_SECTIONS = ["catalog", "payment-methods", "providers", "security", "avisos", "reviews", "claims", "mail", "backup", "soporte-ia", "telegram", "ozark", "fran", "directos", "temporadas", "prorrateo"];

  function switchConfigSection(section) {
    try { localStorage.setItem(ADMIN_CONFIG_SECTION_KEY, section); } catch { /* localStorage bloqueado */ }

    document.getElementById("config-section-catalog").hidden         = section !== "catalog";
    document.getElementById("config-section-payment-methods").hidden = section !== "payment-methods";
    document.getElementById("config-section-providers").hidden       = section !== "providers";
    document.getElementById("config-section-security").hidden        = section !== "security";
    document.getElementById("config-section-avisos").hidden          = section !== "avisos";
    document.getElementById("config-section-reviews").hidden         = section !== "reviews";
    document.getElementById("config-section-claims").hidden         = section !== "claims";
    document.getElementById("config-section-mail").hidden            = section !== "mail";
    document.getElementById("config-section-backup").hidden          = section !== "backup";
    document.getElementById("config-section-marketing").hidden       = section !== "marketing";
    document.getElementById("config-section-manguito").hidden        = section !== "manguito";
    document.getElementById("config-section-soporte-ia").hidden      = section !== "soporte-ia";
    document.getElementById("config-section-telegram").hidden        = section !== "telegram";
    document.getElementById("config-section-ozark").hidden           = section !== "ozark";
    document.getElementById("config-section-fran").hidden            = section !== "fran";
    document.getElementById("config-section-directos").hidden        = section !== "directos";
    document.getElementById("config-section-temporadas").hidden      = section !== "temporadas";
    document.getElementById("config-section-prorrateo").hidden       = section !== "prorrateo";
    document.querySelectorAll(".config-subnav-item[data-config-section]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.configSection === section);
    });

    if (section === "catalog" && window.LiordarkCatalog) window.LiordarkCatalog.load();
    if (section === "payment-methods" && window.LiordarkSettings) window.LiordarkSettings.loadMethods();
    if (section === "providers" && window.LiordarkSettings) window.LiordarkSettings.loadProviders();
    if (section === "security" && window.LiordarkSecurity) window.LiordarkSecurity.load();
    if (section === "avisos" && window.LiordarkAvisos) window.LiordarkAvisos.load();
    if (section === "temporadas" && window.LiordarkTemporadas) window.LiordarkTemporadas.load();
    if (section === "prorrateo" && window.LiordarkProrrateo) window.LiordarkProrrateo.load();
    if (section === "reviews" && window.LiordarkReviews) window.LiordarkReviews.load();
    if (section === "claims" && window.LiordarkClaims) window.LiordarkClaims.load();
    if (section === "mail" && window.LiordarkMail) window.LiordarkMail.load();
    if (section === "backup" && window.LiordarkBackup) window.LiordarkBackup.load();
    if (section === "marketing" && window.LiordarkMarketing) window.LiordarkMarketing.load();
    if (section === "manguito" && window.LiordarkManguito) window.LiordarkManguito.load();
    if (section === "soporte-ia" && window.LiordarkSoporteIA) window.LiordarkSoporteIA.loadConfig();
    if (section === "telegram" && window.LiordarkTelegram) window.LiordarkTelegram.load();
    if (section === "ozark" && window.LiordarkOzark) window.LiordarkOzark.load();
    if (section === "fran" && window.LiordarkFran) window.LiordarkFran.load();
    if (section === "directos" && window.LiordarkDirectos) window.LiordarkDirectos.load();
  }

  function initConfigSubnav() {
    document.querySelectorAll(".config-subnav-item[data-config-section]").forEach(btn => {
      btn.addEventListener("click", () => switchConfigSection(btn.dataset.configSection));
    });
  }

  function initTabs() {
    // Cualquier botón con data-view cambia de vista (barra lateral, barra
    // de pestañas del celular, pantalla «Más», selector de Pagos).
    document.querySelectorAll("[data-view]").forEach(btn => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.view === "pagos" ? lastPagosView() : btn.dataset.view;
        // Misma pestaña otra vez (o la ya activa) = actualizar y volver al inicio.
        switchView(target, { reset: target === activeView });
      });
    });
  }

  // ─────────────────────────────────────────────────────────────
  // STATS + FEED (vista en vivo)
  // ─────────────────────────────────────────────────────────────

  function renderStats(stats) {
    setMoneyText(document.getElementById("stat-today-total"), fmtMoney(stats.today.total));
    document.getElementById("stat-today-count").textContent   = pluralPagos(stats.today.count);

    // Resumido arriba del gráfico/tabla de Historial.
    const monthTotal = document.getElementById("history-month-total");
    const monthCount = document.getElementById("history-month-count");
    if (monthTotal) setMoneyText(monthTotal, fmtMoney(stats.month.total));
    if (monthCount) monthCount.textContent = pluralPagos(stats.month.count);

    if (stats.lastMonth) {
      const histTotal = document.getElementById("history-lastmonth-total");
      const histCount = document.getElementById("history-lastmonth-count");
      if (histTotal) setMoneyText(histTotal, fmtMoney(stats.lastMonth.total));
      if (histCount) histCount.textContent = pluralPagos(stats.lastMonth.count);
      const label = document.getElementById("history-lastmonth-label");
      if (label) label.textContent = "Mes pasado (" + fmtMonthName(stats.lastMonth.month) + ")";
    }
  }

  // confirmado = verde, pendiente/sin código = amarillo, expirado = rojo
  function statusLabel(status) {
    if (status === "matched")  return "Confirmado";
    if (status === "expired")  return "Expirado";
    if (status === "no_code")  return "Sin código";
    if (status === "unverified") return "⚠️ Sin verificar (no llegó por tu app)";
    return "Pendiente";
  }
  function statusClass(status) {
    if (status === "matched") return "matched";
    if (status === "expired" || status === "unverified") return "expired";
    return "pending"; // agrupa "pending" y "no_code" en amarillo
  }

  function fmtCode(p) {
    return p.hasCode && p.securityCode ? "Cód: " + escapeHtml(p.securityCode) : "Sin código";
  }

  // El teléfono no viaja aparte — va como prefijo del orderName
  // ("51987654321-uuid-fecha"), y solo existe si el pago ya se emparejó
  // con un pedido (si no, orderName llega vacío).
  function phoneFromOrderName(orderName) {
    if (!orderName) return "";
    const phone = orderName.split("-")[0];
    return /^\d{6,}$/.test(phone) ? phone : "";
  }

  function renderFeedItem(p, isNew) {
    const li = document.createElement("li");
    li.className = "feed-item" + (isNew ? " is-new" : "");
    li.dataset.id = p.id;
    knownPayments.set(String(p.id), p);
    const phone = phoneFromOrderName(p.orderName);
    li.innerHTML = `
      <span class="feed-badge ${statusClass(p.status)}"></span>
      <div class="feed-main">
        <div class="feed-name">${escapeHtml(p.senderName)}</div>
        ${phone ? `<div class="feed-phone">${escapeHtml(phone)}</div>` : ""}
        <div class="feed-time">${fmtTime(p.createdAt)} · <span class="feed-status ${statusClass(p.status)}">${statusLabel(p.status)}</span> · ${fmtCode(p)}</div>
      </div>
      <div class="feed-amount">${moneyValueHtml(fmtMoney(p.amount))}</div>
    `;
    return li;
  }

  /** Actualiza un pago ya pintado en pantalla (ej. pasó a expirado) sin recargar todo. */
  function updateFeedItemStatus(id, status) {
    const li = document.querySelector(`.feed-item[data-id="${id}"]`);
    if (!li) return;
    const badge = li.querySelector(".feed-badge");
    const label = li.querySelector(".feed-status");
    badge.className = "feed-badge " + statusClass(status);
    if (label) {
      label.className = "feed-status " + statusClass(status);
      label.textContent = statusLabel(status);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function prependFeedItem(payment) {
    cachedLivePayments = [payment, ...cachedLivePayments].slice(0, 50);

    const list  = document.getElementById("feed-list");
    const empty = document.getElementById("feed-empty");
    empty.hidden = true;
    const item = renderFeedItem(payment, true);
    list.prepend(item);
    while (list.children.length > 50) list.removeChild(list.lastChild);
  }

  function renderFeedList(payments) {
    const list  = document.getElementById("feed-list");
    const empty = document.getElementById("feed-empty");
    list.innerHTML = "";
    if (payments.length === 0) { empty.hidden = false; return; }
    empty.hidden = true;
    for (const p of payments) list.appendChild(renderFeedItem(p, false));
  }

  // ─────────────────────────────────────────────────────────────
  // QUITAR UN PAGO — 3 toques seguidos sobre el pago (en vivo, búsqueda o
  // detalle del día) abren la confirmación. Para Yapes de un familiar o
  // errores: deja de contar en la contabilidad y en el historial.
  // ─────────────────────────────────────────────────────────────

  const knownPayments = new Map(); // id → pago, de lo que hay pintado en pantalla
  let paymentToRemove = null;
  let openDayDate = null;

  function onTripleTap(container, selector, handler) {
    let lastEl = null, count = 0, timer = null;
    container.addEventListener("click", (e) => {
      const el = e.target.closest(selector);
      if (!el || !container.contains(el)) return;
      if (el !== lastEl) { lastEl = el; count = 0; }
      count++;
      clearTimeout(timer);
      timer = setTimeout(() => { count = 0; lastEl = null; }, 600);
      if (count < 3) return;
      count = 0; lastEl = null; clearTimeout(timer);
      try { window.getSelection()?.removeAllRanges(); } catch { /* sin selección */ }
      handler(el);
    });
  }

  function limaDateOf(iso) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(iso));
  }

  function openRemovePayment(id) {
    const p = knownPayments.get(String(id));
    if (!p) return;
    paymentToRemove = p;
    document.getElementById("pay-remove-name").textContent   = p.senderName;
    document.getElementById("pay-remove-meta").textContent   =
      fmtDateLong(limaDateOf(p.createdAt)) + " · " + fmtTime(p.createdAt) + " · " + statusLabel(p.status);
    document.getElementById("pay-remove-amount").innerHTML  = moneyValueHtml(fmtMoney(p.amount));
    document.getElementById("pay-remove-warn").hidden  = p.status !== "matched";
    document.getElementById("pay-remove-error").hidden = true;
    const btn = document.getElementById("pay-remove-confirm");
    btn.disabled = false;
    btn.textContent = "Quitar pago";
    document.getElementById("pay-remove-modal").hidden = false;
  }

  /** Saca el pago de lo que está en pantalla (esta pestaña u otra que lo quitó). */
  function dropPaymentFromScreen(id) {
    const key = String(id);
    knownPayments.delete(key);
    cachedLivePayments = cachedLivePayments.filter(p => String(p.id) !== key);
    document.querySelectorAll(`.feed-item[data-id="${key}"], .day-detail-row[data-pay-id="${key}"]`).forEach(el => {
      el.classList.add("is-removing");
      setTimeout(() => {
        el.remove();
        const list = document.getElementById("feed-list");
        if (list && list.children.length === 0) document.getElementById("feed-empty").hidden = false;
      }, 380);
    });
  }

  async function confirmRemovePayment() {
    if (!paymentToRemove) return;
    const p = paymentToRemove;
    const btn = document.getElementById("pay-remove-confirm");
    const errorEl = document.getElementById("pay-remove-error");
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span>';
    try {
      const { stats } = await api("/live/payments/" + encodeURIComponent(p.id), { method: "DELETE" });
      document.getElementById("pay-remove-modal").hidden = true;
      paymentToRemove = null;
      dropPaymentFromScreen(p.id);
      if (stats) renderStats(stats);
      loadHistory().catch(() => {});
      loadChart();
      if (openDayDate && !document.getElementById("day-modal").hidden) {
        openDayDetail(openDayDate).catch(() => {});
      }
    } catch (err) {
      errorEl.textContent = err.message || "No se pudo quitar el pago.";
      errorEl.hidden = false;
      btn.disabled = false;
      btn.textContent = "Quitar pago";
    }
  }

  function initRemovePayment() {
    onTripleTap(document.getElementById("feed-list"), ".feed-item[data-id]", (li) => openRemovePayment(li.dataset.id));
    onTripleTap(document.getElementById("day-modal-body"), ".day-detail-row[data-pay-id]", (row) => openRemovePayment(row.dataset.payId));
    document.getElementById("pay-remove-confirm").addEventListener("click", confirmRemovePayment);
  }

  // ─────────────────────────────────────────────────────────────
  // BUSCADOR POR CÓDIGO DE 3 DÍGITOS
  // ─────────────────────────────────────────────────────────────

  let searchActive = false;
  let cachedLivePayments = [];

  function initCodeSearch() {
    const input      = document.getElementById("code-search");
    const clearBtn   = document.getElementById("code-search-clear");
    const statusEl   = document.getElementById("search-status");

    async function runSearch() {
      const digits = input.value.replace(/\D/g, "");
      if (!digits) { clearSearch(); return; }

      searchActive = true;
      clearBtn.hidden = false;

      try {
        const { code, payments } = await api("/live/search?code=" + digits);
        statusEl.hidden = false;
        statusEl.textContent = payments.length
          ? `${payments.length} resultado(s) para el código ${code}`
          : `Sin resultados para el código ${code}`;
        renderFeedList(payments);
      } catch {
        statusEl.hidden = false;
        statusEl.textContent = "Error buscando el código.";
      }
    }

    function clearSearch() {
      searchActive = false;
      clearBtn.hidden = true;
      statusEl.hidden = true;
      input.value = "";
      renderFeedList(cachedLivePayments);
    }

    input.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 3);
      if (input.value.length === 3) runSearch();
      else if (input.value.length === 0) clearSearch();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); runSearch(); }
    });
    clearBtn.addEventListener("click", clearSearch);
  }

  // ─────────────────────────────────────────────────────────────
  // CONEXIÓN EN VIVO
  // ─────────────────────────────────────────────────────────────

  function setConnIndicator(status) {
    const el = document.getElementById("conn-indicator");
    el.classList.remove("conn-connected", "conn-connecting");
    if (status === "connected") {
      el.classList.add("conn-connected");
      el.innerHTML = `<span class="conn-dot"></span> En vivo`;
    } else {
      el.classList.add("conn-connecting");
      el.innerHTML = `<span class="conn-dot"></span> Conectando…`;
    }
    setConnectorRow("bot", status === "connected", status === "connected" ? "En línea" : "Reconectando…");
  }

  // ─────────────────────────────────────────────────────────────
  // RESUMEN — estado de conectores (bot)
  // ─────────────────────────────────────────────────────────────

  const CONNECTORS_POLL_MS = 30_000;

  function setConnectorRow(key, ok, text) {
    const dot   = document.getElementById(`connector-dot-${key}`);
    const state = document.getElementById(`connector-state-${key}`);
    if (!dot || !state) return;
    dot.classList.toggle("connector-dot--ok", ok);
    dot.classList.toggle("connector-dot--warn", !ok);
    state.textContent = text;
  }

  async function loadConnectorsStatus() {
    try {
      const { bot } = await api("/live/connectors");
      setConnectorRow("bot", bot === "connected", bot === "connected" ? "En línea" : "Reconectando…");
    } catch { /* sin red: queda el estado anterior */ }
  }

  // ─────────────────────────────────────────────────────────────
  // RESUMEN — aviso de stock (solo lo que está en 0, para no llenar
  // la pantalla con todas las plataformas que sí tienen)
  // ─────────────────────────────────────────────────────────────

  // CANVA, GEMINI AI PRO y YOUTUBE PREMIUM no tienen perfiles pre-cargados
  // a propósito (se activan a mano por pedido) — su sellableCount es
  // siempre 0, pero eso no significa que falte stock real, así que nunca
  // deben salir en este aviso.
  function isManualActivationPlatform(platform) {
    return /canva|gemini|youtube/i.test(platform || "");
  }

  async function loadProviderRenewalsCount() {
    try {
      const { accounts } = await api("/access/provider-renewals");
      document.getElementById("stat-provider-renewals-count").textContent = String(accounts.length);
    } catch { /* no crítico — se reintenta en el próximo poll */ }
  }

  let stockSeq = 0; // si se piden varias a la vez, solo cuenta la última
  async function loadStockAlert() {
    const seq = ++stockSeq;
    const list = document.getElementById("stock-alert-list");
    const ok   = document.getElementById("stock-alert-ok");
    try {
      const { platforms } = await api("/access/platforms");
      if (seq !== stockSeq) return;
      const withoutStock = platforms.filter(p => p.sellableCount === 0 && p.active !== false && !isManualActivationPlatform(p.platform));

      if (withoutStock.length === 0) {
        list.innerHTML = "";
        ok.hidden = false;
        return;
      }

      ok.hidden = true;
      list.innerHTML = withoutStock.map(p => `
        <li class="dock-stock-item">
          <span class="connector-dot connector-dot--warn"></span>
          <span class="dock-stock-name">${escapeHtml(p.platform)}</span>
        </li>
      `).join("");
    } catch {
      if (seq !== stockSeq) return;
      list.innerHTML = "";
      ok.hidden = true;
    }
  }

  // Guardaste algo en Accesos (subir cuentas, borrar…): se actualiza al momento,
  // aunque la conexión en vivo esté cortada.
  document.addEventListener("liordark:stock-saved", () => loadStockAlert());

  let evtSource = null;
  const ADMIN_CODE_ORIGINS = new Set(["panel", "busqueda"]);
  function connectLive() {
    if (evtSource) evtSource.close();
    evtSource = new EventSource("/api/live/stream");

    evtSource.onopen = () => setConnIndicator("connected");
    evtSource.onerror = () => setConnIndicator("connecting");

    evtSource.onmessage = (msg) => {
      let evt;
      try { evt = JSON.parse(msg.data); } catch { return; }

      if (evt.type === "connection") setConnIndicator(evt.status);

      if (evt.type === "payment" && !searchActive) {
        prependFeedItem(evt.payment);
        // Sin sonido si todavía no se confirmó (ahí es cuando el pedido
        // cae a "Pedidos pendientes"/"Renovaciones pendientes" — mucha
        // gente solo le da a comprar para ver el proceso y no paga).
        if (evt.payment.status === "matched") playSound("payment");
      }

      if (evt.type === "status_update") {
        updateFeedItemStatus(evt.id, evt.status);
      }

      // Un pago se quitó de la contabilidad (desde esta u otra pestaña).
      if (evt.type === "payment_removed") dropPaymentFromScreen(evt.id);

      if (evt.type === "stats") {
        renderStats(evt.stats);
        refreshChartIfStale();
      }

      if (evt.type === "order_approved") {
        prependApprovedOrder(evt);
        loadPendingOrders(); // lo más probable es que un pendiente se acaba de resolver
      }

      // Stock en vivo: la lista «Sin stock» y los contadores de Accesos se
      // actualizan apenas cambia algo, sin recargar la página.
      if (evt.type === "stock_changed") {
        loadStockAlert();
        document.dispatchEvent(new CustomEvent("liordark:stock-changed"));
      }

      // Un cliente dejó (o cambió) su reseña: sube el contador de pendientes.
      if (evt.type === "review_pending" && window.LiordarkReviews) window.LiordarkReviews.refresh();
      // Llegó una hoja al Libro de Reclamaciones: sube el contador y suena el aviso.
      if (evt.type === "claim_pending") {
        playSound("customer");
        if (window.LiordarkClaims) window.LiordarkClaims.refresh();
      }

      if (evt.type === "customer_registered") {
        playSound("customer");
        if (window.LiordarkWebCustomers) window.LiordarkWebCustomers.load();
      }

      // Pago que no se detectó solo: sin sonido (queda en Pedidos
      // pendientes). La alarma es para lo que hay que hacer a mano: Canva/
      // Gemini por activar o pedido sin stock (ver loadPendingOrders).
      if (evt.type === "order_needs_review") {
        loadPendingOrders();
      }

      if (evt.type === "support_report") {
        playSound("support");
        if (window.LiordarkSoportes) window.LiordarkSoportes.load();
      }

      // Un cliente bloqueado pidió que lo desbloqueen (Soportes › Desbloqueos).
      if (evt.type === "unlock_request") {
        playSound("support");
        if (window.LiordarkSoportes) window.LiordarkSoportes.onUnlockEvent();
      }

      // Chat de soporte con IA: alguien pidió una persona (suena) o llegó un mensaje / se cerró un chat.
      if (evt.type === "support_chat") {
        if (evt.kind === "waiting" || evt.kind === "message") playSound("support");
        if (window.LiordarkSoporteIA) window.LiordarkSoporteIA.onLive(evt);
      }

      // Códigos: llegó un correo nuevo a la bandeja. Suena SOLO si lo trajo
      // una búsqueda del admin (Consultar / buscador del panel); lo que piden
      // los clientes, el asistente o el vigilante llega en silencio.
      if (evt.type === "code_inbox") {
        const mine = evt.item && ADMIN_CODE_ORIGINS.has(evt.item.origin);
        if (mine && evt.item.value) playSound("code");
        if (window.LiordarkCodesInbox) window.LiordarkCodesInbox.onLive(evt);
      }
    };
  }

  // ─────────────────────────────────────────────────────────────
  // PEDIDOS — pendientes (en vivo desde el bot) y aprobados (historial propio)
  // ─────────────────────────────────────────────────────────────

  const ORDERS_POLL_MS = 20_000;

  const ORDER_STATUS_LABEL = {
    CREDIT_REVIEW: "💰 Pagado con saldo: sin confirmar entrega",
    PENDING_APPROVAL:     "Pendiente de aprobar",
    COMPROBANTE_RECIBIDO: "Comprobante recibido",
    APPROVING:            "Aprobando…",
    REVALIDATING:         "Revalidando",
    NO_STOCK:             "Sin stock",
    REJECTED:             "Rechazada",
  };
  const ORDER_STATUS_CLASS = {
    NO_STOCK: "expired",
    REJECTED: "expired",
  };

  // Chip que marca los pedidos con pago ya validado por Yape (monto
  // exacto) — útil para saber, en "sin stock" o renovaciones, a cuáles
  // ya se les puede asignar cuenta apenas haya disponible.
  function yapeConfirmedBadge(o) {
    return o.yapeConfirmed
      ? `<span class="yape-confirmed-badge" title="Pago ya confirmado por Yape">✅ Yape confirmado</span>`
      : "";
  }

  // Recargas mayoristas quedan con platform="WALLET_TOPUP" (sentinel interno)
  // — el admin nunca debería ver ese texto crudo, acá se muestra bonito.
  function orderPlatformLabel(o) {
    return o.isWalletTopup ? "💳 Recarga mayorista" : o.platform;
  }

  function renderPendingOrder(o) {
    const li = document.createElement("li");
    li.className = "feed-item";
    const cls = ORDER_STATUS_CLASS[o.status] || "pending";
    li.innerHTML = `
      <span class="feed-badge ${cls}"></span>
      <div class="feed-main">
        <div class="feed-name">${escapeHtml(orderPlatformLabel(o))} · ${escapeHtml(o.phone)}</div>
        <div class="feed-time">${fmtTime(o.createdAt)} · <span class="feed-status ${cls}">${escapeHtml(ORDER_STATUS_LABEL[o.status] || o.status)}</span></div>
        ${o.clientEmail ? `<div class="feed-time">📧 ${escapeHtml(o.clientEmail)}</div>` : ""}
        ${o.clientPassword ? `<div class="feed-time">🔑 ${escapeHtml(o.clientPassword)}</div>` : ""}
        ${yapeConfirmedBadge(o)}
      </div>
      <div class="feed-amount">${moneyValueHtml("S/ " + o.price)}</div>
      <div class="pending-order-actions">${o.creditReview ? `
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="credit-delivered" title="Ya se le entregó la cuenta">Entregado</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="credit-refund" title="No se entregó: devolver el saldo al cliente">Devolver saldo</button>` : `
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="approve" title="Aprobar">✅</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="reject" title="Rechazar">❌</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="clear" title="Limpiar (el cliente nunca pagó)">🧹</button>`}
      </div>
    `;
    return li;
  }

  // Renovación — 3 opciones (más "limpiar").
  function renderRenewalOrder(o) {
    const li = document.createElement("li");
    li.className = "feed-item";
    const cls = ORDER_STATUS_CLASS[o.status] || "pending";
    li.innerHTML = `
      <span class="feed-badge ${cls}"></span>
      <div class="feed-main">
        <div class="feed-name">${escapeHtml(o.platform)} · ${escapeHtml(o.phone)}</div>
        <div class="feed-time">${fmtTime(o.createdAt)} · <span class="feed-status ${cls}">${escapeHtml(ORDER_STATUS_LABEL[o.status] || o.status)}</span></div>
        ${o.clientEmail ? `<div class="feed-time">📧 ${escapeHtml(o.clientEmail)}</div>` : ""}
        ${o.clientPassword ? `<div class="feed-time">🔑 ${escapeHtml(o.clientPassword)}</div>` : ""}
        ${yapeConfirmedBadge(o)}
      </div>
      <div class="feed-amount">${moneyValueHtml("S/ " + o.price)}</div>
      <div class="pending-order-actions">
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="approve" title="Nueva cuenta">🆕</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="renew-message-only" title="Solo mensaje (sin cuenta nueva)">✉️</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="reject" title="Rechazar">❌</button>
        <button class="row-action order-action-btn" data-order="${escapeHtml(o.orderName)}" data-act="clear" title="Limpiar (el cliente nunca pagó)">🧹</button>
      </div>
    `;
    return li;
  }

  // Activación manual pendiente (CANVA, GEMINI AI PRO, YOUTUBE PREMIUM) —
  // la cuenta ya existe en Accesos, pero alguien tiene que ir a la
  // plataforma real a activarla a mano. Se mezcla con los pedidos del bot
  // en la misma lista, con su propia etiqueta verde y un solo botón.
  function renderActivationPendingItem(a) {
    const li = document.createElement("li");
    li.className = "feed-item";
    const phones = (a.clientPhones || []).join(", ");
    li.innerHTML = `
      <span class="feed-badge activation-pending-badge"></span>
      <div class="feed-main">
        <div class="feed-name">${escapeHtml(a.platform)}${phones ? " · " + escapeHtml(phones) : ""}</div>
        <div class="feed-time">${fmtTime(a.createdAt)} · <span class="activation-pending-label">${a.providerRenewal ? "🔁 Renovar " + escapeHtml(a.platform) + " — renuévala con el proveedor" : a.wsRenewal ? "🔁 Renovación de mayorista — renuévala con el proveedor" : "🟢 Pendiente de activación"}</span></div>
        ${a.providerRenewal ? `<div class="feed-time">🗓️ +30 días (1 mes)${a.currentDate ? " · vence " + escapeHtml(a.currentDate) : ""}${a.newDate ? " → nueva fecha " + escapeHtml(a.newDate) : ""}</div>` : ""}
        ${a.replaceProfileId && a.wsRenewal ? `<div class="feed-time">🗓️ ${a.newDate ? "El cliente queda hasta el " + dmy(a.newDate) : ""}${a.paidUntil && a.paidUntil < limaDay() ? ` · <b>⚠️ la cuenta venció el ${dmy(a.paidUntil)}</b>` : a.paidUntil ? " · la cuenta vence el " + dmy(a.paidUntil) : ""}</div>` : ""}
        <div class="feed-time">📧 ${escapeHtml(a.email)}</div>
        ${a.planMonths ? `<div class="feed-time">🗓️ Plan ${a.planMonths === 12 ? "anual" : a.planMonths === 1 ? "1 mes" : a.planMonths + " meses"}${a.expiresAt ? " · vence " + escapeHtml(a.expiresAt) : ""}</div>` : ""}
        ${a.password ? `<div class="feed-time">🔑 ${escapeHtml(a.password)}</div>` : ""}
      </div>
      <div class="pending-order-actions">
        <button class="row-action activation-done-btn" data-account="${a.accountId}" title="${a.wsRenewal || a.providerRenewal ? "Ya la renové con el proveedor" : "Ya la activé en la plataforma"}">${a.wsRenewal || a.providerRenewal ? "✅ Renovada" : "✅ Activada"}</button>
        ${a.replaceProfileId ? `<button class="row-action activation-replace-btn" data-account="${a.accountId}" title="Pasa al cliente a otra cuenta, con su fecha ya renovada">🔄 Cambiar de cuenta</button>` : ""}
        <button class="row-action activation-discard-btn" data-account="${a.accountId}" data-renewal="${a.isRenewal ? 1 : 0}" data-ws="${a.wholesaler ? 1 : 0}" data-label="${escapeHtml(a.platform)}" title="Borrar pedido (reembolso o pago equivocado)">🗑️ Borrar</button>
      </div>
    `;
    return li;
  }

  const dmy = (d) => escapeHtml(String(d).slice(0, 10).split("-").reverse().join("/"));
  const limaDay = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

  // Se guarda el último fetch para poder filtrar por celular sin
  // tener que golpear al bot de nuevo en cada tecla.
  let cachedPendingOrders = [];
  let cachedPendingActivations = [];
  let pendingSearchDigits = "";

  function renderPendingList(orders, activations) {
    const list  = document.getElementById("orders-pending-list");
    const empty = document.getElementById("orders-pending-empty");
    const count = document.getElementById("orders-pending-count");
    count.textContent = orders.length + activations.length;
    list.innerHTML = "";
    if (orders.length === 0 && activations.length === 0) {
      empty.hidden = false;
      empty.textContent = pendingSearchDigits ? "Sin resultados para ese número." : "No hay pedidos pendientes 🎉";
      return;
    }
    empty.hidden = true;
    for (const a of activations) list.appendChild(renderActivationPendingItem(a));
    for (const o of orders) list.appendChild(renderPendingOrder(o));
  }

  function renderRenewalList(orders) {
    const list  = document.getElementById("renewals-list");
    const empty = document.getElementById("renewals-empty");
    const count = document.getElementById("renewals-count");
    count.textContent = orders.length;
    list.innerHTML = "";
    if (orders.length === 0) { empty.hidden = false; return; }
    empty.hidden = true;
    for (const o of orders) list.appendChild(renderRenewalOrder(o));
  }

  // Alarma corta cuando aparece trabajo a mano NUEVO: una cuenta de Canva/
  // Gemini/YouTube por activar o un pedido que quedó sin stock. La primera
  // carga solo memoriza lo que ya había (no suena al abrir el panel).
  let manualWorkSeen = null;
  function alarmOnNewManualWork(orders, activations) {
    const keys = [
      ...orders.filter(o => o.status === "NO_STOCK").map(o => "o:" + o.orderName),
      ...activations.map(a => "a:" + a.accountId),
    ];
    if (manualWorkSeen && keys.some(k => !manualWorkSeen.has(k))) playSound("manual");
    manualWorkSeen = new Set(keys);
  }

  async function loadPendingOrders() {
    try {
      const [{ orders }, activationResult] = await Promise.all([
        api("/orders/pending"),
        api("/access/activation-pending").catch(() => ({ pending: [] })),
      ]);
      cachedPendingOrders = orders.filter(o => !o.isRenewal);
      cachedPendingActivations = activationResult.pending || [];
      alarmOnNewManualWork(orders, cachedPendingActivations);
      applyPendingSearch();
      renderRenewalList(orders.filter(o => o.isRenewal));
    } catch {
      // el bot puede estar reiniciando — se deja lo último mostrado
    }
  }

  function applyPendingSearch() {
    const orders = pendingSearchDigits
      ? cachedPendingOrders.filter(o => window.LiordarkPhone.matches(o.phone, pendingSearchDigits))
      : cachedPendingOrders;
    const activations = pendingSearchDigits
      ? cachedPendingActivations.filter(a => (a.clientPhones || []).some(p => window.LiordarkPhone.matches(p, pendingSearchDigits)))
      : cachedPendingActivations;
    renderPendingList(orders, activations);
  }

  function initPendingSearch() {
    const input    = document.getElementById("pending-search");
    const clearBtn = document.getElementById("pending-search-clear");

    input.addEventListener("input", () => {
      pendingSearchDigits = window.LiordarkPhone.digits(input.value);
      clearBtn.hidden = !pendingSearchDigits;
      applyPendingSearch();
    });
    clearBtn.addEventListener("click", () => {
      input.value = "";
      pendingSearchDigits = "";
      clearBtn.hidden = true;
      applyPendingSearch();
    });
  }

  // Delegado en el contenedor — las listas se re-dibujan enteras en cada
  // loadPendingOrders(), así que un listener fijo por botón se perdería.
  // Se usa para "Pedidos pendientes" y "Renovaciones pendientes" por igual.
  function wireOrderActions(containerId) {
    document.getElementById(containerId).addEventListener("click", async (e) => {
      const discardBtn = e.target.closest(".activation-discard-btn");
      if (discardBtn) {
        const d = discardBtn.dataset;
        const what = d.renewal === "1"
          ? "Era una RENOVACIÓN: la cuenta del cliente vuelve a su fecha y correo de antes (no se borra)."
          : "Era una COMPRA NUEVA: se borra la cuenta que se creó para este pedido.";
        const ws = d.ws === "1" ? "\n\nEs de un mayorista: si corresponde, devuélvele su saldo desde Mayoristas." : "";
        if (!confirm(`¿Borrar el pedido pendiente de ${d.label}?\n\n${what}${ws}\n\nNo se le avisa al cliente.`)) return;
        discardBtn.disabled = true;
        discardBtn.innerHTML = '<span class="btn-spinner"></span>';
        try {
          await api("/access/activation-pending/" + d.account + "/discard", { method: "POST" });
        } catch (err) {
          alert(err.message || "No se pudo borrar el pedido.");
        } finally {
          loadPendingOrders();
        }
        return;
      }

      // Misma ventana que «Cambiar cuenta» de Accesos y Mayoristas.
      const replaceBtn = e.target.closest(".activation-replace-btn");
      if (replaceBtn) {
        const a = cachedPendingActivations.find(x => String(x.accountId) === replaceBtn.dataset.account);
        if (!a || !window.LiordarkReplace) return;
        const base = "/api/access/activation-pending/" + a.accountId + "/replace", phone = (a.clientPhones || [])[0] || "";
        window.LiordarkReplace.open({
          info: `${a.platform} · ${a.email} · cliente ${String(phone).replace(/\D/g, "").slice(-9)}${a.newDate ? " · queda hasta el " + dmy(a.newDate) : ""}`,
          phone, optionsUrl: base + "-options", replaceUrl: base, wholesaler: a.wholesaler, after: loadPendingOrders,
        });
        return;
      }

      const doneBtn = e.target.closest(".activation-done-btn");
      if (doneBtn) {
        doneBtn.disabled = true;
        doneBtn.innerHTML = '<span class="btn-spinner"></span>';
        try {
          await api("/access/activation-pending/" + doneBtn.dataset.account + "/done", { method: "POST" });
        } catch (err) {
          alert(err.message || "No se pudo marcar como activada.");
        } finally {
          loadPendingOrders();
        }
        return;
      }

      const btn = e.target.closest(".order-action-btn");
      if (!btn) return;

      const orderName = btn.dataset.order;
      const act       = btn.dataset.act; // "approve" | "reject" | "clear" | "renew-message-only"

      // Sin confirmación, para poder
      // procesar rápido. Ojo al tocar: aprobar/rechazar/solo-mensaje sí
      // afectan al cliente. El spinner es solo para saber que está
      // procesando (antes no había ninguna señal de que el clic sí hizo
      // algo) — la lista se vuelve a pintar entera al terminar, así que no
      // hace falta restaurar el botón a mano.
      btn.closest("li").querySelectorAll("button").forEach(b => b.disabled = true);
      btn.innerHTML = '<span class="btn-spinner"></span>';
      try {
        await api("/orders/" + encodeURIComponent(orderName) + "/" + act, { method: "POST" });
      } catch (err) {
        alert(err.message || "No se pudo procesar el pedido.");
      } finally {
        loadPendingOrders();
      }
    });
  }

  function initOrdersActions() {
    wireOrderActions("orders-pending-list");
    wireOrderActions("renewals-list");

    const sweep = async (btn) => {
      btn.disabled = true;
      try {
        await api("/orders/sweep", { method: "POST" });
        loadPendingOrders();
      } catch { /* silencioso — la lista sigue mostrando lo último que había */ }
      finally {
        btn.disabled = false;
      }
    };
    document.getElementById("orders-sweep-btn").addEventListener("click", (e) => sweep(e.currentTarget));
    document.getElementById("renewals-sweep-btn").addEventListener("click", (e) => sweep(e.currentTarget));
  }

  function renderApprovedOrder(o, isNew) {
    const li = document.createElement("li");
    li.className = "feed-item" + (isNew ? " is-new" : "");
    // Primera línea del mensaje = el título ("✅ Orden confirmada...") — es
    // lo único que se ve en modo compacto; el resto sigue en el HTML para
    // que la búsqueda por celular (que busca en la base, no en pantalla)
    // no se vea afectada por si está compactado o no.
    // El texto lleva datos que escribió el cliente (correo, «contraseña» de
    // YouTube…): se escapa TODO y solo se vuelven a permitir las etiquetas
    // de formato del bot, sin atributos (<b>, <i>, <u>, <s>, <code>, <pre>).
    const decode = (t) => String(t ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    const safe = (t) => escapeHtml(decode(t)).replace(/&lt;(\/?)(b|i|u|s|code|pre)&gt;/g, "<$1$2>");
    const message = String(o.message ?? "");
    const summary = (message.split("\n")[0] || message).trim();
    li.innerHTML = `
      <span class="feed-badge matched"></span>
      <div class="feed-main">
        <div class="orders-approved-summary">${safe(summary)}</div>
        <div class="orders-approved-text">${safe(message)}</div>
        <div class="feed-time">${fmtTime(o.createdAt)}</div>
      </div>
    `;
    // En modo compacto, un clic sobre la orden la expande solo a ella
    // (sin tocar el interruptor global) para ver el detalle completo.
    li.addEventListener("click", () => {
      const list = document.getElementById("orders-approved-list");
      if (!list.classList.contains("compact")) return;
      li.classList.toggle("item-expanded");
    });
    return li;
  }

  function renderApprovedList(orders, emptyMessage) {
    const list  = document.getElementById("orders-approved-list");
    const empty = document.getElementById("orders-approved-empty");
    list.innerHTML = "";
    if (orders.length === 0) {
      empty.hidden = false;
      empty.textContent = emptyMessage;
      return;
    }
    empty.hidden = true;
    for (const o of orders) list.appendChild(renderApprovedOrder(o, false));
  }

  async function loadApprovedOrders() {
    const { orders } = await api("/orders/approved?limit=30");
    renderApprovedList(orders, "Todavía no hay aprobaciones registradas.");
  }

  function prependApprovedOrder(evt) {
    if (approvedSearchDigits) return; // hay una búsqueda activa — no mezclar resultados
    const list  = document.getElementById("orders-approved-list");
    const empty = document.getElementById("orders-approved-empty");
    empty.hidden = true;
    list.prepend(renderApprovedOrder({ message: evt.message, createdAt: evt.createdAt }, true));
    while (list.children.length > 30) list.removeChild(list.lastChild);
  }

  let approvedSearchDigits  = "";
  let approvedSearchTimeout = null;

  function initApprovedSearch() {
    const input    = document.getElementById("approved-search");
    const clearBtn = document.getElementById("approved-search-clear");

    input.addEventListener("input", () => {
      clearTimeout(approvedSearchTimeout);
      approvedSearchDigits = window.LiordarkPhone.digits(input.value);
      clearBtn.hidden = !approvedSearchDigits;

      if (!approvedSearchDigits) { loadApprovedOrders(); return; }
      approvedSearchTimeout = setTimeout(async () => {
        const { orders } = await api("/orders/approved?phone=" + approvedSearchDigits);
        renderApprovedList(orders, "Sin resultados para ese número.");
      }, 300);
    });

    clearBtn.addEventListener("click", () => {
      input.value = "";
      approvedSearchDigits = "";
      clearBtn.hidden = true;
      loadApprovedOrders();
    });
  }

  function initApprovedCompactToggle() {
    const btn  = document.getElementById("approved-compact-toggle");
    const list = document.getElementById("orders-approved-list");
    const compact = localStorage.getItem("ldp_approved_compact") === "1";
    list.classList.toggle("compact", compact);
    btn.classList.toggle("active", compact);

    btn.addEventListener("click", () => {
      const nowCompact = !list.classList.contains("compact");
      list.classList.toggle("compact", nowCompact);
      btn.classList.toggle("active", nowCompact);
      localStorage.setItem("ldp_approved_compact", nowCompact ? "1" : "0");
    });
  }

  // ─────────────────────────────────────────────────────────────
  // GRÁFICO — últimos 30 días (Pagos > Historial)
  // ─────────────────────────────────────────────────────────────

  let chart = null;
  let lastChartLoad = 0;

  let chartSig = "";
  async function loadChart() {
    const { days } = await api("/history?days=30");
    const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));

    const labels = ordered.map(d => fmtDateShort(d.date));
    const totals = ordered.map(d => d.total);
    const today  = todayLima();

    const canvas = document.getElementById("chart-daily");
    if (!canvas || typeof Chart === "undefined") return;
    lastChartLoad = Date.now();
    // Mismos números que ya están dibujados: no se redibuja (sin tirones).
    const sig = labels.join(",") + "|" + totals.join(",") + "|" + today;
    if (sig === chartSig && chart) return;
    chartSig = sig;
    const ctx = canvas.getContext("2d");
    const barColors = ordered.map(d => d.date === today ? "#1F6B44" : "rgba(31,107,68,0.45)");

    if (chart) { chart.destroy(); chart = null; }
    // Se dibuja después de que la vista ya apareció (no compite con la animación).
    await new Promise(r => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 400 }) : setTimeout(r, 120)));
    if (chart) chart.destroy();
    chart = new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [{
          label: "Ingresos",
          data: totals,
          backgroundColor: barColors,
          borderRadius: 4,
          maxBarThickness: 22,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => moneyHidden ? "S/ " + MONEY_MASK : "S/ " + ctx.parsed.y.toLocaleString("es-PE", { minimumFractionDigits: 2 }),
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: "#9a9a9a", font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: "#efefef" },
            ticks: {
              color: "#9a9a9a",
              font: { size: 11 },
              callback: (v) => moneyHidden ? MONEY_MASK : "S/ " + v,
            },
          },
        },
      },
    });

    lastChartLoad = Date.now();
  }

  function refreshChartIfStale() {
    if (Date.now() - lastChartLoad > 30_000) loadChart();
  }

  function fmtDateShort(ymd) {
    const [, m, d] = ymd.split("-");
    const meses = ["ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic"];
    return `${Number(d)} ${meses[Number(m) - 1]}`;
  }

  // ─────────────────────────────────────────────────────────────
  // HISTORIAL
  // ─────────────────────────────────────────────────────────────

  async function loadHistory() {
    const { days } = await api("/history?days=90");
    const tbody = document.getElementById("history-tbody");
    tbody.innerHTML = "";

    for (const d of days) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${fmtDateLong(d.date)}</td>
        <td>${moneyValueHtml(fmtMoney(d.total))}</td>
        <td>${d.count || "—"}</td>
        <td><span class="badge ${d.source}">${badgeLabel(d.source)}</span></td>
        <td>${d.source === "manual" ? `<button class="row-delete-btn" data-date="${d.date}">Borrar</button>` : ""}</td>
      `;
      tr.addEventListener("click", (e) => {
        if (e.target.closest(".row-delete-btn")) return;
        openDayDetail(d.date);
      });
      tbody.appendChild(tr);
    }

    tbody.querySelectorAll(".row-delete-btn").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm("¿Borrar este registro manual?")) return;
        await api("/history/" + btn.dataset.date, { method: "DELETE" });
        loadHistory();
      });
    });
  }

  function badgeLabel(source) {
    if (source === "auto") return "Automático";
    if (source === "manual") return "Manual";
    return "Sin datos";
  }

  // ─────────────────────────────────────────────────────────────
  // RENOVACIONES — avisos de vencimiento enviados (detalle por cliente)
  // ─────────────────────────────────────────────────────────────

  function fmtDateTime(iso) {
    try {
      return new Date(toUtcISOString(iso)).toLocaleString("es-PE", {
        timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit",
      });
    } catch { return ""; }
  }

  // "YYYY-MM-DD" en hora Lima a partir de un ISO — para agrupar cada
  // aviso bajo la fecha (Lima) de la corrida a la que pertenece.
  function limaDateKey(iso) {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(toUtcISOString(iso)));
    } catch { return ""; }
  }

  // ─────────────────────────────────────────────────────────────
  // RECORDATORIOS DE VENCIMIENTO — historial de las tandas manuales de
  // WhatsApp que se mandaban desde acá (reemplazadas por el SMS
  // automático, ver "RECORDATORIOS POR SMS" más abajo). Se deja el
  // historial de corridas como registro, detrás del botón "Historial"
  // (ya no hay botón para generar una corrida nueva).
  // ─────────────────────────────────────────────────────────────

  const RUN_STATUS_LABEL = { pending: "⏳ Pendiente", incomplete: "🟡 Incompleta", complete: "✅ Completa" };

  function renderRunStatusBadge(status) {
    const el = document.getElementById("reminders-run-status-badge");
    if (!el) return;
    el.className = "badge " + ({ pending: "badge-run-pending", incomplete: "badge-run-incomplete", complete: "badge-run-complete" }[status] || "badge-run-pending");
    el.textContent = RUN_STATUS_LABEL[status] || status;
    el.hidden = false;
  }

  async function loadReminderRuns() {
    try {
      const { runs } = await api("/renewals/runs?limit=14");
      renderRenewalRunHistory(runs || []);
      const today = runs && runs[0];
      if (today) renderRunStatusBadge(today.status);
    } catch {
      // se deja lo último mostrado
    }
  }

  function openWhatsappHistory() {
    document.getElementById("whatsapp-history-modal").hidden = false;
    loadReminderRuns();
  }

  let currentDayEntries        = [];
  let renewalNotifSearchDigits = "";

  async function loadRenewalNotifications() {
    try {
      const { todaySent, todayFailed } = await api("/renewals/notifications?limit=300");
      const sentEl = document.getElementById("renewals-notif-today-sent");
      const failEl = document.getElementById("renewals-notif-today-failed");
      if (sentEl) sentEl.textContent = todaySent;
      if (failEl) failEl.textContent = todayFailed;
    } catch {
      // el bot puede estar reiniciando — se deja lo último mostrado
    }
  }

  // Resumen por día — clickear una fila abre el detalle (a quién se le
  // mandó recordatorio esa fecha) en el modal de historial.
  function renderRenewalRunHistory(runs) {
    const panel  = document.getElementById("renewals-run-history-panel");
    const empty  = document.getElementById("renewals-run-history-empty");
    const tbody  = document.getElementById("renewals-run-history-tbody");

    if (runs.length === 0) {
      panel.hidden = true;
      empty.hidden = false;
      return;
    }
    panel.hidden = false;
    empty.hidden = true;
    tbody.innerHTML = runs.map(r => `
      <tr data-date-key="${r.runDate}">
        <td>${fmtDateLong(r.runDate)}</td>
        <td>${r.sentCount}</td>
        <td><span class="badge ${{ pending: "badge-run-pending", incomplete: "badge-run-incomplete", complete: "badge-run-complete" }[r.status] || "badge-run-pending"}">${escapeHtml(RUN_STATUS_LABEL[r.status] || r.status)}</span></td>
      </tr>
    `).join("");

    tbody.querySelectorAll("tr").forEach(tr => {
      tr.addEventListener("click", () => openRenewalNotifDay(tr.dataset.dateKey));
    });
  }

  // Abre el modal de historial con quiénes fueron recordados esa fecha.
  async function openRenewalNotifDay(dateKey) {
    try {
      const { clients } = await api("/renewals/runs/" + dateKey + "/detail");
      currentDayEntries = clients || [];
    } catch {
      currentDayEntries = [];
    }

    const input = document.getElementById("renewals-notif-search");
    const clearBtn = document.getElementById("renewals-notif-search-clear");
    input.value = "";
    renewalNotifSearchDigits = "";
    clearBtn.hidden = true;

    document.getElementById("renewals-notif-day-title").textContent =
      "Historial de avisos — " + fmtDateLong(dateKey);
    applyRenewalNotifSearch();
    document.getElementById("renewals-notif-history-modal").hidden = false;
  }

  function applyRenewalNotifSearch() {
    const filtered = renewalNotifSearchDigits
      ? currentDayEntries.filter(n => window.LiordarkPhone.matches(n.clientPhone, renewalNotifSearchDigits))
      : currentDayEntries;
    renderRenewalNotifTable(filtered);
  }

  function renderRenewalNotifTable(entries) {
    const tbody = document.getElementById("renewals-notif-tbody");
    const empty = document.getElementById("renewals-notif-empty");
    tbody.innerHTML = "";

    if (entries.length === 0) {
      empty.textContent = renewalNotifSearchDigits ? "Sin resultados para ese número." : "No hay avisos registrados.";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    for (const n of entries) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${fmtDateTime(n.remindedAt)}</td>
        <td>${escapeHtml(n.clientPhone)}</td>
        <td>${escapeHtml(n.platform)}</td>
        <td>${escapeHtml(n.email)}</td>
        <td><span class="badge sent">✅ Enviado</span></td>
      `;
      tbody.appendChild(tr);
    }
  }

  function initRenewalNotifSearch() {
    const input    = document.getElementById("renewals-notif-search");
    const clearBtn = document.getElementById("renewals-notif-search-clear");

    input.addEventListener("input", () => {
      renewalNotifSearchDigits = window.LiordarkPhone.digits(input.value);
      clearBtn.hidden = !renewalNotifSearchDigits;
      applyRenewalNotifSearch();
    });
    clearBtn.addEventListener("click", () => {
      input.value = "";
      renewalNotifSearchDigits = "";
      clearBtn.hidden = true;
      applyRenewalNotifSearch();
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RECORDATORIOS POR SMS (ClickLab/Infobip) — corridas pendientes/hechas
  // por día (Hoy/Mañana), cada una con su propio botón de envío. El
  // historial completo (corridas pasadas + detalle por cliente) vive
  // detrás del botón "Historial", para no ensuciar la vista principal.
  // ─────────────────────────────────────────────────────────────

  const SMS_RUN_STATUS_LABEL = {
    pending: "⏳ Pendiente", sending: "📨 Enviando", incomplete: "🟡 Incompleta", complete: "✅ Completa",
  };
  const SMS_RUN_STATUS_CLASS = {
    pending: "badge-run-pending", sending: "badge-run-sending", incomplete: "badge-run-incomplete", complete: "badge-run-complete",
  };

  // Por día, el admin elige a mano: CSV para la difusión de WhatsApp
  // Business (todos los que vencen) y/o SMS (solo a los que aún no tienen).
  const SMS_SEND_ENABLED = true;

  // Día por día: "Hoy" (colgados de ayer, si falló algo) y "Mañana"
  // (tanda nueva) — cada fila manda SOLO ese día, no los dos juntos.
  function renderSmsDays(days) {
    const list = document.getElementById("sms-days-list");
    list.innerHTML = days.map(d => `
      <div class="sms-day-row" data-date="${d.date}">
        <div class="sms-day-label">
          ${escapeHtml(d.label)}
          <span class="sms-day-count">${(d.totalCount ?? d.pendingCount) > 0
            ? `${d.totalCount} cliente${d.totalCount === 1 ? "" : "s"} · SMS: ${d.pendingCount > 0 ? `${d.pendingCount} sin enviar` : "enviados"}`
            : "nadie vence"}</span>
        </div>
        <div class="sms-day-actions">
          ${(d.totalCount ?? 0) > 0 ? `<a class="btn-secondary btn-sm" href="/api/renewals/sms/days/${d.date}/csv" download>⬇ CSV WhatsApp</a>` : ""}
          ${d.pendingCount > 0 && SMS_SEND_ENABLED
            ? `<button class="btn-primary btn-sm sms-day-send-btn" data-date="${d.date}" data-count="${d.pendingCount}">📨 Enviar ${d.pendingCount} SMS</button>`
            : (d.totalCount ?? 0) > 0 ? `<span class="badge badge-run-complete">✅ SMS enviados</span>` : ""}
        </div>
      </div>
    `).join("");
  }

  // Link único de renovación: copiar el link o el mensaje listo para la difusión.
  const SELF_RENEW_MSG = "🥭 Hola! Tu servicio vence pronto. Renueva en 1 minuto, escribe tu número aquí 👉 https://liordark.com/renovar\n2 o más cuentas juntas: 10% de descuento.";
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-self-renew-copy], #self-renew-copy-msg");
    if (!b) return;
    const text = b.id === "self-renew-copy-msg" ? SELF_RENEW_MSG : b.dataset.selfRenewCopy;
    try { await navigator.clipboard.writeText(text); } catch { window.prompt("Copia el texto:", text); return; }
    const old = b.textContent;
    b.textContent = "¡Copiado!";
    setTimeout(() => { b.textContent = old; }, 1500);
  });

  // Banda: «📋 Códigos» y «📋 Soporte» copian un mensaje listo para pegar en
  // WhatsApp que lleva al cliente a esa sección de la tienda.
  const CLIENT_MSGS = {
    codes: "🔑 *Tus códigos, al toque y sin esperar* 🥭\n\n"
      + "1️⃣ Entra aquí 👉 https://liordark.com/codigos\n"
      + "2️⃣ Ingresa con tu celular y tu PIN\n"
      + "3️⃣ Toca «Ver código» en tu cuenta\n\n"
      + "¿Primera vez? Pon tu correo y crea tu PIN ahí mismo. ¿Olvidaste tu PIN? Toca «¿Olvidaste tu PIN?».",
    support: "🛟 *Soporte Manguitope* 🥭\n\n"
      + "Para atenderte más rápido, repórtalo desde la web:\n"
      + "1️⃣ Entra aquí 👉 https://liordark.com/soporte\n"
      + "2️⃣ Ingresa con tu celular y tu PIN\n"
      + "3️⃣ Elige tu cuenta y el problema\n\n"
      + "Te avisamos por la campanita 🔔 y por correo apenas esté resuelto.",
  };
  async function copyPlainText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* sin permiso: plan B */ }
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy-client-msg]");
    if (!b) return;
    const text = CLIENT_MSGS[b.dataset.copyClientMsg];
    if (!text) return;
    if (!(await copyPlainText(text))) { window.prompt("Copia el texto:", text); return; }
    if (!b.dataset.label) b.dataset.label = b.textContent;
    b.textContent = "✓ Copiado";
    b.classList.add("is-copied");
    clearTimeout(b._copyTimer);
    b._copyTimer = setTimeout(() => { b.textContent = b.dataset.label; b.classList.remove("is-copied"); }, 1500);
  });

  // ── SMS automáticos (6 am · 3 días y 1 día antes) ──
  // Mismo cálculo que el servidor (sms-auto-reminder.service.ts): con emojis
  // el SMS es Unicode (70 letras); sin emojis, GSM (160) y sin tildes.
  const SMS_GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
  const SMS_EXT = "^{}\\[~]|€";
  const smsIsGsm = t => [...t].every(c => SMS_GSM.includes(c) || SMS_EXT.includes(c));
  function smsRender(template, days) {
    const t = template.replace(/\{cuando\}/g, days <= 1 ? "mañana" : `en ${days} días`).replace(/\{dias\}/g, String(days)).replace(/\s+/g, " ").trim();
    const stripped = t.replace(/[áíóúÁÍÓÚ]/g, c => c.normalize("NFD")[0]);
    return smsIsGsm(stripped) ? stripped : t;
  }
  function smsCount(text) {
    if (smsIsGsm(text)) { const n = [...text].reduce((s, c) => s + (SMS_EXT.includes(c) ? 2 : 1), 0); return { n, max: 160, sms: n <= 160 ? 1 : Math.ceil(n / 153) }; }
    const n = text.length; return { n, max: 70, sms: n <= 70 ? 1 : Math.ceil(n / 67) };
  }
  function smsAutoPreview() {
    const tpl = document.getElementById("sms-auto-template").value;
    const row = (label, days) => {
      const txt = smsRender(tpl, days); const c = smsCount(txt);
      return `<div class="sms-auto-pv"><span class="sms-auto-pv-l">${label}</span><span class="sms-auto-pv-t">${escapeHtml(txt)}</span>
        <span class="sms-auto-pv-c ${c.sms > 1 ? "warn" : ""}">${c.n}/${c.max} · ${c.sms} SMS${c.sms > 1 ? " (cuesta " + c.sms + " veces)" : ""}</span></div>`;
    };
    document.getElementById("sms-auto-preview").innerHTML = row("3 días antes", 3) + row("1 día antes", 1);
    document.querySelectorAll(".sms-auto-prop").forEach(b => b.classList.toggle("on", b.dataset.tpl === tpl.trim()));
  }
  async function loadSmsAuto() {
    try {
      const d = await api("/renewals/sms/auto");
      document.getElementById("sms-auto-enabled").checked = !!d.enabled;
      document.getElementById("sms-auto-template").value = d.template;
      document.getElementById("sms-auto-props").innerHTML = d.proposals.map((p, i) =>
        `<button type="button" class="sms-auto-prop" data-tpl="${escapeHtml(p.template)}"><b>${i + 1}</b> ${escapeHtml(p.d3)}</button>`).join("");
      const lr = d.lastRun;
      document.getElementById("sms-auto-status").textContent = lr
        ? `Última corrida: ${new Date(lr.at).toLocaleString("es-PE", { timeZone: "America/Lima" })} — ${lr.sent} enviados · ${lr.failed} fallidos.`
        : "Todavía no corrió: la primera vez será a las 6:00 am.";
      smsAutoPreview();
    } catch (err) {
      document.getElementById("sms-auto-status").textContent = err.message || "No se pudo cargar.";
    }
  }
  (() => {
    const card = document.getElementById("sms-auto-card");
    if (!card) return;
    const status = document.getElementById("sms-auto-status");
    document.getElementById("sms-auto-template").addEventListener("input", smsAutoPreview);
    document.getElementById("sms-auto-props").addEventListener("click", e => {
      const b = e.target.closest(".sms-auto-prop"); if (!b) return;
      document.getElementById("sms-auto-template").value = b.dataset.tpl; smsAutoPreview();
    });
    document.getElementById("sms-auto-enabled").addEventListener("change", async e => {
      try { await api("/renewals/sms/auto", { method: "POST", body: JSON.stringify({ enabled: e.target.checked }) });
        status.textContent = e.target.checked ? "✅ Activado: sale todos los días a las 6:00 am." : "⏸ Pausado: no saldrá ningún SMS automático."; }
      catch (err) { e.target.checked = !e.target.checked; alert(err.message); }
    });
    document.getElementById("sms-auto-save").addEventListener("click", async () => {
      try { await api("/renewals/sms/auto", { method: "POST", body: JSON.stringify({ template: document.getElementById("sms-auto-template").value }) });
        status.textContent = "✅ Mensaje guardado."; }
      catch (err) { alert(err.message); }
    });
    document.getElementById("sms-auto-test").addEventListener("click", async () => {
      const phone = prompt("Tu celular para la prueba (9 dígitos). Se gasta 1 crédito de SMS. Primero guarda el mensaje si lo cambiaste:");
      if (!phone) return;
      try { const r = await api("/renewals/sms/auto/test", { method: "POST", body: JSON.stringify({ phone }) }); alert(r.message); }
      catch (err) { alert(err.message || "No se pudo enviar la prueba."); }
    });
    document.getElementById("sms-auto-run").addEventListener("click", async e => {
      if (!confirm("¿Enviar ahora los SMS de hoy (3 días y 1 día antes)? A quien ya se avisó no se le repite.")) return;
      e.target.disabled = true; status.textContent = "Enviando…";
      try { const r = await api("/renewals/sms/auto/run", { method: "POST" }); status.textContent = `✅ Listo: ${r.sent} enviados · ${r.failed} fallidos. El resumen queda en Soportes › ⚙️ Sistema.`; loadSmsDays(); }
      catch (err) { status.textContent = err.message || "No se pudo enviar."; }
      e.target.disabled = false;
    });
  })();

  async function loadSmsDays() {
    loadSmsAuto();
    try {
      const { days } = await api("/renewals/sms/days");
      renderSmsDays(days || []);
    } catch (err) {
      document.getElementById("sms-days-list").innerHTML = `<p class="panel-hint">${escapeHtml(err.message)}</p>`;
    }
  }

  async function sendSmsForDay(date, btn) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Enviando…";
    const summaryEl = document.getElementById("sms-summary");
    summaryEl.hidden = false;
    summaryEl.textContent = "Enviando SMS…";
    try {
      const { sent, failed, message } = await api("/renewals/sms/send", { method: "POST", body: JSON.stringify({ date }) });
      summaryEl.textContent = message
        || `Listo (${fmtDateLong(date)}): ${sent} enviado${sent === 1 ? "" : "s"}${failed ? `, ${failed} fallido${failed === 1 ? "" : "s"}` : ""}.`;
    } catch (err) {
      summaryEl.textContent = err.message || "No se pudo enviar.";
    } finally {
      loadSmsDays();
    }
  }

  function initSmsDays() {
    document.getElementById("sms-days-list").addEventListener("click", (e) => {
      const btn = e.target.closest(".sms-day-send-btn");
      if (!btn) return;
      const n = Number(btn.dataset.count) || 0;
      if (!confirm(`¿Enviar ${n} SMS de recordatorio (${fmtDateLong(btn.dataset.date)})? Cada SMS cuesta créditos.`)) return;
      sendSmsForDay(btn.dataset.date, btn);
    });
  }

  // ── Historial — corridas pasadas + detalle por cliente de cada una ──

  function renderSmsRunHistory(runs) {
    const empty = document.getElementById("sms-run-history-empty");
    const tbody = document.getElementById("sms-run-history-tbody");

    if (runs.length === 0) {
      empty.hidden = false;
      tbody.innerHTML = "";
      return;
    }
    empty.hidden = true;
    tbody.innerHTML = runs.map(r => `
      <tr data-date-key="${r.runDate}">
        <td>${fmtDateLong(r.runDate)}</td>
        <td>${r.sentCount}</td>
        <td>${r.failedCount}</td>
        <td><span class="badge ${SMS_RUN_STATUS_CLASS[r.status] || "badge-run-pending"}">${escapeHtml(SMS_RUN_STATUS_LABEL[r.status] || r.status)}</span></td>
      </tr>
    `).join("");

    tbody.querySelectorAll("tr").forEach(tr => {
      tr.addEventListener("click", () => openSmsRunDay(tr.dataset.dateKey));
    });
  }

  async function loadSmsReminderRuns() {
    try {
      const { runs } = await api("/renewals/sms/runs?limit=14");
      renderSmsRunHistory(runs || []);
    } catch {
      // se deja lo último mostrado
    }
  }

  function openSmsHistory() {
    document.getElementById("sms-history-modal").hidden = false;
    loadSmsReminderRuns();
  }

  async function openSmsRunDay(dateKey) {
    let entries = [];
    try {
      const data = await api("/renewals/sms/runs/" + dateKey + "/detail");
      entries = data.entries || [];
    } catch { /* se deja vacío */ }

    const tbody = document.getElementById("sms-run-detail-tbody");
    const empty = document.getElementById("sms-run-detail-empty");
    tbody.innerHTML = "";
    if (entries.length === 0) {
      empty.hidden = false;
    } else {
      empty.hidden = true;
      for (const e of entries) {
        const tr = document.createElement("tr");
        const statusBadge = e.status === "sent"
          ? `<span class="badge sent">✅ Enviado</span>`
          : `<span class="badge failed" title="${escapeHtml(e.error)}">❌ Falló</span>`;
        tr.innerHTML = `
          <td>${fmtDateTime(e.createdAt)}</td>
          <td>${escapeHtml(e.clientPhone)}</td>
          <td>${escapeHtml(e.platforms)}</td>
          <td>${statusBadge}</td>
        `;
        tbody.appendChild(tr);
      }
    }

    document.getElementById("sms-history-modal").hidden = true;
    document.getElementById("sms-run-day-title").textContent = "Historial de SMS — " + fmtDateLong(dateKey);
    document.getElementById("sms-run-history-modal").hidden = false;
  }

  function initSmsReminders() {
    document.getElementById("sms-section-hint").textContent =
      "Los SMS salen solos a las 6:00 am (3 días y 1 día antes). Abajo, por día: ⬇ CSV para WhatsApp o 📨 enviar a mano a quien aún no tenga SMS.";
    initSmsDays();
    document.getElementById("sms-history-btn").addEventListener("click", openSmsHistory);
    document.getElementById("sms-test-btn").addEventListener("click", async () => {
      const phone = prompt("Tu celular para la prueba (9 dígitos). Se gasta 1 crédito de SMS:");
      if (!phone) return;
      try { const r = await api("/renewals/sms/test", { method: "POST", body: JSON.stringify({ phone }) }); alert(r.message); }
      catch (err) { alert(err.message || "No se pudo probar el SMS."); }
    });
  }

  // ─────────────────────────────────────────────────────────────
  // HISTÓRICO POR MES
  // ─────────────────────────────────────────────────────────────

  async function openMonthsModal() {
    const { months } = await api("/history/months");
    const body = document.getElementById("months-modal-body");

    if (months.length === 0) {
      body.innerHTML = `<p>Todavía no hay meses con datos.</p>`;
    } else {
      body.innerHTML = months.map(m => `
        <div class="day-detail-row">
          <span>${escapeHtml(fmtMonthName(m.month))}<br><small>${pluralPagos(m.count)}</small></span>
          <b>${moneyValueHtml(fmtMoney(m.total))}</b>
        </div>
      `).join("");
    }

    document.getElementById("months-modal").hidden = false;
  }

  function initMonthsModal() {
    document.getElementById("show-months-btn").addEventListener("click", openMonthsModal);
  }

  async function openDayDetail(date) {
    openDayDate = date;
    const info = await api("/history/" + date);
    document.getElementById("day-modal-title").textContent = fmtDateLong(date);
    const body = document.getElementById("day-modal-body");

    if (info.source === "none") {
      body.innerHTML = `<p>Sin datos para este día.</p>`;
    } else if (info.source === "manual") {
      body.innerHTML = `
        <div class="day-detail-row"><span>Total (manual)</span><b>${moneyValueHtml(fmtMoney(info.total))}</b></div>
        ${info.note ? `<div class="day-detail-row"><span>Nota</span><span>${escapeHtml(info.note)}</span></div>` : ""}
      `;
    } else {
      info.payments.forEach(p => knownPayments.set(String(p.id), p));
      const rows = info.payments.map(p => `
        <div class="day-detail-row" data-pay-id="${escapeHtml(String(p.id))}">
          <span>${fmtTime(p.createdAt)} · ${escapeHtml(p.senderName)}<br><small>${fmtCode(p)}</small></span>
          <b>${moneyValueHtml(fmtMoney(p.amount))}</b>
        </div>
      `).join("");
      body.innerHTML = `
        <div class="day-detail-row"><span><b>Total del día</b></span><b>${moneyValueHtml(fmtMoney(info.total))}</b></div>
        ${rows}
      `;
    }

    const cs = Array.isArray(info.creditSales) ? info.creditSales : [];
    if (cs.length) {
      body.insertAdjacentHTML("beforeend", `<div class="day-detail-row"><span><b>💰 Compras pagadas con saldo</b><br><small>No suman al total del día (no es dinero que entró)</small></span><b></b></div>` +
        cs.map(c => `<div class="day-detail-row"><span>${fmtTime(c.createdAt)} · …${escapeHtml(String(c.phone).slice(-3))}<br><small>${c.note === "Compra pagada con saldo" ? "Pagada entera con saldo" : "Descuento de saldo en la compra"}${c.orderName ? " · " + escapeHtml(c.orderName) : ""}</small></span><b>${moneyValueHtml(fmtMoney(c.amount))}</b></div>`).join(""));
    }
    document.getElementById("day-modal").hidden = false;
  }

  // Cerrar modales: botón X, o clic en el fondo oscuro (fuera de la tarjeta)
  document.querySelectorAll("[data-close-modal]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeModal).hidden = true;
    });
  });
  document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  // ── Modal: agregar día manual ──
  const manualModal = document.getElementById("manual-modal");
  document.getElementById("add-manual-btn").addEventListener("click", () => {
    document.getElementById("manual-form").reset();
    document.getElementById("manual-error").hidden = true;
    document.getElementById("manual-date").max = todayLima();
    manualModal.hidden = false;
  });
  document.getElementById("manual-cancel").addEventListener("click", () => { manualModal.hidden = true; });

  document.getElementById("manual-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const date   = document.getElementById("manual-date").value;
    const amount = document.getElementById("manual-amount").value;
    const note   = document.getElementById("manual-note").value;
    const errorEl = document.getElementById("manual-error");
    errorEl.hidden = true;

    try {
      await api("/history/" + date, {
        method: "PUT",
        body: JSON.stringify({ amount: Number(amount), note }),
      });
      manualModal.hidden = true;
      loadHistory();
      loadChart();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    }
  });

  // ─────────────────────────────────────────────────────────────
  // ARRANQUE
  // ─────────────────────────────────────────────────────────────

  let booted = false;
  async function boot() {
    if (booted) return;
    booted = true;
    // Desde aquí un 401 sí significa «la sesión venció» y se recarga para pedir
    // la clave. Antes de entrar, un 401 solo se ignora (no hay bucle de recargas).
    window.LiordarkBooted = true;
    document.dispatchEvent(new Event("liordark:booted"));

    initTabs();
    initConfigSubnav();

    // Se queda en la sección donde estaba al actualizar la página, en vez
    // de volver siempre a "Resumen" — el dato se recarga igual (cada vista
    // pide lo suyo al entrar), solo no se pierde DÓNDE estaba parado.
    try {
      const savedView = localStorage.getItem(ADMIN_VIEW_KEY);
      if (savedView && VALID_VIEWS.includes(savedView) && savedView !== "resumen") switchView(savedView);
    } catch { /* localStorage bloqueado — se queda en Resumen, default normal */ }

    initSoundToggle();
    initMoneyToggle();
    initCodeSearch();
    initRemovePayment();
    if (window.LiordarkAccess) window.LiordarkAccess.init();
    if (window.LiordarkCodes) window.LiordarkCodes.init();
    if (window.LiordarkCatalog) window.LiordarkCatalog.init();
    if (window.LiordarkSettings) window.LiordarkSettings.init();
    if (window.LiordarkWholesalers) window.LiordarkWholesalers.init();
    if (window.LiordarkSoportes) window.LiordarkSoportes.init();
    if (window.LiordarkSoporteIA) window.LiordarkSoporteIA.start();

    const { payments, stats } = await api("/live/initial");
    cachedLivePayments = payments;
    renderStats(stats);
    renderFeedList(payments);
    connectLive();

    initOrdersActions();
    initPendingSearch();
    initApprovedSearch();
    initRenewalNotifSearch();
    initSmsReminders();
    document.getElementById("whatsapp-history-btn")?.addEventListener("click", openWhatsappHistory);
    initApprovedCompactToggle();
    initMonthsModal();
    loadPendingOrders();
    loadApprovedOrders();
    setInterval(loadPendingOrders, ORDERS_POLL_MS);

    loadConnectorsStatus();
    setInterval(loadConnectorsStatus, CONNECTORS_POLL_MS);

    loadStockAlert();
    setInterval(loadStockAlert, CONNECTORS_POLL_MS);

    document.getElementById("resumen-quick-assign-btn").addEventListener("click", () => {
      if (window.LiordarkAccess) window.LiordarkAccess.openComboOrderModal();
    });
    // «Generar link»: se hace ahí mismo, en una ventana sobre Resumen. Usa el
    // mismo formulario de Clientes › Links de venta (se muda a la ventana y
    // vuelve a su lugar al cerrarla).
    (() => {
      const modal = document.getElementById("sale-link-modal");
      const body = document.getElementById("sale-link-modal-body");
      const panel = document.getElementById("sl-form-panel");
      const home = panel.parentElement;
      const homeNext = panel.nextElementSibling;
      new MutationObserver(() => {
        if (modal.hidden && panel.parentElement === body) home.insertBefore(panel, homeNext);
      }).observe(modal, { attributes: true, attributeFilter: ["hidden"] });
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.hidden = true; });
      document.getElementById("resumen-sale-link-btn").addEventListener("click", () => {
        body.appendChild(panel);
        document.getElementById("sl-result").hidden = true;
        modal.hidden = false;
        if (window.LiordarkSaleLinks) window.LiordarkSaleLinks.open();
        setTimeout(() => { const ph = document.getElementById("sl-phone"); if (ph) ph.focus(); }, 80);
      });
    })();
    // «Subir cuentas»: el formulario «Agregar cuentas» de Accesos.
    document.getElementById("resumen-bulk-add-btn").addEventListener("click", () => {
      if (window.LiordarkAccess && typeof window.LiordarkAccess.openBulkAdd === "function") {
        window.LiordarkAccess.openBulkAdd();
        return;
      }
      switchView("access");
      const btn = document.getElementById("access-new-account-btn");
      if (btn) btn.click();
    });

    loadProviderRenewalsCount();
    setInterval(loadProviderRenewalsCount, CONNECTORS_POLL_MS);
    document.getElementById("resumen-provider-renewals-btn").addEventListener("click", () => {
      switchView("renewals", { refresh: true });
    });

    initLiveResync();
  }

  // ─────────────────────────────────────────────────────────────
  // Resincronización al volver a la pestaña — un navegador en segundo
  // plano pausa/retarda setInterval y puede dejar el EventSource colgado
  // sin que dispare onerror (el admin notaba "tengo que refrescar" tras
  // minutos sin mirar el panel). Al recuperar foco: reconecta el SSE si
  // quedó cerrado y refresca de una vez pedidos, soportes y chat.
  // ─────────────────────────────────────────────────────────────

  function resyncAll() {
    if (!evtSource || evtSource.readyState === EventSource.CLOSED) connectLive();
    loadPendingOrders();
    loadConnectorsStatus();
    loadStockAlert();
    if (window.LiordarkSoportes) window.LiordarkSoportes.load();
    if (window.LiordarkWholesalers) window.LiordarkWholesalers.load();
    if (window.LiordarkWebCustomers) window.LiordarkWebCustomers.load();
  }

  function initLiveResync() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") resyncAll();
    });
    window.addEventListener("focus", resyncAll);
  }

  checkAuth();
})();

// ── Versión nueva del panel publicada: aviso «🔄 Actualizar». El panel que
// quedó abierto desde antes no ve los cambios hasta recargar. ──
(function watchPanelVersion() {
  const meta = document.querySelector('meta[name="panel-build"]');
  const mine = meta && meta.getAttribute("content");
  if (!mine) return;
  let shown = false;
  async function check() {
    if (shown || document.hidden) return;
    try {
      const res = await fetch("/api/panel-version", { cache: "no-store", credentials: "include" });
      const data = await res.json();
      if (data && data.v && data.v !== mine) show();
    } catch { /* sin red: se revisa después */ }
  }
  function show() {
    shown = true;
    const bar = document.createElement("div");
    bar.className = "panel-update-bar";
    bar.setAttribute("role", "status");
    bar.innerHTML = '<span>🔄 Hay una versión nueva del panel</span><button type="button">Actualizar</button>';
    bar.querySelector("button").addEventListener("click", () => location.reload());
    document.body.appendChild(bar);
  }
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  setInterval(check, 5 * 60 * 1000);
})();
