(function () {
  "use strict";

  const API_BASE      = "/api/store";
  const POLL_MS        = 4000;
  const POLL_TIMEOUT_MS = 3 * 60 * 1000;
  const API_TIMEOUT_MS  = 20_000;

  // ─────────────────────────────────────────────────────────────
  // HELPER — fetch con cookie de sesión de cliente
  // ─────────────────────────────────────────────────────────────

  async function api(path, opts) {
    opts = opts || {};
    const method = opts.method || "GET";
    const controller = new AbortController();
    const timeoutId  = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

    // Cache-busting en GET — cualquier capa intermedia (proxy, CDN, el
    // propio navegador) puede cachear una respuesta por URL sin importar
    // los headers que mande el servidor. Un parámetro único por pedido
    // garantiza una URL distinta cada vez, así nunca sirve algo viejo
    // (ej. "ya tengo correo guardado" después de reiniciar el servidor).
    const url = method === "GET"
      ? API_BASE + path + (path.includes("?") ? "&" : "?") + "_=" + Date.now()
      : API_BASE + path;

    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch {
      // No llegó respuesta (timeout/red) — del otro lado el pedido puede
      // haberse creado igual, así que esto NO es un error de negocio
      // (sin .isBusinessError) y el caller decide mostrar un mensaje
      // tranquilizador en vez de un error tajante.
      throw new Error("No se pudo confirmar la respuesta del servidor. Si corresponde, tu pedido puede haberse registrado igual.");
    } finally {
      clearTimeout(timeoutId);
    }

    let data = {};
    try { data = await res.json(); } catch { /* respuesta vacía */ }
    if (!res.ok) {
      const err = new Error(data.message || "Ocurrió un error. Intenta de nuevo.");
      err.isBusinessError = true;
      err.data = data;
      throw err;
    }
    return data;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  // ─────────────────────────────────────────────────────────────
  // MODAL — iniciar sesión / comprar sin cuenta
  //
  // Ya no es un gate de pantalla completa: el catálogo (#view-app) se ve
  // siempre, con o sin sesión. Este modal aparece al tocar "🔑 Iniciar
  // sesión" en la barra, o al intentar comprar/armar combo sin sesión
  // (ver initCatalogClicks).
  // ─────────────────────────────────────────────────────────────

  let isAuthenticated = false;
  let customerHasEmail = false;
  let soloEmail = false;       // entró solo con correo (sin celular real): puede unirse a su registro de celular
  let soloNoAccounts = false;  // …y todavía no ve ninguna cuenta
  let emailNeedsFix = false; // el dueño reinició su correo (o el guardado es un error de dominio): se pide con mensaje claro
  // Compra que el cliente quiso hacer sin sesión: se retoma sola apenas
  // termina el registro rápido, sin que tenga que buscar el producto otra vez.
  let pendingAfterAuth = null;

  // ── Arranque sin esperas ──
  // BOOT: datos públicos que ya vienen dentro de la página (productos, banner…).
  // HINT: lo último que se vio en este navegador (con sesión o no, saldo), para que
  // el primer dibujo ya salga igual al definitivo. El servidor siempre confirma después.
  const BOOT = (() => { try { return JSON.parse(document.getElementById("boot-data").textContent) || {}; } catch { return {}; } })();
  const HINT_KEY = "ldp_hint";
  const HINT = (() => { try { const h = JSON.parse(localStorage.getItem(HINT_KEY) || "{}"); return h && typeof h === "object" ? h : {}; } catch { return {}; } })();
  function saveHint(patch) {
    Object.assign(HINT, patch);
    try { localStorage.setItem(HINT_KEY, JSON.stringify(HINT)); } catch { /* sin storage */ }
  }

  // liordark.com/codigos y liordark.com/soporte (los links que el admin
  // copia para WhatsApp) llegan como #codigos / #soporte.
  const LINK_PAGES = { "#codigos": "codes", "#soporte": "support", "#cuentas": "dashboard" };
  let pendingBuy = null;
  let pendingRemind = location.hash === "#recordar-directo";   // viene de la página /directo: «🔔 Recordarme»
  try { const m = /^#comprar=(.{1,120})$/.exec(location.hash); if (m) pendingBuy = decodeURIComponent(m[1]); } catch { /* hash raro */ }
  const LINK_LOGIN_TEXTS = {
    dashboard: {
      title: "Tus cuentas",
      subtitle: "Ingresa para ver y renovar tus cuentas.",
      button: "Ver mis cuentas",
    },
    codes: {
      title: "Tus códigos",
      subtitle: "Ingresa para ver los códigos de tus cuentas.",
      button: "Ver mis códigos",
    },
    support: {
      title: "Soporte",
      subtitle: "Ingresa para contarnos qué pasó con tu cuenta.",
      button: "Ir a Soporte",
    },
  };

  // Vuelta a otra página de la tienda (ej. /curso/) después de ingresar: «/?volver=/curso/».
  function volverPath() {
    try {
      const v = new URLSearchParams(location.search).get("volver") || "";
      return /^\/[A-Za-z0-9._~\/-]*$/.test(v) && !v.startsWith("//") ? v : "";
    } catch { return ""; }
  }

  // Si el servidor dice que la sesión es de otro dispositivo u otra red: { maskedEmail }.
  // Entonces «Ingresar» muestra «Confirma que eres tú» (un toque envía el código).
  let confirmInfo = null;
  let authSubmitLabel = "Entrar";

  function openAuthModal(context) {
    // Los links de Códigos/Soporte traen su propio título y botón; la compra usa los de siempre.
    const buying = !!(context && context.label && !context.subtitle);
    document.getElementById("start-title").textContent = (context && context.title) || (buying ? "¿Cuál es tu correo?" : "Ingresar");
    document.getElementById("start-line").hidden = !buying;
    if (buying) document.getElementById("start-line").innerHTML = buyLineHtml(context);
    authSubmitLabel = (context && context.button) || "Entrar";
    document.getElementById("quick-subtitle").textContent = context && context.subtitle ? context.subtitle
      : buying ? "Te enviamos un código para entrar."
      : "Te enviamos un código a tu correo.";
    ["enter-error", "code-error", "email-form-error", "confirm-error"].forEach(id => setFormError(id, ""));
    const wait = window.Correos.codigo.ver(); // ya le llegó un código: sigue donde se quedó
    if (wait) showCodeCard({ ticket: wait.ticket, shown: wait.shown }, wait.seg, true);
    else if (confirmInfo) showConfirmCard(); else showStartCard();
    document.getElementById("auth-modal").hidden = false;
  }

  /** Línea «foto · producto · precio» sobre el paso del correo. */
  function buyLineHtml(c) {
    return (c.image ? `<img src="${escapeHtml(imgSrc(c.image))}" alt="">` : "") + `<span>${escapeHtml(c.label)}</span>` + (c.price ? `<b>S/ ${escapeHtml(String(c.price))}</b>` : "");
  }
  /** La línea bajo el correo se pinta al escribir; el visto sale cuando está bien. */
  function paintEsField(input, ok) {
    const f = input.closest(".es-field"), v = input.value.trim();
    f.classList.toggle("ok", ok);
    f.classList.toggle("largo", v.length > 22);
    f.style.setProperty("--p", ok ? "1" : String(Math.min(.8, v.length * .05)));
  }

  function showStartCard() {
    showAuthCard("start-card");
    setTimeout(() => { const i = document.getElementById("enter-id"); if (!document.getElementById("auth-modal").hidden) i.focus(); }, 50);
  }

  function showConfirmCard() {
    sentText("confirm-text", "Enviaremos un código a ", confirmInfo.maskedEmail, ".");
    showAuthCard("confirm-card");
  }

  // ── Ingresar: correo o celular → código de 4 dígitos ──
  // Una sola pantalla (sin pestañas ni registro). Con celular: si tiene correo, el código va
  // a ese correo (tapado en pantalla); si no, se pide un correo. Cuenta nueva = correo nuevo.
  let codeFlow = null; // { ticket, shown } · shown = correo tapado o el que escribió
  let authLink = "";    // #codigos, #soporte… de donde vino: se guarda con el código para volver ahí
  let enterPhone = "";  // celular (9 dígitos) que está esperando su correo
  let enterSmsToken = ""; // prueba de que el celular es suyo (SMS), para poder registrar el correo

  /** Cuenta regresiva en un botón («Reenviar código (45 s)»). */
  function startCooldown(btn, seconds, label, timerKey) {
    clearInterval(cooldownTimers[timerKey]);
    let left = Math.max(0, Math.ceil(seconds));
    const tick = () => {
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? `${label} (${left} s)` : label;
      if (left <= 0) { clearInterval(cooldownTimers[timerKey]); return; }
      left--;
    };
    tick();
    cooldownTimers[timerKey] = setInterval(tick, 1000);
  }
  const cooldownTimers = {};

  // «Te enviamos un código a **correo**»: el correo en negrita, siempre como texto.
  function sentText(id, before, strong, after) {
    const el = document.getElementById(id);
    const b = document.createElement("b");
    b.textContent = strong || "";
    el.replaceChildren(before, b, after);
  }

  // Código de 4 dígitos en 4 casillas (estilo Manguito Pro). El <input> real
  // sigue siendo el que se escribe y se lee (va transparente encima); las
  // casillas solo lo dibujan, también cuando el código lo cambia por JS.
  function enhanceCodeInputs() {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    document.querySelectorAll("input.code-input").forEach(inp => {
      if (inp.dataset.otp) return;
      inp.dataset.otp = "1";
      const n = Number(inp.maxLength) > 0 ? Number(inp.maxLength) : 4;
      const wrap = document.createElement("div");
      wrap.className = "otp";
      inp.parentNode.insertBefore(wrap, inp);
      const cells = Array.from({ length: n }, () => {
        const c = document.createElement("span");
        c.className = "otp-cell"; c.setAttribute("aria-hidden", "true");
        wrap.appendChild(c);
        return c;
      });
      wrap.appendChild(inp);
      const render = () => {
        const v = String(desc.get.call(inp) || "").slice(0, n);
        const focused = document.activeElement === inp;
        cells.forEach((c, i) => {
          c.textContent = v[i] || "";
          c.classList.toggle("filled", !!v[i]);
          c.classList.toggle("active", focused && i === Math.min(v.length, n - 1));
        });
      };
      Object.defineProperty(inp, "value", { configurable: true, get() { return desc.get.call(this); }, set(x) { desc.set.call(this, x); render(); } });
      ["input", "focus", "blur", "keyup", "select"].forEach(ev => inp.addEventListener(ev, () => setTimeout(render, 0)));
      wrap.addEventListener("mousedown", (e) => { if (e.target !== inp) { e.preventDefault(); inp.focus(); } });
      render();
    });
  }

  function onlyDigits4(input) {
    input.value = input.value.replace(/\D/g, "").slice(0, 4);
    return input.value;
  }

  function showCodeCard(flow, resendIn, resumed) {
    codeFlow = flow;
    if (resumed) window.Correos.codigo.cambia({ cerrado: false });
    else if (flow.kind !== "sms") window.Correos.codigo.nuevo({ ticket: flow.ticket, shown: flow.shown, link: authLink }, resendIn);
    if (flow.kind === "sms") sentText("code-text", "Te enviamos un SMS a ", flow.shown, ".");
    else sentText("code-text", "Lo enviamos a ", flow.shown, ". Revisa también el spam.");
    document.getElementById("code-submit").textContent = flow.kind === "sms" ? "Continuar" : authSubmitLabel;
    setFormError("code-error", "");
    const input = document.getElementById("code-input");
    input.value = "";
    showAuthCard("code-card");
    startCooldown(document.getElementById("code-resend"), resendIn ?? 60, "Reenviar", "auth");
    setTimeout(() => input.focus(), 50);
    startCodeWatch(flow);
  }

  // ── Estado del correo y ayuda en «Escribe tu código» ──
  // Cada ~5 s se pregunta si el correo llegó o rebotó (solo si el dueño activó el aviso de Resend;
  // si no, el servidor siempre dice «enviado»). A los 25 s sin escribir el código aparece «¿No te llegó?».
  let codeWatch = { poll: null, help: null, sync: null, ticket: "", n: 0 };
  function stopCodeWatch() {
    clearTimeout(codeWatch.poll); clearTimeout(codeWatch.help); clearInterval(codeWatch.sync);
    codeWatch = { poll: null, help: null, sync: null, ticket: "", n: 0 };
  }
  function paintDelivery(state) {
    const box = document.getElementById("code-delivery");
    const txt = document.getElementById("code-delivery-text");
    const change = document.getElementById("code-delivery-change");
    const MSG = {
      delivered: ["ok", "✓ Llegó a tu correo. Si no lo ves, revisa Spam o Promociones y busca «Liordark»."],
      bounced: ["bad", "Ese correo no existe o rebotó. Revisa que esté bien escrito."],
      blocked: ["bad", "No podemos enviarte a este correo: rebotó antes o está bloqueado. Usa otro correo o escríbenos por WhatsApp."],
      delayed: ["warn", "Tu correo se está demorando. Espera un momento o reenvíalo."],
    }[state];
    box.hidden = !MSG;
    if (!MSG) return;
    box.className = "code-delivery " + MSG[0];
    txt.textContent = MSG[1];
    change.hidden = state !== "bounced" && state !== "blocked";
  }
  function startCodeWatch(flow) {
    stopCodeWatch();
    paintDelivery("sent");
    const help = document.getElementById("code-help");
    help.hidden = true;
    if (flow.kind === "sms") return;
    const mail = document.getElementById("code-help-mail");
    mail.textContent = flow.shown || "";
    const mine = flow.ticket;
    codeWatch.ticket = mine;
    const poll = async () => {
      if (!codeFlow || codeFlow.ticket !== mine || codeWatch.ticket !== mine) return;
      try {
        const r = await api("/auth/enter-status?ticket=" + encodeURIComponent(mine));
        if (!codeFlow || codeFlow.ticket !== mine) return;
        paintDelivery(r.state);
        if (r.state === "bounced" || r.state === "blocked") { showCodeHelp(); return; }
        if (r.state === "delivered") return;
      } catch { /* se vuelve a intentar */ }
      if (++codeWatch.n < 110) codeWatch.poll = setTimeout(poll, 5000);
    };
    codeWatch.poll = setTimeout(poll, 3000);
    codeWatch.help = setTimeout(showCodeHelp, 25000);
  }
  function showCodeHelp() {
    if (!codeFlow || codeFlow.kind === "sms") return;
    document.getElementById("code-help").hidden = false;
    clearInterval(codeWatch.sync);
    // «Reenviar» de la ayuda copia el estado (espera incluida) del botón de siempre.
    const main = document.getElementById("code-resend"), mirror = document.getElementById("code-help-resend");
    const sync = () => { mirror.textContent = main.textContent; mirror.disabled = main.disabled; };
    sync();
    codeWatch.sync = setInterval(sync, 500);
  }
  function changeCodeEmail() { window.Correos.codigo.borra(); codeFlow = null; stopCodeWatch(); showStartCard(); }

  function cooldownFrom(err) {
    return err && err.data && err.data.retryAfterSeconds && err.data.retryAfterSeconds <= 600 ? err.data.retryAfterSeconds : 0;
  }

  function closeAuthModal() {
    stopCodeWatch();
    document.getElementById("auth-modal").hidden = true;
  }

  // Ejecuta la acción si hay sesión; si no, abre el registro rápido y la
  // deja pendiente para después.
  function requireAuth(action, context) {
    if (isAuthenticated) { action(); return; }
    pendingAfterAuth = action;
    openAuthModal(context);
  }

  function hideAllAuthCards() {
    stopCodeWatch();
    ["start-card", "code-card", "email-card", "confirm-card", "link-card", "link-code-card"].forEach(id => {
      document.getElementById(id).hidden = true;
    });
  }

  function showAuthCard(id) {
    hideAllAuthCards();
    document.getElementById(id).hidden = false;
  }

  // Muestra/oculta los botones de la barra según haya sesión o no —
  // "Mis cuentas"/Soporte/Códigos/campanita/salir vs. "Iniciar sesión"/
  // "Acceso Mayorista".
  function setNavMode(authed) {
    document.getElementById("nav-auth-actions").hidden  = !authed;
    document.getElementById("nav-guest-actions").hidden = authed;
    document.getElementById("band-auth-actions").hidden = !authed;
    saveHint(authed ? { auth: true } : { auth: false, credit: 0, owned: false, codes: false, course: null });
    refreshCourseVisibility();
    refreshManguitoLink(authed);
  }

  // Manguito Pro (chat con IA): el botón del menú aparece si el cliente ya
  // tiene acceso (lista del panel o lo compró) o si está a la venta; en el
  // catálogo sale como un producto más (ver manguitoCardHtml). Al entrar
  // por primera vez, un globito señala dónde está (ver showManguitoTour).
  let manguitoInfoP = BOOT.ai ? Promise.resolve(BOOT.ai) : null;
  if (manguitoInfoP) setTimeout(() => { manguitoInfoP = null; }, 60_000);
  let manguitoInfoLast = BOOT.ai || null;
  // Si ya compró Manguito Pro para él, no se le muestra como producto: entra directo desde el menú.
  let manguitoOwned = !!(HINT.auth && HINT.owned);
  function manguitoInfo() {
    if (!manguitoInfoP) {
      manguitoInfoP = fetch("/api/store/ai-public/info", { credentials: "include" }).then(r => r.json()).then(i => (manguitoInfoLast = i)).catch(() => null);
      setTimeout(() => { manguitoInfoP = null; }, 60_000);
    }
    return manguitoInfoP;
  }
  async function refreshManguitoLink(authed) {
    const link = document.getElementById("nav-manguito-link");
    const info = await manguitoInfo();
    let allowed = false;
    if (authed) { try { allowed = !!(await api("/ai/access")).allowed; } catch { allowed = false; } }
    if (authed !== isAuthenticated) return; // entró o salió mientras se consultaba
    manguitoOwned = allowed;
    saveHint({ owned: allowed });
    paintCatalog();
    const onSale = !!(info && info.enabled);
    if (link) link.hidden = !(allowed || onSale);
    if (authed && link && !link.hidden) showManguitoTour(link);
  }

  // Tutorial: globito que apunta al botón «Manguito Pro» del menú (una vez).
  function showManguitoTour(link) {
    try { if (localStorage.getItem("mg_tour_v1")) return; } catch { return; }
    if (document.getElementById("mg-tour")) return;
    const r = link.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const tip = document.createElement("div");
    tip.id = "mg-tour";
    tip.className = "mg-tour";
    tip.setAttribute("role", "dialog");
    tip.innerHTML = `<b>🥭 ¡Nuevo! Manguito Pro</b><p>Aquí está tu inteligencia artificial: usa Claude sin cuentas raras y paga con Yape.</p>` +
      `<div class="mg-tour-btns"><button type="button" class="mg-tour-skip">Entendido</button><a class="mg-tour-go" href="/manguito/#tienda">Ver planes</a></div>`;
    document.body.appendChild(tip);
    link.classList.add("mg-tour-pulse");
    const place = () => {
      const b = link.getBoundingClientRect();
      const w = tip.offsetWidth;
      const left = Math.max(12, Math.min(window.innerWidth - w - 12, b.left + b.width / 2 - w / 2));
      tip.style.left = left + "px";
      // Menú abajo (celular): el globito va encima del botón.
      const above = b.bottom + tip.offsetHeight + 16 > window.innerHeight;
      tip.classList.toggle("above", above);
      tip.style.top = (above ? b.top - tip.offsetHeight - 12 : b.bottom + 12) + "px";
      tip.style.setProperty("--arrow-x", Math.max(16, Math.min(w - 16, b.left + b.width / 2 - left)) + "px");
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { passive: true });
    const done = () => {
      try { localStorage.setItem("mg_tour_v1", "1"); } catch { /* sin storage */ }
      tip.remove(); link.classList.remove("mg-tour-pulse");
      window.removeEventListener("resize", place); window.removeEventListener("scroll", place);
    };
    tip.querySelector(".mg-tour-skip").addEventListener("click", done);
    tip.querySelector(".mg-tour-go").addEventListener("click", done);
    link.addEventListener("click", done, { once: true });
  }

  // Manguito Pro como producto del catálogo (stock ilimitado: es un servicio).
  function manguitoCardHtml(info) {
    const prices = (info.packs || []).map(p => p.priceSoles).filter(x => x);
    const from = prices.length ? Math.min(...prices) : null;
    // Nombre e imagen: Configuración → Catálogo del panel.
    const name = info.name || "Manguito Pro · 3 IA en 1";
    const custom = !!info.imageUrl;
    return `
      <a class="product-card product-card-exclusive manguito-card" href="/manguito/#tienda" aria-label="${escapeHtml(name)}">
        <div class="product-img-wrap${custom ? "" : " manguito-card-img"}">
          <img src="${escapeHtml(custom ? imgSrc(info.imageUrl) : "/assets/manguito-pro.svg")}" alt="" ${imgLoad()}>
          <span class="product-badge-overlay badge-exclusive">Nuevo · 3 IA en 1</span>
        </div>
        <div class="product-body">
          <span class="product-title">${escapeHtml(name)}</span>
          <span class="product-stock"><i></i>Claude · ChatGPT · Gemini</span>
          <div class="product-buy-row">
            <span class="product-price-big">${from ? `<small>Desde S/</small>${escapeHtml(String(from))}` : ""}</span>
            <span class="product-cta" aria-hidden="true">Ver créditos</span>
          </div>
        </div>
      </a>`;
  }

  // Curso: solo si está publicado (o, en borrador, para el celular de
  // prueba / quien ya lo tiene). La pestaña «Curso» del menú aparece recién
  // cuando el cliente lo compró; antes, solo el banner para comprarlo.
  async function refreshCourseVisibility() {
    let visible = false, owned = false;
    try {
      const res = await fetch("/api/course/info", { credentials: "include" });
      const info = await res.json();
      visible = !!info.visible;
      owned = visible && !!info.owned;
    } catch { /* sin red: se queda oculto */ }
    saveHint({ course: { visible, owned } });
    paintCourse(visible, owned);
  }
  function paintCourse(visible, owned) {
    const link = document.getElementById("nav-course-link");
    const banner = document.getElementById("course-banner");
    if (link) link.hidden = !owned;
    if (banner) banner.hidden = !visible || owned;
    document.body.classList.toggle("course-visible", visible);
  }

  function initAuthToggle() {
    document.getElementById("code-back").addEventListener("click", changeCodeEmail);
    document.getElementById("code-help-change").addEventListener("click", changeCodeEmail);
    document.getElementById("code-delivery-change").addEventListener("click", changeCodeEmail);
    document.getElementById("code-help-resend").addEventListener("click", () => document.getElementById("code-resend").click());
    document.getElementById("email-back").addEventListener("click", () => { enterPhone = ""; showStartCard(); });
    document.getElementById("confirm-other").addEventListener("click", () => { confirmInfo = null; showStartCard(); });
    document.getElementById("nav-login-btn").addEventListener("click", () => { pendingAfterAuth = null; authLink = ""; openAuthModal(); });
    // Cerrar sin ingresar cancela la compra pendiente. Si había un código, la ventana ya no se abre
    // sola al recargar, pero «Ingresar» sigue llevando a escribirlo.
    const cancelAuth = () => { pendingAfterAuth = null; authLink = ""; window.Correos.codigo.cambia({ cerrado: true, link: "" }); closeAuthModal(); };
    document.getElementById("auth-modal-close").addEventListener("click", cancelAuth);
    document.getElementById("auth-modal").addEventListener("click", (e) => { if (e.target.id === "auth-modal") cancelAuth(); });
  }

  function setFormError(id, message) {
    const el = document.getElementById(id);
    if (!message) { el.hidden = true; el.textContent = ""; return; }
    el.textContent = message;
    el.hidden = false;
  }

  // «gmial.com», «gmail.con», «hotmal.com»…: ofrece corregir antes de enviar.
  const EMAIL_DOMAIN_FIXES = window.Correos.FIXES; // js/correos.js (lo usa también Manguito Pro)
  function confirmEmailTypo(inputId) {
    const input = document.getElementById(inputId);
    const v = input.value.trim().toLowerCase().replace(/\s+/g, "");
    const at = v.lastIndexOf("@");
    const fixed = at > 0 ? window.Correos.fix(v) : "";
    if (fixed && confirm(`¿Quisiste decir ${fixed}?`)) input.value = fixed;
    else input.value = v;
    return input.value;
  }

  function initAuthForms() {
    const afterCodeSent = (r, shown) => showCodeCard({ ticket: r.ticket, shown: r.maskedEmail || shown }, r.resendInSeconds);

    // Paso 1: correo o celular
    const enterId = document.getElementById("enter-id");
    enterId.addEventListener("input", () => paintEsField(enterId, isValidEmail(enterId.value.trim()) || /^(\+?51)?9\d{8}$/.test(enterId.value.replace(/[\s-]/g, ""))));
    document.getElementById("enter-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setFormError("enter-error", "");
      const input = document.getElementById("enter-id");
      let id = input.value.trim();
      if (!id) { setFormError("enter-error", "Escribe tu correo o celular."); return; }
      if (id.includes("@")) {
        id = confirmEmailTypo("enter-id");
        if (!isValidEmail(id)) { setFormError("enter-error", "Ese correo no parece válido."); return; }
      } else if (id.replace(/\D/g, "").length < 9) {
        setFormError("enter-error", "Escribe un correo o un celular de 9 dígitos.");
        return;
      }
      const btn = document.getElementById("enter-submit");
      btn.disabled = true;
      try {
        const r = await api("/auth/enter", { method: "POST", body: { id } });
        if (r.step === "sms") {
          // Celular antiguo sin correo: primero un SMS a ese celular.
          enterPhone = r.phone; enterSmsToken = "";
          showCodeCard({ kind: "sms", phone: r.phone, shown: "el celular •••" + r.phone.slice(-3) }, r.resendInSeconds);
        } else if (r.step === "email") {
          enterPhone = r.phone; enterSmsToken = "";
          document.getElementById("enter-email").value = "";
          setFormError("email-form-error", "");
          showAuthCard("email-card");
          setTimeout(() => document.getElementById("enter-email").focus(), 50);
        } else {
          afterCodeSent(r, id);
        }
      } catch (err) {
        setFormError("enter-error", err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Paso 1b: el celular no tiene correo → se pide uno
    document.getElementById("email-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setFormError("email-form-error", "");
      const email = confirmEmailTypo("enter-email");
      if (!isValidEmail(email)) { setFormError("email-form-error", "Ese correo no parece válido."); return; }
      const btn = document.getElementById("email-form-submit");
      btn.disabled = true;
      try {
        const r = await api("/auth/enter", { method: "POST", body: { phone: enterPhone, email, smsToken: enterSmsToken } });
        afterCodeSent(r, email);
      } catch (err) {
        setFormError("email-form-error", err.message);
        if (err.data && err.data.needSms) { enterSmsToken = ""; showStartCard(); setFormError("enter-error", err.message); }
      } finally {
        btn.disabled = false;
      }
    });

    // «Confirma que eres tú»: un toque envía el código al correo de la cuenta
    document.getElementById("confirm-send").addEventListener("click", async () => {
      setFormError("confirm-error", "");
      const btn = document.getElementById("confirm-send");
      btn.disabled = true;
      try {
        const r = await api("/auth/enter", { method: "POST", body: { again: true } });
        afterCodeSent(r, confirmInfo ? confirmInfo.maskedEmail : "tu correo");
      } catch (err) {
        if (err.data && err.data.restart) { confirmInfo = null; showStartCard(); setFormError("enter-error", err.message); }
        else setFormError("confirm-error", err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Código de 4 dígitos (se envía solo al completar el 4.º)
    const codeInput = document.getElementById("code-input");
    codeInput.addEventListener("input", () => {
      if (onlyDigits4(codeInput).length === 4) document.getElementById("code-form").requestSubmit();
    });
    document.getElementById("code-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setFormError("code-error", "");
      const code = onlyDigits4(codeInput);
      if (code.length !== 4 || !codeFlow) { setFormError("code-error", "Escribe los 4 dígitos."); return; }
      const btn = document.getElementById("code-submit");
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        if (codeFlow.kind === "sms") {
          const r = await api("/auth/enter-sms-verify", { method: "POST", body: { phone: codeFlow.phone, code } });
          enterSmsToken = r.smsToken;
          codeFlow = null;
          document.getElementById("enter-email").value = "";
          setFormError("email-form-error", "");
          showAuthCard("email-card");
          setTimeout(() => document.getElementById("enter-email").focus(), 50);
          return;
        }
        const done = await api("/auth/enter-verify", { method: "POST", body: { ticket: codeFlow.ticket, code } });
        if (done && done.created) adTrack("CompleteRegistration", {});
        ["enter-email", "enter-id"].forEach(i => rememberEmail(document.getElementById(i).value)); // queda como «Usado antes»
        codeFlow = null;
        confirmInfo = null;
        window.Correos.codigo.borra();
        await onAuthenticated();
      } catch (err) {
        setFormError("code-error", err.message);
        codeInput.value = "";
        if (err.data && err.data.expired) { window.Correos.codigo.borra(); codeFlow = null; showStartCard(); setFormError("enter-error", err.message); }
        else codeInput.focus();
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("code-resend").addEventListener("click", async () => {
      if (!codeFlow) return;
      setFormError("code-error", "");
      const btn = document.getElementById("code-resend");
      btn.disabled = true;
      try {
        const r = codeFlow.kind === "sms"
          ? await api("/auth/enter", { method: "POST", body: { id: codeFlow.phone } })
          : await api("/auth/enter-resend", { method: "POST", body: { ticket: codeFlow.ticket } });
        startCooldown(btn, r.resendInSeconds || 60, "Reenviar", "auth");
        if (codeFlow.kind !== "sms") window.Correos.codigo.nuevo({ ticket: codeFlow.ticket, shown: codeFlow.shown, link: authLink }, r.resendInSeconds);
        const ok = document.getElementById("code-error");
        ok.textContent = "Código nuevo enviado.";
        ok.hidden = false;
        if (codeFlow.kind !== "sms") { const wasHelp = !document.getElementById("code-help").hidden; startCodeWatch(codeFlow); if (wasHelp) showCodeHelp(); }
      } catch (err) {
        setFormError("code-error", err.message);
        startCooldown(btn, cooldownFrom(err), "Reenviar", "auth");
        if (err.data && err.data.expired) { window.Correos.codigo.borra(); codeFlow = null; showStartCard(); }
      }
    });

    document.getElementById("logout-btn").addEventListener("click", async () => {
      try { await api("/auth/logout", { method: "POST" }); } catch { /* no crítico */ }
      stopNotifPolling();
      await enterGuestMode();
    });
  }

  let currentPhone = "";

  async function onAuthenticated(silent, meNow) {
    isAuthenticated = true;
    window.Correos.codigo.borra();
    loadStockAlerts();
    loadRemindState();
    closeAuthModal();
    setNavMode(true);
    try {
      const me = meNow || await api("/auth/me");
      currentPhone = me.phone || "";
      // hasEmail = correo verificado con código (el único que sirve para entrar y comprar).
      customerHasEmail = !!me.hasEmail;
      soloEmail = !!me.soloEmail;
      soloNoAccounts = soloEmail && !me.hasAccounts;
      saveHint({ email: customerHasEmail });
      emailNeedsFix = !customerHasEmail && (!!me.emailReset || !!EMAIL_DOMAIN_FIXES[String(me.storedEmail || "").split("@")[1] || ""]);
    } catch (err) {
      // Si /auth/me falla, nos quedamos con lo último confirmado en este
      // navegador (no hay forma de saber el teléfono todavía) — nunca
      // false por default, para no mostrar el banner de más.
      console.error("No se pudo cargar /auth/me:", err);
    }
    // Recargó estando en Mis cuentas / Códigos / Soporte: ya se está viendo esa página, ahora se llena.
    if (earlyPage) { const v = earlyPage; earlyPage = ""; if (document.body.dataset.page === v) switchPage(v); }
    updateDashboardNotifyBtn();
    updateEmailBanner();
    updateLinkOffer();
    refreshEmailStatus();
    startNotifPolling();
    initVisibilityResync();
    startStockPolling();
    // Códigos: el botón solo aparece si tiene alguna cuenta con códigos.
    await Promise.all([loadCatalog(), refreshCodesAvailability()]);
    if (pendingRemind && customerHasEmail) {
      pendingRemind = false;
      try { history.replaceState(null, "", location.pathname + location.search); } catch { /* nada */ }
      await loadRemindState();
      toggleRemind(true);
    }
    // Compra en 1 paso: la sesión se inició sola al pagar; no se interrumpe la pantalla de éxito.
    if (silent) return;

    // Cliente antiguo (celular + PIN) sin correo verificado: antes de seguir
    // debe confirmar su correo con un código (ventana que no se puede cerrar).
    // Lo que venía a hacer (compra o link de venta) se retoma al terminar.
    if (!customerHasEmail) {
      const saleCode = pendingSaleCode;
      const buy = pendingAfterAuth;
      pendingSaleCode = null;
      pendingAfterAuth = null;
      const wantRemind = pendingRemind; pendingRemind = false;
      afterEmailSaved = saleCode ? () => openSaleLink(saleCode)
        : wantRemind ? () => { loadRemindState().then(() => toggleRemind(true)); }
        : buy ? () => { switchPage("catalog"); buy(); }
        : null;
      openEmailReminderModal(emailNeedsFix ? "fix" : "legacy");
      return;
    }

    if (pendingSaleCode) {
      const code = pendingSaleCode;
      pendingSaleCode = null;
      await openSaleLink(code);
      return;
    }

    if (pendingAfterAuth) {
      const action = pendingAfterAuth;
      pendingAfterAuth = null;
      switchPage("catalog");
      action();
      return;
    }

    // Se queda en la página donde estaba (Catálogo/Mis cuentas) al
    // actualizar, en vez de volver siempre al catálogo — los datos se
    // recargan igual (loadDashboardAccounts/loadCodesAccounts arriba),
    // solo no se pierde dónde estaba parado.
    // liordark.com/#codigos (botón «Volver a Códigos» del visor) y los links
    // liordark.com/codigos y /soporte que el admin manda por WhatsApp.
    if (location.hash === "#manguito") { location.replace("/manguito/"); return; }
    const linkPage = LINK_PAGES[location.hash];
    if (linkPage) {
      history.replaceState(null, "", location.pathname + location.search);
      switchPage(linkPage);
      return;
    }
    try {
      const savedPage = localStorage.getItem(STORE_PAGE_KEY);
      if (savedPage && VALID_STORE_PAGES.includes(savedPage) && savedPage !== "catalog" && document.body.dataset.page !== savedPage
          && (savedPage !== "codes" || hasCodesAccounts)) switchPage(savedPage);
    } catch { /* localStorage bloqueado — se queda en Catálogo, default normal */ }
  }

  // Si el celular bloquea la pantalla o cambia de pestaña, el navegador
  // pausa los setInterval y puede dejar el chat SSE colgado sin avisar
  // (notificaciones/chat "atrasados" hasta refrescar). Al volver: resync
  // inmediato en vez de esperar al siguiente tick del polling.
  function initVisibilityResync() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      loadNotifications();
      // Si el admin le asignó una cuenta con código mientras tenía la
      // página abierta, el botón «Códigos» aparece sin recargar.
      if (isAuthenticated) refreshCodesAvailability();
    });
  }

  // Sin sesión — catálogo visible igual, con precios (el registro rápido
  // se pide al tocar Comprar, ver requireAuth) y la barra en modo
  // invitado (ver setNavMode). Se usa al arrancar sin sesión y al cerrarla.
  async function enterGuestMode() {
    isAuthenticated = false;
    stockAlertSet = new Set();
    repaintStockAlertBtns();
    remindOn = false; emitRemind();
    currentPhone = "";
    customerHasEmail = false;
    soloEmail = false; soloNoAccounts = false;
    setNavMode(false);
    updateDashboardNotifyBtn();
    updateEmailBanner();
    updateLinkOffer();
    switchPage("catalog");
    startStockPolling();
    await loadCatalog();
    // Llegó por liordark.com/codigos o /soporte sin sesión: primero inicia
    // sesión y después cae directo en esa sección.
    const back = volverPath();
    if (back) {
      pendingAfterAuth = () => location.assign(back);
      openAuthModal({ title: "Ingresar", subtitle: "Ingresa para continuar.", button: "Entrar" });
      return;
    }
    // Si la página se cerró mientras veía su correo, sigue yendo a donde iba.
    const wait = window.Correos.codigo.ver();
    const goTo = location.hash || (wait && !wait.cerrado && wait.link) || "";
    authLink = goTo;
    if (goTo === "#manguito") {
      history.replaceState(null, "", location.pathname + location.search);
      pendingAfterAuth = () => location.assign("/manguito/");
      openAuthModal({ title: "Manguito Pro", subtitle: "Ingresa para usar Manguito Pro.", button: "Entrar" });
      return;
    }
    if (pendingRemind) {
      pendingRemind = false;
      history.replaceState(null, "", location.pathname + location.search);
      pendingAfterAuth = () => { loadRemindState().then(() => toggleRemind(true)); };
      openAuthModal({ title: "Recordarme del directo", subtitle: "Entra gratis y te avisamos por correo cuando empiece.", button: "Entrar" });
      return;
    }
    if (goTo === "#directo-login") {
      history.replaceState(null, "", location.pathname + location.search);
      pendingAfterAuth = () => location.assign("/directo");
      openAuthModal({ title: "Ingresar", subtitle: "Entra gratis para ver el directo.", button: "Entrar" });
      return;
    }
    const linkPage = LINK_PAGES[goTo];
    if (linkPage) {
      history.replaceState(null, "", location.pathname + location.search);
      pendingAfterAuth = () => switchPage(linkPage);
      openAuthModal(LINK_LOGIN_TEXTS[linkPage]);
      return;
    }
    if (pendingSaleCode) {
      const code = pendingSaleCode;
      pendingSaleCode = null;
      clearSaleParam();
      let state = "expired";
      try { state = (await api("/sale-link-status/" + encodeURIComponent(code))).state; } catch { /* sin red */ }
      showSaleNotice(state);
      return;
    }
    if (wait && !wait.cerrado && document.querySelector(".modal-backdrop:not([hidden])") === null) openAuthModal();
  }

  // ─────────────────────────────────────────────────────────────
  // NOTIFICACIONES — campanita del topbar. Solo dos eventos: cuenta
  // nueva asignada o cuenta renovada (ver customer-notifications.repository
  // en el backend). Polling simple, mismo patrón que el resto de la app.
  // ─────────────────────────────────────────────────────────────

  const NOTIF_POLL_MS = 20000;
  let notifPollTimer = null;

  // created_at sale de SQLite como "YYYY-MM-DD HH:MM:SS" en UTC, sin
  // zona — hay que marcarlo como tal para que no se interprete como hora
  // local del navegador.
  function timeAgo(sqliteDateUTC) {
    const ms = Date.now() - new Date(sqliteDateUTC.replace(" ", "T") + "Z").getTime();
    const min = Math.floor(ms / 60000);
    if (min < 1) return "ahora";
    if (min < 60) return min + " min";
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + " h";
    return Math.floor(hr / 24) + " d";
  }

  function renderNotifications(list) {
    const el = document.getElementById("notif-list");
    if (!list || list.length === 0) {
      el.innerHTML = '<div class="notif-empty">No tienes notificaciones todavía.</div>';
      return;
    }
    el.innerHTML = list.map(n => `
      <div class="notif-item${n.readAt ? "" : " notif-item-unread"}" data-type="${escapeHtml(n.type || "")}" data-platform="${escapeHtml(n.platform)}" data-email="${escapeHtml(n.accountEmail || "")}">
        <div class="notif-item-msg">${escapeHtml(n.message)}</div>
        <div class="notif-item-time">${timeAgo(n.createdAt)}</div>
      </div>
    `).join("");
  }

  // Al tocar una notificación — lleva a "Mis cuentas" y resalta la
  // tarjeta exacta unos segundos (mismo criterio platform+email que ya
  // usa accountKey() para identificar cuentas sin id).
  let pendingHighlight = null;
  // Se puede renovar desde 10 días antes de vencer (los días se suman a su
  // fecha). Si Soporte le mandó el cuadro «Renovar», esa cuenta se puede
  // renovar aunque falte más.
  const RENEW_WINDOW_DAYS = 10;
  let forceRenewKey = "";

  function applyPendingHighlight() {
    if (!pendingHighlight) return;
    const { platform, email } = pendingHighlight;
    pendingHighlight = null;

    const cards = [...document.querySelectorAll("#dashboard-active-list .success-account-card")];
    const card = cards.find(c => c.dataset.platform === platform && c.dataset.email === email)
      || cards.find(c => c.dataset.platform === platform);
    if (!card) return;

    const others = cards.filter(c => c !== card);

    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.remove("success-account-card-highlight");
    others.forEach(c => c.classList.remove("success-account-card-dimmed"));
    void card.offsetWidth; // reinicia la animación si ya se había resaltado antes
    card.classList.add("success-account-card-highlight");
    others.forEach(c => c.classList.add("success-account-card-dimmed"));
    setTimeout(() => {
      card.classList.remove("success-account-card-highlight");
      others.forEach(c => c.classList.remove("success-account-card-dimmed"));
    }, 2400);
  }

  async function loadNotifications() {
    try {
      const { notifications, unreadCount } = await api("/notifications");
      renderNotifications(notifications);
      document.getElementById("notif-dot").hidden = !unreadCount;
    } catch { /* no crítico */ }
    refreshEmailStatus();
  }

  // Se re-confirma con el servidor cada ciclo (en vez de confiar solo en
  // el flag local) — así el banner/botón de "Mis cuentas" se autocorrige
  // solo si algún punto del código se queda con el estado viejo.
  async function refreshEmailStatus() {
    try {
      const { verified, dead, email } = await api("/account/email");
      customerHasEmail = !!verified;
      if (window.CorreoMalo) window.CorreoMalo.show(dead ? email : "");
      updateDashboardNotifyBtn();
      updateEmailBanner();
    } catch { /* no crítico */ }
  }

  async function openNotifPanel() {
    document.getElementById("notif-panel").hidden = false;
    await loadNotifications();
    try {
      await api("/notifications/read", { method: "POST" });
      document.getElementById("notif-dot").hidden = true;
    } catch { /* no crítico */ }
  }

  function closeNotifPanel() {
    document.getElementById("notif-panel").hidden = true;
  }

  function initNotifications() {
    document.getElementById("notif-bell-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      document.getElementById("notif-panel").hidden ? openNotifPanel() : closeNotifPanel();
    });
    document.addEventListener("click", (e) => {
      const wrap = document.querySelector(".notif-wrap");
      if (wrap && !wrap.contains(e.target)) closeNotifPanel();
    });
    document.getElementById("notif-list").addEventListener("click", (e) => {
      const item = e.target.closest(".notif-item");
      if (!item || !item.dataset.platform) return;
      if (item.dataset.platform === "MANGUITO PRO") { location.assign("/manguito/"); return; }
      closeNotifPanel();
      // Producto nuevo: abre ese producto en la tienda (si ya no está, solo la tienda).
      if (item.dataset.type === "new_product") {
        switchPage("catalog");
        openProductDetail({ kind: "platform", id: item.dataset.platform });
        return;
      }
      pendingHighlight = { platform: item.dataset.platform, email: item.dataset.email };
      switchPage("dashboard");
    });
    document.getElementById("notif-clear-btn").addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await api("/notifications/clear", { method: "POST" });
        renderNotifications([]);
        document.getElementById("notif-dot").hidden = true;
      } catch { /* no crítico */ }
    });
  }

  function startNotifPolling() {
    loadNotifications();
    stopNotifPolling();
    notifPollTimer = setInterval(loadNotifications, NOTIF_POLL_MS);
  }

  function stopNotifPolling() {
    if (notifPollTimer) { clearInterval(notifPollTimer); notifPollTimer = null; }
  }

  // ─────────────────────────────────────────────────────────────
  // NAV — Catálogo / Mis cuentas
  // ─────────────────────────────────────────────────────────────

  function initNav() {
    document.querySelectorAll(".nav-btn[data-view]").forEach(btn => {
      btn.addEventListener("click", () => switchPage(btn.dataset.view));
    });
  }

  const STORE_PAGE_KEY = "ldp_store_page";
  const VALID_STORE_PAGES = ["catalog", "dashboard", "codes", "support"];

  let earlyPage = "";
  function switchPage(view) {
    try { localStorage.setItem(STORE_PAGE_KEY, view); } catch { /* localStorage bloqueado — no crítico */ }
    showPage(view);
    if (view === "dashboard") { loadDashboardAccounts(); refreshEmailStatus(); if (isAuthenticated) refreshCodesAvailability(); }
    if (view === "codes") loadCodesAccounts();
    if (view === "support") loadSupportPage();
  }
  /** Solo lo visible (sin pedir datos). */
  function showPage(view) {
    document.querySelectorAll(".nav-btn[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === view));
    document.getElementById("page-catalog").hidden = view !== "catalog";
    document.getElementById("page-dashboard").hidden = view !== "dashboard";
    document.getElementById("page-codes").hidden = view !== "codes";
    document.getElementById("page-support").hidden = view !== "support";
    document.body.classList.toggle("theme-codes-dark", view === "codes");
    // Título de la banda mango y barra inferior según la sección (mango-store.css).
    document.body.dataset.page = view;
  }

  // ─────────────────────────────────────────────────────────────
  // CATÁLOGO
  // ─────────────────────────────────────────────────────────────

  let cachedCombos = [];
  let cachedProducts = [];

  function isAnnual(item) {
    const haystack = ((item.title || item.name || "") + " " + (item.keywords || "")).toLowerCase();
    return haystack.includes("anual");
  }

  // Plataformas de activación manual (CANVA, GEMINI AI PRO, YOUTUBE
  // PREMIUM) — se activan a mano, nunca con stock de perfiles. Van
  // siempre en la sección "Exclusivos" aunque no sean anuales (ej. Gemini
  // es mensual) — por eso esta sección ya no se basa solo en isAnnual.
  function isManualActivationPlatform(platform) {
    return /canva|gemini|youtube/i.test(platform || "");
  }

  // YOUTUBE PREMIUM se activa sobre la cuenta propia del cliente — a
  // diferencia de Canva/Gemini (solo correo, invitación), necesita
  // también la contraseña para poder entrar y activar el plan.
  function requiresPasswordPlatform(platform) {
    return /youtube/i.test(platform || "");
  }

  // YOUTUBE PREMIUM no es renovable — cada ciclo es una compra nueva, así
  // que en "Mis cuentas" no se ofrece "Renovar", se avisa con una etiqueta.
  function isNonRenewablePlatform(platform) {
    return /youtube/i.test(platform || "");
  }

  function isExclusive(item, kind) {
    return !!item.exclusive || isAnnual(item) || (kind === "platform" && isManualActivationPlatform(item.platform));
  }

  function productDesc(p, kind) {
    return kind === "combo"
      ? p.items.map(i => i.quantity > 1 ? `${i.platform} x${i.quantity}` : i.platform).join("\n")
      // Con planes, la duración la elige el cliente: se quita la línea suelta «1 mes».
      : Array.isArray(p.plans) ? String(p.description || "").split(/\r?\n/).filter(l => !/^[^a-z0-9]*(1|un)\s*mes[^a-z0-9]*$/i.test(l)).join("\n")
      : p.description;
  }

  // La descripción se carga como texto libre (a veces una línea por ítem,
  // ej. "✅ 1 Mes\n✅ Garantía y Soporte"). Si tiene más de una línea la
  // mostramos como lista; si es una sola, como párrafo normal.
  function renderDesc(el, desc) {
    // El precio ya se muestra aparte (footer/detalle) — si el texto lo
    // repite (ej. "PRECIO ➡ S/5.00"), se filtra para no mostrarlo 2 veces.
    const lines = (desc || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      .filter(l => !/precio/i.test(l) && !/S\/\s*\d/.test(l));
    el.hidden = lines.length === 0;
    if (lines.length > 1) {
      el.innerHTML = `<ul class="detail-list">${lines.map(l => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
    } else {
      el.textContent = lines[0] || "";
    }
  }

  // Datos del método de pago (ej. "Yape: 924173087\nTitular: Gustavo
  // Melendez") — una fila "etiqueta: valor" por línea, en vez de texto
  // corrido que colapsa los saltos de línea.
  function renderInfoRows(el, text) {
    // Puede venir con saltos de línea reales, o todo en una sola línea
    // separado por varios espacios (según cómo se haya tipeado en el
    // panel) — se parte por cualquiera de los dos casos.
    const lines = (text || "").split(/\r?\n|(?<=\S) {2,}(?=\S)/).map(l => l.trim()).filter(Boolean);
    el.hidden = lines.length === 0;
    el.innerHTML = lines.map(line => {
      const i = line.indexOf(":");
      const label = i === -1 ? "" : line.slice(0, i).trim();
      const value = i === -1 ? line : line.slice(i + 1).trim();
      const copyBtn = `<button class="yape-copy-btn" type="button" data-copy="${escapeHtml(value)}" aria-label="Copiar" title="Copiar">📋</button>`;
      return `<div class="yape-info-row">${label ? `<span class="yape-info-label">${escapeHtml(label)}</span>` : ""}<span class="yape-info-value">${escapeHtml(value)}</span>${copyBtn}</div>`;
    }).join("");
  }

  async function handleYapeCopyClick(e) {
    const btn = e.target.closest(".yape-copy-btn");
    if (!btn) return;
    try {
      await navigator.clipboard.writeText(btn.dataset.copy);
      const original = btn.textContent;
      btn.textContent = "✅";
      setTimeout(() => { btn.textContent = original; }, 1200);
    } catch {
      alert("No se pudo copiar. Copia manualmente: " + btn.dataset.copy);
    }
  }

  function initYapeCopyButtons() {
    document.getElementById("checkout-instructions").addEventListener("click", handleYapeCopyClick);
    document.getElementById("checkout-amount-copy").addEventListener("click", handleYapeCopyClick);
  }

  // Ficha con las iniciales y el color de cada plataforma (NF rojo, D+
  // azul…) — mismo juego de colores que el panel mayorista (.plat-*).
  const PLATFORM_STYLES = [
    [/netflix/i, "NF", "nf"], [/disney/i, "D+", "dp"], [/hbo|^max$/i, "HBO", "hbo"],
    [/prime|amazon/i, "PV", "pv"], [/crunchy/i, "CR", "cr"], [/spotify/i, "SP", "sp"],
    [/youtube/i, "YT", "yt"], [/canva/i, "CA", "ca"], [/gemini/i, "GE", "ge"],
    [/chatgpt|openai|gpt/i, "AI", "ai"], [/paramount/i, "P+", "pp"], [/vix/i, "VX", "vx"],
    [/apple/i, "TV", "tv"], [/star/i, "S+", "st"],
  ];
  function platformStyle(platform) {
    const p = String(platform || "");
    const hit = PLATFORM_STYLES.find(([re]) => re.test(p));
    return {
      mono: hit ? hit[1] : (p.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?"),
      tone: hit ? "plat-" + hit[2] : "",
    };
  }
  function platformChip(platform, size) {
    const { mono, tone } = platformStyle(platform);
    return `<span class="plat${tone ? " " + tone : ""}${size ? " plat-" + size : ""}" aria-hidden="true">${escapeHtml(mono)}</span>`;
  }

  // Para js/compras-recientes.js (aviso «Alguien compró…»): misma ficha.
  // y para js/avisos.js (botón del aviso: abrir un producto o «Arma tu combo»).
  window.LiordarkStore = {
    platformChip, openProductDetail, openComboBuilder, goto: (page) => switchPage(page),
    // Chat de Soporte › «Renovar ahora»: lleva a Mis cuentas y resalta esa cuenta.
    showAccount: (platform, email, opts) => {
      pendingHighlight = { platform, email };
      if (opts && opts.renew) forceRenewKey = (String(platform) + "|" + String(email)).toLowerCase();
      switchPage("dashboard");
    },
    // Chat de Soporte › «Ingresar»: al entrar, se vuelve a abrir el mismo chat (sigue la conversación).
    login: () => requireAuth(() => { if (window.LiordarkSupport) window.LiordarkSupport.open(); }),
  };

  // Imágenes guardadas en el servidor (/media/products/…​.webp): las tarjetas
  // y fichas usan la versión chica (-s, 360 px); el detalle, la grande.
  function imgSrc(url, big) {
    if (!big && /^\/media\/products\/[a-z0-9-]+\.webp$/.test(url || "")) return url.replace(/\.webp$/, "-s.webp");
    return url;
  }

  // Las primeras imágenes del catálogo (las que se ven sin bajar) se piden y dibujan de una; el resto, al acercarse.
  let eagerImgs = 0;
  const imgLoad = () => (eagerImgs > 0 && eagerImgs-- ? 'decoding="sync"' : 'loading="lazy" decoding="async"');
  function productImgHtml(p, kind, big) {
    const { mono, tone } = kind === "combo" ? { mono: "COMBO", tone: "" } : platformStyle(p.platform);
    const fallback = `<span class="product-img-fallback ${tone}">${escapeHtml(mono)}</span>`;
    return p.imageUrl
      ? `<img src="${escapeHtml(imgSrc(p.imageUrl, big))}" alt="" ${big ? 'fetchpriority="high" decoding="async"' : imgLoad()} onerror="this.parentElement.insertAdjacentHTML('afterbegin', this.dataset.fallback); this.remove()" data-fallback="${escapeHtml(fallback)}">`
      : fallback;
  }

  // El servidor manda solo un booleano `inStock` (nunca cantidades).
  function isOutOfStock(p) {
    return p.inStock === false;
  }

  // Reloj que da vueltitas (CSS: .stock-clock; sin giro con prefers-reduced-motion).
  const CLOCK_SVG = '<svg class="stock-clock" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">'
    + '<circle class="clock-face" cx="12" cy="12" r="9.5"/><line class="clock-tick" x1="12" y1="3.6" x2="12" y2="5.2"/>'
    + '<line class="clock-hour" x1="12" y1="12" x2="12" y2="7.6"/><line class="clock-min" x1="12" y1="12" x2="12" y2="5.4"/>'
    + '<circle class="clock-dot" cx="12" cy="12" r="1.2"/></svg>';

  // Precio como píldora flotante bajo el nombre, sin botón propio: toda
  // la card es clicable (role=button) y abre el mismo modal de detalle,
  // que ya trae su botón Comprar/Reservar listo. Lo único que diferencia
  // Exclusivos de Perfiles es la etiqueta flotando sobre la foto.
  // Saldo a favor del cliente (prorrateos): se ve en cada producto como
  // precio tachado → precio con saldo (diseño «billetera mango»).
  let storeCredit = HINT.auth ? Math.max(0, Number(HINT.credit) || 0) : 0;
  let storeCreditTotal = 0; // incluye lo apartado por un pago sin terminar (se libera al iniciar otro pedido)
  async function refreshStoreCredit() {
    if (!isAuthenticated) { storeCredit = 0; storeCreditTotal = 0; return 0; }
    try { const r = await api("/credit"); storeCredit = Math.max(0, Number(r && r.balance) || 0); storeCreditTotal = Math.max(storeCredit, Number(r && r.total) || 0); } catch { storeCredit = 0; storeCreditTotal = 0; }
    saveHint({ credit: storeCredit });
    return storeCredit;
  }
  function creditPrice(price) {
    const base = parseFloat(String(price || "").replace(",", "."));
    if (!(storeCredit > 0) || !(base > 0)) return null;
    if (storeCredit + 0.001 >= base) return { total: 0, used: base, full: true };
    const total = Math.max(Math.round((base - storeCredit) * 100) / 100, 1);
    const used = Math.round((base - total) * 100) / 100;
    return used > 0 ? { total, used } : null;
  }

  // ─────────────────────────────────────────────────────────────
  // PROMOS: precio rebajado SOLO del plan de 1 mes (suelto y en el combo
  // armado). El servidor manda `promo` y vuelve a calcular el precio al
  // comprar; acá solo se muestra. El reloj usa la hora del servidor.
  // ─────────────────────────────────────────────────────────────
  let promoSkew = 0;
  function promoLive(p) {
    const pr = p && p.promo;
    if (!pr) return null;
    if (pr.mode === "campaign" && pr.endsAt && Date.parse(pr.endsAt) <= Date.now() + promoSkew) return null;
    return pr;
  }
  /** Precio de 1 mes que se cobra hoy (texto, 2 decimales como el catálogo). */
  function effPrice(p) { const pr = promoLive(p); return pr ? pr.price : p.price; }
  /** Cuánto se ahorra con un plan largo frente a comprar mes a mes HOY (si el
   *  1.er mes está en promo, esa rebaja también se cuenta: nunca se exagera). */
  function planSaving(p, pl) {
    const num = (v) => parseFloat(String(v).replace(",", ".")) || 0;
    const base = num(p.price), total = num(pl.price), n = Number(pl.months);
    if (!(n > 1) || !base || !total) return null;
    const monthly = num(effPrice(p)) + base * (n - 1);
    const amount = Math.round((monthly - total) * 100) / 100;
    const pct = Math.round((amount / monthly) * 100);
    return amount > 0 && pct >= 1 ? { pct, amount, monthly, perMonth: total / n } : null;
  }
  const soles = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  function pad2(n) { return String(n).padStart(2, "0"); }
  function promoTimerText(pr) {
    if (pr.mode === "stock") return pr.left != null ? "Quedan " + pr.left : "Hasta agotar stock";
    if (pr.mode === "directo") return "Mientras dure el directo";
    const left = Date.parse(pr.endsAt) - (Date.now() + promoSkew);
    if (!(left > 0)) return "Terminando…";
    const h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000), sec = Math.floor((left % 60000) / 1000);
    const d = Math.floor(h / 24);
    return d >= 1 ? "Termina en " + d + " d " + pad2(h % 24) + ":" + pad2(m) + ":" + pad2(sec) : "Termina en " + pad2(h) + ":" + pad2(m) + ":" + pad2(sec);
  }
  /** Reloj vivo (solo el de la campaña corre; «Quedan N» y «directo» son texto fijo). */
  function promoTimerHtml(pr, cls) {
    const live = pr.mode === "campaign";
    return `<span class="promo-timer ${cls || ""}"${live ? ` data-promo-end="${escapeHtml(pr.endsAt || "")}"` : ""}><b class="promo-timer-ic">${pr.mode === "stock" ? "📦" : "⏱"}</b><span class="promo-timer-txt">${escapeHtml(promoTimerText(pr))}</span></span>`;
  }
  function promoBarHtml(pr) {
    return pr.mode === "campaign" ? `<span class="promo-bar" aria-hidden="true"><i data-promo-bar-end="${escapeHtml(pr.endsAt || "")}"></i></span>` : "";
  }
  let promoTick = null;
  function startPromoTicker() {
    if (promoTick) return;
    promoTick = setInterval(() => {
      let expired = false;
      document.querySelectorAll(".promo-timer[data-promo-end]").forEach(el => {
        const pr = { mode: "campaign", endsAt: el.dataset.promoEnd };
        const t = el.querySelector(".promo-timer-txt");
        if (t) t.textContent = promoTimerText(pr);
        if (pr.endsAt && Date.parse(pr.endsAt) <= Date.now() + promoSkew) expired = true;
      });
      document.querySelectorAll("[data-promo-bar-end]").forEach(i => {
        const left = Date.parse(i.dataset.promoBarEnd) - (Date.now() + promoSkew);
        i.style.width = Math.max(0, Math.min(100, (left / 86400000) * 100)) + "%";
      });
      if (expired && !promoTick.busy) {
        promoTick.busy = true;
        loadCatalog().then(() => { if (openDetailRepaint) openDetailRepaint(); }).finally(() => { promoTick.busy = false; });
      }
    }, 1000);
  }
  /** Fila «🔥 En tendencia ahora»: UN solo reloj grande (el de la campaña) y las exclusivas de stock con cinta. */
  function promoRowHtml(products) {
    const list = products.filter(p => promoLive(p) && !isOutOfStock(p, "platform"));
    if (!list.length) return "";
    const camp = list.map(promoLive).find(pr => pr.mode === "campaign");
    const money = (p) => `<span class="promo-mini-price"><s>S/ ${escapeHtml(p.price)}</s> <b>S/ ${escapeHtml(promoLive(p).price)}</b></span>`;
    const minis = list.map(p => {
      const pr = promoLive(p);
      const ex = pr.mode === "stock";
      return `
      <div class="promo-mini${ex ? " promo-mini-ex" : ""}" data-detail-platform="${escapeHtml(p.platform)}" role="button" tabindex="0" aria-label="${escapeHtml(p.title)} en promo${ex ? " exclusiva" : ""}">
        <div class="promo-mini-img">${productImgHtml(p, "platform")}${ex ? "" : '<span class="promo-flag">🔥 Promo</span>'}</div>
        <span class="promo-mini-title">${escapeHtml(p.title)}</span>
        ${money(p)}
        ${ex ? promoTimerHtml(pr, "promo-timer-sm") : ""}
        ${ex ? '<span class="promo-ribbon-ex"><b>EXCLUSIVO</b>hasta agotar stock</span>' : ""}
      </div>`;
    }).join("");
    const big = camp ? `
        <div class="promo-row-clock">${promoTimerHtml(camp, "promo-timer-big")}${promoBarHtml(camp)}</div>` : "";
    return `
      <section class="promo-row" aria-label="En tendencia ahora">
        <div class="promo-row-head"><span class="promo-row-title">🔥 En tendencia ahora</span><span class="promo-row-sub">Precio rebajado · 1 mes</span></div>${big}
        <div class="promo-row-track">${minis}</div>
      </section>`;
  }

  // «Avísame cuando haya stock»: ícono de campana en la esquina de la imagen
  // del producto agotado. El estado viene de /stock-alerts.
  let stockAlertSet = new Set();
  const saKey = (platform) => String(platform || "").trim().toUpperCase();
  const BELL_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5a6 6 0 0 1 12 0c0 4.5 1.8 6 2 6.5H4c.2-.5 2-2 2-6.5z"/><path d="M10 19.5a2 2 0 0 0 4 0"/></svg>';
  function stockAlertBtnHtml(platform) {
    const on = stockAlertSet.has(saKey(platform));
    return `<button type="button" class="sa-bell${on ? " is-on" : ""}" data-stock-alert="${escapeHtml(platform)}" aria-pressed="${on}" aria-label="Avísame cuando haya stock" title="Avísame cuando haya stock">${BELL_SVG}</button>`;
  }
  function repaintStockAlertBtns() {
    document.querySelectorAll("[data-stock-alert]").forEach(b => {
      const on = stockAlertSet.has(saKey(b.dataset.stockAlert));
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }
  let saAudio = null;
  function playBellSound() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      saAudio = saAudio || new AC();
      if (saAudio.state === "suspended") saAudio.resume().catch(() => {});
      const t0 = saAudio.currentTime;
      [[1568, 0], [2093, 0.17]].forEach(([f, d]) => {
        const o = saAudio.createOscillator(), g = saAudio.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + d);
        g.gain.exponentialRampToValueAtTime(0.07, t0 + d + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.22);
        o.connect(g); g.connect(saAudio.destination);
        o.start(t0 + d); o.stop(t0 + d + 0.24);
      });
    } catch { /* sin sonido, sin error */ }
  }
  function ringBell(platform) {
    document.querySelectorAll("[data-stock-alert]").forEach(b => {
      if (saKey(b.dataset.stockAlert) !== saKey(platform)) return;
      b.classList.remove("is-ringing"); void b.offsetWidth; b.classList.add("is-ringing");
      setTimeout(() => b.classList.remove("is-ringing"), 900);
    });
    playBellSound();
  }
  async function loadStockAlerts() {
    try {
      const r = await api("/stock-alerts");
      stockAlertSet = new Set((r.platforms || []).map(saKey));
    } catch { /* sin red: queda como estaba */ }
    repaintStockAlertBtns();
  }
  let stockAlertBusy = false;
  /** want: true/false = dejarlo así; undefined = alternar. */
  async function toggleStockAlert(platform, want) {
    if (!isAuthenticated) {
      requireAuth(async () => { await loadStockAlerts(); toggleStockAlert(platform, true); }, { label: "Avísame cuando haya stock", price: "" });
      return;
    }
    if (stockAlertBusy) return;
    const on = want === undefined ? !stockAlertSet.has(saKey(platform)) : want;
    if (on === stockAlertSet.has(saKey(platform))) { repaintStockAlertBtns(); return; }
    if (!on) {
      stockAlertBusy = true;
      try {
        const r = await api("/stock-alerts/" + encodeURIComponent(platform), { method: "DELETE" });
        stockAlertSet = new Set((r.platforms || []).map(saKey));
        showEmailToast("Aviso desactivado");
      } catch (err) { showEmailToast(err.message); }
      stockAlertBusy = false;
      repaintStockAlertBtns();
      return;
    }
    withEmail(async () => {
      stockAlertBusy = true;
      try {
        const r = await api("/stock-alerts", { method: "POST", body: { platform } });
        stockAlertSet = new Set((r.platforms || []).map(saKey));
        repaintStockAlertBtns();
        ringBell(platform);
        showEmailToast("Te avisaremos a tu correo cuando haya stock");
      } catch (err) {
        showEmailToast(err.message);
        if (err.data && err.data.inStock) { try { await loadCatalog(); if (openDetailRepaint) openDetailRepaint(); } catch { /* ok */ } }
      }
      stockAlertBusy = false;
      repaintStockAlertBtns();
    }, "stockalert");
  }

  // ── «🔔 Recordarme» del directo programado (lo pinta js/directo-banner.js y la página /directo) ──
  // Requiere sesión y correo verificado (mismo flujo de 4 dígitos). El estado vive en el servidor.
  let remindOn = false, remindBusy = false;
  const emitRemind = () => document.dispatchEvent(new CustomEvent("live-remind", { detail: { on: remindOn } }));
  async function remindCall(method) {
    const res = await fetch("/api/live/reminder", { method, credentials: "include", cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.message || "No se pudo completar."); e.data = data; throw e; }
    return data;
  }
  async function loadRemindState() {
    try { remindOn = !!(await remindCall("GET")).subscribed; } catch { /* sin red: queda como estaba */ }
    emitRemind();
  }
  function ringRemind() {
    document.querySelectorAll("[data-remind]").forEach(b => {
      b.classList.remove("is-ringing"); void b.offsetWidth; b.classList.add("is-ringing");
      setTimeout(() => b.classList.remove("is-ringing"), 900);
    });
    playBellSound();
  }
  async function toggleRemind(want) {
    if (!isAuthenticated) {
      requireAuth(async () => { await loadRemindState(); toggleRemind(true); }, { title: "Recordarme del directo", subtitle: "Entra gratis y te avisamos por correo cuando empiece.", button: "Entrar" });
      return;
    }
    if (remindBusy) return;
    const on = want === undefined ? !remindOn : want;
    if (on === remindOn) { emitRemind(); return; }
    if (!on) {
      remindBusy = true;
      try { remindOn = !!(await remindCall("DELETE")).subscribed; showEmailToast("Recordatorio quitado"); } catch (err) { showEmailToast(err.message); }
      remindBusy = false; emitRemind();
      return;
    }
    withEmail(async () => {
      remindBusy = true;
      try {
        remindOn = !!(await remindCall("POST")).subscribed;
        emitRemind(); ringRemind();
        showEmailToast("Te avisaremos por correo cuando empiece");
      } catch (err) { showEmailToast(err.message); }
      remindBusy = false; emitRemind();
    }, "directo");
  }
  window.LiordarkRemind = { toggle: () => toggleRemind(), isOn: () => remindOn };

  function productCardHtml(p, kind, opts) {
    const annual     = isAnnual(p);
    const exclusive  = !!(opts && opts.exclusive);
    const outOfStock = isOutOfStock(p, kind);
    const title      = kind === "combo" ? p.name : p.title;
    const detailAttr = kind === "combo" ? `data-detail-combo="${p.id}"` : `data-detail-platform="${escapeHtml(p.platform)}"`;
    const cardClass  = [exclusive && "product-card-exclusive", outOfStock && "product-card-outofstock"].filter(Boolean).join(" ");
    const overlayBadge = exclusive
      ? `<span class="product-badge-overlay badge-exclusive">${annual ? "Anual" : "Exclusivo"}</span>`
      : (annual ? '<span class="product-badge-overlay badge-annual">Anual</span>' : "");

    // El precio se ve siempre, con o sin sesión — el registro rápido
    // (celular + PIN) se pide recién al tocar Comprar (ver requireAuth).
    // El «botón» es solo la cara visible: la card entera abre el detalle.
    const pr = kind === "platform" && !outOfStock ? promoLive(p) : null;
    const shown = pr ? pr.price : p.price;
    const cp = kind === "platform" && !outOfStock ? creditPrice(shown) : null;
    const stockHtml = outOfStock
      ? `<span class="product-stock product-stock-out">${CLOCK_SVG}Subiendo stock</span>`
      : '<span class="product-stock"><i></i>Disponible</span>';

    return `
      <div class="product-card${cardClass ? " " + cardClass : ""}${pr ? " has-promo" : ""}" ${detailAttr} role="button" tabindex="0" aria-label="${escapeHtml(title)} · S/ ${escapeHtml(shown)}${pr ? " (promo)" : ""}${outOfStock ? " · Subiendo stock" : ""}">
        <div class="product-img-wrap">
          ${productImgHtml(p, kind)}
          ${overlayBadge}
          ${outOfStock && kind === "platform" ? stockAlertBtnHtml(p.platform) : ""}
          ${pr ? '<span class="promo-flag promo-flag-card">🔥 Promo</span>' : ""}
        </div>
        <div class="product-body">
          <span class="product-title">${escapeHtml(title)}</span>
          ${stockHtml}
          ${pr ? promoTimerHtml(pr, "promo-timer-card") + promoBarHtml(pr) : ""}
          ${cp ? `<span class="credit-chip">${cp.full ? "🥭 Pagas con tu saldo" : "🥭 −S/ " + cp.used.toFixed(2) + " con tu saldo"}</span>` : ""}
          <div class="product-buy-row">
            ${cp
              ? `<span class="product-price-big product-price-credit"><s>S/ ${escapeHtml(shown)}</s>${cp.full ? "<small>Con tu saldo</small>" : "<small>S/</small>" + escapeHtml(cp.total.toFixed(2))}</span>`
              : pr
                ? `<span class="product-price-big product-price-promo"><s class="promo-old">S/ ${escapeHtml(p.price)}</s><span><small>S/</small>${escapeHtml(pr.price)}</span></span>`
                : `<span class="product-price-big"><small>S/</small>${escapeHtml(p.price)}</span>`}
            <span class="product-cta${outOfStock ? " product-cta-soon" : ""}" aria-hidden="true"${outOfStock ? ' aria-disabled="true"' : ""}>${outOfStock ? "Subiendo stock" : "Comprar"}</span>
          </div>
        </div>
      </div>`;
  }

  // «Subiendo stock» al día sin recargar: cada STOCK_POLL_MS (solo con la
  // pestaña visible y en el catálogo) se pregunta /stock — solo «hay / no
  // hay» por producto. Si algo cambió se repinta el catálogo y la ficha abierta.
  const STOCK_POLL_MS = 20000;
  let stockPollTimer = null;
  async function refreshStock() {
    if (document.visibilityState !== "visible" || !cachedProducts.length) return;
    try {
      const { products } = await api("/stock");
      let changed = false;
      for (const p of cachedProducts) {
        if (p.platform in products && (products[p.platform] === false) !== (p.inStock === false)) changed = true;
      }
      if (changed) { await loadCatalog(); if (openDetailRepaint) openDetailRepaint(); }
    } catch { /* red momentánea: se vuelve a intentar */ }
  }
  function startStockPolling() {
    if (stockPollTimer) return;
    stockPollTimer = setInterval(refreshStock, STOCK_POLL_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshStock(); });
  }

  async function loadCatalog() {
    try {
      const [data] = await Promise.all([api("/catalog"), refreshStoreCredit(), manguitoInfo()]);
      setCatalog(data);
    } catch (err) {
      // Con el catálogo ya en pantalla, una falla de red no lo borra.
      if (!cachedProducts.length) document.getElementById("catalog-sections").innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    // «Comprar» desde el directo: liordark.com/#comprar=<plataforma> abre ese producto.
    if (pendingBuy) {
      const wanted = pendingBuy; pendingBuy = null;
      try { history.replaceState(null, "", location.pathname + location.search); } catch { /* nada */ }
      if (cachedProducts.some(p => p.platform === wanted)) openProductDetail({ kind: "platform", id: wanted });
    }
  }

  function setCatalog({ products, now, comboNoLongDiscount }) {
    if (Array.isArray(comboNoLongDiscount)) comboNoLong = comboNoLongDiscount;
    if (now) promoSkew = Number(now) - Date.now();
    // Orden de siempre: por precio (de menor a mayor). Solo si el dueño
    // ordenó a mano con ▲▼ (algún sortOrder > 0) se usa ese orden.
    const manual = (products || []).some(p => (p.sortOrder || 0) > 0);
    cachedProducts = [...(products || [])].sort((a, b) => manual
      ? (a.sortOrder || 0) - (b.sortOrder || 0) || parseFloat(a.price) - parseFloat(b.price)
      : parseFloat(a.price) - parseFloat(b.price));
    catalogReady = true;
    paintCatalog();
  }

  // Dibuja el catálogo SOLO si cambió algo de lo que muestra: así, al confirmar
  // con el servidor, las tarjetas y sus imágenes no parpadean.
  let paintedKey = null, catalogReady = false;
  function paintCatalog() {
    const container = document.getElementById("catalog-sections");
    const empty     = document.getElementById("catalog-empty");
    const sortedProducts = cachedProducts;
    const mgInfo = manguitoInfoLast;
    const mgOn = !!(mgInfo && mgInfo.enabled && !manguitoOwned);
    const key = JSON.stringify([sortedProducts, sortedProducts.map(p => !!promoLive(p)), storeCredit, mgOn && mgInfo]);
    if (key === paintedKey) return;
    // Todavía no llegó ningún producto (solo la respuesta de Manguito): se deja el esqueleto.
    if (!sortedProducts.length && !catalogReady) return;
    paintedKey = key;
    if (!sortedProducts.length) { container.innerHTML = ""; empty.hidden = false; return; }
    empty.hidden = true;
    try { paintBandArt(); } catch { /* solo decorativo */ }
    eagerImgs = 8;

    let html = "";
    // Los combos fijos del catálogo ya no se muestran en la web — el
    // cliente arma el suyo con "¿Quieres armar tu combo?", arriba de
    // todo para que se note antes de ver el catálogo normal.
    if (sortedProducts.filter(p => !isOutOfStock(p, "platform")).length >= MIN_CUSTOM_COMBO_ITEMS) {
      html += buildComboPromptHtml();
    }
    html += promoRowHtml(sortedProducts);
    // Un producto en promo (con stock) sale SOLO en «En tendencia ahora»; al terminar vuelve a su lugar.
    const inTrend = (p) => !!promoLive(p) && !isOutOfStock(p, "platform");
    const exclusiveProducts = sortedProducts.filter(p => isExclusive(p, "platform") && !inTrend(p));
    const regularProducts   = sortedProducts.filter(p => !isExclusive(p, "platform") && !inTrend(p));
    // Manguito Pro va primero en «Exclusivos».
    const mgCard = mgOn ? manguitoCardHtml(mgInfo) : "";
    if (exclusiveProducts.length > 0 || mgCard) {
      html += `<div class="section-chip section-chip-exclusive">Exclusivos</div>`;
      html += `<div class="product-grid product-grid-exclusive">${mgCard}${exclusiveProducts.map(p => productCardHtml(p, "platform", { exclusive: true })).join("")}</div>`;
    }
    if (regularProducts.length > 0) {
      html += `<div class="section-chip">Perfiles</div>`;
      html += `<div class="product-grid">${regularProducts.map(p => productCardHtml(p, "platform")).join("")}</div>`;
    }
    eagerImgs = 0;
    container.innerHTML = html;
    startPromoTicker();
  }

  function initCatalogClicks() {
    document.getElementById("detail-img-wrap").addEventListener("click", (e) => {
      const b = e.target.closest("[data-stock-alert]");
      if (b) toggleStockAlert(b.dataset.stockAlert);
    });
    document.getElementById("catalog-sections").addEventListener("click", (e) => {
      const alertBtn = e.target.closest("[data-stock-alert]");
      if (alertBtn) { e.stopPropagation(); toggleStockAlert(alertBtn.dataset.stockAlert); return; }
      const comboBtn = e.target.closest("#build-combo-btn");
      const card = e.target.closest("[data-detail-platform], [data-detail-combo]");
      if (!comboBtn && !card) return;

      // Sin sesión también se puede ver el detalle y armar el combo — el
      // registro rápido se pide recién al tocar Comprar (ver requireAuth).
      if (comboBtn) { openComboBuilder(); return; }
      if (card.dataset.detailPlatform) openProductDetail({ kind: "platform", id: card.dataset.detailPlatform });
      else openProductDetail({ kind: "combo", id: Number(card.dataset.detailCombo) });
    });
    document.getElementById("catalog-sections").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (e.target.closest("[data-stock-alert]")) return; // el botón ya reacciona solo
      const card = e.target.closest("[data-detail-platform], [data-detail-combo]");
      if (!card) return;
      e.preventDefault();
      card.click();
    });
  }

  // ─────────────────────────────────────────────────────────────
  // ARMA TU COMBO — carrito interactivo: el cliente elige 2 o más
  // productos sueltos y arma su propio combo con descuento por cantidad
  // (2 = 5%, 3–4 = 15%, 5+ = 20%). El precio final SIEMPRE lo recalcula el servidor
  // en /checkout — acá solo se muestra una vista previa.
  // ─────────────────────────────────────────────────────────────

  const MIN_CUSTOM_COMBO_ITEMS = 2;
  let comboBuilderCart = []; // platforms elegidas, sin repetir
  let comboMonths = 1;       // todo el combo dura lo mismo: 1, 3, 6 o 12 meses
  let comboExtras = [];      // planes anuales a precio normal, fuera del combo
  let comboTab = "combo";    // «combo» | «extra»
  let comboNoLong = [];      // sin descuento en los combos de varios meses (lo manda el servidor)

  // Propuestas de banner (vista previa con ?banner=1..5, sin tocar la
  // tienda real). 0 = el banner de siempre. Para dejar una fija, cambiar
  // COMBO_BANNER_DEFAULT; ?banner=0 siempre muestra el de siempre.
  const COMBO_BANNER_DEFAULT = 1; // elegido por el dueño: «Abanico mango»
  const COMBO_BANNER_VARIANT = (() => {
    const q = new URLSearchParams(location.search).get("banner");
    const n = q === null ? COMBO_BANNER_DEFAULT : Number(q);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 0;
  })();
  if (COMBO_BANNER_VARIANT && !document.querySelector('link[href*="combo-banner-variants.css"]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/css/combo-banner-variants.css";
    document.head.appendChild(link);
  }

  // Manguito: el mango pixel con lentes del curso (js/curso-common.js).
  function manguitoSvg(size) {
    const rows = ["....GG....", "...GG.....", "..OOOOOO..", ".OOOOOOOO.", "OKKKOOKKKO", "OKKKKKKKKO", "OOOOOOOOOO", ".OOOOOOOY.", "..OOOOYY..", "...OOOO..."];
    const col = { O: "#F5941E", G: "#3FA34D", K: "#241A10", Y: "#FFD373" };
    let rects = "";
    rows.forEach((row, y) => [...row].forEach((c, x) => {
      if (col[c]) rects += `<rect x="${x}" y="${y}" width="1.05" height="1.05" fill="${col[c]}"/>`;
    }));
    return `<svg width="${size}" height="${size}" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
  }

  // Plataformas del banner: las que hay en stock, y si faltan, las de siempre.
  function comboBannerPlatforms(k) {
    const names = (cachedProducts || []).filter(p => !isOutOfStock(p, "platform")).map(p => p.platform)
      .concat(["Netflix", "Disney+", "HBO Max", "Prime Video", "Spotify", "Crunchyroll"]);
    const seen = new Set();
    const out = [];
    for (const n of names) {
      const { tone } = platformStyle(n);
      if (!tone || seen.has(tone)) continue;
      seen.add(tone);
      out.push(n);
      if (out.length >= k) break;
    }
    return out;
  }

  // Ficha con la imagen del producto del catálogo (así el banner y la portada
  // muestran lo mismo que se vende). Sin imagen o si falla al cargar: la
  // ficha de color con iniciales de siempre.
  function productTileHtml(p, size) {
    const chip = platformChip(p.platform, size);
    if (!p.imageUrl) return chip;
    return `<span class="plat plat-img${size ? " plat-" + size : ""}" aria-hidden="true"><img src="${escapeHtml(imgSrc(p.imageUrl))}" alt="" decoding="sync" onerror="this.parentElement.outerHTML = this.dataset.fallback" data-fallback="${escapeHtml(chip)}"></span>`;
  }
  // Productos para las fichas: primero los que tienen imagen y stock, luego
  // los que tienen imagen, y si faltan, fichas de plataforma.
  function productTiles(k, size) {
    const prods = (cachedProducts || []).filter(p => p && p.platform);
    const withImg = prods.filter(p => p.imageUrl);
    const ordered = withImg.filter(p => !isOutOfStock(p, "platform")).concat(withImg.filter(p => isOutOfStock(p, "platform")));
    const seen = new Set();
    const out = [];
    for (const p of ordered) {
      const key = String(p.platform).toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(productTileHtml(p, size));
      if (out.length >= k) return out;
    }
    for (const name of comboBannerPlatforms(k + seen.size)) {
      if (seen.has(String(name).toUpperCase())) continue;
      out.push(platformChip(name, size));
      if (out.length >= k) break;
    }
    return out;
  }
  // Portada (PC): las 6 fichas de la derecha también con las imágenes reales.
  function paintBandArt() {
    const art = document.querySelector(".band-art");
    if (!art || !(cachedProducts || []).some(p => p && p.imageUrl)) return;
    // En el celular no se ve: ahí no se bajan sus imágenes.
    const tiles = productTiles(6, "").join("");
    art.innerHTML = window.innerWidth <= 1040 ? tiles.replace(/ decoding="sync"/g, ' loading="lazy"') : tiles;
  }

  function comboBannerVariantHtml(v) {
    const max = Math.round(comboDiscountRate(99) * 100);
    const two = Math.round(comboDiscountRate(2) * 100);
    const plats = comboBannerPlatforms(5);
    const chips = (n, size, cls) => plats.slice(0, n).map((p, i) => `<span class="${cls}" style="--i:${i}">${platformChip(p, size)}</span>`).join("");
    const arrow = `<svg class="cbv-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;
    const btn = (label, cls = "") => `<button class="cbv-btn ${cls}" id="build-combo-btn" type="button">${label}${arrow}</button>`;
    const mid = Math.round(comboDiscountRate(3) * 100);
    const tiers = `<li><b>2</b> <em>−${two}%</em></li><li><b>3–4</b> <em>−${mid}%</em></li><li><b>5+</b> <em>−${max}%</em></li>`;

    if (v === 1) return `
      <section class="cbv cbv-1" aria-label="Arma tu combo">
        <div class="cbv1-art" aria-hidden="true">
          <div class="cbv1-fan">${productTiles(3, "").map((t, i) => `<span class="cbv1-tile" style="--i:${i}">${t}</span>`).join("")}</div>
          <div class="cbv1-badge"><small>hasta</small><b>−${max}%</b></div>
        </div>
        <div class="cbv1-body">
          <p class="cbv-kicker">Arma tu combo</p>
          <h2 class="cbv-title">Junta tus plataformas y paga menos</h2>
          <ul class="cbv1-tiers">${tiers}</ul>
        </div>
        ${btn("Armar mi combo")}
      </section>`;

    if (v === 2) return `
      <section class="cbv cbv-2" aria-label="Arma tu combo">
        <div class="cbv2-orbit" aria-hidden="true">
          <div class="cbv2-ring">${chips(5, "sm", "cbv2-sat")}</div>
          <div class="cbv2-core"><small>hasta</small><b>${max}%</b><small>menos</small></div>
        </div>
        <div class="cbv2-body">
          <p class="cbv-kicker">Combo a tu medida</p>
          <h2 class="cbv-title">Tus plataformas favoritas, juntas y más baratas</h2>
          <p class="cbv-desc">Elige 2 o más del catálogo y el descuento se aplica solo.</p>
        </div>
        ${btn("Armar mi combo", "cbv2-btn")}
      </section>`;

    if (v === 3) return `
      <section class="cbv cbv-3" aria-label="Arma tu combo">
        <div class="cbv3-ticket">
          <div class="cbv3-main">
            <p class="cbv-kicker">Cupón combo</p>
            <h2 class="cbv-title">Arma tu combo y paga menos</h2>
            <ul class="cbv3-tiers">${tiers}</ul>
            <div class="cbv3-chips" aria-hidden="true">${chips(4, "xs", "cbv3-chip")}</div>
          </div>
          <div class="cbv3-stub">
            <p class="cbv3-off"><small>Hasta</small><b>−${max}%</b><small>en tu combo</small></p>
            ${btn("Armar combo", "cbv3-btn")}
          </div>
        </div>
      </section>`;

    if (v === 4) return `
      <section class="cbv cbv-4" aria-label="Arma tu combo">
        <div class="cbv4-pill">
          <span class="cbv4-chips" aria-hidden="true">${chips(3, "xs", "cbv4-chip")}</span>
          <p class="cbv4-text"><b>Arma tu combo</b><span>Elige 2 o más y paga hasta ${max}% menos</span></p>
          <span class="cbv4-badge" aria-hidden="true">−${max}%</span>
          ${btn("Armar", "cbv4-btn")}
        </div>
      </section>`;

    return `
      <section class="cbv cbv-5" aria-label="Arma tu combo">
        <div class="cbv5-scene" aria-hidden="true">
          <span class="cbv5-spark s1"></span><span class="cbv5-spark s2"></span><span class="cbv5-spark s3"></span>
          <div class="cbv5-mango">${manguitoSvg(104)}</div>
          <span class="cbv5-shadow"></span>
          ${chips(3, "sm", "cbv5-pop")}
        </div>
        <div class="cbv5-body">
          <p class="cbv-kicker">Arma tu combo</p>
          <p class="cbv5-bubble">¡Psst! Junta <b>2 o más</b> plataformas y te hago hasta <b>${max}% de descuento</b>.</p>
          <div class="cbv5-row">${btn("Armar mi combo")}<ul class="cbv5-tiers">${tiers}</ul></div>
        </div>
        <p class="cbv5-stamp" aria-hidden="true">hasta<b>−${max}%</b></p>
      </section>`;
  }

  function buildComboPromptHtml() {
    if (COMBO_BANNER_VARIANT) return comboBannerVariantHtml(COMBO_BANNER_VARIANT);
    return `
      <div class="build-combo-prompt">
        <div class="build-combo-prompt-deco1"></div>
        <div class="build-combo-prompt-deco2"></div>
        <div class="build-combo-prompt-icons">
          <span class="build-combo-prompt-icon build-combo-prompt-icon--netflix">N</span>
          <span class="build-combo-prompt-icon build-combo-prompt-icon--disney">D+</span>
          <span class="build-combo-prompt-icon build-combo-prompt-icon--max">M</span>
        </div>
        <span class="build-combo-prompt-arrow">→</span>
        <div class="build-combo-prompt-badge">
          <span class="build-combo-prompt-badge-top">Hasta</span>
          <span class="build-combo-prompt-badge-bottom">-20%</span>
        </div>
        <div class="build-combo-prompt-text-wrap">
          <p class="build-combo-prompt-title">Junta tus plataformas, paga menos</p>
          <p class="build-combo-prompt-desc">Elige 2 o más del catálogo y ahorra hasta 20% de descuento.</p>
        </div>
        <button class="build-combo-prompt-btn" id="build-combo-btn" type="button">🛒 Armar combo</button>
      </div>
    `;
  }

  // Mismas reglas que el servidor (services/combo-plans.service.ts), que es quien pone el precio.
  function comboDiscountRate(count, months = 1) {
    if (count < 2) return 0;
    if (months === 1) return count >= 5 ? 0.20 : count >= 3 ? 0.15 : 0.05;
    if (months === 3) return count >= 3 ? 0.10 : 0.05;
    return 0.05;
  }
  const comboNum = (v) => parseFloat(String(v ?? "").replace(",", ".")) || 0;
  const comboMonthsLabel = (m) => m === 12 ? "12 meses" : m === 1 ? "1 mes" : m + " meses";
  /** Precio del producto con esa duración; 0 = no tiene ese plan. */
  function comboPrice(p, months) {
    if (months === 1) return comboNum(effPrice(p));
    const pl = (p.plans || []).find(x => Number(x.months) === months);
    return pl ? comboNum(pl.price) : 0;
  }
  const comboFind = (platform) => cachedProducts.find(p => p.platform === platform);

  function comboBuilderSelection() {
    const items  = comboBuilderCart.map(comboFind).filter(p => p && comboPrice(p, comboMonths) > 0);
    const extras = comboExtras.map(comboFind).filter(p => p && comboPrice(p, 12) > 0);
    const rate = comboDiscountRate(items.length, comboMonths);
    const noDisc = (p) => comboMonths > 1 && comboNoLong.includes(p.platform);
    const sum  = items.reduce((s, p) => s + comboPrice(p, comboMonths), 0);
    const net  = items.reduce((s, p) => s + comboPrice(p, comboMonths) * (noDisc(p) ? 1 : 1 - rate), 0);
    const total = Math.round((net + extras.reduce((s, p) => s + comboPrice(p, 12), 0)) * 100) / 100;
    return { items, extras, sum, rate, total, off: sum - net, noDisc };
  }

  function renderComboBuilderCatalog() {
    const container = document.getElementById("build-combo-catalog");
    const extraTab = comboTab === "extra", months = extraTab ? 12 : comboMonths;
    const { rate, noDisc } = comboBuilderSelection();
    // Como extra no se ofrece lo que ya va en el combo.
    const list = cachedProducts.filter(p => !isOutOfStock(p, "platform") && comboPrice(p, months) > 0
      && !(extraTab && comboBuilderCart.includes(p.platform)));
    container.innerHTML = list.map(p => {
      const added = (extraTab ? comboExtras : comboBuilderCart).includes(p.platform);
      const price = comboPrice(p, months);
      const priceHtml = months > 1
        ? `S/ ${soles(price)} <span class="build-combo-item-month">· S/ ${(price / months).toFixed(2)} al mes</span>`
        : promoLive(p) ? `<s class="promo-old">S/ ${escapeHtml(p.price)}</s> <b class="promo-new">🔥 S/ ${escapeHtml(promoLive(p).price)}</b>` : "S/ " + escapeHtml(p.price);
      return `
        <div class="build-combo-item">
          ${platformChip(p.platform, "sm")}
          <div class="build-combo-item-info">
            <span class="build-combo-item-name">${escapeHtml(p.title)}</span>
            <span class="build-combo-item-price">${priceHtml}</span>
            ${!extraTab && rate > 0 && noDisc(p) ? '<span class="build-combo-item-note">Sin descuento en este plan</span>' : ""}
          </div>
          <button class="build-combo-add-btn" data-platform="${escapeHtml(p.platform)}" type="button" ${added ? "disabled" : ""} aria-label="${added ? "Agregado: " : "Agregar "}${escapeHtml(p.title)}">
            ${added ? "✓" : "+"}
          </button>
        </div>
      `;
    }).join("") || '<p class="muted small">No hay productos con ese plan por ahora.</p>';
  }

  function renderComboBuilderHead(count) {
    const m = comboMonths;
    document.querySelectorAll("#build-combo-months button").forEach(b => {
      const on = Number(b.dataset.months) === m;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    document.getElementById("build-combo-sub").textContent = m === 1 ? "2 cuentas = 5% · 3 a 4 = 15% · 5 o más = 20% dcto"
      : m === 3 ? "2 cuentas = 5% · 3 o más = 10% dcto" : "5% de descuento desde 2 cuentas";
    // Barra de progreso: un tramo por cada escalón de esa duración.
    const steps = m === 1 ? [[1, "1"], [2, "5% OFF"], [3, "15% OFF"], [5, "20% OFF"]] : m === 3 ? [[1, "1"], [2, "5% OFF"], [3, "10% OFF"]] : [[1, "1"], [2, "5% OFF"]];
    document.getElementById("build-combo-progress").innerHTML = steps.map(([n]) => `<div class="build-combo-seg${count >= n ? " on" : ""}"></div>`).join("");
    document.getElementById("build-combo-tiers").innerHTML = steps.map(([, t]) => `<span>${t}</span>`).join("");
    // Con el combo anual no hace falta el extra: todo ya es de 12 meses.
    const tabs = document.getElementById("build-combo-tabs");
    tabs.hidden = m === 12;
    tabs.querySelectorAll("button").forEach(b => {
      const on = b.dataset.tab === comboTab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    document.getElementById("build-combo-extra-note").hidden = comboTab !== "extra";
  }

  function renderComboBuilderCart() {
    const list  = document.getElementById("build-combo-cart-list");
    const empty = document.getElementById("build-combo-cart-empty");
    const discountLabel = document.getElementById("build-combo-discount-label");
    const totalEl        = document.getElementById("build-combo-total");
    const buyBtn          = document.getElementById("build-combo-buy-btn");
    const { items, extras, rate, total, off, noDisc } = comboBuilderSelection();
    const n = items.length, pct = Math.round(rate * 100);

    const row = (p, price, tag, extra) => `
        <div class="build-combo-cart-row">
          <span>${escapeHtml(p.title)}${tag ? ` <i class="build-combo-tag">${tag}</i>` : ""}</span>
          <span>S/ ${price}</span>
          <button class="build-combo-remove-btn" data-platform="${escapeHtml(p.platform)}"${extra ? ' data-extra="1"' : ""} type="button" aria-label="Quitar ${escapeHtml(p.title)}">✕</button>
        </div>`;
    empty.hidden = n + extras.length > 0;
    const before = list.childElementCount;
    list.innerHTML = items.map(p => row(p, comboMonths === 1 ? escapeHtml(effPrice(p)) : soles(comboPrice(p, comboMonths)), rate > 0 && noDisc(p) ? "sin dcto" : "", false)).join("")
      + extras.map(p => row(p, soles(comboPrice(p, 12)), "extra anual", true)).join("");
    if (list.childElementCount > before) list.scrollLeft = list.scrollWidth; // en el celular, a la vista lo último
    document.getElementById("build-combo-cart-title").textContent = "Tu combo" + (comboMonths > 1 ? " · " + comboMonthsLabel(comboMonths) : "");

    let label = "";
    if (n === 0) label = extras.length ? "Agrega 2 productos a tu combo" : "";
    else if (n < MIN_CUSTOM_COMBO_ITEMS) label = "Agrega 1 más para desbloquear 5% dcto";
    else {
      const next = [n + 1, 3, 5].filter(k => k > n && comboDiscountRate(k, comboMonths) > rate).sort((a, b) => a - b)[0];
      label = off > 0.004 ? `${pct}% de descuento: ahorras S/ ${off.toFixed(2)}` : "Estos productos no llevan descuento en este plan";
      if (next) label += ` — agrega ${next - n} más para ${Math.round(comboDiscountRate(next, comboMonths) * 100)}%`;
      else if (off > 0.004) label = "🎉 " + label;
    }
    discountLabel.textContent = label;
    totalEl.textContent = n + extras.length ? "S/ " + total.toFixed(2) : "";
    buyBtn.disabled = n < MIN_CUSTOM_COMBO_ITEMS;
    buyBtn.textContent = extras.length ? "Comprar todo" : "Comprar combo";
    renderComboBuilderHead(n);

    // Canva / Gemini AI Pro (y YouTube Premium, que además pide contraseña)
    // se activan a mano con el correo del cliente — se pide una sola vez
    // para todo el combo, aunque incluya más de una de estas plataformas.
    const manualItems = [...items, ...extras].filter(p => isManualActivationPlatform(p.platform));
    document.getElementById("build-combo-manual-fields").hidden = manualItems.length === 0;
    document.getElementById("build-combo-manual-platforms").textContent =
      manualItems.map(p => p.title).join(" y ");
    document.getElementById("build-combo-manual-password-wrap").hidden =
      !manualItems.some(p => requiresPasswordPlatform(p.platform));

    renderComboBuilderCatalog();
  }

  /** Cambia la duración: lo que no tenga ese plan sale del combo y se avisa. */
  function setComboMonths(months) {
    comboMonths = months;
    const out = comboBuilderCart.map(comboFind).filter(p => p && !(comboPrice(p, months) > 0));
    comboBuilderCart = comboBuilderCart.filter(x => !out.some(p => p.platform === x));
    let moved = [];
    if (months === 12) { // el combo ya es anual: los extras pasan a ser parte de él
      moved = comboExtras.slice(); comboExtras = []; comboTab = "combo";
      comboBuilderCart.push(...moved.filter(x => !comboBuilderCart.includes(x)));
    }
    const e = document.getElementById("build-combo-error");
    e.hidden = !out.length;
    if (out.length) e.textContent = out.map(p => p.title).join(", ") + " no tiene plan de " + comboMonthsLabel(months) + ": lo quitamos de tu combo.";
    renderComboBuilderCart();
  }

  function openComboBuilder(preset) {
    comboBuilderCart = Array.isArray(preset) ? preset.slice() : [];
    comboMonths = 1; comboExtras = []; comboTab = "combo";
    document.getElementById("build-combo-error").hidden = true;
    document.getElementById("build-combo-manual-email").value = "";
    document.getElementById("build-combo-manual-password").value = "";
    renderComboBuilderCart();
    document.getElementById("build-combo-modal").hidden = false;
    syncComboCreditNote();
  }

  // El saldo a favor no aplica en combos: se avisa dentro del armador.
  function syncComboCreditNote() {
    const el = document.getElementById("build-combo-credit-note");
    if (el) el.hidden = !(storeCredit > 0);
  }

  // Combo que vence hoy o ya venció: cuentas nuevas. Se abre el armador con sus
  // productos ya puestos, para que quite, cambie o agregue antes de pagar.
  function renewComboNew(platforms) {
    const norm = x => String(x).trim().toUpperCase();
    const mine = platforms.map(x => cachedProducts.find(p => norm(p.platform) === x)).filter(Boolean);
    const ready = mine.filter(p => !isOutOfStock(p, "platform"));
    openComboBuilder(ready.map(p => p.platform));
    const out = mine.filter(p => !ready.includes(p)).map(p => p.title);
    if (out.length) {
      const e = document.getElementById("build-combo-error");
      e.textContent = "Por ahora sin stock: " + out.join(", ") + ". Puedes elegir otro.";
      e.hidden = false;
    }
  }

  function closeComboBuilder() {
    afterModalClose();
    document.getElementById("build-combo-modal").hidden = true;
  }

  async function startCustomComboCheckout(platforms, clientEmail, clientPassword, plan = { comboMonths: 1, comboExtras: [] }) {
    const count = platforms.length + plan.comboExtras.length;
    const modal = document.getElementById("checkout-modal");
    modal.hidden = false;
    showCheckoutState("loading");

    let beforeAccounts = cachedDashboard;
    try {
      beforeAccounts = cachedDashboard.length ? cachedDashboard : (await api("/dashboard")).accounts || [];
      const order = await api("/checkout", {
        method: "POST",
        body: { customComboPlatforms: platforms, ...plan, clientEmail, clientPassword, saleLink: activeSaleCode || undefined },
      });
      activeSaleCode = null;

      adBeginCheckout("combo-armado", "Combo: " + [...platforms, ...plan.comboExtras].join(" + "), order.amount, order.orderName, order.meta);
      await ensureYapeInfo();
      document.getElementById("checkout-amount").textContent = "S/ " + order.amount;
      document.getElementById("checkout-amount-copy").dataset.copy = order.amount;
      showCreditNote(order.creditUsed, order.amount);
      const qrImg = document.getElementById("checkout-qr");
      if (cachedYapeQr) { qrImg.src = cachedYapeQr; qrImg.hidden = false; } else { qrImg.hidden = true; }
      renderInfoRows(document.getElementById("checkout-instructions"), cachedYapeText);
      document.getElementById("checkout-waiting-text").textContent = "Esperando tu pago…";

      showCheckoutState("ready");
      startPolling(beforeAccounts, count);
      armPayExpiry({
        expiresInMs: order.expiresInMs, amount: order.amount, check: orderPayCheck(order.orderName),
        restart: () => startCustomComboCheckout(platforms, clientEmail, clientPassword, plan),
      });
    } catch (err) {
      if (err.isBusinessError) {
        document.getElementById("checkout-error-text").textContent = err.message;
        showCheckoutState("error");
      } else {
        const reserveInfo = { platformLabel: "tu combo", amount: null };
        showCheckoutReserved(reserveInfo);
        startPolling(beforeAccounts, count, reserveInfo);
      }
    }
  }

  function initComboBuilder() {
    document.getElementById("build-combo-close").addEventListener("click", closeComboBuilder);

    document.getElementById("build-combo-catalog").addEventListener("click", (e) => {
      const btn = e.target.closest(".build-combo-add-btn");
      if (!btn || btn.disabled) return;
      const platform = btn.dataset.platform;
      if (comboTab === "extra") { if (!comboExtras.includes(platform)) comboExtras.push(platform); }
      else {
        if (!comboBuilderCart.includes(platform)) comboBuilderCart.push(platform);
        comboExtras = comboExtras.filter(x => x !== platform); // ya va en el combo
      }
      renderComboBuilderCart();
    });
    document.getElementById("build-combo-months").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-months]");
      if (b) setComboMonths(Number(b.dataset.months));
    });
    document.getElementById("build-combo-tabs").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-tab]");
      if (b) { comboTab = b.dataset.tab; renderComboBuilderCart(); }
    });

    document.getElementById("build-combo-cart-list").addEventListener("click", (e) => {
      const btn = e.target.closest(".build-combo-remove-btn");
      if (!btn) return;
      if (btn.dataset.extra) comboExtras = comboExtras.filter(p => p !== btn.dataset.platform);
      else comboBuilderCart = comboBuilderCart.filter(p => p !== btn.dataset.platform);
      renderComboBuilderCart();
    });

    document.getElementById("build-combo-buy-btn").addEventListener("click", () => {
      const { items, extras, total } = comboBuilderSelection();
      if (items.length < MIN_CUSTOM_COMBO_ITEMS) return;
      const errorEl = document.getElementById("build-combo-error");
      errorEl.hidden = true;

      const manualItems = [...items, ...extras].filter(p => isManualActivationPlatform(p.platform));
      let clientEmail, clientPassword;
      if (manualItems.length > 0) {
        clientEmail = document.getElementById("build-combo-manual-email").value.trim();
        if (!isValidEmail(clientEmail)) {
          errorEl.textContent = "Escribe un correo válido para activar " + manualItems.map(p => p.title).join(" y ") + ".";
          errorEl.hidden = false;
          return;
        }
        if (manualItems.some(p => requiresPasswordPlatform(p.platform))) {
          clientPassword = document.getElementById("build-combo-manual-password").value;
          if (!clientPassword.trim()) {
            errorEl.textContent = "Escribe la contraseña de tu cuenta de YouTube.";
            errorEl.hidden = false;
            return;
          }
        }
      }

      const platforms = items.map(p => p.platform);
      const plan = { comboMonths, comboExtras: extras.map(p => p.platform) };
      closeComboBuilder();
      adTrack("AddToCart", adContent("combo-armado", "Combo: " + [...platforms, ...plan.comboExtras].join(" + ")));
      if (!isAuthenticated) {
        startGuestCheckout({
          kind: "armado", id: "armado", platforms, plan, clientEmail, clientPassword, expected: platforms.length + plan.comboExtras.length,
          platformLabel: "Tu combo de " + platforms.length + (comboMonths > 1 ? " · " + comboMonthsLabel(comboMonths) : "")
            + (extras.length ? " + " + extras.length + (extras.length > 1 ? " anuales" : " anual") : ""), price: total.toFixed(2).replace(/\.00$/, ""),
        });
        return;
      }
      withEmail(() => startCustomComboCheckout(platforms, clientEmail, clientPassword, plan));
    });
  }

  // ─────────────────────────────────────────────────────────────
  // DETALLE DE PRODUCTO — la tarjeta solo muestra lo esencial; la
  // descripción y el botón de comprar aparecen acá, al hacer click.
  // ─────────────────────────────────────────────────────────────

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function openProductDetail({ kind, id, presetMonths }) {
    const item = kind === "combo"
      ? cachedCombos.find(c => c.id === id)
      : cachedProducts.find(p => p.platform === id);
    if (!item) return;

    const title = kind === "combo" ? item.name : item.title;
    const desc  = productDesc(item, kind);
    adTrack("ViewContent", adContent(kind === "combo" ? "combo-" + id : id, title, item.price));
    const needsCanvaEmail = kind === "platform" && isManualActivationPlatform(item.platform);
    const needsPassword   = kind === "platform" && requiresPasswordPlatform(item.platform);

    document.getElementById("detail-img-wrap").innerHTML = productImgHtml(item, kind, true);
    document.getElementById("detail-title").textContent = title;
    document.getElementById("detail-annual").hidden = !isAnnual(item);
    renderDesc(document.getElementById("detail-desc"), desc);
    // Precio vigente (con promo) para saber si el saldo a favor lo cubre entero.
    let detailEffPrice = 0;
    let repaintBuyLabel = () => {};
    const setDetailPrice = (base, months) => {
      const el = document.getElementById("detail-price");
      const pr = kind === "platform" && (!months || months === 1) ? promoLive(item) : null;
      detailEffPrice = parseFloat(String(pr ? pr.price : base).replace(",", ".")) || 0;
      setTimeout(() => repaintBuyLabel(), 0);
      el.innerHTML = pr
        ? `<s class="promo-old">S/ ${escapeHtml(base)}</s> <b class="promo-new">S/ ${escapeHtml(pr.price)}</b> <span class="promo-flag">🔥 Promo</span>` + `<span class="promo-detail-timer">${promoTimerHtml(pr, "promo-timer-card")}</span>`
        : "S/ " + escapeHtml(base);
      const pl = kind === "platform" && Array.isArray(item.plans) ? item.plans.find(x => x.months === months) : null;
      const sv = pl ? planSaving(item, pl) : null;
      if (sv) {
        el.innerHTML = `<s class="promo-old">S/ ${soles(sv.monthly)}</s> S/ ${escapeHtml(base)} <span class="save-flag">−${sv.pct}%</span>`
          + `<span class="detail-saving">Te sale a S/ ${soles(Math.round(sv.perMonth * 100) / 100)} al mes</span>`;
      }
    };
    setDetailPrice(item.price, 0);

    // Planes por meses (GEMINI): 1, 3, 6 o 12 meses — cambia el precio.
    const plans = kind === "platform" && Array.isArray(item.plans) ? item.plans : null;
    let selectedPlan = plans ? (plans.find(pl => pl.months === Number(presetMonths)) || plans[0]) : null;
    const plansBox = document.getElementById("detail-plans");
    plansBox.hidden = !plans;
    const renderPlans = () => {
      if (!plans) return;
      document.getElementById("detail-plans-grid").innerHTML = plans.map(pl => {
        const sv = planSaving(item, pl);
        return `
        <button type="button" class="detail-plan${pl.months === selectedPlan.months ? " active" : ""}" data-months="${pl.months}">
          <b>${escapeHtml(pl.label)}${sv ? ` <i class="save-flag">−${sv.pct}%</i>` : ""}</b><span>S/ ${escapeHtml(pl.price)}</span>
          ${sv ? `<small class="detail-plan-save">S/ ${soles(Math.round(sv.perMonth * 100) / 100)} al mes</small>` : ""}
        </button>`;
      }).join("");
      setDetailPrice(selectedPlan.price, selectedPlan.months);
    };
    renderPlans();
    document.getElementById("detail-plans-grid").onclick = (e) => {
      const btn = e.target.closest("[data-months]");
      if (!btn || !plans) return;
      selectedPlan = plans.find(pl => pl.months === Number(btn.dataset.months)) || plans[0];
      renderPlans();
    };

    document.getElementById("detail-canva-email").hidden = !needsCanvaEmail;
    document.getElementById("detail-canva-email-input").value = "";
    setFormError("detail-canva-email-error", "");

    document.getElementById("detail-canva-password").hidden = !needsPassword;
    document.getElementById("detail-canva-password-input").value = "";
    setFormError("detail-canva-password-error", "");

    // Sin stock: nada de comprar ni reservar. La ficha muestra «Subiendo
    // stock» con el reloj y el botón queda desactivado; se repinta solo si
    // el stock cambia mientras está abierta (ver refreshStock).
    const noteEl = document.getElementById("detail-reserve-note");
    const buyBtn = document.getElementById("detail-buy-btn");
    const paintStock = () => {
      const cur = kind === "combo" ? cachedCombos.find(c => c.id === id) : cachedProducts.find(p => p.platform === id);
      const out = !!cur && isOutOfStock(cur, kind);
      noteEl.hidden = !out;
      if (out) noteEl.innerHTML = CLOCK_SVG + "<span><b>Subiendo stock.</b> Vuelve en un rato: apenas esté listo podrás comprarlo.</span>";
      buyBtn.disabled = out;
      buyBtn.classList.toggle("is-soon", out);
      repaintBuyLabel = () => {
        const full = !out && kind === "platform" && storeCredit > 0 && detailEffPrice > 0 && storeCredit + 0.001 >= detailEffPrice;
        buyBtn.textContent = out ? "Subiendo stock" : full ? "Pagar con mi saldo (S/ " + detailEffPrice.toFixed(2) + ")" : "Comprar";
      };
      repaintBuyLabel();
      const imgWrap = document.getElementById("detail-img-wrap");
      const oldBell = imgWrap.querySelector(".sa-bell");
      if (oldBell) oldBell.remove();
      if (out && kind === "platform") imgWrap.insertAdjacentHTML("beforeend", stockAlertBtnHtml(id));
    };
    paintStock();
    openDetailRepaint = paintStock;
    buyBtn.onclick = () => {
      if (isOutOfStock(kind === "combo" ? cachedCombos.find(c => c.id === id) || item : cachedProducts.find(p => p.platform === id) || item, kind)) return;
      let clientEmail;
      let clientPassword;
      if (needsCanvaEmail) {
        clientEmail = document.getElementById("detail-canva-email-input").value.trim();
        if (!isValidEmail(clientEmail)) {
          setFormError("detail-canva-email-error", "Escribe un correo válido para activar " + item.platform + ".");
          return;
        }
      }
      if (needsPassword) {
        clientPassword = document.getElementById("detail-canva-password-input").value;
        if (!clientPassword.trim()) {
          setFormError("detail-canva-password-error", "Escribe la contraseña de esa cuenta.");
          return;
        }
      }
      closeProductDetail();
      const months = selectedPlan ? selectedPlan.months : undefined;
      const label = selectedPlan ? title.replace(/[\s·-]*\b(1|un) mes$/i, "") + " · " + selectedPlan.label : title; // «NETFLIX 1 mes» + 3 meses → «NETFLIX · 3 meses»
      const promoNow = kind === "platform" && (!selectedPlan || selectedPlan.months === 1) ? promoLive(item) : null;
      const shownPrice = promoNow ? promoNow.price : (selectedPlan ? selectedPlan.price : item.price);
      adTrack("AddToCart", adContent(kind === "combo" ? "combo-" + id : id, label, shownPrice));
      // Sin sesión: «Compra en 1 paso» (solo correo, en la misma ventana de pago). Nunca se pide código para comprar.
      if (!isAuthenticated) {
        const expected = kind === "combo" ? (item.items || []).reduce((n, i) => n + (Number(i.quantity) || 1), 0) : 1;
        startGuestCheckout({ kind, id, months, clientEmail, clientPassword, expected, platformLabel: label, price: shownPrice, image: item.imageUrl });
        return;
      }
      withEmail(() => startCheckout({ kind, id, clientEmail, clientPassword, months, isReserve: false, platformLabel: label, price: shownPrice }));
    };

    document.getElementById("product-detail-modal").hidden = false;
  }

  let openDetailRepaint = null;

  function closeProductDetail() {
    openDetailRepaint = null;
    afterModalClose();
    const modal = document.getElementById("product-detail-modal");
    modal.classList.add("closing");
    setTimeout(() => {
      modal.hidden = true;
      modal.classList.remove("closing");
    }, 180);
  }

  function initProductDetailModal() {
    document.getElementById("detail-close").addEventListener("click", closeProductDetail);
    document.getElementById("product-detail-modal").addEventListener("click", (e) => {
      if (e.target.id === "product-detail-modal") closeProductDetail();
    });
  }

  // ─────────────────────────────────────────────────────────────
  // MIS CUENTAS — activas (con credenciales, para poder entrar) y
  // vencidas (solo correo, sin contraseña — ya no sirven para entrar,
  // es puro registro). El chat de Soporte queda como respaldo por si
  // algo no calzó por teléfono (ej. compró con otro número).
  // `cachedDashboard` también lo usa el checkout para detectar la
  // cuenta nueva por polling.
  // ─────────────────────────────────────────────────────────────

  let cachedDashboard = [];

  // Colapsadas por defecto (hidden ya viene puesto en el HTML) — el cliente
  // casi nunca necesita ver sus cuentas vencidas, así que no ocupan espacio
  // hasta que las pida con el ojito.
  function initDashboardExpiredToggle() {
    const btn  = document.getElementById("dashboard-expired-toggle");
    const list = document.getElementById("dashboard-expired-list");
    list.addEventListener("click", (e) => {
      const expComboBtn = e.target.closest(".expired-renew-combo-btn");
      if (!expComboBtn) return;
      const c = cachedExpiredCombos[Number(expComboBtn.dataset.cidx)];
      if (!c) return;
      const platforms = [...new Set(c.platforms.map(p => String(p).trim().toUpperCase()))];
      renewComboNew(platforms);
    });
    btn.addEventListener("click", () => {
      list.hidden = !list.hidden;
      btn.textContent = list.hidden ? "👁" : "🙈";
      btn.title = list.hidden ? "Mostrar vencidas" : "Ocultar vencidas";
    });
  }

  // ─────────────────────────────────────────────────────────────
  // RECORDATORIO DE VENCIMIENTO POR CORREO — botón en "Mis cuentas" y
  // banner al entrar si no tiene correo guardado. Ambos abren el mismo
  // modal; si ya tiene correo, el campo sale prellenado (no hace falta
  // volver a escribirlo, solo confirmar/cambiar).
  // ─────────────────────────────────────────────────────────────

  let emailToastTimer = null;

  function showEmailToast(desc) {
    clearTimeout(emailToastTimer);
    document.getElementById("email-toast-desc").textContent = desc;
    const toast = document.getElementById("email-toast");
    toast.hidden = false;
    emailToastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
  }

  function closeEmailReminderModal(saved) {
    // El cliente antiguo no puede cerrarla sin confirmar su correo.
    if (isForcedEmailMode(emailModalMode) && saved !== true) return;
    document.getElementById("email-reminder-modal").hidden = true;
    clearInterval(cooldownTimers.email);
    if (saved !== true) afterEmailSaved = null; // cerró sin guardar: no se sigue con la compra
  }

  // El mismo cuadro sirve para: confirmar el correo de un cliente antiguo
  // (legacy, sin cerrar), «antes de pagar», recordatorios y cambiar el correo.
  // El correo solo queda guardado cuando se escribe el código de 4 dígitos.
  const EMAIL_MODAL_TEXT = {
    reminder: { icon: "🔔", title: "Recordatorio de vencimiento", text: "Confirma tu correo con un código de 4 dígitos y te avisamos cuando tus cuentas estén por vencer." },
    required: { icon: "✉️", title: "Antes de pagar: confirma tu correo", text: "Te enviamos un código de 4 dígitos. Ahí te llegan tus datos de acceso, los cambios de tu cuenta y los recordatorios." },
    fix:      { icon: "✉️", title: "Revisa tu correo", text: "Tu correo estaba mal escrito. Escríbelo de nuevo para recibir tus avisos." },
    legacy:   { icon: "✉️", title: "Confirma tu correo", text: "Desde ahora entras con tu correo y un código de 4 dígitos, no con celular y PIN. Confirma tu correo para seguir; tu celular sigue uniendo tus cuentas." },
    directo:  { icon: "🔔", title: "¿A dónde te avisamos?", text: "Escribe tu correo y confirma el código de 4 dígitos que te enviamos. Ahí te recordaremos el directo y te avisaremos cuando empiece." },
    stockalert: { icon: "🔔", title: "¿A dónde te avisamos?", text: "Escribe tu correo y confirma el código de 4 dígitos que te enviamos. Ahí te avisaremos apenas haya stock." },
    change:   { icon: "✉️", title: "Cambiar correo", text: "Escribe tu correo nuevo y te enviamos un código. Tu correo cambia cuando lo confirmes." },
  };
  let afterEmailSaved = null;
  let emailModalMode = "reminder";
  // «legacy» y «fix» no se pueden cerrar: el cliente debe confirmar su correo para seguir.
  const isForcedEmailMode = (m) => m === "legacy" || m === "fix";
  let emailTarget = "";

  /** Corre la compra solo si el cliente ya tiene correo verificado; si no, lo pide primero. */
  async function withEmail(action, mode) {
    if (!customerHasEmail) {
      try {
        const { verified } = await api("/account/email");
        if (verified) customerHasEmail = true;
      } catch { /* sin red: se le pide igual */ }
    }
    if (customerHasEmail) return action();
    afterEmailSaved = action;
    openEmailReminderModal(mode || "required");
  }

  async function openEmailReminderModal(mode) {
    mode = typeof mode === "string" && EMAIL_MODAL_TEXT[mode] ? mode : "reminder";
    emailModalMode = mode;
    const t = EMAIL_MODAL_TEXT[mode];
    if (mode === "reminder" || mode === "change") afterEmailSaved = null;
    document.getElementById("email-reminder-icon").textContent = t.icon;
    document.getElementById("email-reminder-title").textContent = t.title;
    document.getElementById("email-reminder-text").textContent = t.text;
    document.getElementById("email-reminder-close").hidden = isForcedEmailMode(mode);
    document.getElementById("email-reminder-logout").hidden = !isForcedEmailMode(mode);
    setFormError("email-reminder-error", "");
    setFormError("email-code-error", "");
    document.getElementById("email-step-input").hidden = false;
    document.getElementById("email-step-code").hidden = true;
    const input = document.getElementById("email-reminder-input");
    input.value = "";
    document.getElementById("email-reminder-modal").hidden = false;
    const wait = isForcedEmailMode(mode) ? window.Correos.confirmar.ver() : null; // la página se cerró al ver el correo
    if (wait) { emailTarget = wait.email; showEmailCodeStep(wait.shown, wait.seg); return; }
    if (mode !== "change") {
      try {
        const { email } = await api("/account/email");
        if (!input.value) input.value = email || "";
      } catch { /* no crítico — queda vacío */ }
    }
  }

  function showEmailCodeStep(maskedEmail, resendIn) {
    document.getElementById("email-step-input").hidden = true;
    document.getElementById("email-step-code").hidden = false;
    sentText("email-code-sent", "Te enviamos un código de 4 dígitos a ", maskedEmail, ". Escríbelo para confirmar que es tuyo. Si no lo ves en 1 minuto, revisa Spam o Promociones; si el correo está mal escrito, toca «Editar correo».");
    setFormError("email-code-error", "");
    const code = document.getElementById("email-code-input");
    code.value = "";
    startCooldown(document.getElementById("email-code-resend"), resendIn ?? 60, "Reenviar código", "email");
    setTimeout(() => code.focus(), 50);
  }

  async function sendEmailCode(email) {
    const r = await api("/auth/email/send", { method: "POST", body: { email } });
    emailTarget = email;
    window.Correos.confirmar.nuevo({ email, shown: r.maskedEmail }, r.resendInSeconds);
    showEmailCodeStep(r.maskedEmail, r.resendInSeconds);
  }

  async function verifyEmailCode() {
    const codeInput = document.getElementById("email-code-input");
    const code = onlyDigits4(codeInput);
    if (code.length !== 4) { setFormError("email-code-error", "Escribe los 4 dígitos del código."); return; }
    const btn = document.getElementById("email-code-verify");
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const r = await api("/auth/email/verify", { method: "POST", body: { code } });
      customerHasEmail = true;
      emailNeedsFix = false;
      window.Correos.confirmar.borra();
      updateDashboardNotifyBtn();
      closeEmailReminderModal(true);
      updateEmailBanner();
      showEmailToast(r.firstVerification
        ? "Tu correo quedó confirmado. Ahora entras con tu correo: te enviamos un código cada vez."
        : "Tu correo quedó cambiado. Los códigos llegarán a " + r.email + ".");
      const next = afterEmailSaved;
      afterEmailSaved = null;
      if (next) next();
    } catch (err) {
      setFormError("email-code-error", err.message);
      codeInput.value = "";
      codeInput.focus();
    } finally {
      btn.disabled = false;
    }
  }

  // Botón grande (sin correo) vs. fila chica "✓ Recordatorios activados"
  // + "Cambiar correo" (ya lo tiene) — nunca los dos a la vez.
  function updateDashboardNotifyBtn() {
    document.getElementById("dashboard-notify-btn").hidden = customerHasEmail;
    document.getElementById("dashboard-notify-active").hidden = !customerHasEmail;
  }

  function initEmailReminderModal() {
    document.getElementById("dashboard-notify-btn").addEventListener("click", () => openEmailReminderModal("reminder"));
    document.getElementById("dashboard-notify-change-btn").addEventListener("click", () => openEmailReminderModal("change"));
    document.getElementById("email-reminder-close").addEventListener("click", () => closeEmailReminderModal());
    document.getElementById("email-reminder-modal").addEventListener("click", (e) => {
      if (e.target.id === "email-reminder-modal") closeEmailReminderModal();
    });
    document.getElementById("email-reminder-logout").addEventListener("click", async () => {
      window.Correos.confirmar.borra();
      emailModalMode = "reminder";
      afterEmailSaved = null;
      document.getElementById("email-reminder-modal").hidden = true;
      try { await api("/auth/logout", { method: "POST" }); } catch { /* no crítico */ }
      stopNotifPolling();
      await enterGuestMode();
    });

    document.getElementById("email-reminder-save").addEventListener("click", async () => {
      // «gmail.con» → ofrece corregirlo antes de enviar el código.
      const email = confirmEmailTypo("email-reminder-input");
      if (!isValidEmail(email)) {
        setFormError("email-reminder-error", "Escribe un correo válido.");
        return;
      }
      const btn = document.getElementById("email-reminder-save");
      btn.disabled = true;
      try {
        await sendEmailCode(email);
      } catch (err) {
        setFormError("email-reminder-error", err.message);
      } finally {
        btn.disabled = false;
      }
    });

    const codeInput = document.getElementById("email-code-input");
    codeInput.addEventListener("input", () => { if (onlyDigits4(codeInput).length === 4) verifyEmailCode(); });
    document.getElementById("email-code-verify").addEventListener("click", verifyEmailCode);
    document.getElementById("email-code-resend").addEventListener("click", async () => {
      const btn = document.getElementById("email-code-resend");
      btn.disabled = true;
      try {
        await sendEmailCode(emailTarget);
        const ok = document.getElementById("email-code-error");
        ok.textContent = "✉️ Te enviamos un código nuevo. Revisa también Spam o Promociones.";
        ok.hidden = false;
      } catch (err) {
        setFormError("email-code-error", err.message);
        startCooldown(btn, cooldownFrom(err), "Reenviar código", "email");
      }
    });
    document.getElementById("email-code-edit").addEventListener("click", () => {
      window.Correos.confirmar.borra();
      document.getElementById("email-step-code").hidden = true;
      document.getElementById("email-step-input").hidden = false;
      document.getElementById("email-reminder-input").value = emailTarget;
      setTimeout(() => document.getElementById("email-reminder-input").focus(), 50);
    });
  }

  // Banner "falta tu correo" — pocas veces al día (no clavado en pantalla
  // todo el rato): hasta 3 apariciones por día, con al menos 4h entre una
  // y la siguiente. El contador vive en este navegador y se reinicia solo
  // al cambiar de día. Una vez que tiene correo, no se vuelve a mostrar
  // nunca (customerHasEmail = correo verificado con código, lo dice el servidor).
  const EMAIL_BANNER_MAX_SHOWS_PER_DAY = 3;
  const EMAIL_BANNER_COOLDOWN_MS = 4 * 60 * 60 * 1000;
  const EMAIL_BANNER_STATE_KEY = "ldp_email_banner_state";

  function readEmailBannerState() {
    const today = new Date().toISOString().slice(0, 10);
    try {
      const raw = JSON.parse(localStorage.getItem(EMAIL_BANNER_STATE_KEY) || "{}");
      if (raw.day === today) return { day: today, shows: raw.shows || 0, lastShownAt: raw.lastShownAt || 0 };
    } catch { /* corrupto o localStorage bloqueado — arranca de cero */ }
    return { day: today, shows: 0, lastShownAt: 0 };
  }

  function writeEmailBannerState(state) {
    try { localStorage.setItem(EMAIL_BANNER_STATE_KEY, JSON.stringify(state)); } catch { /* localStorage bloqueado */ }
  }

  function updateEmailBanner() {
    const banner = document.getElementById("email-banner");
    if (!isAuthenticated || customerHasEmail) { banner.hidden = true; return; }
    if (!banner.hidden) return; // ya se está mostrando — no se re-evalúa ni se cuenta de nuevo

    const state = readEmailBannerState();
    const coolingDown = Date.now() - state.lastShownAt < EMAIL_BANNER_COOLDOWN_MS;
    if (state.shows >= EMAIL_BANNER_MAX_SHOWS_PER_DAY || coolingDown) { banner.hidden = true; return; }

    banner.hidden = false;
    writeEmailBannerState({ day: state.day, shows: state.shows + 1, lastShownAt: Date.now() });
  }

  function closeEmailBanner() {
    document.getElementById("email-banner").hidden = true;
  }

  // ── Unir con mi celular ──
  // Quien entró con un correo NUEVO y no ve sus cuentas de siempre (están ligadas a su celular) escribe ese
  // celular: se une directo (celular sin correo o con correo bloqueado) o con un código al correo de ese
  // celular (tapado). Al terminar la sesión queda en el registro del celular y «Mis cuentas» se recarga.
  const LINK_BANNER_KEY = "ldp_link_banner_closed";
  let linkFlow = null; // { ticket, phone }

  function updateLinkOffer() {
    const ask = document.getElementById("link-ask");
    const banner = document.getElementById("link-banner");
    if (ask) ask.hidden = !(isAuthenticated && soloEmail);
    let closed = false;
    try { closed = sessionStorage.getItem(LINK_BANNER_KEY) === "1"; } catch { /* sin storage */ }
    if (banner) banner.hidden = !(isAuthenticated && soloEmail && soloNoAccounts && !closed);
  }

  function openLinkModal() {
    setFormError("link-error", "");
    document.getElementById("link-phone").value = "";
    linkFlow = null;
    showAuthCard("link-card");
    document.getElementById("auth-modal").hidden = false;
    setTimeout(() => document.getElementById("link-phone").focus(), 50);
  }

  async function finishLinked() {
    linkFlow = null;
    soloEmail = false; soloNoAccounts = false;
    await onAuthenticated();   // recarga «me» (ya con celular real), catálogo y avisos
    updateLinkOffer();
    switchPage("dashboard");   // «Mis cuentas» con todo lo de siempre
  }

  function initLinkPhone() {
    document.getElementById("link-ask-btn").addEventListener("click", openLinkModal);
    document.getElementById("link-banner-add").addEventListener("click", openLinkModal);
    document.getElementById("link-banner-close").addEventListener("click", () => {
      try { sessionStorage.setItem(LINK_BANNER_KEY, "1"); } catch { /* sin storage */ }
      document.getElementById("link-banner").hidden = true;
    });
    document.getElementById("link-cancel").addEventListener("click", closeAuthModal);
    document.getElementById("link-code-back").addEventListener("click", () => { linkFlow = null; showAuthCard("link-card"); document.getElementById("link-phone").focus(); });

    const sendPhone = async (phone) => {
      const r = await api("/auth/link-phone", { method: "POST", body: { phone } });
      if (r.merged) { await finishLinked(); return; }
      linkFlow = { ticket: r.ticket, phone };
      sentText("link-code-text", "Enviamos un código a ", r.maskedEmail, ". Es el correo con el que compraste antes. Revisa también el spam.");
      const input = document.getElementById("link-code-input");
      input.value = "";
      setFormError("link-code-error", "");
      showAuthCard("link-code-card");
      startCooldown(document.getElementById("link-code-resend"), r.resendInSeconds || 60, "Reenviar", "link");
      setTimeout(() => input.focus(), 50);
      watchLinkDelivery(r.ticket, phone);
    };

    // Si ese correo resulta bloqueado/rebotado, el celular se une directo (sin código): se reintenta una vez.
    const watchLinkDelivery = (ticket, phone) => {
      let n = 0;
      const poll = async () => {
        if (!linkFlow || linkFlow.ticket !== ticket) return;
        try {
          const r = await api("/auth/enter-status?ticket=" + encodeURIComponent(ticket));
          if (r.state === "blocked" || r.state === "bounced") {
            try { await sendPhone(phone); } catch (err) { setFormError("link-code-error", err.message); }
            return;
          }
          if (r.state === "delivered") return;
        } catch { /* se vuelve a intentar */ }
        if (++n < 12) setTimeout(poll, 5000);
      };
      setTimeout(poll, 4000);
    };

    document.getElementById("link-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setFormError("link-error", "");
      const phone = document.getElementById("link-phone").value.replace(/\D/g, "");
      if (phone.length < 9) { setFormError("link-error", "Escribe tu celular de 9 dígitos."); return; }
      const btn = document.getElementById("link-submit");
      btn.disabled = true;
      try { await sendPhone(phone); }
      catch (err) { setFormError("link-error", err.message); }
      finally { btn.disabled = false; }
    });

    const codeInput = document.getElementById("link-code-input");
    codeInput.addEventListener("input", () => {
      if (onlyDigits4(codeInput).length === 4) document.getElementById("link-code-form").requestSubmit();
    });
    document.getElementById("link-code-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setFormError("link-code-error", "");
      const code = onlyDigits4(codeInput);
      if (code.length !== 4 || !linkFlow) { setFormError("link-code-error", "Escribe los 4 dígitos."); return; }
      const btn = document.getElementById("link-code-submit");
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        await api("/auth/link-phone-verify", { method: "POST", body: { ticket: linkFlow.ticket, code } });
        await finishLinked();
      } catch (err) {
        setFormError("link-code-error", err.message);
        codeInput.value = "";
        if (err.data && err.data.expired) { linkFlow = null; showAuthCard("link-card"); setFormError("link-error", err.message); }
        else codeInput.focus();
      } finally { btn.disabled = false; }
    });
    document.getElementById("link-code-resend").addEventListener("click", async () => {
      if (!linkFlow) return;
      const btn = document.getElementById("link-code-resend");
      btn.disabled = true;
      try {
        const r = await api("/auth/link-phone-resend", { method: "POST", body: { ticket: linkFlow.ticket } });
        startCooldown(btn, r.resendInSeconds || 60, "Reenviar", "link");
        const ok = document.getElementById("link-code-error");
        ok.textContent = "Código nuevo enviado.";
        ok.hidden = false;
      } catch (err) {
        setFormError("link-code-error", err.message);
        startCooldown(btn, cooldownFrom(err), "Reenviar", "link");
      }
    });
  }

  function initEmailBanner() {
    document.getElementById("email-banner-close").addEventListener("click", closeEmailBanner);
    document.getElementById("email-banner-add").addEventListener("click", () => openEmailReminderModal("reminder"));
  }

  function expiredComboCardHtml(c, idx) {
    return `
      <div class="renewal-account-card">
        <div class="renewal-account-head">
          <span class="renewal-account-platform">🎁 Combo</span>
          <span class="renewal-account-status">Venció</span>
        </div>
        <div class="renewal-account-email">${c.platforms.map(escapeHtml).join(" + ")}</div>
        <button class="btn-primary btn-sm expired-renew-combo-btn" data-cidx="${idx}" type="button">🎁 Renovar combo</button>
      </div>
    `;
  }

  let cachedExpiredCombos = [];

  function expiredAccountCardHtml(a) {
    return `
      <div class="renewal-account-card">
        <div class="renewal-account-head">
          <span class="renewal-account-platform">${escapeHtml(a.platform)}</span>
          <span class="renewal-account-status">Venció${a.expiresAt ? ": " + escapeHtml(a.expiresAt) : ""}</span>
        </div>
        <div class="renewal-account-email">${escapeHtml(a.email)}</div>
        ${a.profileName ? `<div class="muted small">Perfil: ${escapeHtml(a.profileName)}</div>` : ""}
      </div>
    `;
  }

  async function loadDashboardAccounts() {
    const activeList  = document.getElementById("dashboard-active-list");
    const activeEmpty = document.getElementById("dashboard-active-empty");
    const expiredSection = document.getElementById("dashboard-expired-section");
    const expiredList = document.getElementById("dashboard-expired-list");

    try {
      const { accounts, expiredAccounts, expiredCombos, credit } = await api("/dashboard");
      cachedExpiredCombos = expiredCombos || [];
      cachedDashboard = accounts || [];
      showDashboardCredit(activeList, credit && credit.balance, credit && credit.reserved);

      if (cachedDashboard.length === 0) {
        activeList.innerHTML = "";
        activeEmpty.hidden = false;
      } else {
        activeEmpty.hidden = true;
        activeList.innerHTML = cachedDashboard.map(successAccountHtml).join("");
        wireSuccessCopyButtons(activeList, cachedDashboard);
      }

      if ((expiredAccounts && expiredAccounts.length > 0) || cachedExpiredCombos.length > 0) {
        expiredSection.hidden = false;
        expiredList.innerHTML = cachedExpiredCombos.map(expiredComboCardHtml).join("") + (expiredAccounts || []).map(expiredAccountCardHtml).join("");
      } else {
        expiredSection.hidden = true;
      }

      applyPendingHighlight();
    } catch { /* se deja lo último mostrado — el chat de Soporte sigue de respaldo */ }
  }

  // ─────────────────────────────────────────────────────────────
  // RENOVACIONES — ahora solo desde Mis cuentas, por sesión (ya no hay
  // lookup público por celular). El botón de "Renovar" en cada cuenta
  // activa aparece desde 10 días antes de vencer, o siempre si Soporte le
  // mandó el cuadro «Renovar» (ver
  // successAccountHtml / initDashboardRenewals, arriba).
  // ─────────────────────────────────────────────────────────────

  function renewalStatusText(daysLeft) {
    if (daysLeft === null || daysLeft === undefined) return "";
    if (daysLeft < 0)  return `Venció hace ${Math.abs(daysLeft)} día(s)`;
    if (daysLeft === 0) return "Vence hoy";
    return `Vence en ${daysLeft} día(s)`;
  }

  async function startRenewalCheckout(platform, clientEmail, clientPassword, target) {
    const modal = document.getElementById("checkout-modal");
    modal.hidden = false;
    paidWithCreditFlow = false;
    showCheckoutState("loading");
    // Con saldo a favor el cliente elige: usar su saldo o pagar todo con Yape (guardo mi saldo).
    try {
      const q = await api("/renewals/credit?platform=" + encodeURIComponent(platform));
      if (q && Number(q.balance) > 0 && Number(q.base) > 0) {
        storeCreditTotal = Number(q.balance);
        openCreditChoice({ platformLabel: platform }, Number(q.base), { platform, clientEmail, clientPassword, target });
        return;
      }
    } catch { /* sin saldo o sin respuesta: sigue con el pago normal */ }
    return runRenewalOrder({ platform, clientEmail, clientPassword, target }, undefined);
  }

  async function runRenewalOrder({ platform, clientEmail, clientPassword, target }, useCredit) {
    const modal = document.getElementById("checkout-modal");
    modal.hidden = false;
    showCheckoutState("loading");

    try {
      const body = { phone: currentPhone, platform, clientEmail, clientPassword, accountEmail: target && target.email, profileName: target && target.profileName };
      if (useCredit !== undefined) body.useCredit = useCredit;
      const order = await api("/renewals/checkout", { method: "POST", body });
      // Pagada entera con saldo: sin QR ni Yape; el servidor ya descontó y aplicó la renovación.
      if (order.paidWithCredit) {
        storeCredit = Math.max(0, storeCredit - (Number(order.creditUsed) || 0));
        document.getElementById("checkout-reserved").classList.add("is-paid");
        document.getElementById("checkout-reserved-icon").textContent = "✓";
        document.getElementById("checkout-reserved-title").textContent = order.processing ? "Renovación en proceso" : "¡Renovación pagada con tu saldo!";
        document.getElementById("checkout-reserved-text").innerHTML = order.processing
          ? "Tu pago con saldo se está procesando. En unos segundos se suman los días a tu cuenta; te avisamos por la campanita 🔔 y por correo."
          : "Pagaste con tu saldo a favor. Tu cuenta de <b>" + escapeHtml(platform) + "</b> ya se está renovando: los días se suman a la misma cuenta. Te avisamos por la campanita 🔔 y por correo.";
        document.getElementById("checkout-reserved-order").hidden = false;
        document.getElementById("checkout-reserved-amount").textContent = platform + " · S/ " + Number(order.creditUsed || 0).toFixed(2) + " con saldo";
        showCheckoutState("reserved");
        return;
      }
      // Meta: ventana de pago de la renovación (la venta se avisa al confirmarse).
      const metaData = order.meta && { content_ids: order.meta.contentIds, content_type: "product", value: Number(order.amount), currency: "PEN" };
      if (metaData) metaTrack("InitiateCheckout", metaData);
      await ensureYapeInfo();
      showCreditNote(order.creditUsed, order.amount, useCredit === false);

      document.getElementById("checkout-amount").textContent = "S/ " + order.amount;
      document.getElementById("checkout-amount-copy").dataset.copy = order.amount;
      const qrImg = document.getElementById("checkout-qr");
      if (cachedYapeQr) { qrImg.src = cachedYapeQr; qrImg.hidden = false; } else { qrImg.hidden = true; }
      renderInfoRows(document.getElementById("checkout-instructions"), cachedYapeText);

      // La renovación se confirma sola cuando el bot detecta el pago de Yape
      // y suma los días a ESTA cuenta (la que eligió en Mis cuentas).
      document.getElementById("checkout-waiting-text").textContent =
        "Apenas llegue tu pago se suman los días a esta cuenta" + (target && target.email ? " (" + target.email + ")" : "") + ". Te avisamos por la campanita 🔔 y por correo.";

      showCheckoutState("ready");
      stopPolling();
      armPayExpiry({
        expiresInMs: order.expiresInMs, amount: order.amount, check: orderPayCheck(order.orderName),
        restart: () => runRenewalOrder({ platform, clientEmail, clientPassword, target }, useCredit),
        onPaid() {
          if (metaData) metaTrack("Purchase", metaData, order.meta.eventId);
          document.getElementById("checkout-waiting-text").textContent = "¡Pago recibido! Se están sumando los días a tu cuenta. Te avisamos por la campanita 🔔";
        },
      });
    } catch (err) {
      if (err.isBusinessError) {
        document.getElementById("checkout-error-text").textContent = err.message;
        showCheckoutState("error");
      } else {
        // Igual que en startCheckout: no llegó la respuesta, pero la
        // renovación puede haberse registrado igual del otro lado.
        showCheckoutReserved({ platformLabel: platform, amount: null });
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CHECKOUT — reserva el monto, muestra el QR, espera el pago
  // ─────────────────────────────────────────────────────────────

  let pollTimer  = null;
  let pollExpiry = null;
  let cachedYapeQr = null;
  let cachedYapeText = "";

  function showCheckoutState(state) {
    ["loading", "choose", "guest", "ready", "expired", "reserved", "success", "error"].forEach(s => {
      document.getElementById("checkout-" + s).hidden = s !== state;
    });
    document.getElementById("guest-to").hidden = true; // solo en la compra sin sesión
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    stopPayWatch();
  }

  // ── Vencimiento del monto Yape ──
  // El servidor manda cuánto le queda al monto (5 min). Se cuenta en pantalla;
  // al llegar a 0 (o al volver a abrir la pestaña) se confirma con el servidor:
  // si el pago llegó justo antes gana el pago; si no, «Pago cancelado por
  // tiempo de espera» y un botón para reiniciar con un monto nuevo.
  let payWatch = null;
  let payRestartFn = null;
  function stopPayWatch() {
    if (payWatch) payWatch.stop();
    payWatch = null;
    const c = document.getElementById("checkout-countdown");
    if (c) c.hidden = true;
  }
  function showPayExpired(amount) {
    stopPayWatch();
    document.getElementById("checkout-expired-amount").textContent = "S/ " + amount;
    showCheckoutState("expired");
  }
  // opts: { expiresInMs, amount, check(), onPaid(), restart() }
  function armPayExpiry(opts) {
    stopPayWatch();
    payRestartFn = opts.restart || null;
    const box = document.getElementById("checkout-countdown");
    const left = document.getElementById("checkout-left");
    if (!window.PayExpiry || !(Number(opts.expiresInMs) > 0)) { box.hidden = true; return; }
    box.hidden = false;
    payWatch = window.PayExpiry.watch({
      expiresInMs: opts.expiresInMs,
      onTick(ms) {
        left.textContent = window.PayExpiry.fmt(ms);
        box.classList.toggle("is-low", ms <= 60_000);
      },
      check: opts.check,
      onPaid() {
        payWatch = null; box.hidden = true;
        document.getElementById("checkout-waiting-text").textContent = "¡Pago recibido! Entregando tu cuenta…";
        if (opts.onPaid) opts.onPaid();
      },
      onExpired() { showPayExpired(opts.amount); },
    });
  }
  // Pedido de la cuenta con sesión: el servidor responde si ya pagó o si el monto venció.
  function orderPayCheck(orderName) {
    return async () => {
      const r = await api("/orders/" + encodeURIComponent(orderName) + "/status");
      return { paid: !!r.paid, expired: !!r.payExpired, expiresInMs: r.expiresInMs };
    };
  }

  async function ensureYapeInfo() {
    if (cachedYapeQr !== null) return;
    try {
      const { methods } = await api("/payment-methods");
      const yape = (methods || []).find(m => m.name.toLowerCase().includes("yape"));
      cachedYapeQr   = yape && yape.imageUrl ? yape.imageUrl : "";
      cachedYapeText = yape ? yape.description : "";
    } catch {
      cachedYapeQr = "";
    }
  }

  let paidWithCreditFlow = false;
  // Con saldo a favor y un producto suelto, primero el cliente ELIGE: usar su saldo
  // o pagar todo con Yape. El monto final lo calcula siempre el servidor.
  let creditChoiceArgs = null;
  async function startCheckout(args) {
    const { kind, price, isReserve } = args;
    const modal = document.getElementById("checkout-modal");
    modal.hidden = false;
    paidWithCreditFlow = false;
    const base = parseFloat(String(price || "").replace(",", ".")) || 0;
    if (kind === "platform" && base > 0 && !isReserve) {
      await refreshStoreCredit();
      if (storeCreditTotal > 0) { openCreditChoice(args, base); return; }
    }
    return runCheckout(args, undefined);
  }

  function paintCreditChoice() {
    const a = creditChoiceArgs;
    if (!a) return;
    const useCredit = document.querySelector('input[name="choose-pay"]:checked').value === "credit";
    document.getElementById("choose-opt-credit").classList.toggle("is-on", useCredit);
    document.getElementById("choose-opt-yape").classList.toggle("is-on", !useCredit);
    const bal = storeCreditTotal, base = a.base;
    const full = bal + 0.001 >= base;
    const rest = Math.max(Math.round((base - bal) * 100) / 100, 1);
    const used = full ? base : Math.round((base - rest) * 100) / 100;
    const el = document.getElementById("choose-breakdown");
    const go = document.getElementById("choose-go");
    if (!useCredit) {
      el.innerHTML = `<div><span>Precio</span><b>S/ ${base.toFixed(2)}</b></div>
        <div class="credit-breakdown-tot"><span>Pagas por Yape</span><b>S/ ${base.toFixed(2)}</b></div>
        <div class="credit-used-line">Tu saldo queda intacto: S/ ${bal.toFixed(2)}</div>`;
      go.textContent = "Continuar al Yape (S/ " + base.toFixed(2) + ")";
    } else if (full) {
      el.innerHTML = `<div><span>Precio</span><b>S/ ${base.toFixed(2)}</b></div>
        <div class="credit-breakdown-used"><span>🥭 Tu saldo</span><b>− S/ ${base.toFixed(2)}</b></div>
        <div class="credit-breakdown-tot"><span>No pagas nada</span><b>S/ 0.00</b></div>
        <div class="credit-used-line">Se paga completo con tu saldo</div>`;
      go.textContent = "Pagar con mi saldo";
    } else {
      el.innerHTML = `<div><span>Precio</span><b>S/ ${base.toFixed(2)}</b></div>
        <div class="credit-breakdown-used"><span>🥭 Tu saldo</span><b>− S/ ${used.toFixed(2)}</b></div>
        <div class="credit-breakdown-tot"><span>Pagas por Yape</span><b>S/ ${rest.toFixed(2)}</b></div>`;
      go.textContent = "Continuar al Yape (S/ " + rest.toFixed(2) + ")";
    }
  }

  function openCreditChoice(args, base, renewal) {
    creditChoiceArgs = { args, base, renewal };
    document.getElementById("choose-balance").textContent = "S/ " + storeCreditTotal.toFixed(2);
    document.getElementById("choose-product").textContent = args.platformLabel || "";
    document.querySelector('input[name="choose-pay"][value="credit"]').checked = true;
    paintCreditChoice();
    showCheckoutState("choose");
  }

  document.querySelectorAll('input[name="choose-pay"]').forEach(r => r.addEventListener("change", paintCreditChoice));
  document.getElementById("choose-go").addEventListener("click", () => {
    const a = creditChoiceArgs;
    if (!a) return;
    const useCredit = document.querySelector('input[name="choose-pay"]:checked').value === "credit";
    creditChoiceArgs = null;
    if (a.renewal) { runRenewalOrder(a.renewal, useCredit); return; }
    runCheckout(a.args, useCredit);
  });

  async function runCheckout({ kind, id, clientEmail, clientPassword, months, isReserve, platformLabel }, useCredit) {
    const modal = document.getElementById("checkout-modal");
    modal.hidden = false;
    paidWithCreditFlow = false;
    const lp0 = document.querySelector("#checkout-loading p");
    if (lp0) lp0.textContent = "Preparando tu orden…";
    showCheckoutState("loading");

    let targetNewAccounts = 1;
    if (kind === "combo") {
      const combo = cachedCombos.find(c => c.id === id);
      targetNewAccounts = combo ? combo.items.length : 1;
    }

    let beforeAccounts = cachedDashboard;
    try {
      beforeAccounts = cachedDashboard.length ? cachedDashboard : (await api("/dashboard")).accounts || [];
      const body = kind === "combo" ? { comboId: id } : { platform: id, clientEmail, clientPassword, months };
      if (activeSaleCode) body.saleLink = activeSaleCode;
      if (useCredit !== undefined && kind !== "combo") body.useCredit = useCredit;
      const order = await api("/checkout", { method: "POST", body });
      activeSaleCode = null;
      adBeginCheckout(kind === "combo" ? "combo-" + id : id, platformLabel || id, order.amount, order.orderName, order.meta);

      // Pagado entero con saldo: sin QR ni Yape. El servidor ya descontó y entregó.
      if (order.paidWithCredit) {
        storeCredit = Math.max(0, storeCredit - (Number(order.creditUsed) || 0));
        paidWithCreditFlow = true;
        const fresh = (await api("/dashboard")).accounts || [];
        cachedDashboard = fresh;
        if (fresh.length >= beforeAccounts.length + targetNewAccounts) {
          showCheckoutSuccess(diffNewAccounts(beforeAccounts, fresh));
        } else {
          const lp = document.querySelector("#checkout-loading p");
          if (lp) lp.textContent = "Pagado con tu saldo. Entregando tu cuenta…";
          startPolling(beforeAccounts, targetNewAccounts, null);
        }
        return;
      }

      await ensureYapeInfo();

      document.getElementById("checkout-amount").textContent = "S/ " + order.amount;
      document.getElementById("checkout-amount-copy").dataset.copy = order.amount;
      showCreditNote(order.creditUsed, order.amount, useCredit === false);
      const qrImg = document.getElementById("checkout-qr");
      if (cachedYapeQr) { qrImg.src = cachedYapeQr; qrImg.hidden = false; } else { qrImg.hidden = true; }
      renderInfoRows(document.getElementById("checkout-instructions"), cachedYapeText);
      document.getElementById("checkout-waiting-text").textContent = "Esperando tu pago…";

      showCheckoutState("ready");
      startPolling(beforeAccounts, targetNewAccounts, isReserve ? { platformLabel: platformLabel || id, amount: order.amount, orderName: order.orderName } : null);
      armPayExpiry({
        expiresInMs: order.expiresInMs, amount: order.amount, check: orderPayCheck(order.orderName),
        restart: () => runCheckout({ kind, id, clientEmail, clientPassword, months, isReserve, platformLabel }, useCredit),
      });
    } catch (err) {
      if (err.isBusinessError) {
        document.getElementById("checkout-error-text").textContent = err.message;
        showCheckoutState("error");
      } else {
        const reserveInfo = { platformLabel: platformLabel || id, amount: null };
        showCheckoutReserved(reserveInfo);
        startPolling(beforeAccounts, targetNewAccounts, reserveInfo);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // COMPRA EN 1 PASO — sin cuenta, solo con correo. Misma ventana de pago:
  // correo → «Pagar» → QR de Yape → cuenta en pantalla y en el correo.
  // El servidor decide el precio y qué hacer con el correo (cliente nuevo o
  // existente); acá solo se pide el correo y se espera el pago.
  // ─────────────────────────────────────────────────────────────

  const { used: usedEmails, remember: rememberEmail, forget: forgetEmail } = window.Correos;
  function paintUsedEmails() {
    document.getElementById("guest-usados").innerHTML = usedEmails().map(e => `<div><button type="button" data-usar="${escapeHtml(e)}"><span><small>Usado antes</small>${escapeHtml(e)}</span><i>Usar</i></button><button type="button" class="es-olvida" data-olvida="${escapeHtml(e)}" aria-label="Quitar ${escapeHtml(e)}">✕</button></div>`).join("");
  }
  let guestCtx = null;       // { kind: platform|combo|armado, id, platforms, months, clientEmail, clientPassword, expected, platformLabel, price, image }
  let guestTypoAsked = false;

  const guestTypoFix = window.Correos.fix;

  function paintGuestConfirm() {
    const input = document.getElementById("guest-email");
    const v = input.value.trim().replace(/\s+/g, "");
    const fixBtn = document.getElementById("guest-fix");
    const ok = isValidEmail(v);
    const fix = ok ? guestTypoFix(v) : "";
    // Debajo: corregir el error, completar «@gmail.com» o la frase de siempre.
    const doms = !fix && !ok && !!v && (!v.includes("@") || v.endsWith("@"));
    fixBtn.hidden = !fix;
    document.getElementById("guest-doms").hidden = !doms;
    const used = !v && !!document.getElementById("guest-usados").children.length;
    document.getElementById("guest-usados").hidden = !used;
    document.getElementById("guest-help").hidden = !!fix || doms || used;
    if (fix) { fixBtn.dataset.fix = fix; fixBtn.innerHTML = "<span>¿Es <b>" + escapeHtml(fix) + "</b>?</span><i>Corregir</i>"; }
    paintEsField(input, ok && !fix);
    guestTypoAsked = false;
  }

  function startGuestCheckout(ctx) {
    guestCtx = ctx;
    stopPolling();
    paidWithCreditFlow = false;
    document.getElementById("checkout-modal").hidden = false;
    document.getElementById("guest-product").innerHTML = buyLineHtml({ label: ctx.platformLabel, price: ctx.price, image: ctx.image });
    document.getElementById("guest-pay").textContent = ctx.price ? "Pagar S/ " + ctx.price : "Pagar";
    setFormError("guest-error", "");
    const input = document.getElementById("guest-email");
    paintUsedEmails();
    input.value = ctx.clientEmail || ""; // si ya escribió el correo a activar, no lo repite
    paintGuestConfirm();
    showCheckoutState("guest");
    setTimeout(() => { if (!document.getElementById("checkout-guest").hidden && document.getElementById("guest-usados").hidden && !input.value) input.focus(); }, 80);
  }

  async function submitGuestCheckout() {
    if (!guestCtx) return;
    const input = document.getElementById("guest-email");
    const email = input.value.trim().replace(/\s+/g, "");
    if (!isValidEmail(email)) { setFormError("guest-error", "Escribe tu correo para enviarte tu cuenta."); input.focus(); return; }
    const fix = guestTypoFix(email);
    if (fix && !guestTypoAsked) {
      guestTypoAsked = true;
      setFormError("guest-error", "Toca «Corregir». Si está bien escrito, toca «Pagar» otra vez.");
      return;
    }
    setFormError("guest-error", "");
    const btn = document.getElementById("guest-pay");
    btn.disabled = true;
    const { kind, id, platforms, plan, months, clientEmail, clientPassword, expected, platformLabel } = guestCtx;
    const lp0 = document.querySelector("#checkout-loading p");
    if (lp0) lp0.textContent = "Preparando tu orden…";
    showCheckoutState("loading");
    try {
      const body = { email, clientEmail, clientPassword, ...(kind === "combo" ? { comboId: id } : kind === "armado" ? { customComboPlatforms: platforms, ...plan } : { platform: id, months }) };
      const order = await api("/guest/checkout", { method: "POST", body });
      rememberEmail(email);
      adBeginCheckout(kind === "platform" ? id : "combo-" + id, platformLabel || id, order.amount, order.gid, order.meta);
      await ensureYapeInfo();
      document.getElementById("checkout-amount").textContent = "S/ " + order.amount;
      document.getElementById("checkout-amount-copy").dataset.copy = order.amount;
      showCreditNote(0, order.amount);
      const qrImg = document.getElementById("checkout-qr");
      if (cachedYapeQr) { qrImg.src = cachedYapeQr; qrImg.hidden = false; } else { qrImg.hidden = true; }
      renderInfoRows(document.getElementById("checkout-instructions"), cachedYapeText);
      document.getElementById("checkout-waiting-text").textContent = "Esperando tu pago…";
      showCheckoutState("ready");
      if (kind !== "platform" || !clientEmail) { // CANVA y similares se activan en otro correo: ahí ya se ve
        document.getElementById("guest-to-mail").textContent = email;
        document.getElementById("guest-to").hidden = false;
      }
      startGuestPolling({ gid: order.gid, token: order.token, email, expected, manualEmail: kind === "platform" ? clientEmail : "", platformLabel: platformLabel || id });
      armPayExpiry({
        expiresInMs: order.expiresInMs, amount: order.amount,
        check: async () => {
          const r = await api("/guest/status", { method: "POST", body: { gid: order.gid, token: order.token } });
          return { paid: !!r.paid, expired: !!r.payExpired, expiresInMs: r.expiresInMs };
        },
        restart: () => { guestTypoAsked = true; return submitGuestCheckout(); },
      });
    } catch (err) {
      const d = err.data || {};
      if (d.hasSession || d.needLogin) {
        // Ya tiene sesión (o el producto pide cuenta): se sigue por el camino de siempre.
        closeCheckout();
        if (d.hasSession) { try { await onAuthenticated(); } catch { /* nada */ } }
        else guestLoginAndBuy(guestCtx);
        return;
      }
      if (err.isBusinessError) {
        setFormError("guest-error", err.message);
        showCheckoutState("guest");
      } else {
        // Sin respuesta: el pedido pudo crearse. Se avisa tranquilo y se deja reintentar.
        setFormError("guest-error", "No pudimos confirmar tu pedido. Revisa tu conexión y toca «Pagar» otra vez.");
        showCheckoutState("guest");
      }
    } finally {
      btn.disabled = false;
    }
  }

  // «Ya tengo cuenta»: el camino de siempre (inicia sesión y retoma esta misma compra).
  function guestLoginAndBuy(ctx) {
    requireAuth(() => withEmail(() => ctx.kind === "armado" ? startCustomComboCheckout(ctx.platforms, ctx.clientEmail, ctx.clientPassword, ctx.plan)
      : startCheckout({ kind: ctx.kind, id: ctx.id, months: ctx.months, clientEmail: ctx.clientEmail, clientPassword: ctx.clientPassword, isReserve: false, platformLabel: ctx.platformLabel, price: ctx.price })),
      { label: ctx.platformLabel, price: ctx.price, image: ctx.image });
  }

  function startGuestPolling(info) {
    stopPolling();
    pollExpiry = Date.now() + POLL_TIMEOUT_MS;
    const generation = ++pollGeneration;
    let paidAt = 0;
    let busy = false;
    pollTimer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await api("/guest/status", { method: "POST", body: { gid: info.gid, token: info.token } });
        if (generation !== pollGeneration || !pollTimer) return;
        if (r.paid) {
          if (!paidAt) paidAt = Date.now();
          if ((r.accounts || []).length >= (info.expected || 1) || Date.now() - paidAt > 45_000) {
            stopPolling();
            showGuestSuccess(r, info);
            return;
          }
          document.getElementById("checkout-waiting-text").textContent = "¡Pago recibido! Entregando tu cuenta…";
        } else if (Date.now() > pollExpiry) {
          document.getElementById("checkout-waiting-text").textContent = "Seguimos esperando tu pago…";
        }
      } catch (err) {
        if (err.data && err.data.expired) { stopPolling(); closeCheckout(); }
        /* red momentánea: sigue intentando */
      } finally { busy = false; }
    }, POLL_MS);
  }

  async function showGuestSuccess(r, info) {
    // Correo nuevo: el servidor dejó la sesión iniciada en este navegador (correo sin verificar todavía).
    if (r.loggedIn && !isAuthenticated) { try { await onAuthenticated(true); } catch { /* la compra ya está hecha */ } }
    const accounts = r.accounts || [];
    showCheckoutSuccess(accounts);
    const sp = document.querySelector("#checkout-success .checkout-success-header p");
    if (sp) sp.textContent = accounts.length ? "Copia tus datos — también te los enviamos por correo" : "Tu pago está confirmado";
    const sent = document.getElementById("guest-sent");
    sent.hidden = false;
    sent.innerHTML = r.existing
      ? "Listo, te enviamos tu cuenta a <b>" + escapeHtml(info.email) + "</b>. Inicia sesión para verla en «Mis cuentas»."
      : "Te enviamos tu cuenta a <b>" + escapeHtml(info.email) + "</b>. Ya quedaste dentro: la tienes en «Mis cuentas».";
    if (info.manualEmail) sent.innerHTML = "Recibimos tu pago. Activamos tu producto en <b>" + escapeHtml(info.manualEmail) + "</b>.";
    // Si el correo no existe, el rebote llega en segundos: se revisa seguido para que lo corrija ahí mismo.
    if (r.loggedIn) [6, 12, 20, 35, 60, 100].forEach(s => setTimeout(() => { if (isAuthenticated) refreshEmailStatus(); }, s * 1000));
    if (!accounts.length) {
      document.getElementById("checkout-success-accounts").innerHTML =
        '<p class="muted">Tu cuenta llegará a tu correo en unos minutos. Si no la ves, revisa spam o escríbenos desde Soporte.</p>';
    }
  }

  // Identifica una cuenta sin depender de un id (la API no devuelve uno) —
  // la combinación plataforma+correo+perfil+vencimiento es única por fila.
  function accountKey(a) {
    return [a.platform, a.email, a.profileName, a.expiresAt].join("|");
  }

  function diffNewAccounts(before, after) {
    const beforeKeys = new Set(before.map(accountKey));
    return after.filter(a => !beforeKeys.has(accountKey(a)));
  }

  // Pantalla de reserva — dos casos, nunca «¡Reservado!» a ciegas:
  //  · paid: el servidor confirmó el pago de ESTA orden (GET
  //    /orders/:orderName/status) → «¡Pago aprobado!», con el look verde de
  //    éxito. La cuenta llega sola apenas se suba stock.
  //  · si no (reserveInfo.amount === null: la respuesta del checkout se
  //    perdió/tardó) → mensaje neutro «Procesando tu pedido».
  function showCheckoutReserved(reserveInfo, paid) {
    const isPaid = !!paid && reserveInfo.amount !== null;
    if (isPaid) adPurchaseDone();
    document.getElementById("checkout-reserved").classList.toggle("is-paid", isPaid);
    document.getElementById("checkout-reserved-icon").textContent = isPaid ? "✓" : "⏳";
    document.getElementById("checkout-reserved-title").textContent = isPaid ? "¡Pago aprobado!" : "Procesando tu pedido";
    document.getElementById("checkout-reserved-text").innerHTML = isPaid
      ? "Tu reserva está hecha. Estamos terminando de subir el stock: tu cuenta aparecerá sola en «Mis cuentas» y te avisaremos con la campanita."
      : `Tu pedido de <b>${escapeHtml(reserveInfo.platformLabel)}</b> se está procesando — puede tardar unos segundos más de lo normal. ` +
        `Si el pago ya se realizó, tu cuenta va a aparecer sola en "Mis cuentas" y te vamos a notificar. No necesitas hacer nada más 😊`;
    document.getElementById("checkout-reserved-order").hidden = reserveInfo.amount === null;
    if (reserveInfo.amount !== null) {
      document.getElementById("checkout-reserved-amount").textContent =
        reserveInfo.platformLabel + " · S/ " + reserveInfo.amount;
    }
    showCheckoutState("reserved");
  }

  // reserveInfo (pedido sin stock, con su orderName): mientras el pago no
  // esté confirmado se queda en «Esperando tu pago…»; en cuanto el servidor
  // confirma el pago de esa orden pasa a «¡Pago aprobado!». El polling de
  // cuentas sigue en segundo plano: apenas llegue la cuenta, «¡Listo!».
  let pollGeneration = 0;
  function startPolling(beforeAccounts, targetNewAccounts, reserveInfo) {
    stopPolling();
    pollExpiry = Date.now() + POLL_TIMEOUT_MS;
    const generation = ++pollGeneration;
    let paidShown = false;

    pollTimer = setInterval(async () => {
      try {
        const { accounts } = await api("/dashboard");
        if (generation !== pollGeneration || !pollTimer) return;
        cachedDashboard = accounts || [];
        if (cachedDashboard.length >= beforeAccounts.length + targetNewAccounts) {
          stopPolling();
          showCheckoutSuccess(diffNewAccounts(beforeAccounts, cachedDashboard));
          return;
        }
      } catch { /* red momentánea — sigue intentando */ }

      if (reserveInfo && reserveInfo.orderName && !paidShown) {
        try {
          const { paid } = await api("/orders/" + encodeURIComponent(reserveInfo.orderName) + "/status");
          if (paid && generation === pollGeneration && pollTimer) {
            paidShown = true;
            showCheckoutReserved(reserveInfo, true);
          }
        } catch { /* sin respuesta: se vuelve a preguntar en el próximo turno */ }
      }

      if (Date.now() > pollExpiry && !paidShown) {
        document.getElementById("checkout-waiting-text").textContent = "Seguimos esperando tu pago…";
      }
    }, POLL_MS);
  }

  function successAccountHtml(a, idx) {
    // La ventana de renovación es el día antes de vencer — ahí el corte
    // automático (ver access.service.ts) alcanza a sumar los 30 días. El
    // mismo día de vencer (o ya vencida) ya no da tiempo: se ofrece
    // comprar una cuenta nueva en vez de dejar pagar una renovación que no
    // se va a aplicar.
    const hasDays = a.daysLeft !== null && a.daysLeft !== undefined;
    const dueSoon = hasDays && a.daysLeft <= 1;
    const expired = hasDays && a.daysLeft < 0; // el mismo día que vence aún se puede (los días se suman al instante)
    const nonRenewable = isNonRenewablePlatform(a.platform);
    const forced = forceRenewKey && forceRenewKey === (String(a.platform) + "|" + String(a.email)).toLowerCase();
    const renewOpen = hasDays && (a.daysLeft <= RENEW_WINDOW_DAYS || forced);
    // Cuenta de un combo: no se renueva sola. El combo completo se renueva
    // el día que vence (compra nueva del mismo combo, credenciales nuevas).
    const combo = a.combo && Array.isArray(a.combo.platforms) && a.combo.platforms.length > 1 ? a.combo : null;
    // Algún producto vence hoy o ya venció → se renueva el combo completo.
    // Ya pagó la renovación (falta activarla): no se le ofrece pagar otra vez.
    const comboPaid = !!combo && !!(combo.renew && combo.renew.paid);
    const comboPrice = combo && combo.renew && combo.renew.price;
    const comboToday = !!combo && !comboPaid && combo.daysLeft !== null && combo.daysLeft <= 0;
    const comboSoon = !!combo && !comboPaid && !comboToday && combo.daysLeft !== null && combo.daysLeft > 0 && combo.daysLeft <= RENEW_WINDOW_DAYS;
    const comboLabels = combo ? combo.platforms.map(p => escapeHtml(p) + (Array.isArray(combo.expired) && combo.expired.includes(String(p).trim().toUpperCase()) ? " (vencido)" : "")) : [];
    const canRenew = !combo && renewOpen && !expired && !nonRenewable;
    const needsNewAccount = !combo && dueSoon && (expired || nonRenewable);
    const needsCanvaEmail = canRenew && isManualActivationPlatform(a.platform);
    const needsRenewPassword = canRenew && requiresPasswordPlatform(a.platform);
    // Siempre visible — antes solo se mostraba el vencimiento cuando faltaba
    // 1 día o menos (dentro del cuadro de Renovar), así que una cuenta recién
    // comprada no mostraba en ningún lado cuánto tiempo le quedaba.
    const expiryLabel = a.daysLeft !== null && a.daysLeft !== undefined
      ? renewalStatusText(a.daysLeft)
      : (a.expiresAt ? "Vence: " + a.expiresAt : "");
    // Franja del header en color — naranja normal, o rojo/naranja "urgente"
    // cuando ya se puede renovar (mismo umbral que canRenew), para que el
    // estado se note de un vistazo sin tener que leer el texto.
    const headClass = hasDays && a.daysLeft <= 3 ? "urgent" : "ok";
    // Con un reporte abierto la tarjeta va en rojo y dice en qué va.
    const sup = a.support ? (a.support.status === "seen" ? "En revisión" : "Enviado") : "";
    return `
      <div class="success-account-card${a.support ? " in-support" : ""}" data-platform="${escapeHtml(a.platform)}" data-email="${escapeHtml(a.email)}">
        <div class="success-account-head ${headClass}">
          ${platformChip(a.platform, "sm")}
          <span class="success-account-platform">${escapeHtml(a.platform)}</span>
          ${expiryLabel ? `<span class="success-account-expiry-pill">${escapeHtml(expiryLabel)}</span>` : ""}
          <div class="success-account-actions">
            <button class="btn-secondary btn-sm success-copy-btn" data-idx="${idx}" type="button">📋 Copiar</button>
          </div>
        </div>
        ${combo ? `<div class="success-account-combo">🎁 <b>Parte de tu combo:</b> ${comboLabels.join(" + ")}</div>` : ""}
        ${a.support ? `<div class="success-account-support">🛠 En soporte · ${sup} — ${escapeHtml(a.support.problem || "")}<button type="button" class="success-support-go">Ver reporte</button></div>` : ""}
        <div class="success-account-body">
          ${expiryLabel ? `<div class="success-account-expiry">${escapeHtml(expiryLabel)}</div>` : ""}
          <div class="success-account-row"><b>Correo:</b> <span class="success-account-value">${escapeHtml(a.email)}</span></div>
          <div class="success-account-row"><b>Contraseña:</b> <span class="success-account-value">${escapeHtml(a.password)}</span></div>
          ${a.profileName ? `<div class="success-account-row"><b>Perfil:</b> <span class="success-account-value">${escapeHtml(a.profileName)}</span></div>` : ""}
          ${a.pin ? `<div class="success-account-row"><b>PIN del perfil:</b> <span class="success-account-value">🔐 ${escapeHtml(a.pin)}</span></div>` : ""}
          ${a.link ? `<div class="success-account-row"><b>Código:</b> <a class="success-account-link" href="${escapeHtml(a.link)}" target="_blank" rel="noopener">Abrir enlace ↗</a></div>` : ""}
          ${needsNewAccount && nonRenewable ? `
            <div class="success-account-renew-box">
              <span class="badge-no-renewable">🚫 No Renovable</span>
            </div>
          ` : ""}
          ${needsNewAccount && !nonRenewable ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">${expired ? "Esta cuenta ya venció." : "Esta cuenta vence hoy."} Ya no se puede renovar el mismo día — compra una cuenta nueva.</p>
              <button class="btn-primary btn-sm success-newaccount-btn" type="button">Comprar cuenta nueva</button>
            </div>
          ` : ""}
          ${comboToday ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">${combo.daysLeft < 0 || (combo.expired && combo.expired.length) ? "Tu combo tiene productos vencidos." : "Hoy vence tu combo."} Renuévalo y te damos <b>credenciales nuevas</b> de todo el combo (${combo.platforms.map(escapeHtml).join(" + ")}).</p>
              <button class="btn-primary btn-sm success-renew-combo-btn" data-idx="${idx}" type="button">🎁 Renovar combo</button>
            </div>
          ` : ""}
          ${comboPaid ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">✅ <b>Ya renovaste este combo.</b> Si algún producto aún no muestra su nueva fecha, lo estamos activando y te avisamos.</p>
            </div>
          ` : ""}
          ${comboSoon && comboPrice ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">Renueva tu combo completo por <b>S/ ${escapeHtml(comboPrice)}</b>: cada producto suma 30 días y <b>no pierdes ningún día</b>. También puedes quitar o cambiar productos.${combo.platforms.some(p => /spotify/i.test(p)) ? " Tu Spotify sigue siendo el mismo." : ""}</p>
              <button class="btn-primary btn-sm success-renew-combo-early-btn" data-idx="${idx}" type="button">🎁 Renovar combo</button>
            </div>
          ` : ""}
          ${comboSoon && !comboPrice ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">Este combo se renueva completo <b>el día que vence</b>: ese día te aparece «Renovar combo» y recibes credenciales nuevas.</p>
            </div>
          ` : ""}
          ${canRenew ? `
            <div class="success-account-renew-box">
              <p class="muted" style="margin:0;">Ya puedes renovar: los 30 días se suman a tu fecha actual, no pierdes ningún día.</p>
              ${needsCanvaEmail ? `
                <input type="email" class="renewal-canva-email-input" data-idx="${idx}" placeholder="Correo para activar ${escapeHtml(a.platform)}">
                <p class="form-error renewal-canva-email-error" data-idx="${idx}" hidden></p>
              ` : ""}
              ${needsRenewPassword ? `
                <input type="password" class="renewal-canva-password-input" data-idx="${idx}" placeholder="Contraseña de esa cuenta">
                <p class="form-error renewal-canva-password-error" data-idx="${idx}" hidden></p>
              ` : ""}
              <button class="btn-primary btn-sm success-renew-btn" data-idx="${idx}" type="button">Renovar</button>
            </div>
          ` : ""}
        </div>
      </div>`;
  }

  function initDashboardRenewals() {
    document.getElementById("dashboard-active-list").addEventListener("click", (e) => {
      if (e.target.closest(".success-newaccount-btn")) {
        switchPage("catalog");
        return;
      }
      if (e.target.closest(".success-support-go")) {
        switchPage("support");
        return;
      }

      const earlyBtn = e.target.closest(".success-renew-combo-early-btn");
      if (earlyBtn) {
        const acc = cachedDashboard[Number(earlyBtn.dataset.idx)];
        if (!acc || !acc.combo) return;
        withEmail(() => MangoComboRenew.open({
          combo: acc.combo, chip: p => platformChip(p, "sm"), api,
          days: p => { const x = cachedDashboard.find(d => d.combo && d.combo.key === acc.combo.key && d.platform === p); return x ? x.daysLeft : null; },
          products: cachedProducts.filter(p => !isOutOfStock(p, "platform") && !isManualActivationPlatform(p.platform)).map(p => ({ platform: p.platform, title: p.title, price: effPrice(p) })),
        }));
        return;
      }
      const comboBtn = e.target.closest(".success-renew-combo-btn");
      if (comboBtn) {
        const acc = cachedDashboard[Number(comboBtn.dataset.idx)];
        if (!acc || !acc.combo) return;
        const platforms = [...new Set(acc.combo.platforms.map(p => String(p).trim().toUpperCase()))];
        renewComboNew(platforms);
        return;
      }
      const btn = e.target.closest(".success-renew-btn");
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      const acc = cachedDashboard[idx];
      if (!acc) return;

      let clientEmail;
      let clientPassword;
      if (isManualActivationPlatform(acc.platform)) {
        const input   = document.querySelector(`.renewal-canva-email-input[data-idx="${idx}"]`);
        const errorEl = document.querySelector(`.renewal-canva-email-error[data-idx="${idx}"]`);
        clientEmail = input.value.trim();
        if (!isValidEmail(clientEmail)) {
          errorEl.textContent = "Escribe un correo válido para activar " + acc.platform + ".";
          errorEl.hidden = false;
          return;
        }
        errorEl.hidden = true;
      }
      if (requiresPasswordPlatform(acc.platform)) {
        const input   = document.querySelector(`.renewal-canva-password-input[data-idx="${idx}"]`);
        const errorEl = document.querySelector(`.renewal-canva-password-error[data-idx="${idx}"]`);
        clientPassword = input.value;
        if (!clientPassword.trim()) {
          errorEl.textContent = "Escribe la contraseña de esa cuenta.";
          errorEl.hidden = false;
          return;
        }
        errorEl.hidden = true;
      }

      withEmail(() => startRenewalCheckout(acc.platform, clientEmail, clientPassword, { email: acc.email, profileName: acc.profileName }));
    });
  }

  function accountCopyText(a) {
    return `Manguitope — ${a.platform}\nCorreo: ${a.email}\nContraseña: ${a.password}` +
      (a.profileName ? `\nPerfil: ${a.profileName}` : "") +
      (a.pin ? `\nPIN: ${a.pin}` : "");
  }

  function wireSuccessCopyButtons(container, accounts) {
    container.querySelectorAll(".success-copy-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(accountCopyText(accounts[Number(btn.dataset.idx)]));
          const original = btn.textContent;
          btn.textContent = "✅ Copiado";
          setTimeout(() => { btn.textContent = original; }, 1800);
        } catch {
          alert("No se pudo copiar. Copia los datos manualmente.");
        }
      });
    });
  }

  function showCheckoutSuccess(newAccounts) {
    adPurchaseDone();
    const sh = document.querySelector("#checkout-success .checkout-success-header h2");
    const sp = document.querySelector("#checkout-success .checkout-success-header p");
    if (sh) sh.textContent = paidWithCreditFlow ? "¡Compra confirmada!" : "¡Listo!";
    if (sp) sp.textContent = (paidWithCreditFlow ? "Pagaste con tu saldo a favor. " : "") + "Copia tus datos — guárdalos, por si los necesitas después";
    paidWithCreditFlow = false;
    const gs = document.getElementById("guest-sent"); if (gs) gs.hidden = true;
    const container = document.getElementById("checkout-success-accounts");
    container.innerHTML = newAccounts.map(successAccountHtml).join("");
    wireSuccessCopyButtons(container, newAccounts);
    // «Ver códigos»: solo si alguna de sus cuentas tiene códigos (ej. Netflix
    // con código de inicio de sesión). Lleva directo a su sección Códigos.
    const codesBtn = document.getElementById("checkout-goto-codes");
    codesBtn.hidden = true;
    refreshCodesAvailability().then(has => { codesBtn.hidden = !has; }).catch(() => {});
    showCheckoutState("success");
  }

  document.getElementById("checkout-restart").addEventListener("click", () => {
    const fn = payRestartFn;
    stopPolling();
    if (fn) fn();
  });
  document.getElementById("checkout-expired-close").addEventListener("click", () => closeCheckout());

  function closeCheckout() {
    afterModalClose();
    stopPolling();
    document.getElementById("checkout-modal").hidden = true;
  }

  // ─────────────────────────────────────────────────────────────
  // CÓDIGOS — una tarjeta por cuenta con todo lo que llegó en las últimas
  // 24 h y el botón «Actualizar» (sin límite). La tarjeta la arma
  // js/codigos-lista.js, la misma del enlace liordark.com/mis-codigos.
  // ─────────────────────────────────────────────────────────────

  let hasCodesAccounts = false;

  async function refreshCodesAvailability() {
    try {
      const { accounts } = await api("/codes");
      hasCodesAccounts = !!(accounts && accounts.length);
    } catch { hasCodesAccounts = false; }
    document.getElementById("topbar-codes-btn").hidden = !hasCodesAccounts;
    saveHint({ codes: hasCodesAccounts });
    return hasCodesAccounts;
  }

  let codesKey = "";   // qué cuentas están pintadas (volver a la sección no parpadea)

  async function loadCodesAccounts() {
    const list  = document.getElementById("codes-list");
    const empty = document.getElementById("codes-empty");
    if (!list.children.length) list.innerHTML = `<div class="cl-skel" aria-hidden="true"></div><div class="cl-skel" aria-hidden="true"></div>`;
    try {
      const { accounts } = await api("/codes");
      const key = JSON.stringify(accounts || []);
      empty.hidden = !!(accounts && accounts.length);
      if (!accounts || !accounts.length) {
        list.textContent = ""; codesKey = "";
        empty.textContent = "Ninguna de tus cuentas activas tiene códigos disponibles.";
        return;
      }
      if (key === codesKey) { list.querySelectorAll(".cl").forEach(el => el.reload && el.reload()); return; }
      codesKey = key;
      list.textContent = "";
      for (const a of accounts) {
        const el = document.createElement("article");
        list.appendChild(el);
        window.CodigosLista.mount(el, a, {
          call: (path, method, body) => api("/codes/" + a.accountId + path, { method: method || "GET", body }),
        });
      }
    } catch (err) {
      list.textContent = ""; codesKey = "";
      empty.textContent = err.message;
      empty.hidden = false;
    }
  }

  // Si el hash cambia a #codigos o #soporte sin recargar la página.
  window.addEventListener("hashchange", () => {
    const linkPage = LINK_PAGES[location.hash];
    if (!linkPage || !isAuthenticated) return;
    history.replaceState(null, "", location.pathname + location.search);
    switchPage(linkPage);
  });

  function initCheckoutModal() {
    document.getElementById("checkout-close").addEventListener("click", closeCheckout);
    document.getElementById("guest-form").addEventListener("submit", (e) => { e.preventDefault(); submitGuestCheckout(); });
    document.getElementById("guest-email").addEventListener("input", paintGuestConfirm);
    document.getElementById("guest-usados").addEventListener("click", e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.olvida) { forgetEmail(b.dataset.olvida); paintUsedEmails(); paintGuestConfirm(); return; }
      document.getElementById("guest-email").value = b.dataset.usar;
      paintGuestConfirm();
      guestTypoAsked = true; // ya lo usó: no se le vuelve a preguntar si está bien escrito
      submitGuestCheckout();
    });
    document.getElementById("guest-doms").addEventListener("click", e => {
      const b = e.target.closest("button"), i = document.getElementById("guest-email");
      if (!b) return;
      i.value = i.value.trim().replace(/@$/, "") + b.textContent;
      paintGuestConfirm(); i.focus();
    });
    document.getElementById("guest-fix").addEventListener("click", () => {
      const f = document.getElementById("guest-fix").dataset.fix;
      if (f) { document.getElementById("guest-email").value = f; paintGuestConfirm(); setFormError("guest-error", ""); }
    });
    document.getElementById("guest-to-edit").addEventListener("click", () => {
      const mail = document.getElementById("guest-to-mail").textContent;
      startGuestCheckout(guestCtx);
      const i = document.getElementById("guest-email"); i.value = mail; paintGuestConfirm(); i.focus();
    });
    document.getElementById("guest-login").addEventListener("click", () => {
      const ctx = guestCtx; closeCheckout();
      if (ctx) guestLoginAndBuy(ctx); else openAuthModal();
    });
    document.getElementById("checkout-retry").addEventListener("click", closeCheckout);
    document.getElementById("checkout-goto-dashboard").addEventListener("click", closeCheckout);
    document.getElementById("checkout-goto-codes").addEventListener("click", () => {
      closeCheckout();
      switchPage("codes");
    });
    document.getElementById("checkout-reserved-goto-dashboard").addEventListener("click", () => {
      closeCheckout();
      switchPage("dashboard");
    });
    initYapeCopyButtons();
  }

  // ─────────────────────────────────────────────────────────────
  // SOPORTE — un solo canal: el chat con IA (soporte-chat.js). Esta sección
  // tiene el botón para abrirlo y «Mis reportes» (solo lectura, con sus
  // respuestas) para ver el estado de los reportes anteriores.
  // ─────────────────────────────────────────────────────────────

  const SUPPORT_STATUS = {
    pending:  { label: "Enviado",     cls: "pending" },
    seen:     { label: "En revisión", cls: "seen" },
    attended: { label: "Resuelto",    cls: "done" },
  };

  function spDate(sql) {
    if (!sql) return "";
    const d = new Date(String(sql).replace(" ", "T") + "Z");
    return d.toLocaleString("es-PE", { timeZone: "America/Lima", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  // Un solo canal: el chat. Aquí solo se lista «Mis reportes» (lectura).
  function loadSupportPage() { loadSupportTickets(); }

  async function loadSupportTickets() {
    const box = document.getElementById("sp-tickets");
    try {
      const { tickets } = await api("/support/tickets");
      if (!tickets.length) { box.innerHTML = `<p class="muted">Todavía no tienes reportes.</p>`; return; }
      box.innerHTML = tickets.map(t => {
        const st = SUPPORT_STATUS[t.status] || SUPPORT_STATUS.pending;
        const steps = [
          { on: true, label: "Enviado", at: t.createdAt },
          { on: t.status !== "pending", label: "En revisión", at: t.reviewedAt },
          { on: t.status === "attended", label: "Resuelto", at: t.attendedAt },
        ];
        return `<article class="sp-ticket ${st.cls}">
            <header>
              ${platformChip(t.platform, "sm")}
              <span class="sp-ticket-who"><b>${escapeHtml(t.platformTag)}</b><span>${escapeHtml(t.accountEmail)}</span></span>
              <span class="sp-chip ${st.cls}">${st.label}</span>
            </header>
            <p class="sp-ticket-problem">${escapeHtml(t.problem)}</p>
            <ol class="sp-steps">${steps.map(s => `<li class="${s.on ? "on" : ""}"><span>${s.label}</span>${s.on && s.at ? `<small>${escapeHtml(spDate(s.at))}</small>` : ""}</li>`).join("")}</ol>
            ${(t.replies || []).map(r => `<div class="sp-reply-msg"><span>💬 Soporte · ${escapeHtml(spDate(r.at))}</span><p>${escapeHtml(r.text).replace(/\n/g, "<br>")}</p></div>`).join("")}
            ${t.resolutionLabel ? `<p class="sp-ticket-result">✅ ${escapeHtml(t.resolutionLabel)}${t.resolution === "replaced" ? ` · <button type="button" class="sp-link" data-sp-go="dashboard">Ver en Mis cuentas</button>` : ""}</p>` : ""}
          </article>`;
      }).join("");
    } catch (err) {
      box.innerHTML = `<p class="muted">${escapeHtml(err.message || "No se pudo cargar tus reportes.")}</p>`;
    }
  }

  function initSupportPage() {
    document.getElementById("page-support").addEventListener("click", (e) => {
      const go = e.target.closest("[data-sp-go]");
      if (go) switchPage(go.dataset.spGo);
    });
  }

  // ─────────────────────────────────────────────────────────────
  // INIT
  // ─────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────
  // LINK DE VENTA — liordark.com/v/<código> deja la sesión abierta y
  // vuelve acá con ?venta=<código>: se muestra el pedido que armó el
  // admin y se abre listo para pagar. La orden queda ligada al link.
  // ─────────────────────────────────────────────────────────────

  let pendingSaleCode = null;
  let activeSaleCode = null;
  try {
    const v = new URLSearchParams(location.search).get("venta");
    if (v && /^[A-Za-z0-9]{8,20}$/.test(v)) pendingSaleCode = v;
  } catch { /* sin URLSearchParams */ }

  function clearSaleParam() {
    try { history.replaceState(null, "", location.pathname + location.hash); } catch { /* nada */ }
    loadMetaPixel();
  }

  function showSaleModal({ icon, title, text, order, pin, button, onGo }) {
    document.getElementById("sale-icon").textContent = icon;
    document.getElementById("sale-title").textContent = title;
    document.getElementById("sale-text").textContent = text || "";
    const orderBox = document.getElementById("sale-order");
    orderBox.hidden = !order;
    if (order) {
      document.getElementById("sale-order-title").textContent = order.title;
      document.getElementById("sale-order-price").textContent = "S/ " + order.price;
    }
    document.getElementById("sale-pin").hidden = !pin;
    document.getElementById("sale-pin-code").textContent = pin || "";
    const go = document.getElementById("sale-go");
    go.textContent = button;
    const modal = document.getElementById("sale-modal");
    const close = () => { modal.hidden = true; };
    go.onclick = () => { close(); if (onGo) onGo(); };
    document.getElementById("sale-close").onclick = close;
    modal.hidden = false;
  }

  function showSaleNotice(state) {
    if (state === "paid") {
      showSaleModal({ icon: "✅", title: "Este pedido ya está pagado", text: "Inicia sesión con tu celular y PIN para ver tu cuenta en «Mis cuentas».", button: "Entendido" });
    } else if (state === "pending" || state === "opened") {
      showSaleModal({ icon: "🔗", title: "Abre tu link otra vez", text: "No pudimos abrir tu sesión. Vuelve a tocar el link que te enviamos.", button: "Entendido" });
    } else {
      showSaleModal({
        icon: "⌛", title: "Este link ya no sirve",
        text: state === "cancelled" ? "Este pedido fue anulado. Escríbenos en el chat de Soporte si necesitas uno nuevo." : "El link venció. Escríbenos en el chat de Soporte y te mandamos uno nuevo.",
        button: "Abrir el chat de Soporte",
        onGo: () => { if (window.LiordarkSupport) window.LiordarkSupport.open("general"); },
      });
    }
  }

  async function openSaleLink(code) {
    clearSaleParam();
    let sale;
    try { sale = await api("/sale-link/" + encodeURIComponent(code)); }
    catch {
      let state = "expired";
      try { state = (await api("/sale-link-status/" + encodeURIComponent(code))).state; } catch { /* nada */ }
      showSaleNotice(state);
      return;
    }
    if (sale.state === "paid") {
      switchPage("dashboard");
      showSaleModal({ icon: "✅", title: "¡Pedido pagado!", text: "Tu cuenta ya está en «Mis cuentas».", button: "Ver mis cuentas" });
      return;
    }
    if (sale.state !== "pending" && sale.state !== "opened") { showSaleNotice(sale.state); return; }

    const openOrder = () => {
      activeSaleCode = code;
      switchPage("catalog");
      if (sale.kind === "combo") {
        openProductDetail({ kind: "combo", id: Number(sale.comboId) });
      } else if (sale.kind === "custom") {
        openComboBuilder(sale.platforms);
      } else {
        openProductDetail({ kind: "platform", id: sale.platforms[0], presetMonths: sale.months });
      }
    };
    const exists = sale.kind === "combo"
      ? cachedCombos.some(c => c.id === Number(sale.comboId))
      : sale.platforms.every(p => cachedProducts.some(x => x.platform === p));
    if (!exists) {
      showSaleModal({ icon: "😕", title: "Ese producto ya no está disponible", text: "Escríbenos en el chat de Soporte y te ayudamos.", button: "Entendido" });
      return;
    }
    showSaleModal({
      icon: "🥭", title: "¡Tu pedido está listo!",
      text: "Revisa tu pedido y paga con Yape. Apenas pagues, tu cuenta aparece en «Mis cuentas».",
      order: { title: sale.title, price: sale.price },
      pin: sale.pin,
      button: "Ver mi pedido y pagar",
      onGo: openOrder,
    });
  }

  // ── Píxel de TikTok (publicidad) ──
  // Solo si el admin pegó el ID en el panel (Configuración › 📈 Publicidad).
  // Eventos: PageView (al cargar), ViewContent (abre un producto),
  // AddToCart (toca «Comprar»: la tienda no tiene carrito), InitiateCheckout (se le muestra el monto a pagar), Purchase (pago
  // aprobado) y CompleteRegistration (cuenta nueva). Sin ID no carga nada.
  // Nunca se manda el celular, el correo ni el PIN del cliente.
  let adCheckout = null; // compra en curso: se reporta una sola vez al aprobarse
  function loadTikTokPixel(pixelId) {
    if (!pixelId || window.ttq) return;
    /* Código base oficial de TikTok (cola de eventos hasta que carga events.js). */
    !function (w, d, t) {
      w.TiktokAnalyticsObject = t; var ttq = w[t] = w[t] || [];
      ttq.methods = ["page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie", "holdConsent", "revokeConsent", "grantConsent"];
      ttq.setAndDefer = function (t, e) { t[e] = function () { t.push([e].concat(Array.prototype.slice.call(arguments, 0))); }; };
      for (var i = 0; i < ttq.methods.length; i++) ttq.setAndDefer(ttq, ttq.methods[i]);
      ttq.instance = function (t) { for (var e = ttq._i[t] || [], n = 0; n < ttq.methods.length; n++) ttq.setAndDefer(e, ttq.methods[n]); return e; };
      ttq.load = function (e, n) {
        var r = "https://analytics.tiktok.com/i18n/pixel/events.js", o = n && n.partner;
        ttq._i = ttq._i || {}, ttq._i[e] = [], ttq._i[e]._u = r, ttq._t = ttq._t || {}, ttq._t[e] = +new Date, ttq._o = ttq._o || {}, ttq._o[e] = n || {};
        n = d.createElement("script"); n.type = "text/javascript", n.async = !0, n.src = r + "?sdkid=" + e + "&lib=" + t;
        e = d.getElementsByTagName("script")[0]; e.parentNode.insertBefore(n, e);
      };
      ttq.load(pixelId);
      ttq.page();
    }(window, document, "ttq");
  }
  // ── Píxel de Meta (Facebook / Instagram) ──
  // Solo si está activado en el panel (Configuración › 📈 Publicidad). La venta
  // también la confirma el servidor con el mismo eventID (Meta la cuenta una vez).
  const fbclid = (() => { try { return new URLSearchParams(location.search).get("fbclid") || ""; } catch { return ""; } })();
  let metaPixel = null;
  function loadMetaPixel() {
    // Nunca con un link de venta en la dirección (Meta vería el código) ni en Códigos.
    if (!metaPixel || window.fbq || /[?&](venta|volver)=/.test(location.search) || location.hash === "#codigos") return;
    // Clic desde un anuncio: se guarda en la cookie _fbc para atribuir la venta.
    if (/^[A-Za-z0-9._-]{1,500}$/.test(fbclid) && !document.cookie.includes("." + fbclid)) {
      document.cookie = "_fbc=fb.1." + Date.now() + "." + fbclid + "; Max-Age=7776000; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
    }
    /* Código base oficial de Meta (cola de eventos hasta que carga fbevents.js). */
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    // Sin recolección automática: Meta no lee botones ni textos de la tienda.
    window.fbq.disablePushState = true;
    window.fbq("set", "autoConfig", false, metaPixel);
    window.fbq("init", metaPixel);
    window.fbq("track", "PageView");
  }
  function metaTrack(event, params, eventId) {
    try { if (window.fbq) window.fbq("track", event, params, eventId ? { eventID: eventId } : undefined); }
    catch { /* la publicidad nunca rompe la tienda */ }
  }
  async function initAdPixel() {
    try {
      const { tiktokPixelId, metaPixelId } = await api("/tracking");
      loadTikTokPixel(tiktokPixelId);
      metaPixel = metaPixelId || null;
      loadMetaPixel();
      window.addEventListener("hashchange", loadMetaPixel);
    } catch { /* sin red: la tienda sigue igual */ }
  }
  function adRandomId() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch {}
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function adTrack(event, params, eventId) {
    if (["ViewContent", "AddToCart", "InitiateCheckout"].includes(event)) {
      const c = params && params.contents && params.contents[0];
      if (c) metaTrack(event, { content_ids: [c.content_id], content_type: "product", value: params.value, currency: "PEN" });
    }
    try {
      if (!window.ttq || typeof window.ttq.track !== "function") return;
      window.ttq.track(event, Object.assign({ currency: "PEN" }, params || {}), eventId ? { event_id: eventId } : undefined);
    } catch { /* la publicidad nunca rompe la tienda */ }
  }
  function adContent(id, name, price) {
    const raw = String(price ?? "").replace(",", ".").trim();
    const value = raw ? Number(raw) : NaN;
    return {
      contents: [{ content_id: String(id), content_name: String(name || id), content_type: "product", quantity: 1, price: isFinite(value) ? value : undefined }],
      content_type: "product",
      value: isFinite(value) ? value : undefined,
    };
  }
  // Saldo a favor (prorrateos): aviso arriba de «Mis cuentas» y nota en la pantalla de pago.
  function showDashboardCredit(activeList, balance, reserved) {
    let el = document.getElementById("dashboard-credit-note");
    if (!el) {
      el = document.createElement("div");
      el.id = "dashboard-credit-note";
      el.className = "credit-wallet";
      activeList.parentNode.insertBefore(el, activeList);
    }
    const n = Number(balance) || 0;
    const r = Number(reserved) || 0;
    el.hidden = n <= 0 && r <= 0;
    el.innerHTML = n > 0
      ? `<span class="credit-wallet-k">💰 Saldo a favor</span><b class="credit-wallet-amt">S/ ${n.toFixed(2)}</b><span class="credit-wallet-t">Se descuenta solo en tu próxima compra.${r > 0 ? ` (S/ ${r.toFixed(2)} apartado para tu pago en curso)` : ""}</span>`
      : r > 0
      ? `<span class="credit-wallet-k">💰 Saldo apartado</span><b class="credit-wallet-amt">S/ ${r.toFixed(2)}</b><span class="credit-wallet-t">Está reservado para tu pago en curso. Si no lo completas en 15 min, vuelve a tu saldo.</span>`
      : "";
    // El catálogo muestra el precio con saldo: se repinta si cambió.
    if (Math.abs(n - storeCredit) > 0.001) { storeCredit = n; if (cachedProducts.length) loadCatalog(); }
  }
  function showCreditNote(used, amount, keptCredit) {
    let el = document.getElementById("checkout-credit-note");
    if (!el) {
      el = document.createElement("div");
      el.id = "checkout-credit-note";
      el.className = "credit-breakdown";
      document.getElementById("checkout-amount").closest(".checkout-amount-row").after(el);
    }
    const n = Number(used) || 0;
    const pay = parseFloat(String(amount || "").replace(",", ".")) || 0;
    el.hidden = !(n > 0 || keptCredit);
    el.innerHTML = n > 0
      ? `<div><span>Precio</span><b>S/ ${(pay + n).toFixed(2)}</b></div>
         <div class="credit-breakdown-used"><span>🥭 Tu saldo</span><b>− S/ ${n.toFixed(2)}</b></div>
         <div class="credit-breakdown-tot"><span>Pagas por Yape</span><b>S/ ${pay.toFixed(2)}</b></div>
         <div class="credit-used-line">Tu saldo usado: S/ ${n.toFixed(2)}</div>`
      : keptCredit ? `<div class="credit-used-line">Tu saldo usado: S/ 0.00 (lo guardaste)</div>` : "";
    const ex = document.getElementById("checkout-exact");
    if (ex) { ex.textContent = pay > 0 ? "Paga EXACTAMENTE S/ " + pay.toFixed(2) + " por Yape" : "Paga EXACTAMENTE este monto por Yape:"; ex.classList.add("checkout-exact-big"); }
    if (n > 0) { storeCredit = Math.max(0, storeCredit - n); }
  }

  function adBeginCheckout(id, name, amount, orderName, meta) {
    adCheckout = { params: adContent(id, name, amount), eventId: orderName ? "pay-" + adRandomId() : undefined, meta }; // sin datos del cliente (el nombre del pedido lleva su celular)
    adTrack("InitiateCheckout", adCheckout.params);
  }
  function adPurchaseDone() {
    if (!adCheckout) return;
    adTrack("Purchase", adCheckout.params, adCheckout.eventId);
    // Meta: solo pagos por Yape (los que el servidor anotó), con su mismo eventID.
    const m = adCheckout.meta;
    if (m) metaTrack("Purchase", { content_ids: m.contentIds, content_type: "product", value: adCheckout.params.value, currency: "PEN" }, m.eventId);
    adCheckout = null;
  }

  // ── Tienda siempre al día ──
  // Una pestaña que quedó abierta desde antes de una actualización (pasa
  // mucho en el celular) seguía con el formulario viejo. Al volver a la
  // pestaña se compara la huella con el servidor y, si cambió, se recarga
  // sola — pero nunca en medio de algo: con una ventana abierta (pago,
  // registro, detalle) o escribiendo, espera: se vuelve a revisar apenas
  // cierra esa ventana (afterModalClose).
  let storeVersionCheck = () => {};
  // 1,5 s de espera: si al cerrar una ventana se abre otra (Comprar → pago),
  // para entonces ya está abierta y no se recarga en medio.
  function afterModalClose() { setTimeout(() => storeVersionCheck(), 1500); }
  function watchStoreVersion() {
    let mine = null;
    let checking = false;
    function busy() {
      const el = document.activeElement;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
      return !!document.querySelector(".modal-backdrop:not([hidden])");
    }
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const res = await fetch("/api/store-version", { cache: "no-store", credentials: "include" });
        const data = await res.json();
        if (data && data.v) {
          if (!mine) mine = data.v;
          else if (data.v !== mine && !busy()) location.reload();
        }
      } catch { /* sin red: se revisa después */ }
      checking = false;
    }
    storeVersionCheck = check;
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", (e) => { if (e.persisted) check(); });
    setInterval(check, 5 * 60 * 1000);
  }

  async function init() {
    watchStoreVersion();
    initAdPixel();
    initAuthToggle();
    initAuthForms();
    initNav();
    initNotifications();
    initCatalogClicks();
    initCheckoutModal();
    initProductDetailModal();
    initDashboardRenewals();
    initDashboardExpiredToggle();
    initComboBuilder();
    initEmailReminderModal();
    initEmailBanner();
    initLinkPhone();
    enhanceCodeInputs();
    initSupportPage();

    try {
      const me = await api("/auth/me");
      if (me.authenticated) {
        const back = volverPath();
        if (back) { location.replace(back); return; }
        await onAuthenticated(false, me); return;
      }
      // Sesión de otro dispositivo o red: se pedirá confirmar con un código.
      if (me.confirm && me.maskedEmail) confirmInfo = { maskedEmail: me.maskedEmail };
    } catch { /* sin sesión — sigue como invitado */ }
    await enterGuestMode();
  }

  // Primer dibujo: con lo que ya se sabe, sin esperar a la red. No activa la
  // sesión ni pide nada; init() confirma con el servidor y corrige si cambió algo.
  function paintFirst() {
    try {
      if (HINT.auth) {
        document.getElementById("nav-auth-actions").hidden = false;
        document.getElementById("nav-guest-actions").hidden = true;
        document.getElementById("band-auth-actions").hidden = false;
        document.getElementById("topbar-codes-btn").hidden = !HINT.codes;
        const saved = localStorage.getItem(STORE_PAGE_KEY);
        if (HINT.email && !location.hash && !volverPath() && ["dashboard", "codes", "support"].includes(saved) && (saved !== "codes" || HINT.codes)) {
          earlyPage = saved;
          showPage(saved);
        }
      }
      document.getElementById("nav-manguito-link").hidden = !(manguitoOwned || (BOOT.ai && BOOT.ai.enabled));
      if (HINT.course) paintCourse(!!HINT.course.visible, !!HINT.course.owned);
      if (BOOT.catalog) setCatalog(BOOT.catalog);
    } catch (err) { console.error("primer dibujo:", err); }
  }
  paintFirst();

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
