(() => {
  "use strict";

  // El botón del correo manda "token" (firmado, largo); el link del SMS
  // manda "code" (corto, ver sms-renewal-links.repository.ts) — mismo
  // destino final, solo cambia el prefijo de la ruta en el backend.
  const params = new URLSearchParams(location.search);
  const token  = params.get("token") || "";
  const code   = params.get("code") || "";
  const renewBase = token ? "/renew/" + encodeURIComponent(token) : "/renew-code/" + encodeURIComponent(code);
  const POLL_MS = 4000;

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, m => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]
    ));
  }

  // Nunca se queda cargando para siempre: si el servidor no responde a
  // tiempo, se corta y se muestra un mensaje claro.
  const TIMEOUT_MS = 30000;
  async function api(path, options = {}) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), options.timeout || TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch("/api/store" + path, {
        method: options.method || "GET",
        headers: { "Content-Type": "application/json" },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined,
      });
    } catch (e) {
      const err = new Error(e && e.name === "AbortError"
        ? "Esto está tardando más de lo normal. Revisa tu conexión y vuelve a intentar. Si ya pagaste, abre este link otra vez: verás la confirmación apenas se registre."
        : "No hay conexión con la tienda. Revisa tu internet e intenta de nuevo.");
      err.status = 0;
      throw err;
    } finally { if (timer) clearTimeout(timer); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || "Algo salió mal. Intenta de nuevo.");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showState(id) {
    ["renew-lookup", "renew-loading", "renew-error", "renew-blocked", "renew-picker", "renew-form", "renew-choose", "renew-ready", "renew-expired", "renew-pack", "renew-success"].forEach(s => {
      document.getElementById(s).hidden = s !== id;
    });
  }

  function showError(message) {
    document.getElementById("renew-error-text").textContent = message;
    showState("renew-error");
  }

  // Mismo criterio que renderInfoRows de app.js — "Yape: 963081436\nTitular:
  // José Pérez" se parte en filas "etiqueta: valor", cada una con su botón
  // de copiar, para que el número y el nombre se puedan copiar por separado.
  function renderInfoRows(el, text) {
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

  document.addEventListener("click", async (e) => {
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
  });

  let pollTimer = null;
  let initialDaysLeft = null;
  // Cuando el link trae varias cuentas (combo), el cliente elige una acá
  // — el GET sigue devolviendo la lista completa, así que el polling y el
  // checkout necesitan saber CUÁL de todas quedó elegida.
  let selectedPlatform = null;

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  // El pedido pagado se recuerda: si el cliente cierra la página y vuelve, ve el éxito.
  const orderKey = "renew_order:" + (token || code);
  function rememberOrder(name, amount) { try { localStorage.setItem(orderKey, JSON.stringify({ name, amount: String(amount || ""), at: Date.now(), platform: selectedPlatform || "" })); } catch { /* sin almacenamiento */ } }
  function forgetOrder() { try { localStorage.removeItem(orderKey); } catch { /* sin almacenamiento */ } }
  function savedOrder() {
    try {
      const o = JSON.parse(localStorage.getItem(orderKey) || "null");
      return o && o.name && Date.now() - o.at < 36 * 3600e3 ? o : null;
    } catch { return null; }
  }
  const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  function newDateText(days) {
    if (!(days >= 0) || days > 400) return "";
    const d = new Date(Date.now() + days * 86400e3);
    return d.getDate() + " de " + MONTHS[d.getMonth()];
  }
  function renewalSuccess(current) {
    stopPolling();
    forgetOrder();
    const date = current && Number(current.daysLeft) >= 0 && initialDaysLeft !== null && current.daysLeft > initialDaysLeft ? newDateText(current.daysLeft) : "";
    document.getElementById("renew-success-text").textContent = date
      ? "✅ Renovación exitosa. Tu nueva fecha es el " + date + ". 🙌"
      : "✅ Renovación exitosa. Recibimos tu pago y se aplica a tu cuenta con la misma que ya tenías. 🙌";
    showState("renew-success");
  }
  let currentOrder = "";
  let pollFails = 0;

  // ── Vencimiento del monto Yape ──
  // El servidor manda cuánto le queda (5 min). Al llegar a 0 (o al volver a la
  // pestaña / reabrir el link) se confirma con el servidor: si el pago llegó
  // gana el pago; si no, «Pago cancelado por tiempo de espera» + Reiniciar.
  let payWatch = null;
  let payAmount = "";
  let restartFn = null;
  function stopPayWatch() {
    if (payWatch) payWatch.stop();
    payWatch = null;
    document.getElementById("renew-countdown").hidden = true;
  }
  function showPayExpired() {
    stopPayWatch();
    stopPolling();
    forgetOrder();
    document.getElementById("renew-expired-amount").textContent = payAmount ? "S/ " + payAmount : "";
    showState("renew-expired");
  }
  async function payCheck() {
    const info = await api(renewBase + "?order=" + encodeURIComponent(currentOrder), { timeout: 15000 });
    const cur = selectedPlatform ? (info.accounts || []).find(a => a.platform === selectedPlatform) : info;
    return { paid: !!(cur && cur.orderPaid), expired: !!(cur && cur.payExpired), expiresInMs: cur && cur.expiresInMs };
  }
  function armPayExpiry(expiresInMs) {
    stopPayWatch();
    const box = document.getElementById("renew-countdown");
    const left = document.getElementById("renew-left");
    if (!window.PayExpiry || !(Number(expiresInMs) > 0)) return;
    box.hidden = false;
    payWatch = window.PayExpiry.watch({
      expiresInMs,
      onTick(ms) { left.textContent = window.PayExpiry.fmt(ms); box.classList.toggle("is-low", ms <= 60000); },
      check: payCheck,
      onPaid() { payWatch = null; box.hidden = true; pollOnce(); },
      onExpired: showPayExpired,
    });
  }

  async function pollOnce() {
    try {
      const info = await api(renewBase + (currentOrder ? "?order=" + encodeURIComponent(currentOrder) : ""), { timeout: 15000 });
      pollFails = 0;
      const current = selectedPlatform
        ? (info.accounts || []).find(a => a.platform === selectedPlatform)
        : info;
      if (current && (current.orderPaid || (initialDaysLeft !== null && current.daysLeft > initialDaysLeft))) return renewalSuccess(current);
      // Gana el pago (arriba); si no llegó y el monto ya venció, se cancela.
      if (current && current.payExpired && currentOrder) showPayExpired();
    } catch (err) {
      pollFails++;
      // Link vencido o cuenta ya no pendiente tras pagar: se explica en vez de seguir «esperando».
      if (err.status === 410 || err.status === 404) {
        stopPolling();
        showError(currentOrder
          ? "Ya no podemos mostrar el estado de esta renovación desde este link. Si ya pagaste, tu renovación se registra sola; entra a liordark.com › Mis cuentas para ver tu fecha, o escríbenos por WhatsApp."
          : err.message);
      }
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(pollOnce, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && pollTimer) pollOnce(); });
  }

  // Cliente con sesión y saldo: primero elige usar su saldo o pagar todo con Yape.
  // Los montos solo se muestran; el servidor recalcula precio y saldo siempre.
  function paintChoice(bal, base) {
    const useCredit = document.querySelector('input[name="renew-pay"]:checked').value === "credit";
    document.getElementById("renew-opt-credit").classList.toggle("is-on", useCredit);
    document.getElementById("renew-opt-yape").classList.toggle("is-on", !useCredit);
    const full = bal + 0.001 >= base;
    const rest = Math.max(Math.round((base - bal) * 100) / 100, 1);
    const used = full ? base : Math.round((base - rest) * 100) / 100;
    const el = document.getElementById("renew-choose-breakdown");
    const go = document.getElementById("renew-choose-go");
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

  function askPayment(info, clientEmail, clientPassword) {
    const bal = Number(info.creditBalance) || 0, base = Number(info.creditBase) || 0;
    if (!(bal > 0 && base > 0)) return createOrder(clientEmail, clientPassword);
    document.getElementById("renew-choose-balance").textContent = "S/ " + bal.toFixed(2);
    document.getElementById("renew-choose-product").textContent = info.platformTag || info.platform;
    document.querySelector('input[name="renew-pay"][value="credit"]').checked = true;
    document.querySelectorAll('input[name="renew-pay"]').forEach(r => { r.onchange = () => paintChoice(bal, base); });
    paintChoice(bal, base);
    document.getElementById("renew-choose-go").onclick = () => {
      const useCredit = document.querySelector('input[name="renew-pay"]:checked').value === "credit";
      createOrder(clientEmail, clientPassword, useCredit);
    };
    showState("renew-choose");
  }

  async function createOrder(clientEmail, clientPassword, useCredit) {
    showState("renew-loading");
    try {
      const order = await api(renewBase + "/checkout", {
        method: "POST",
        body: { clientEmail, clientPassword, platform: selectedPlatform || undefined, ...(useCredit !== undefined ? { useCredit } : {}) },
      });

      stopPayWatch();
      restartFn = () => createOrder(clientEmail, clientPassword, useCredit);
      if (order.orderName) { currentOrder = String(order.orderName); payAmount = String(order.amount || ""); rememberOrder(currentOrder, payAmount); }
      // Pagada entera con saldo: sin Yape; el servidor ya aplicó la renovación.
      if (order.paidWithCredit) {
        forgetOrder();
        document.getElementById("renew-success-text").textContent = order.processing
          ? "✅ Pago con saldo recibido. Se está procesando; en unos segundos se suman los días a tu cuenta. 🙌"
          : "✅ Renovación exitosa. Pagaste con tu saldo y se renovó con la misma cuenta que ya tenías. 🙌";
        showState("renew-success");
        return;
      }

      const note = document.getElementById("renew-credit-note");
      const used = Number(order.creditUsed) || 0;
      const pay = parseFloat(String(order.amount || "").replace(",", ".")) || 0;
      note.hidden = !(used > 0);
      note.innerHTML = used > 0
        ? `<div><span>Precio</span><b>S/ ${(pay + used).toFixed(2)}</b></div>
           <div class="credit-breakdown-used"><span>🥭 Tu saldo</span><b>− S/ ${used.toFixed(2)}</b></div>
           <div class="credit-breakdown-tot"><span>Pagas por Yape</span><b>S/ ${pay.toFixed(2)}</b></div>` : "";

      document.getElementById("renew-amount").textContent = "S/ " + order.amount;
      document.getElementById("renew-amount-copy").dataset.copy = order.amount;

      const { methods } = await api("/payment-methods").catch(() => ({ methods: [] }));
      const yape = (methods || []).find(m => m.name.toLowerCase().includes("yape"));
      const qrImg = document.getElementById("renew-qr");
      if (yape && yape.imageUrl) { qrImg.src = yape.imageUrl; qrImg.hidden = false; } else { qrImg.hidden = true; }
      renderInfoRows(document.getElementById("renew-instructions"), yape ? yape.description : "");

      showState("renew-ready");
      startPolling();
      if (currentOrder) armPayExpiry(order.expiresInMs);
    } catch (err) {
      showError(err.message);
    }
  }

  // Ya se sabe qué cuenta renovar (la única del link, o la que el cliente
  // eligió en el picker) — pide correo/contraseña si hace falta y sigue.
  let currentInfo = null;
  function proceedWithAccount(info) {
    if (info.canRenew === false) {
      showState("renew-blocked");
      return;
    }

    initialDaysLeft = info.daysLeft;
    currentInfo = info;
    document.getElementById("renew-platform-label").textContent = "Renovación — " + (info.platformTag || info.platform);
    document.getElementById("renew-form-label").textContent =
      "Para renovar " + (info.platformTag || info.platform) + " necesitamos estos datos:";

    if (info.needsEmail || info.needsPassword) {
      document.getElementById("renew-email").hidden = !info.needsEmail;
      document.getElementById("renew-password").hidden = !info.needsPassword;
      showState("renew-form");
      document.getElementById("renew-form-continue").onclick = () => {
        const email = document.getElementById("renew-email").value.trim();
        const password = document.getElementById("renew-password").value;
        if (info.needsEmail && !email) return alert("Falta tu correo.");
        if (info.needsPassword && !password) return alert("Falta tu contraseña.");
        askPayment(info, email, password);
      };
      return;
    }

    askPayment(info);
  }

  function renderPicker(accounts) {
    const list = document.getElementById("renew-picker-list");
    list.innerHTML = accounts.map((a, idx) => {
      const blocked = a.canRenew === false;
      const daysLabel = blocked
        ? (a.daysLeft <= 0 ? "Ya venció / vence hoy" : `Vence en ${a.daysLeft} día(s)`)
        : `Vence en ${a.daysLeft} día(s)`;
      return `
      <div class="renew-picker-item">
        <div class="renew-picker-info">
          <span class="renew-picker-name">${escapeHtml(a.platformTag || a.platform)}</span>
          <span class="renew-picker-days">${daysLabel}</span>
        </div>
        ${blocked
          ? `<a class="renew-picker-btn" href="https://liordark.com" style="text-decoration:none;">Cuenta nueva</a>`
          : `<button class="renew-picker-btn" type="button" data-idx="${idx}">Renovar</button>`}
      </div>
    `;
    }).join("");
    list.querySelectorAll(".renew-picker-btn[data-idx]").forEach(btn => {
      btn.addEventListener("click", () => {
        const account = accounts[Number(btn.dataset.idx)];
        selectedPlatform = account.platform;
        proceedWithAccount(account);
      });
    });
    showState("renew-picker");
  }

  // ─────────────────────────────────────────────────────────────
  // LINK DE PAGO CON VARIAS CUENTAS (?pack=CODE, 💬 Reno-manual del panel)
  // El cliente marca qué renovar (todo marcado al abrir). Cada selección
  // reserva un monto Yape (5 min); si se acaba sin pagar, se pide otro solo
  // (si la pestaña está a la vista; si no, al volver). Si cambia lo marcado,
  // se pide el monto de la nueva selección. El pago se detecta consultando
  // el link cada 4s con el nombre de la orden mostrada.
  // 10% de descuento a las plataformas sueltas si marca 2 o más (los combos
  // van completos a su precio) — el monto final lo calcula el servidor.
  // ─────────────────────────────────────────────────────────────
  const pack = (params.get("pack") || "").trim();
  const packPath = "/renew-pack/" + encodeURIComponent(pack);
  let packTimer = null;
  let packPoll = null;
  let packOrder = null;        // { name, amount, expiresAtMs }
  let packItems = [];
  let packSelected = new Set();
  let packRequesting = false;
  let packNeedsNewAmount = false;
  let packDebounce = null;
  let packDiscountMin = 2;
  let packDiscountPct = 10;

  function packStop() {
    if (packTimer) clearInterval(packTimer);
    if (packPoll) clearInterval(packPoll);
    packTimer = packPoll = null;
  }

  function packSuccess() {
    packStop();
    const n = packItems.filter(it => packSelected.has(it.key) || it.paid).length;
    const combo = packItems.some(it => it.kind === "combo" && (packSelected.has(it.key) || it.paid));
    document.getElementById("renew-success-text").textContent = combo
      ? "Tu combo quedó renovado y conservas tus cuentas. Lo nuevo ya está en «Mis cuentas». Si trae Spotify, lo activamos en tu misma cuenta y te avisamos. 🙌"
      : n > 1
      ? `Se renovaron tus ${n} cuentas con las mismas que ya tenías. 🙌`
      : "Se renovó con la misma cuenta que ya tenías. 🙌";
    showState("renew-success");
  }

  function packLocalPricing() {
    const chosen = packItems.filter(it => !it.paid && packSelected.has(it.key));
    const singles = chosen.filter(i => i.kind === "single");
    const singlesSum = singles.reduce((s, i) => s + parseFloat(i.price), 0);
    const combosSum = chosen.filter(i => i.kind === "combo").reduce((s, i) => s + parseFloat(i.price), 0);
    const discount = singles.length >= packDiscountMin ? singlesSum * packDiscountPct / 100 : 0;
    return { count: chosen.length, singles: singles.length, discount, total: singlesSum + combosSum - discount };
  }

  function packRenderSummary() {
    const p = packLocalPricing();
    document.getElementById("renew-pack-count").textContent =
      p.count === 1 ? (p.singles ? "1 cuenta" : "tu combo") : p.count + " cuentas";
    document.getElementById("renew-pack-total").textContent = "S/ " + p.total.toFixed(2);
    const dRow = document.getElementById("renew-pack-discount-row");
    dRow.hidden = !(p.discount > 0);
    document.getElementById("renew-pack-discount-label").textContent = `Descuento ${packDiscountPct}% (${p.singles} plataformas)`;
    document.getElementById("renew-pack-discount").textContent = "−S/ " + p.discount.toFixed(2);
    const promo = document.getElementById("renew-pack-promo");
    const missing = packDiscountMin - p.singles;
    const singlesAvailable = packItems.filter(i => i.kind === "single" && !i.paid).length;
    promo.textContent = p.discount > 0
      ? `🎁 ¡Tienes ${packDiscountPct}% de descuento!`
      : (singlesAvailable >= packDiscountMin && missing > 0
          ? `🎁 Marca ${missing} más y te descontamos ${packDiscountPct}%`
          : `🎁 Renueva ${packDiscountMin} o más plataformas juntas y te descontamos ${packDiscountPct}%`);
    // Solo un combo en el link: ya trae su descuento, no hay nada más que juntar.
    promo.hidden = !packItems.some(i => i.kind === "single");
    const none = p.count === 0;
    ["renew-pack-amount-label", "renew-pack-timer-row", "renew-pack-pay", "renew-pack-waiting"].forEach(id => {
      document.getElementById(id).hidden = none;
    });
    document.querySelector("#renew-pack .checkout-amount-row").hidden = none;
  }

  function packRenderList() {
    const list = document.getElementById("renew-pack-list");
    list.innerHTML = packItems.map((it, idx) => {
      const days = it.daysLeft === 1 ? "Vence mañana" : "Vence en " + it.daysLeft + " días";
      const sub = it.paid ? "✅ Ya renovada" : (it.kind === "combo" ? (it.adds ? "Incluye cuenta nueva de " + it.adds.join(" y ") : "Combo completo") + " · " + days : days);
      const on = packSelected.has(it.key);
      return `
      <label class="renew-picker-item renew-pack-item ${it.paid ? "is-paid" : (on ? "" : "is-off")}">
        <span class="renew-pack-item-left">
          <input type="checkbox" data-idx="${idx}" ${it.paid ? "checked disabled" : (on ? "checked" : "")}>
          <span class="renew-picker-info">
            <span class="renew-picker-name">${escapeHtml(it.label)}${it.profileName ? " · " + escapeHtml(it.profileName) : ""}</span>
            <span class="renew-picker-days">${sub}</span>
          </span>
        </span>
        <span class="renew-pack-price">S/ ${escapeHtml(it.price)}</span>
      </label>`;
    }).join("");
    list.querySelectorAll("input[type=checkbox]:not([disabled])").forEach(cb => {
      cb.addEventListener("change", () => {
        const key = packItems[Number(cb.dataset.idx)].key;
        if (cb.checked) packSelected.add(key); else packSelected.delete(key);
        cb.closest(".renew-pack-item").classList.toggle("is-off", !cb.checked);
        packRenderSummary();
        clearTimeout(packDebounce);
        packDebounce = setTimeout(packRequestAmount, 500);
      });
    });
  }

  function packApply(data) {
    packDiscountMin = data.discountMin || packDiscountMin;
    packDiscountPct = data.discountPct || packDiscountPct;
    packItems = data.items || [];
    if (data.order) {
      const amountEl = document.getElementById("renew-pack-amount");
      const changed = amountEl.textContent !== "S/ " + data.order.amount;
      amountEl.textContent = "S/ " + data.order.amount;
      document.getElementById("renew-pack-amount-copy").dataset.copy = data.order.amount;
      if (changed) { amountEl.classList.remove("is-new"); void amountEl.offsetWidth; amountEl.classList.add("is-new"); }
    }
    packOrder = data.order || null;
    packRenderSummary();
  }

  function packTick() {
    if (!packOrder || packSelected.size === 0) return;
    const left = Math.max(0, packOrder.expiresAtMs - Date.now());
    const m = Math.floor(left / 60000);
    const sec = Math.floor((left % 60000) / 1000);
    document.getElementById("renew-pack-timer").textContent = m + ":" + String(sec).padStart(2, "0");
    if (left <= 30000) {
      if (document.visibilityState === "visible") packRequestAmount();
      else packNeedsNewAmount = true;
    }
  }

  async function packRequestAmount() {
    if (packRequesting) return;
    if (packSelected.size === 0) { packOrder = null; packRenderSummary(); return; }
    packRequesting = true;
    try {
      const data = await api(packPath + "/order", { method: "POST", body: { keys: [...packSelected] } });
      if (data.paid) return packSuccess();
      packApply(data);
      packNeedsNewAmount = false;
    } catch (err) {
      if (err.status === 404 || err.status === 410) { packStop(); showError(err.message); }
      // 409/502: el bot no pudo reservar ahora — se reintenta en el próximo tick.
    } finally {
      packRequesting = false;
    }
  }

  async function initPack() {
    showState("renew-loading");
    try {
      const first = await api(packPath);
      if (first.paid) { packItems = first.items || []; return packSuccess(); }
      packItems = first.items || [];
      packSelected = new Set(packItems.filter(it => !it.paid).map(it => it.key));
      const data = await api(packPath + "/order", { method: "POST", body: { keys: [...packSelected] } });
      if (data.paid) return packSuccess();
      packApply(data);
      packRenderList();
    } catch (err) {
      showError(err.message || "No se pudo abrir tu link. Intenta de nuevo en unos segundos.");
      return;
    }

    const { methods } = await api("/payment-methods").catch(() => ({ methods: [] }));
    const yape = (methods || []).find(m => m.name.toLowerCase().includes("yape"));
    const qrImg = document.getElementById("renew-pack-qr");
    if (yape && yape.imageUrl) { qrImg.src = yape.imageUrl; qrImg.hidden = false; } else { qrImg.hidden = true; }
    renderInfoRows(document.getElementById("renew-pack-instructions"), yape ? yape.description : "");

    showState("renew-pack");
    packTick();
    packTimer = setInterval(packTick, 1000);
    packPoll = setInterval(async () => {
      if (!packOrder) return;
      try {
        const data = await api(packPath + "?order=" + encodeURIComponent(packOrder.name));
        // También cuenta si pagó un monto anterior (otra selección) aún vigente.
        const newlyPaid = (data.items || []).some(it => it.paid && !packItems.find(p => p.key === it.key && p.paid));
        if (data.orderPaid || data.paid || newlyPaid) packSuccess();
      } catch (err) {
        if (err.status === 410 || err.status === 404) { packStop(); showError(err.message); }
      }
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && packNeedsNewAmount) packRequestAmount();
    });
  }

  // ─────────────────────────────────────────────────────────────
  // UN SOLO LINK PARA TODOS (liordark.com/renovar): el cliente escribe su
  // celular y pasa directo a su link de pago con todo lo que vence.
  // ─────────────────────────────────────────────────────────────
  function initLookup() {
    const form = document.getElementById("renew-lookup");
    const input = document.getElementById("renew-lookup-phone");
    const errEl = document.getElementById("renew-lookup-error");
    const btn = document.getElementById("renew-lookup-btn");
    let saved = "";
    try { saved = localStorage.getItem("renew_phone") || ""; } catch { /* sin almacenamiento */ }
    if (saved) input.value = saved;
    showState("renew-lookup");
    input.focus();
    input.addEventListener("input", () => { errEl.hidden = true; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const digits = input.value.replace(/\D/g, "").slice(-9);
      if (digits.length !== 9 || digits[0] !== "9") {
        errEl.textContent = "Escribe tu número de 9 dígitos (empieza con 9).";
        errEl.hidden = false;
        return;
      }
      btn.disabled = true;
      btn.textContent = "Buscando…";
      try {
        const { code: packCode } = await api("/renew-lookup", { method: "POST", body: { phone: digits } });
        try { localStorage.setItem("renew_phone", digits); } catch { /* sin almacenamiento */ }
        location.href = "/renovar.html?pack=" + encodeURIComponent(packCode);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
        btn.disabled = false;
        btn.textContent = "Ver mis cuentas";
      }
    });
  }

  async function init() {
    if (pack) return initPack();
    if (!token && !code) return initLookup();

    try {
      const saved = savedOrder();
      const info = await api(renewBase + (saved ? "?order=" + encodeURIComponent(saved.name) : ""));
      if (saved) {
        const mine = info.multi ? (info.accounts || []).find(a => a.orderPaid) : info;
        if (mine && mine.orderPaid) { renewalSuccess(null); return; }
        // Reabrió el link con un monto que ya venció: «cancelado» + Reiniciar (pide los datos de nuevo si hacen falta).
        const exp = info.multi ? (info.accounts || []).find(a => a.platform === saved.platform && a.payExpired) : (info.payExpired ? info : null);
        if (exp) {
          currentOrder = saved.name; payAmount = saved.amount || "";
          if (info.multi) selectedPlatform = exp.platform;
          restartFn = () => proceedWithAccount(exp);
          showPayExpired();
          return;
        }
      }
      if (info.multi) {
        renderPicker(info.accounts);
        return;
      }
      proceedWithAccount(info);
    } catch (err) {
      showError(err.status === 410 || err.status === 404
        ? err.message
        : "No se pudo verificar tu link. Intenta de nuevo en unos segundos.");
    }
  }

  document.getElementById("renew-restart").addEventListener("click", () => {
    const fn = restartFn;
    currentOrder = "";
    if (fn) fn(); else location.reload();
  });
  document.getElementById("renew-expired-close").addEventListener("click", () => { location.href = "https://liordark.com"; });
  document.getElementById("renew-error-retry").addEventListener("click", () => { location.reload(); });
  init();
})();
