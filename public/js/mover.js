// Accesos: arrastrar un perfil a otra cuenta. Siempre activo (sin botón): se toma la fila
// de un cliente, se suelta en un perfil libre de otra cuenta y se confirma. Cancelar la
// devuelve a su lugar. En el celular se activa manteniendo el dedo sobre la fila.
(function () {
  "use strict";
  const NO_DRAG = "button, a, input, select, textarea, label, summary";
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const dmy = iso => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
  const d9 = p => String(p || "").replace(/\D/g, "").slice(-9);
  const onlyMail = p => /^000/.test(String(p || ""));
  const who = p => onlyMail(p) ? "este cliente" : d9(p).replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3");
  const toast = t => { if (window.MP && MP.toast) MP.toast(t, 3600); };
  const cardOf = node => node.closest(".access-account");

  let press = null;   // fila presionada, aún sin mover
  let s = null;       // arrastre en curso
  let doneBox = null;

  // ── Tomar la fila ──
  document.addEventListener("pointerdown", (e) => {
    if (s || !e.isPrimary || e.button !== 0) return;
    const row = e.target.closest && e.target.closest("tr[data-mv]");
    if (!row || e.target.closest(NO_DRAG)) return;
    press = { row, id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse" };
    if (press.touch) press.timer = setTimeout(() => { if (press) { if (navigator.vibrate) navigator.vibrate(12); lift(); } }, 380);
  });
  function unpress() { if (press) clearTimeout(press.timer); press = null; }

  document.addEventListener("pointermove", (e) => {
    if (press && e.pointerId === press.id) {
      const far = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      if (press.touch) { if (far > 9) unpress(); return; }
      if (far < 6) return;
      press.x = e.clientX; press.y = e.clientY;
      lift();
    }
    if (s && s.phase === "drag" && e.pointerId === s.pointerId) { s.px = e.clientX; s.py = e.clientY; }
  });
  document.addEventListener("pointerup", (e) => {
    unpress();
    if (s && s.phase === "drag" && e.pointerId === s.pointerId) { s.px = e.clientX; s.py = e.clientY; drop(); }
  });
  document.addEventListener("pointercancel", (e) => { unpress(); if (s && s.phase === "drag" && e.pointerId === s.pointerId) goHome(); });
  window.addEventListener("blur", () => { unpress(); if (s && s.phase === "drag") goHome(); });
  document.addEventListener("dragstart", (e) => { if (e.target.nodeType === 3 || (e.target.closest && e.target.closest("tr[data-mv]"))) if (press || s) e.preventDefault(); });
  document.addEventListener("contextmenu", (e) => { if ((s && s.phase === "drag") || (press && press.touch)) e.preventDefault(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !s || (s.phase !== "drag" && s.phase !== "ask")) return;
    e.preventDefault(); e.stopPropagation(); goHome();
  }, true);
  // Con la ficha en el dedo, la página no se desplaza sola.
  const holdScroll = (e) => { if (s && s.phase === "drag" && e.cancelable) e.preventDefault(); };
  ["access-platform-detail-accounts", "access-search-results"].forEach(id => {
    const box = document.getElementById(id);
    if (box) box.addEventListener("touchmove", holdScroll, { passive: false });
  });

  function lift() {
    const { row, x, y, id } = press;
    unpress();
    let ctx;
    try { ctx = JSON.parse(row.dataset.mv); } catch { return; }
    if (doneBox) closeDone();
    const card = cardOf(row), r = row.getBoundingClientRect();
    const sel = window.getSelection && window.getSelection();
    if (sel) sel.removeAllRanges();

    const chip = el("div", "mv-chip");
    const face = el("span", "mv-face", (String(ctx.profileName).match(/\d+/) || ["👤"])[0]);
    const txt = el("span", "mv-txt");
    txt.append(el("b", "", onlyMail(ctx.clientPhone) ? "Cliente solo con correo" : who(ctx.clientPhone)),
      el("small", "", [ctx.profileName, ctx.expiresAt ? "vence " + dmy(ctx.expiresAt) : ""].filter(Boolean).join(" · ")));
    chip.append(face, txt, el("span", "mv-plus", "+"));
    chip.style.width = r.width + "px";
    chip.style.height = r.height + "px";
    document.body.appendChild(chip);

    s = {
      phase: "drag", pointerId: id, ctx, chip, card, px: x, py: y,
      box: card.parentElement, platform: card.dataset.platform, srcAcc: Number(card.dataset.accountId),
      x: r.left + r.width / 2, y: r.top + r.height / 2, vx: 0, vy: 0, target: null, info: null, last: performance.now(),
    };
    const me = s;
    me.ready = window.LiordarkAccess.api("/profiles/" + ctx.id + "/move-info").then(info => {
      me.info = info;
      if (s === me && me.phase === "drag") { mark(); showBest(); }
    }).catch(err => { me.error = err.message || "No se pudo leer las cuentas."; });
    row.classList.add("mv-src");
    document.body.classList.add("mv-on");
    mark();
    void chip.offsetWidth; // que la ficha se encoja desde el tamaño de la fila
    chip.classList.add("up");
    chip.style.width = Math.min(300, window.innerWidth - 40) + "px";
    chip.style.height = "64px";
    s.raf = requestAnimationFrame(frame);
  }

  // ── A dónde puede ir ──
  const srcRow = () => s.box.querySelector(`tr[data-profile-id="${s.ctx.id}"]`);
  function canGo(card) {
    if (!card || card.dataset.platform !== s.platform || Number(card.dataset.accountId) === s.srcAcc) return false;
    return s.info ? s.info.targets.some(t => t.id === Number(card.dataset.accountId)) : !!card.querySelector("tr[data-mv-free]");
  }
  function mark() {
    s.box.querySelectorAll(".access-account").forEach(card => {
      const ok = canGo(card);
      card.classList.toggle("mv-no", !ok && card !== s.card);
      card.querySelectorAll("tr[data-mv-free]").forEach(row => row.classList.toggle("mv-ok", ok));
    });
  }
  function clearMarks() {
    document.querySelectorAll(".mv-no, .mv-ok, .mv-over").forEach(n => n.classList.remove("mv-no", "mv-ok", "mv-over"));
    document.querySelectorAll(".mv-best").forEach(n => n.remove());
    document.body.classList.remove("mv-on");
  }
  /** «Mejor opción» siempre a la vista: se puede soltar ahí sin buscar la cuenta en la lista. */
  function showBest() {
    const card = s.info.bestId && s.box.querySelector(`.access-account[data-account-id="${s.info.bestId}"]`);
    const row = card && card.querySelector("tr.mv-ok");
    if (!row) return;
    const t = s.info.targets.find(x => x.id === s.info.bestId);
    if (!t) return;
    const b = el("div", "mv-best");
    b.append(el("b", "", "⭐ Mejor opción: suelta aquí"), el("small", "", mailOf(card) + (t.expiresAt ? " · vence " + dmy(t.expiresAt) : "")));
    b._row = row;
    document.body.appendChild(b);
  }
  const mailOf = card => card.dataset.email || "";

  function rowUnder(x, y) {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return null;
    const best = hit.closest(".mv-best");
    if (best) return { row: best._row, best };
    const card = cardOf(hit);
    if (!card || !s.box.contains(card)) return null;
    if (!canGo(card)) return { card, row: null };
    return { card, row: hit.closest("tr.mv-ok") || card.querySelector("tr.mv-ok") };
  }

  function scrollerOf(node) {
    for (let n = node.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 4) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  // ── Movimiento (resorte) ──
  function frame(now) {
    if (!s) return;
    const dt = Math.min(0.032, Math.max(0.001, (now - s.last) / 1000));
    s.last = now;
    let gx = s.px, gy = s.py, k = 520, c = 38;
    if (s.phase === "drag") {
      const edge = window.innerWidth <= 700 ? 140 : 90, // en el celular la barra de abajo tapa el borde
        vh = window.innerHeight;
      const push = s.py < edge ? s.py - edge : s.py > vh - edge ? s.py - (vh - edge) : 0;
      if (push) (s.scroller || (s.scroller = scrollerOf(s.box))).scrollTop += push * 14 * dt;
      const over = rowUnder(s.px, s.py);
      setTarget(over && over.row, over);
      if (s.target && !(over && over.best)) { // imán: la ficha se inclina hacia el perfil libre
        const r = s.target.getBoundingClientRect();
        if (r.height && s.py > r.top - 20 && s.py < r.bottom + 20) { gx += (r.left + r.width / 2 - gx) * 0.22; gy += (r.top + r.height / 2 - gy) * 0.5; }
      }
    } else {
      const at = s.phase === "home" ? srcRow() : s.target;
      const r = at && at.isConnected ? at.getBoundingClientRect() : null;
      if (r && r.height) {
        gx = r.left + r.width / 2; gy = r.top + r.height / 2;
        s.chip.style.width = r.width + "px"; s.chip.style.height = r.height + "px";
      } else { gx = s.x; gy = s.y; }
      k = 260; c = 27;
    }
    if (calm.matches) { s.x = gx; s.y = gy; s.vx = s.vy = 0; } else {
      for (let i = 0; i < 2; i++) {
        const h = dt / 2;
        s.vx += ((gx - s.x) * k - s.vx * c) * h; s.vy += ((gy - s.y) * k - s.vy * c) * h;
        s.x += s.vx * h; s.y += s.vy * h;
      }
    }
    const tilt = s.phase === "drag" ? Math.max(-5, Math.min(5, s.vx / 220)) : 0;
    s.chip.style.transform = `translate3d(${s.x}px, ${s.y}px, 0) translate(-50%, -50%) rotate(${tilt.toFixed(2)}deg)`;
    if (s.phase === "home" && ((Math.hypot(gx - s.x, gy - s.y) < 1.5 && Math.hypot(s.vx, s.vy) < 30) || now - s.homeAt > 1400)) return finishHome();
    s.raf = requestAnimationFrame(frame);
  }

  function setTarget(row, over) {
    if (s.target !== row) {
      if (s.target) s.target.classList.remove("mv-over");
      if (row) row.classList.add("mv-over");
      s.target = row || null;
      s.chip.classList.toggle("ok", !!row);
      document.querySelectorAll(".mv-best").forEach(b => b.classList.toggle("on", !!(over && over.best)));
    }
    // Cuenta cerrada: se abre sola si la ficha se queda encima.
    const shut = row && over && over.card && !over.card.open ? over.card : null;
    if (shut !== s.shut) { clearTimeout(s.shutTimer); s.shut = shut; if (shut) s.shutTimer = setTimeout(() => { shut.open = true; }, 450); }
  }

  // ── Soltar ──
  async function drop() {
    const me = s, over = rowUnder(s.px, s.py);
    setTarget(over && over.row, over);
    clearTimeout(s.shutTimer);
    document.addEventListener("click", eatClick, true);
    setTimeout(() => document.removeEventListener("click", eatClick, true), 0);
    if (!s.target) {
      if (over && over.card && over.card !== s.card) toast("Esa cuenta no tiene un perfil libre para este cliente");
      return goHome();
    }
    s.phase = "wait";
    s.chip.classList.remove("up", "ok");
    s.chip.classList.add("set");
    const card = cardOf(s.target);
    card.open = true;
    const r = s.target.getBoundingClientRect();
    if (r.top < 90 || r.bottom > window.innerHeight - 260) s.target.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
    document.querySelectorAll(".mv-best").forEach(n => n.remove());
    await me.ready;
    if (s !== me || me.phase !== "wait") return;
    if (!me.info || !canGo(card)) { toast(me.error || "Esa cuenta no puede recibir a este cliente"); return goHome(); }
    ask(card);
  }
  function eatClick(e) { e.preventDefault(); e.stopPropagation(); }

  function place(label, mail, prof) {
    const d = el("div", "mv-place");
    d.append(el("small", "", label), el("b", "", mail), el("span", "", prof));
    return d;
  }

  function ask(card) {
    s.phase = "ask";
    const { ctx, info } = s, t = info.targets.find(x => x.id === Number(card.dataset.accountId));
    const veil = el("div", "mv-veil"), box = el("div", "mv-sheet");
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", "Confirmar cambio de cuenta");
    const route = el("div", "mv-route");
    route.append(place("De", ctx.email, info.full ? "Cuenta completa" : ctx.profileName || ""), el("span", "mv-arrow", "→"),
      place("A", mailOf(card), info.full ? "Cuenta completa" : s.target.dataset.mvFree || ""));
    box.append(el("h3", "", `¿Mover a ${who(ctx.clientPhone)}?`), route);
    if (ctx.expiresAt) box.append(el("p", "mv-line", `📅 Conserva su fecha: ${dmy(ctx.expiresAt)}`));
    box.append(el("p", "mv-line", info.wholesaler ? "🏪 Es cliente de un mayorista: el aviso le llega al mayorista."
      : info.email ? `📧 Sus datos nuevos le llegan a ${info.email}`
      : "🔔 No tiene correo registrado: lo verá en su campanita. Al terminar puedes enviárselo por WhatsApp."));
    const warn = t => box.append(el("p", "mv-line warn", "⚠️ " + t));
    if (t && !t.covers) warn(`Esa cuenta vence antes (${dmy(t.expiresAt)}) que la suscripción del cliente.`);
    if (s.target.dataset.mvPin) warn("El cliente anterior de ese perfil conoce el PIN.");
    if (ctx.renews) warn("Está marcado como «renueva ✅»: vuelve a marcarlo en la cuenta nueva.");
    const acts = el("div", "mv-acts"), no = el("button", "btn-secondary", "Cancelar"), yes = el("button", "btn-primary", info.email ? "Mover y enviar correo" : "Mover y avisar");
    no.type = yes.type = "button";
    acts.append(no, yes);
    box.append(acts);
    document.body.append(veil, box);
    Object.assign(s, { veil, sheet: box });
    // Cerca del perfil donde se soltó, sin taparlo; en el celular, abajo.
    const put = () => {
      if (!box.isConnected || !s || window.innerWidth <= 700) return;
      const r = s.target.getBoundingClientRect(), h = box.offsetHeight, w = box.offsetWidth, below = r.bottom + 14;
      const up = below + h > window.innerHeight - 12;
      box.style.top = Math.max(12, up ? r.top - h - 14 : below) + "px";
      box.style.left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + "px";
      box.style.transformOrigin = up ? "50% 100%" : "50% 0%";
    };
    put();
    s.put = put;
    window.addEventListener("scroll", put, true);
    window.addEventListener("resize", put);
    requestAnimationFrame(() => { veil.classList.add("in"); box.classList.add("in"); });
    veil.addEventListener("click", () => { if (s && s.phase === "ask") goHome(); });
    no.addEventListener("click", () => { if (s && s.phase === "ask") goHome(); });
    yes.addEventListener("click", () => confirmMove(yes, no));
    box.addEventListener("keydown", (e) => { // Tab se queda en la ventana
      if (e.key !== "Tab") return;
      e.preventDefault(); (document.activeElement === yes ? no : yes).focus();
    });
    yes.focus({ preventScroll: true });
  }

  function closeAsk() {
    if (!s || !s.veil) return;
    const { veil, put, sheet: box } = s;
    window.removeEventListener("scroll", put, true);
    window.removeEventListener("resize", put);
    veil.classList.remove("in"); box.classList.remove("in");
    setTimeout(() => { veil.remove(); box.remove(); }, 260);
    s.veil = null;
  }

  async function confirmMove(yes, no) {
    if (!s || s.phase !== "ask") return;
    const me = s, dstAcc = Number(cardOf(me.target).dataset.accountId), mail = mailOf(cardOf(me.target)), prof = me.target.dataset.mvFree;
    me.phase = "busy";
    yes.disabled = no.disabled = true;
    yes.textContent = "Moviendo…";
    let r;
    try {
      r = await window.LiordarkAccess.api("/profiles/" + me.ctx.id + "/move", { method: "POST", body: JSON.stringify({ targetProfileId: Number(me.target.dataset.profileId) }) });
    } catch (err) {
      toast(err.message || "No se pudo mover");
      goHome();
      window.LiordarkAccess.refreshAccounts([dstAcc]).catch(() => {});
      return;
    }
    const targetId = me.target.dataset.profileId;
    closeAsk();
    me.chip.classList.add("done");
    try { await window.LiordarkAccess.refreshAccounts([me.srcAcc, dstAcc]); } catch { /* ya se movió; la lista se verá al recargar */ }
    const row = document.querySelector(`tr[data-profile-id="${targetId}"]`);
    if (row) { me.target = row; row.classList.add("mv-land"); setTimeout(() => row.classList.remove("mv-land"), 1600); }
    me.chip.classList.add("out");
    setTimeout(() => { cancelAnimationFrame(me.raf); me.chip.remove(); }, 380);
    clearMarks();
    s = null;
    showDone(r, me, [me.srcAcc, dstAcc], me.info.full ? mail : `${mail} · ${prof}`);
  }

  // ── Volver a su lugar ──
  function goHome() {
    if (!s || s.phase === "home") return;
    closeAsk();
    clearTimeout(s.shutTimer);
    if (s.target) s.target.classList.remove("mv-over");
    clearMarks();
    s.phase = "home"; s.homeAt = performance.now();
    s.chip.classList.remove("up", "ok");
    s.chip.classList.add("set");
    const row = srcRow(), r = row && row.getBoundingClientRect();
    if (r && r.height && (r.bottom < 80 || r.top > window.innerHeight - 80)) row.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
  }
  function finishHome() {
    const { chip } = s, row = srcRow();
    if (row) row.classList.remove("mv-src");
    chip.classList.add("out");
    setTimeout(() => chip.remove(), 300);
    s = null;
  }

  // ── Listo: WhatsApp y Reversa a la mano ──
  function closeDone() {
    if (!doneBox) return;
    const b = doneBox; doneBox = null;
    clearTimeout(b._t); b.classList.remove("in");
    setTimeout(() => b.remove(), 260);
  }
  function showDone(r, me, accounts, dest) {
    const b = doneBox = el("div", "mv-done"), { info, ctx } = me;
    b.setAttribute("role", "status");
    b.append(el("b", "", "✅ Cliente movido"), el("span", "", dest),
      el("span", "", info.wholesaler ? "🏪 Avisado a su mayorista" : info.email ? "📧 Correo en camino con sus datos nuevos" : "🔔 Avisado en su campanita"));
    if (r.codesWarning) b.append(el("span", "warn", "⚠️ " + r.codesWarning));
    const acts = el("div", "mv-acts");
    if (!info.wholesaler && !onlyMail(ctx.clientPhone)) {
      const wa = el("a", "btn-secondary btn-sm", "💬 WhatsApp");
      wa.href = window.LiordarkAccess.waLink(ctx.clientPhone, r.message); wa.target = "_blank"; wa.rel = "noopener";
      acts.append(wa);
    }
    if (r.undoId && window.LiordarkReplace) {
      const un = el("button", "btn-secondary btn-sm", "↩️ Reversa"); un.type = "button";
      un.addEventListener("click", async () => {
        clearTimeout(b._t);
        if (await window.LiordarkReplace.undo(r.undoId, who(ctx.clientPhone), () => window.LiordarkAccess.refreshAccounts(accounts))) { if (doneBox === b) closeDone(); }
      });
      acts.append(un);
    }
    const x = el("button", "btn-secondary btn-sm", "Cerrar"); x.type = "button"; x.addEventListener("click", closeDone);
    acts.append(x);
    b.append(acts);
    document.body.appendChild(b);
    requestAnimationFrame(() => b.classList.add("in"));
    const arm = () => { clearTimeout(b._t); b._t = setTimeout(() => { if (doneBox === b) closeDone(); }, 10000); };
    b.addEventListener("pointerenter", () => clearTimeout(b._t));
    b.addEventListener("pointerleave", arm);
    arm();
  }
})();
