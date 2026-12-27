// 📣 Mensaje o advertencia a clientes (Accesos y Clientes).
//   · Correo: sale desde el panel a quien tiene uno registrado.
//   · WhatsApp: a mano; el botón abre el chat del cliente con el texto puesto.
// LiordarkMessage.open({ platform, people: [{ phone, profile }] })
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const key = p => String(p).replace(/\D/g, "").slice(-9);
  const W = "⚠️ *Aviso importante*\n\n";
  // c = « de *Netflix*» · u = « (Perfil 2)», solo si es un cliente.
  const TEXTS = {
    warning: [
      ["No cambiar datos", (c) => `${W}Hola 👋 Por favor no cambies el correo, la contraseña, el PIN ni el nombre del perfil de tu cuenta${c}.\n\nSi se cambian, la cuenta puede fallar y pierdes la garantía.`],
      ["Muchos dispositivos", (c) => `${W}Hola 👋 Tu cuenta${c} se está usando en más dispositivos de los permitidos.\n\nTu acceso es para una sola persona. Por favor cierra sesión en los demás para que no se bloquee.`],
      ["Usar solo tu perfil", (c, u) => `${W}Hola 👋 Por favor usa solo tu perfil${u} en tu cuenta${c}.\n\nLos otros perfiles son de otras personas.`],
      ["Último aviso", (c) => `${W}Hola 👋 Este es el último aviso sobre tu cuenta${c}.\n\nSi se vuelve a repetir, tendremos que retirar tu acceso.`],
      ["En blanco", () => W],
    ],
    message: [
      ["Saludo", (c) => `Hola 👋 Te escribimos de Liordark${c ? " por tu cuenta" + c : ""}.\n\n`],
      ["Falla en revisión", (c) => `Hola 👋 Tu cuenta${c} está con una falla y ya la estamos revisando.\n\nTe avisamos apenas quede lista. ¡Gracias por tu paciencia! 🥭`],
      ["Ya funciona", (c) => `Hola 👋 Tu cuenta${c} ya está funcionando ✅\n\nCierra la app y vuelve a abrirla. Si algo falla, escríbenos.`],
      ["Volver a entrar", (c) => `Hola 👋 Por favor cierra sesión en tu cuenta${c} y vuelve a entrar.\n\nTus datos están en «Mis cuentas» en liordark.com.`],
      ["En blanco", () => ""],
    ],
  };

  async function api(path, body) {
    const r = await fetch("/api/client-messages" + path, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || "No se pudo. Intenta de nuevo.");
    return d;
  }

  async function open({ platform = "", people = [] }) {
    const map = new Map();
    for (const p of people) {
      if (key(p.phone).length < 9) continue;
      const o = map.get(key(p.phone)) || { phone: p.phone, profiles: [] };
      if (p.profile) o.profiles.push(p.profile);
      map.set(key(p.phone), o);
    }
    const list = [...map.values()], one = list.length === 1;
    if (!list.length) return alert("Esta cuenta no tiene clientes a quienes escribirles.");
    let info;
    try { info = (await api("/contacts", { phones: list.map(p => p.phone) })).contacts; } catch (e) { return alert(e.message); }
    for (const p of list) Object.assign(p, info.find(c => key(c.phone) === key(p.phone)) || { email: "", whatsapp: true }, { phone: p.phone });
    const withMail = list.filter(p => p.email);

    document.getElementById("client-msg-modal")?.remove();
    const box = document.createElement("div");
    box.id = "client-msg-modal"; box.className = "modal-backdrop";
    const c = platform ? ` de *${platform}*` : "", u = one && list[0].profiles.length === 1 ? ` (*${list[0].profiles[0]}*)` : "";
    let kind = "message", pick = 0, sending = false;
    const textOf = () => TEXTS[kind][pick][1](c, u);
    const waBtn = (i, label, cls) => `<a class="${cls} cmsg-wa" data-wa="${i}" target="_blank" rel="noopener">${label}</a>`;
    const local = p => key(p).replace(/(\d{3})(?=\d)/g, "$1 ");
    box.innerHTML = `<div class="modal-card cmsg" role="dialog" aria-modal="true" aria-labelledby="cmsg-title">
      <div class="modal-head"><h3 id="cmsg-title">📣 ${one ? "Mensaje al cliente" : `Mensaje a ${list.length} clientes`}</h3><button type="button" class="modal-x" data-x aria-label="Cerrar">✕</button></div>
      <p class="ct-who">${platform ? `<b>${esc(platform)}</b>` : ""}${one ? `${platform ? " · " : ""}${list[0].profiles.length ? esc(list[0].profiles.join(", ")) + " · " : ""}${list[0].whatsapp ? esc(local(list[0].phone)) : esc(list[0].email)}` : ` · ${withMail.length} con correo`}</p>
      <div class="co-months cmsg-kind"><button type="button" data-k="message">💬 Mensaje</button><button type="button" data-k="warning">⚠️ Advertencia</button></div>
      <div class="cmsg-picks" aria-label="Textos listos"></div>
      <textarea id="cmsg-text" rows="8" maxlength="1500" aria-label="Mensaje" placeholder="Escribe tu mensaje…"></textarea>
      ${one ? `<p class="ct-hint">${list[0].bad ? "⚠️ A su correo no le están llegando los mensajes: mejor por WhatsApp." : list[0].email ? "Correo: " + esc(list[0].email) : "Este cliente no tiene correo registrado: envíaselo por WhatsApp."}</p>` : `
      <ul class="cmsg-list">${list.map((p, i) => `<li data-i="${i}"><div><b>${p.whatsapp ? esc(local(p.phone)) : esc(p.email)}</b>${p.profiles.length ? ` · ${esc(p.profiles.join(", "))}` : ""}<small>${p.email ? (p.bad ? "⚠️ No le llegan: " : "📧 ") + esc(p.email) : "Sin correo"}</small></div><span class="cmsg-st"></span>${p.whatsapp ? waBtn(i, "WhatsApp", "btn-secondary btn-sm") : ""}</li>`).join("")}</ul>`}
      <p class="form-error" id="cmsg-err" role="alert" hidden></p>
      <p class="cmsg-ok" id="cmsg-ok" role="status" hidden></p>
      <div class="modal-actions">
        ${withMail.length ? `<button type="button" class="${one && list[0].bad ? "btn-secondary" : "btn-primary"}" id="cmsg-mail">📧 ${one ? "Enviar correo" : `Enviar por correo (${withMail.length})`}</button>` : ""}
        ${one && list[0].whatsapp ? waBtn(0, "Abrir WhatsApp", withMail.length && !list[0].bad ? "btn-secondary" : "btn-primary") : ""}
      </div></div>`;
    document.body.appendChild(box);
    const $ = s => box.querySelector(s), text = $("#cmsg-text"), err = $("#cmsg-err"), okBox = $("#cmsg-ok"), mail = $("#cmsg-mail");
    const close = () => { box.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);

    // El enlace se rehace al escribir: así WhatsApp abre siempre con el texto de ahora.
    function sync() {
      const empty = text.value.replace("⚠️ *Aviso importante*", "").trim().length < 3;
      box.querySelectorAll("[data-wa]").forEach(a => {
        if (empty) a.removeAttribute("href"); else a.href = window.LiordarkAccess.waLink(list[a.dataset.wa].phone, text.value.trim());
        a.setAttribute("aria-disabled", empty);
      });
      if (mail) mail.disabled = empty || sending;
      err.hidden = okBox.hidden = true;
    }
    function paint(fill) {
      box.querySelectorAll("[data-k]").forEach(b => { const on = b.dataset.k === kind; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      $(".cmsg-picks").innerHTML = TEXTS[kind].map(([t], i) => `<button type="button" data-p="${i}" class="${i === pick ? "on" : ""}" aria-pressed="${i === pick}">${t}</button>`).join("");
      if (fill) text.value = textOf();
      sync();
    }
    const status = (i, t) => { const s = box.querySelector(`li[data-i="${i}"] .cmsg-st`); if (s) s.textContent = t; };
    const change = (k, p) => {
      if (k === kind && p === pick) return;
      if (text.value.trim() && text.value !== textOf() && !confirm("¿Cambiar el texto? Se borra lo que escribiste.")) return;
      kind = k; pick = p; paint(true);
    };
    text.addEventListener("input", sync);
    box.addEventListener("click", async e => {
      if (e.target.closest("[data-x]")) return close();
      const k = e.target.closest("[data-k]"), p = e.target.closest("[data-p]"), w = e.target.closest("[data-wa]");
      if (k) return change(k.dataset.k, k.dataset.k === kind ? pick : 0);
      if (p) return change(kind, Number(p.dataset.p));
      if (w) { if (w.hasAttribute("href")) status(w.dataset.wa, "✅ Abierto"); return; }
      if (!e.target.closest("#cmsg-mail") || sending) return;
      sending = true; mail.disabled = true; const label = mail.textContent; mail.textContent = "Enviando…";
      let msg = "", bad = "";
      try {
        const { results } = await api("/email", { phones: withMail.map(x => x.phone), kind, platform, message: text.value });
        let good = 0, fail = 0;
        for (const r of results) {
          const i = list.findIndex(x => key(x.phone) === key(r.phone)), ok = r.status === "sent" || r.status === "repeated";
          ok ? good++ : fail++; status(i, ok ? "✅ Enviado" : "❌ No salió");
        }
        if (good) msg = results.every(r => r.status === "repeated") ? "✅ Ya se lo habías enviado: no se repite." : one ? "✅ Correo enviado" : `✅ ${good} ${good === 1 ? "correo enviado" : "correos enviados"}`;
        if (fail) bad = one ? "No salió el correo. Prueba de nuevo o usa WhatsApp." : `${fail} no salieron: envíaselos por WhatsApp.`;
      } catch (x) { bad = x.message; }
      sending = false; mail.textContent = label; sync();
      okBox.textContent = msg; okBox.hidden = !msg; err.textContent = bad; err.hidden = !bad;
    });
    paint(true); text.focus({ preventScroll: true });
  }

  window.LiordarkMessage = { open };
})();
