// Visor de códigos (panel): el correo tal cual llegó + link temporal para el cliente.
window.LiordarkCodeViewer = (() => {
  "use strict";

  let current = null;     // { id, platform, email }
  // Si todavía no hay correo, se sigue buscando solo (cada 30 s, hasta 4
  // min): Pally y Disney+ tardan en recibirlo.
  const WAIT_MS = 4 * 60 * 1000;
  const POLL_MS = 30 * 1000;
  let pollMs = POLL_MS; // el servidor puede pedir mirar más seguido (pollSeconds)
  let waitStart = 0, waitTimer = null, tickTimer = null;
  let lastValue = "";
  let share = null;       // { token, minutes }
  let shareTimer = null;

  const $ = id => document.getElementById(id);

  async function api(path, options = {}) {
    const res = await fetch("/api/code-viewer" + path, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Error de red");
    return data;
  }

  function agoText(iso) {
    const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 1) return "hace segundos";
    if (min < 60) return "hace " + min + " min";
    const h = Math.floor(min / 60);
    return h < 24 ? "hace " + h + " h" : "hace " + Math.floor(h / 24) + " d";
  }

  function themeFor(platform) {
    return /netflix/i.test(platform) ? "t-netflix"
      : /disney/i.test(platform) ? "t-disney"
      : /prime|amazon/i.test(platform) ? "t-prime"
      : /crunchy/i.test(platform) ? "t-crunchy"
      : /chatgpt|gpt|openai/i.test(platform) ? "t-chatgpt" : "";
  }

  // Tarjeta con el código (colores de la plataforma) y el correo debajo,
  // plegado, para quien quiera verlo completo.
  function showCard(code, meta, isLink, hasMail) {
    const card = $("cv-card");
    card.className = "cv-card " + themeFor(current ? current.platform : "");
    card.hidden = false;
    $("cv-card-meta").textContent = meta;
    const el = $("cv-card-code");
    el.textContent = isLink ? "Enlace de acceso" : code;
    el.classList.toggle("long", isLink || String(code).length > 4);
    $("cv-card-copy").textContent = isLink ? "Copiar enlace" : "Copiar";
    $("cv-card-toggle").hidden = !hasMail;
    $("cv-card-toggle").textContent = "Ver correo completo";
    $("cv-empty").hidden = true;
    $("cv-mail").hidden = true;
  }

  function setEmpty(html) {
    $("cv-card").hidden = true;
    $("cv-mail").hidden = true;
    $("cv-empty").hidden = false;
    $("cv-empty").innerHTML = html;
  }

  function stopWaiting() {
    clearTimeout(waitTimer); clearInterval(tickTimer);
    waitTimer = null; tickTimer = null; waitStart = 0;
  }

  function renderWaiting() {
    const left = Math.max(0, WAIT_MS - (Date.now() - waitStart));
    const elapsed = Math.floor((Date.now() - waitStart) / 1000);
    const fmt = s => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    setEmpty(`<span class="cv-spin"></span><b>Esperando el correo…</b>` +
      `<span>${fmt(elapsed)} de 4:00 · se revisa solo cada ${pollMs / 1000} segundos</span>`);
    if (left <= 0) {
      stopWaiting();
      setEmpty("<b>No llegó ningún correo en 4 minutos.</b><span>Revisa que el código se haya pedido y toca Actualizar.</span>");
    }
  }

  function startWaiting() {
    if (!waitStart) waitStart = Date.now();
    renderWaiting();
    clearInterval(tickTimer);
    tickTimer = setInterval(renderWaiting, 1000);
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => refresh(true), pollMs);
  }

  async function refresh(auto = false) {
    if (!current) return;
    if (!auto) stopWaiting();
    stopTotpTimer();
    const btn = $("cv-refresh");
    btn.disabled = true; btn.textContent = "Consultando…";
    try {
      const d = await api("/" + current.id + "/fetch", { method: "POST", body: "{}" });
      $("cv-share").hidden = false;
      current.totp = !!d.totp;
      pollMs = d.pollSeconds ? d.pollSeconds * 1000 : POLL_MS;
      // Falta o está mal la clave de la cuenta: esperar no sirve, se dice qué corregir.
      if (d.problem?.accountFix) {
        stopWaiting();
        $("cv-meta").textContent = d.sourceLabel;
        $("cv-copy").hidden = true; lastValue = "";
        setEmpty(`<b>${escapeHtml(d.problem.message)}</b><span>Corrígelo y toca Actualizar.</span>`);
        return;
      }
      if (d.totp) {
        $("cv-meta").textContent = d.sourceLabel + " · cambia cada 30 s";
        lastValue = d.totp.code;
        $("cv-copy").hidden = false;
        $("cv-copy").textContent = "Copiar código " + d.totp.code;
        showCard(d.totp.code, "", false, false);
        startTotpTimer(d.totp.secondsRemaining);
        return;
      }
      const when = d.receivedAtIso
        ? ` · llegó a las <b style="color:#FFFAF3">${d.receivedAtLima}</b> (${agoText(d.receivedAtIso)})`
        : (d.receivedAt ? " · " + d.receivedAt : "");
      $("cv-meta").innerHTML = escapeHtml(d.sourceLabel) + when + (d.subject ? " · " + escapeHtml(d.subject) : "") +
        (d.accountChange ? ' · <b style="color:#FF8A80">⚠️ Es de cambio de contraseña/correo: no se lo pases al cliente</b>' : "");
      lastValue = d.found && d.value ? d.value : "";
      const isLink = d.kind === "link";
      $("cv-copy").hidden = !lastValue;
      $("cv-copy").textContent = isLink ? "Copiar enlace" : "Copiar código " + lastValue;
      if (d.html) $("cv-mail").srcdoc = d.html;
      if (lastValue) {
        const meta = current.platform + (d.receivedAtLima ? " · llegó a las " + d.receivedAtLima : "");
        showCard(lastValue, meta, isLink, !!d.html);
      } else if (d.html) {
        // Llegó un correo pero sin código reconocible: se muestra tal cual.
        $("cv-card").hidden = true;
        $("cv-empty").hidden = true;
        $("cv-mail").hidden = false;
      } else if (waitStart && Date.now() - waitStart >= WAIT_MS) {
        renderWaiting();
      } else {
        startWaiting();
        return;
      }
      stopWaiting();
    } catch (err) {
      setEmpty("<b>No se pudo consultar.</b><span>" + escapeHtml(err.message) + "</span>");
    } finally {
      btn.disabled = false; btn.textContent = "Actualizar";
    }
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // opts.modal: sale como ventana al centro (Cuentas) en vez de panel lateral.
  function open(account, opts) {
    $("cv-drawer-back").classList.toggle("cv-pop", !!(opts && opts.modal));
    current = account;
    lastValue = "";
    $("cv-email").textContent = account.email;
    $("cv-meta").textContent = account.platform;
    $("cv-copy").hidden = true;
    setEmpty("Cargando…");
    $("cv-drawer-back").hidden = false;
    refresh();
  }

  // 2FA: cuenta regresiva hasta el próximo código (cada 30 s) y se pide
  // el nuevo apenas cambia.
  let totpTick = null, totpNext = null;
  function stopTotpTimer() {
    clearInterval(totpTick); clearTimeout(totpNext);
    totpTick = null; totpNext = null;
    $("cv-card-bar").hidden = true;
  }
  function startTotpTimer(seconds) {
    stopTotpTimer();
    let left = Math.max(1, Number(seconds) || 30);
    const bar = $("cv-card-bar");
    bar.hidden = false;
    const paint = () => {
      $("cv-card-meta").innerHTML = current.platform + " · cambia en <b>" + left + " s</b>";
      bar.firstElementChild.style.width = (left / 30 * 100) + "%";
      bar.classList.toggle("low", left <= 5);
    };
    paint();
    totpTick = setInterval(() => { left = Math.max(0, left - 1); paint(); }, 1000);
    totpNext = setTimeout(() => { if (current) refresh(true); }, left * 1000 + 600);
  }

  function close() {
    stopTotpTimer();
    stopWaiting();
    $("cv-drawer-back").hidden = true;
    $("cv-mail").srcdoc = "";
    current = null;
  }

  // ─── Compartir link ───

  // Toda la suscripción: la bandeja de códigos del cliente (mis-codigos/…),
  // que vale mientras su cuenta siga vigente.
  let perm = null;        // { clients, picked, days, url }
  let permSeq = 0;
  const last9 = s => String(s || "").replace(/\D/g, "").slice(-9);
  const noPhone = s => String(s || "").replace(/\D/g, "").startsWith("000"); // cliente solo con correo
  const dmy = ymd => ymd.slice(8, 10) + "/" + ymd.slice(5, 7) + "/" + ymd.slice(0, 4);
  const daysTxt = n => n === 1 ? "1 día" : n + " días";

  async function panelApi(body) {
    const res = await fetch("/api/code-panels/account/" + current.id, {
      credentials: "include", method: body ? "POST" : "GET",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Error de red");
    return data;
  }

  /** minutes = 0: toda la suscripción. */
  function setMode(minutes) {
    clearTimeout(shareTimer);
    share = null;
    $("cv-share-wa").setAttribute("aria-disabled", "true");
    $("cv-share-wa").removeAttribute("href");
    $("cv-share-status").classList.remove("on");
    $("cv-perm").hidden = !!minutes;
    document.querySelectorAll("#cv-durations .cv-pill").forEach(p => p.classList.toggle("active", Number(p.dataset.min || 0) === minutes));
  }

  async function openPerm(phone) {
    setMode(0);
    const seq = ++permSeq;
    perm = { clients: [], picked: null, url: "" };
    $("cv-perm-phone").value = "";
    $("cv-perm-list").innerHTML = "";
    $("cv-share-url").textContent = "Cargando clientes…";
    $("cv-share-status").textContent = "";
    try {
      const d = await panelApi();
      if (seq !== permSeq) return;
      perm.clients = d.clients || [];
      perm.maintenance = !!d.maintenance;
      document.querySelectorAll("#cv-durations .cv-pill[data-min]").forEach(p => { p.hidden = !!d.onlyPermanent; });
      if (!perm.clients.length) { $("cv-share-url").textContent = d.reason || "Esta cuenta no tiene clientes."; return; }
      $("cv-perm-list").innerHTML = perm.clients.map((c, i) => `<button type="button" class="cv-pill" data-i="${i}">${
        escapeHtml(c.profileName || "Cliente")} · ${noPhone(c.phone) ? "solo correo" : "…" + escapeHtml(last9(c.phone).slice(-4))} · ${daysTxt(c.daysLeft)}</button>`).join("");
      const pre = phone ? perm.clients.find(c => last9(c.phone) === last9(phone)) : perm.clients.length === 1 ? perm.clients[0] : null;
      if (pre) pick(pre); else {
        paintPerm();
        if (phone) $("cv-share-url").textContent = "Este cliente ya venció o vence hoy: su bandeja no abriría.";
        else $("cv-perm-phone").focus();
      }
    } catch (err) { if (seq === permSeq) $("cv-share-url").textContent = err.message; }
  }

  async function pick(client) {
    const input = $("cv-perm-phone"), typed = last9(input.value);
    // Si el número escrito no es de nadie de la cuenta, se respeta: escribe desde otro WhatsApp.
    if (typed.length < 9 || perm.clients.some(c => last9(c.phone) === typed)) input.value = noPhone(client.phone) ? "" : client.phone;
    if (perm.picked === client && perm.url) return paintPerm();
    perm.picked = client; perm.url = "";
    paintPerm();
    const seq = ++permSeq;
    try {
      const d = await panelApi({ phone: client.phone });
      if (seq !== permSeq) return;
      perm.url = d.url; share = { url: d.url };
      paintPerm();
    } catch (err) { if (seq === permSeq) $("cv-share-url").textContent = err.message; }
  }

  function paintPerm() {
    const c = perm.picked, wa = $("cv-share-wa"), status = $("cv-share-status");
    let digits = $("cv-perm-phone").value.replace(/\D/g, "");
    if (digits.length === 9) digits = "51" + digits;
    const owner = perm.clients.find(x => last9(x.phone) === last9(digits));
    $("cv-perm-list").querySelectorAll("[data-i]").forEach(b => b.classList.toggle("active", perm.clients[b.dataset.i] === c));
    $("cv-share-url").textContent = !c ? "Escribe el número o elige al cliente" : perm.url ? perm.url.replace(/^https:\/\//, "") : "Generando…";
    const ready = !!c && !!perm.url && digits.length >= 10;
    wa.toggleAttribute("aria-disabled", !ready);
    if (ready) {
      wa.href = "https://api.whatsapp.com/send?phone=" + digits + "&text=" + encodeURIComponent(
        `Hola 👋 Esta es tu bandeja de códigos de *${current.platform}*:\n${perm.url}\n\n` +
        `Guárdala: te sirve todo lo que dura tu suscripción (vence el ${dmy(c.expiresAt)}, te quedan ${daysTxt(c.daysLeft)}).\n\n` +
        `Cuando la app te pida un código, ábrela y toca *Actualizar*. Es solo tuya, no la compartas 🙏`);
    } else wa.removeAttribute("href");
    status.textContent = !c
      ? (digits.length >= 9 ? "Ese número no está en esta cuenta: elige abajo de qué cliente es." : "")
      : (c.profileName ? c.profileName + " · " : "") + `vence el ${dmy(c.expiresAt)} (${daysTxt(c.daysLeft)})` +
        (digits.length < 9 ? " · escribe su WhatsApp para enviarlo" : owner !== c ? " · se enviará a otro número" : "") +
        (perm.maintenance ? " · ⚠️ ahora vería el aviso de mantenimiento" : "");
  }

  async function makeLink(minutes) {
    $("cv-share-url").textContent = "Generando…";
    $("cv-share-status").textContent = "Abierto por el cliente: aún no";
    $("cv-share-status").classList.remove("on");
    setMode(minutes);
    const seq = ++permSeq;
    try {
      const d = await api("/" + current.id + "/link", { method: "POST", body: JSON.stringify({ minutes }) });
      if (seq !== permSeq) return;
      share = { token: d.token, minutes, url: d.url };
      $("cv-share-url").textContent = d.url.replace(/^https:\/\//, "");
      const slow = /disney/i.test(current.platform);
      const text = current.totp
        ? `Hola 👋 Aquí está tu código de verificación (2FA) de ${current.platform}. Ábrelo cuando estés en la pantalla del código (vence en ${minutes} minutos):\n${d.url}`
        : `Hola 👋 Aquí puedes ver tu código de ${current.platform} (vence en ${minutes} minutos):\n${d.url}` +
        (slow ? "\n\n⏳ El correo de Disney+ puede tardar hasta 4 minutos. Pide el código una sola vez y espera en la página: se actualiza sola." : "");
      $("cv-share-wa").href = "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
      $("cv-share-wa").removeAttribute("aria-disabled");
      pollShare();
    } catch (err) {
      if (seq !== permSeq) return;
      $("cv-share-url").textContent = err.message;
    }
  }

  async function pollShare() {
    clearTimeout(shareTimer);
    if (!share || $("cv-share-back").hidden) return;
    try {
      const s = await api("/link/" + share.token);
      const el = $("cv-share-status");
      const t = iso => new Date(iso).toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" });
      if (s.closedAt) { el.textContent = "El cliente ya ingresó y cerró el link ✓ (" + t(s.closedAt) + ")"; el.classList.add("on"); return; }
      if (s.state === "expired") { el.textContent = "El link venció" + (s.openedAt ? " (lo abrió a las " + t(s.openedAt) + ")" : " sin abrirse"); el.classList.remove("on"); return; }
      if (s.openedAt) { el.textContent = "Abierto por el cliente a las " + t(s.openedAt); el.classList.add("on"); }
    } catch { /* se reintenta */ }
    shareTimer = setTimeout(pollShare, 4000);
  }

  function openShare() {
    if (!current) return;
    $("cv-share-sub").textContent = current.platform + " · " + current.email;
    $("cv-share-back").hidden = false;
    // 2FA: 2, 5 o 10 min (2 por defecto). Correos: 5, 10 o 15 (Disney+ 10).
    const opts = current.totp ? [2, 5, 10] : [5, 10, 15];
    document.querySelectorAll("#cv-durations .cv-pill[data-min]").forEach((p, i) => { p.dataset.min = String(opts[i]); p.textContent = opts[i] + " min"; p.hidden = false; });
    openPerm(current.clientPhone);
  }

  function closeShare() {
    $("cv-share-back").hidden = true;
    clearTimeout(shareTimer);
    permSeq++;
    share = null;
  }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); } catch { return; }
    const old = btn.textContent;
    btn.textContent = "✓ Copiado";
    setTimeout(() => { btn.textContent = old; }, 1200);
  }

  function init() {
    $("cv-close").addEventListener("click", close);
    $("cv-drawer-back").addEventListener("click", e => { if (e.target.id === "cv-drawer-back") close(); });
    $("cv-refresh").addEventListener("click", () => refresh(false));
    $("cv-card-copy").addEventListener("click", e => { if (lastValue) copy(lastValue, e.currentTarget); });
    $("cv-card-toggle").addEventListener("click", e => {
      const frame = $("cv-mail");
      frame.hidden = !frame.hidden;
      e.currentTarget.textContent = frame.hidden ? "Ver correo completo" : "Ocultar correo";
    });
    $("cv-copy").addEventListener("click", e => { if (lastValue) copy(lastValue, e.currentTarget); });
    $("cv-share").addEventListener("click", openShare);
    $("cv-share-close").addEventListener("click", closeShare);
    $("cv-share-back").addEventListener("click", e => { if (e.target.id === "cv-share-back") closeShare(); });
    $("cv-share-copy").addEventListener("click", e => { if (share) copy(share.url, e.currentTarget); });
    $("cv-durations").addEventListener("click", e => {
      const p = e.target.closest(".cv-pill");
      if (p) p.dataset.perm ? openPerm(current.clientPhone) : makeLink(Number(p.dataset.min));
    });
    $("cv-perm-list").addEventListener("click", e => {
      const b = e.target.closest("[data-i]");
      if (b) pick(perm.clients[b.dataset.i]);
    });
    $("cv-perm-phone").addEventListener("input", () => {
      const typed = last9($("cv-perm-phone").value);
      const c = typed.length === 9 && perm.clients.find(x => last9(x.phone) === typed);
      if (c) pick(c); else paintPerm();
    });
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      if (!$("cv-share-back").hidden) closeShare();
      else if (!$("cv-drawer-back").hidden) close();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  // «Enviar link» directo desde la lista (sin abrir el correo primero).
  function shareDirect(account) {
    current = { ...account };
    openShare();
  }

  return { open, share: shareDirect };
})();
