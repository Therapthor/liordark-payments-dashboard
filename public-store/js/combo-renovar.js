(() => {
  "use strict";
  // «Renovar combo» (Mis cuentas): el cliente deja, quita o cambia productos.
  // Lo que deja conserva su cuenta. El precio lo calcula siempre el servidor.
  // open({ combo, products, chip, api, days }): products = lo que hay en stock para cambiar.
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const up = s => String(s || "").trim().toUpperCase();
  const LOAD = "Calculando…";

  async function open({ combo, products, chip, api, days }) {
    if (document.getElementById("combo-renew-modal")) return;
    const el = document.createElement("div");
    el.id = "combo-renew-modal";
    el.className = "modal-backdrop";
    el.innerHTML = `<div class="modal-card cr-card" role="dialog" aria-modal="true" aria-labelledby="cr-title">
        <button class="modal-close" type="button" data-cr="close" aria-label="Cerrar">✕</button>
        <h2 id="cr-title">Renueva tu combo</h2>
        <p class="cr-sub">Déjalo igual, o quita y cambia lo que quieras.</p>
        <ul class="cr-list"></ul>
        <div class="cr-foot">
          <div class="cr-sum"><span class="cr-note" aria-live="polite">${LOAD}</span><span class="cr-price" aria-live="polite"></span></div>
          <p class="form-error cr-error" hidden></p>
          <button class="btn-primary cr-go" type="button" disabled>${LOAD}</button>
        </div>
      </div>`;
    document.body.appendChild(el);
    const $ = s => el.querySelector(s);
    const back = document.activeElement;
    const close = () => { el.remove(); document.removeEventListener("keydown", onKey); if (back && back.focus) back.focus(); };
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    $(".modal-close").focus();

    let items = [], picking = null, seq = 0, timer = null;
    const state = new Map(); // plataforma → { gone: true } | { swap: producto }
    const body = () => {
      const list = [...state.entries()];
      return { key: combo.key, remove: list.map(([p]) => p), add: list.filter(([, s]) => s.swap).map(([, s]) => up(s.swap.platform)) };
    };
    const until = p => { const d = days(p); return d == null ? "" : d <= 0 ? "vence hoy" : d === 1 ? "te dura hasta mañana" : `te dura ${d} días más`; };
    const kept = () => items.filter(i => !state.has(i.platform)).length;

    function options(it) {
      const used = new Set([...items.map(i => up(i.platform)), ...[...state.values()].filter(s => s.swap).map(s => up(s.swap.platform))]);
      return products.filter(p => !used.has(up(p.platform)));
    }

    function rows() {
      $(".cr-list").innerHTML = items.map((it, i) => {
        const s = state.get(it.platform);
        if (picking === it.platform) {
          const opts = options(it);
          return `<li class="cr-row is-picking"><div class="cr-main">${chip(it.platform)}<div class="cr-info"><b>Cambiar ${esc(it.label)} por:</b></div>
              <button type="button" class="cr-btn" data-cr="cancel">Cancelar</button></div>
            <div class="cr-opts">${opts.length ? opts.map(p => `<button type="button" class="cr-opt" data-cr="pick" data-i="${i}" data-p="${esc(p.platform)}">${chip(p.platform)}<span class="cr-opt-name">${esc(p.title)}</span><b>S/ ${esc(p.price)}</b></button>`).join("") : `<p class="cr-note">No hay otros productos disponibles ahora.</p>`}</div></li>`;
        }
        if (s && s.swap) return `<li class="cr-row is-new"><div class="cr-main">${chip(s.swap.platform)}<div class="cr-info"><b>${esc(s.swap.title)}</b><span>Cuenta nueva apenas pagues · en vez de ${esc(it.label)} (${esc(until(it.platform))})</span></div>
            <button type="button" class="cr-btn" data-cr="undo" data-i="${i}">Deshacer</button></div></li>`;
        if (s) return `<li class="cr-row is-gone"><div class="cr-main">${chip(it.platform)}<div class="cr-info"><b>${esc(it.label)}</b><span>No se renueva: ${esc(until(it.platform))}</span></div>
            <button type="button" class="cr-btn" data-cr="undo" data-i="${i}">Deshacer</button></div></li>`;
        const last = kept() <= 1;
        return `<li class="cr-row"><div class="cr-main">${chip(it.platform)}<div class="cr-info"><b>${esc(it.label)}</b><span>${last ? "Sigue tu misma cuenta · +30 días. Al menos una debe seguir" : "Sigue tu misma cuenta · +30 días"}</span></div></div>
          ${last ? "" : `<div class="cr-acts"><button type="button" class="cr-btn" data-cr="swap" data-i="${i}">Cambiar</button><button type="button" class="cr-btn" data-cr="gone" data-i="${i}">Quitar</button></div>`}</li>`;
      }).join("");
    }

    async function quote() {
      const mine = ++seq, go = $(".cr-go"), err = $(".cr-error");
      go.disabled = true;
      err.hidden = true;
      try {
        const q = await api("/renewals/combo", { method: "POST", body: { ...body(), quote: true } });
        if (mine !== seq || !el.isConnected) return;
        if (!items.length) { items = q.items; rows(); }
        $(".cr-price").innerHTML = (q.changed && q.before !== q.price ? `<s>S/ ${esc(q.before)}</s> ` : "") + `S/ ${esc(q.price)}`;
        $(".cr-note").textContent = !q.changed ? (q.oneMonth ? "1 mes más de tu combo" : "El mismo precio que pagaste") : q.pct ? `Incluye ${q.pct}% de descuento por combo` : "Con 1 producto no hay descuento de combo";
        go.textContent = `Renovar por S/ ${q.price}`;
        go.disabled = false;
      } catch (e) {
        if (mine !== seq || !el.isConnected) return;
        err.textContent = e.message || "No se pudo calcular. Intenta de nuevo.";
        err.hidden = false;
        go.textContent = "Renovar combo";
        $(".cr-note").textContent = "";
        $(".cr-price").textContent = "";
      }
    }
    const refresh = () => { rows(); $(".cr-go").disabled = true; clearTimeout(timer); timer = setTimeout(quote, 200); };

    el.addEventListener("click", async e => {
      if (e.target === el) return close();
      const b = e.target.closest("[data-cr], .cr-go");
      if (!b) return;
      const act = b.dataset.cr, it = items[Number(b.dataset.i)];
      if (act === "close") return close();
      if (act === "cancel") { picking = null; return rows(); }
      if (act === "swap") { picking = it.platform; return rows(); }
      if (act === "gone") { picking = null; state.set(it.platform, { gone: true }); return refresh(); }
      if (act === "undo") { picking = null; state.delete(it.platform); return refresh(); }
      if (act === "pick") {
        const p = products.find(x => x.platform === b.dataset.p);
        if (p) state.set(it.platform, { swap: p });
        picking = null;
        return refresh();
      }
      b.disabled = true;
      b.textContent = "Abriendo el pago…";
      try {
        const { code } = await api("/renewals/combo", { method: "POST", body: body() });
        location.href = "/renovar.html?pack=" + encodeURIComponent(code);
        setTimeout(close, 1500); // si vuelve con «atrás», no queda abierto a medias
      } catch (err) { await quote(); if (el.isConnected && err.message) { $(".cr-error").textContent = err.message; $(".cr-error").hidden = false; } }
    });
    await quote();
  }

  window.MangoComboRenew = { open };
})();
