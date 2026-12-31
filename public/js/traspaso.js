// 🚚 Traspasar cuenta (Accesos › ⋯): la cuenta se cayó y todos sus clientes
// pasan juntos a otra que esté entera libre. LiordarkTransfer.open(accountId)
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = d => (d ? new Date(d + "T00:00:00Z").toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "") : "sin fecha");
  const local = p => String(p).replace(/\D/g, "").slice(-9).replace(/(\d{3})(?=\d)/g, "$1 ");
  const internal = p => /^000\d{8}$/.test(String(p).replace(/\D/g, ""));
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const post = (path, body) => window.LiordarkAccess.api(path, { method: "POST", body: JSON.stringify(body) });

  async function open(accountId) {
    const A = window.LiordarkAccess;
    let v;
    try { v = await A.api(`/accounts/${accountId}/transfer`); } catch (e) { return alert(e.message); }
    if (!v.clients.length && !v.expired) return alert("Esta cuenta no tiene clientes que traspasar.");
    document.getElementById("transfer-modal")?.remove();
    const box = document.createElement("div");
    box.id = "transfer-modal"; box.className = "modal-backdrop";
    let total = v.clients.length, late = false;
    const who = c => esc(internal(c.phone) ? c.email || "Cliente con correo" : local(c.phone));
    let busy = false;
    const close = () => { if (busy) return; box.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    const frame = (title, body) => { box.innerHTML = `<div class="modal-card cmsg" role="dialog" aria-modal="true" aria-labelledby="tr-title"><div class="modal-head"><h3 id="tr-title">${title}</h3><button type="button" class="modal-x" data-x aria-label="Cerrar">✕</button></div>${body}<p class="form-error" id="tr-err" role="alert" hidden></p></div>`; };
    const fail = m => { const e = box.querySelector("#tr-err"); e.textContent = m; e.hidden = !m; };

    function ask() {
      const from = `<p class="ct-who"><b>${esc(v.platform)}</b> · ${esc(v.email)}</p>`;
      if (!v.targets.length) {
        return frame("🚚 Traspasar cuenta", `${from}<p class="mv-line warn">${v.tooSmall
          ? `Tus cuentas libres tienen pocos perfiles: necesitas una con ${v.need} libres.`
          : `No tienes otra cuenta de ${esc(v.platform)} entera libre. Agrega una y vuelve a tocar «Traspasar cuenta».`}</p>
          <div class="modal-actions"><button type="button" class="btn-primary" data-add>+ Agregar cuenta</button></div>`);
      }
      frame("🚚 Traspasar cuenta", `${from}
        <div class="ct-lab tr-lab">${v.group ? "Pasar juntos a " : "Pasar a "}${total === 1 ? "su cliente" : `sus ${total} clientes`} a:</div>
        <div class="cmsg-list tr-list" role="radiogroup" aria-label="Cuenta nueva">${v.targets.map((t, i) => `<label><input type="radio" name="tr-to" value="${t.id}"${i ? "" : " checked"}><span><b>${esc(t.email)}</b><small>Vence ${esc(fmt(t.expiresAt))}${t.seats ? ` · ${n(t.seats, "perfil libre", "perfiles libres")}` : ""}</small></span>${i ? "" : `<em>Recomendada</em>`}</label>`).join("")}</div>
        <p class="mv-line warn" id="tr-short" hidden></p>
        <details class="tr-who"><summary>Ver ${total === 1 ? "el cliente" : `los ${total} clientes`}</summary><ul class="cmsg-list">${v.clients.map(c => `<li><div><b>${who(c)}</b>${c.profile ? ` · ${esc(c.profile)}` : ""}<small>Hasta el ${esc(fmt(c.expiresAt))}${c.wholesaler ? " · 🏪 de mayorista" : c.email ? " · 📧 con correo" : " · sin correo"}</small></div></li>`).join("")}</ul></details>
        ${v.expired ? `<label class="tr-stop"><input type="checkbox" id="tr-late"${late ? " checked" : ""}><span>Pasar también a ${v.expired === 1 ? "1 que ya venció" : `los ${v.expired} que ya vencieron`}</span></label>` : ""}
        ${v.paused ? "" : `<label class="tr-stop"><input type="checkbox" id="tr-stop" checked><span>Parar la venta de la cuenta caída</span></label>`}
        <p class="ct-hint">Cada cliente conserva su fecha y recibe sus datos nuevos por la campanita y por correo.</p>
        <div class="modal-actions"><button type="button" class="btn-secondary" data-x>Cancelar</button><button type="button" class="btn-primary" id="tr-go"${total ? "" : " disabled"}>Traspasar ${n(total, "cliente", "clientes")}</button></div>`);
      const warn = () => {
        const t = v.targets.find(x => x.id === Number(box.querySelector("[name=tr-to]:checked").value)), w = box.querySelector("#tr-short");
        w.hidden = !t.short; w.textContent = t.short ? `⚠️ ${n(t.short, "cliente termina", "clientes terminan")} después de que venza esta cuenta: tendrás que renovarla.` : "";
      };
      box.querySelectorAll("[name=tr-to]").forEach(r => r.addEventListener("change", warn)); warn();
      box.querySelector("#tr-late")?.addEventListener("change", async e => {
        const keep = box.querySelector("[name=tr-to]:checked").value; e.target.disabled = true;
        try { await reload(e.target.checked); } catch (x) { e.target.checked = late; e.target.disabled = false; return fail(x.message); }
        ask(); const same = box.querySelector(`[name=tr-to][value="${keep}"]`); if (same) same.click();
      });
    }

    // En grupo aparecen o se quitan filas: se vuelve a cargar la plataforma entera.
    let moved = 0;
    const refresh = () => (v.group ? A.reloadOpenPlatform() : A.refreshAccounts([accountId, moved])).catch(() => {});

    async function reload(withLate) {
      v = await A.api(`/accounts/${accountId}/transfer${withLate ? "?vencidos=1" : ""}`);
      late = withLate; total = v.clients.length;
    }

    async function go() {
      const to = Number(box.querySelector("[name=tr-to]:checked").value), stop = box.querySelector("#tr-stop"), b = box.querySelector("#tr-go");
      busy = true; b.disabled = true; b.textContent = "Traspasando…"; fail("");
      let r;
      try { r = await post(`/accounts/${accountId}/transfer`, { targetAccountId: to, pauseSource: !!(stop && stop.checked), withExpired: late }); }
      catch (e) {
        busy = false;
        // La lista pudo cambiar: se vuelve a cargar con lo que hay ahora.
        try { await reload(late); if (total || v.expired) ask(); } catch { b.disabled = false; }
        return fail(e.message);
      }
      busy = false; moved = to;
      refresh();
      const wa = r.clients.filter(c => c.whatsapp).length;
      frame(`✅ ${n(r.clients.length, "cliente traspasado", "clientes traspasados")}`, `
        <p class="ct-who">Ahora en <b>${esc(r.email)}</b></p>
        ${r.codesWarning ? `<p class="mv-line warn">⚠️ ${esc(r.codesWarning)}</p>` : ""}
        <ul class="cmsg-list">${r.clients.map(c => `<li><div><b>${who({ phone: c.phone, email: (v.clients.find(x => x.phone === c.phone) || {}).email })}</b>${c.profile ? ` · ${esc(c.profile)}` : ""}<small>${c.wholesaler ? "🏪 Avisado a su mayorista" : (v.clients.find(x => x.phone === c.phone) || {}).email ? "📧 Correo en camino" : "🔔 Avisado en su campanita"}</small></div><span class="cmsg-st"></span>${c.whatsapp ? `<a class="btn-secondary btn-sm" data-wa target="_blank" rel="noopener" href="${esc(A.waLink(c.phone, c.message))}">WhatsApp</a>` : ""}</li>`).join("")}</ul>
        ${wa ? `<p class="ct-hint">WhatsApp abre su chat con los datos nuevos ya escritos.</p>` : ""}
        ${r.paused ? `<p class="ct-hint">⏸ La cuenta caída ya no se vende.</p>` : ""}
        <div class="modal-actions"><button type="button" class="btn-secondary" id="tr-undo">↩️ Reversa</button><button type="button" class="btn-primary" data-x>Listo</button></div>`);
      box.querySelector("#tr-undo").addEventListener("click", async e => {
        if (!confirm(`¿Regresar a ${r.clients.length === 1 ? "este cliente" : `los ${r.clients.length} clientes`} a la cuenta anterior?`)) return;
        busy = true; e.target.disabled = true; e.target.textContent = "Regresando…";
        try {
          const u = await post(`/accounts/${accountId}/transfer/undo`, { undoIds: r.clients.map(c => c.undoId).filter(Boolean), resumeIds: r.pausedIds, createdIds: r.created });
          busy = false; refresh();
          if (u.failed.length) { e.target.remove(); fail(`Regresaron ${u.back}. No se pudo con ${u.failed.join(" ")}`); }
          else { close(); if (window.MP && MP.toast) MP.toast(`↩️ ${n(u.back, "cliente regresó", "clientes regresaron")} a su cuenta anterior`); }
        } catch (x) { busy = false; e.target.disabled = false; e.target.textContent = "↩️ Reversa"; fail(x.message); }
      });
    }

    box.addEventListener("click", e => {
      if (e.target.closest("[data-x]")) return close();
      if (e.target.closest("[data-add]")) { close(); return A.openBulkAdd({ platform: v.platform }); }
      if (e.target.closest("#tr-go") && !busy) return go();
      const w = e.target.closest("[data-wa]"); if (w) w.parentElement.querySelector(".cmsg-st").textContent = "✅ Abierto";
    });
    ask();
    document.body.appendChild(box);
  }

  window.LiordarkTransfer = { open };
})();
