// «Ese correo no existe»: el cliente compró solo con su correo, lo escribió mal y rebotó.
// Lo corrige aquí (en la ventana de «¡Listo!» o arriba de la tienda) y el servidor le reenvía todo.
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = id => document.getElementById(id);
  let shown = "", done = false;

  const html = mail => `<form novalidate>
      <b class="cm-t">⚠️ Este correo no existe</b>
      <p>No pudimos enviarte tu cuenta a <span>${esc(mail)}</span>. Corrígelo y te la reenviamos.</p>
      <div class="cm-f"><input type="email" aria-label="Tu correo correcto" autocomplete="email" inputmode="email" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="120" value="${esc(window.Correos.fix(mail) || mail)}">
      <button type="submit">Reenviar</button></div>
      <p class="cm-e" role="alert" hidden></p></form>`;

  function paint(box, mail) {
    box.innerHTML = html(mail);
    box.hidden = false;
    const f = box.querySelector("form"), i = box.querySelector("input"), b = box.querySelector("button"), e = box.querySelector(".cm-e");
    const fail = t => { e.textContent = t; e.hidden = !t; };
    i.addEventListener("input", () => fail(""));
    f.addEventListener("submit", async ev => {
      ev.preventDefault();
      const v = i.value.trim().toLowerCase().replace(/\s+/g, "");
      if (!window.Correos.valid(v)) return fail("Escribe un correo válido.");
      if (v === mail.toLowerCase()) return fail("Es el mismo correo. Revísalo letra por letra.");
      b.disabled = true; b.textContent = "Enviando…"; fail("");
      try {
        const r = await fetch("/api/store/account/email/fix", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: v }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.message || "No se pudo guardar. Intenta de nuevo.");
        window.Correos.forget(mail); window.Correos.remember(d.email);
        done = true;
        boxes().forEach(x => { x.innerHTML = `<p class="cm-ok">✅ Listo: te reenviamos todo a <b>${esc(d.email)}</b></p>`; });
        setTimeout(() => { done = false; shown = ""; hide(); }, 9000);
      } catch (err) { fail(err.message); b.disabled = false; b.textContent = "Reenviar"; }
    });
  }
  const boxes = () => [$("correo-malo"), $("correo-malo-compra")].filter(Boolean);
  function hide() { const a = $("correo-malo"), c = $("correo-malo-compra"); if (a) { a.hidden = true; a.innerHTML = ""; } if (c) c.remove(); }

  /** mail = el correo que rebotó, o "" si está bien. Se llama en cada vuelta: solo pinta cuando cambia. */
  function show(mail) {
    if (done) return; // se está viendo el «Listo»
    if (!mail) { if (shown) { shown = ""; hide(); } return; }
    const sent = $("guest-sent"), inBuy = sent && !sent.hidden && !$("checkout-success").hidden && !$("checkout-modal").hidden;
    if (inBuy && !$("correo-malo-compra")) {
      const d = document.createElement("div"); d.id = "correo-malo-compra"; d.className = "correo-malo";
      sent.after(d); sent.hidden = true; paint(d, mail);
      const h = document.querySelector("#checkout-success .checkout-success-header p"); if (h) h.textContent = "Copia tus datos ahora";
    }
    if (mail === shown) return;
    shown = mail;
    if ($("correo-malo")) paint($("correo-malo"), mail);
  }
  window.CorreoMalo = { show };
})();
