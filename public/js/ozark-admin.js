// Configuración › 🎬 Ozark (sdnetpanel). Servidor: routes/ozark.routes.ts (/api/ozark).
// La clave de API nunca vuelve al navegador: solo sus últimos 4 caracteres.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let wired = false;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function call(method, path, body) {
    const res = await fetch("/api/ozark" + path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { if (window.LiordarkBooted) location.reload(); throw new Error("No autenticado"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo completar.");
    return data;
  }

  function msg(text, ok) {
    const el = $("oz-msg");
    el.hidden = !text;
    el.textContent = text || "";
    el.style.color = ok ? "var(--mp-ok, #1f8a4c)" : "";
  }

  function render(d) {
    $("oz-status").innerHTML = d.configured
      ? `<p class="bk-state ok">✅ Clave guardada (termina en ${esc(d.tail)}) · Consultas en 24 h: <b>${esc(d.used)}</b> de ${esc(d.limit)}</p>`
      : `<p class="bk-state warn">⚠️ Falta la clave de API de Ozark.</p>`;
    $("oz-del").hidden = !d.configured;
    $("oz-maint").classList.toggle("is-on", !!d.maintenance);
    $("oz-maint-text").textContent = d.maintenance
      ? "🛠️ En mantenimiento: los clientes ven el aviso y sus cuentas no se venden."
      : "▶ Funcionando: los clientes pueden pedir sus códigos.";
    $("oz-maint-btn").textContent = d.maintenance ? "▶ Volver a activar" : "🛠️ Poner en mantenimiento";
    $("oz-maint-btn").dataset.on = d.maintenance ? "" : "1";
    $("oz-test").disabled = !d.configured;
    $("oz-key").placeholder = d.configured ? "Guardada ✓ (pega una nueva para cambiarla)" : "Clave de API de Ozark";
    $("oz-help").open = !d.configured;
  }

  async function load() {
    wire();
    try { render(await call("GET", "")); } catch (err) { msg(err.message); }
  }

  // Con qué responde Ozark y cuáles de nuestras cuentas no tiene asignadas.
  async function test() {
    const btn = $("oz-test"), box = $("oz-result");
    btn.disabled = true; box.innerHTML = ""; msg("Conectando con Ozark…", true);
    try {
      const r = await call("POST", "/test");
      msg("✅ La clave funciona.", true);
      const ok = r.accounts - r.missing.length;
      box.innerHTML = r.detail.map(s => `<p><b>${esc(s.name)}</b>: ${s.options.length ? s.options.map(esc).join(" · ") : "sin opciones para clientes"}</p>`).join("")
        + (r.missing.length
          ? `<p class="bk-state warn">⚠️ Ozark reconoce ${ok} de tus ${r.accounts} cuentas. Estas no están asignadas a tu usuario y no darán códigos; pídele a Ozark que te las asigne:</p><ul>${r.missing.map(m => `<li>${esc(m.platform)} · ${esc(m.email)}</li>`).join("")}</ul>`
          : `<p class="bk-state ok">${r.anyEmail ? "Ozark permite consultar cualquier correo" : `Ozark reconoce tus ${r.accounts} cuentas`}. Prueba un código en «Códigos» y luego vuelve a activar.</p>`);
    } catch (err) { msg(err.message); }
    btn.disabled = false;
  }

  function wire() {
    if (wired) return;
    wired = true;
    $("oz-save").addEventListener("click", async () => {
      msg("");
      $("oz-result").innerHTML = "";
      try {
        render(await call("POST", "/credentials", { apiKey: $("oz-key").value }));
        $("oz-key").value = "";
        await test();
      } catch (err) { msg(err.message); }
    });
    $("oz-del").addEventListener("click", async () => {
      if (!confirm("¿Quitar la clave de Ozark? Las cuentas con esa fuente dejarán de buscar códigos.")) return;
      try { render(await call("DELETE", "/credentials")); $("oz-result").innerHTML = ""; msg("Clave quitada.", true); } catch (err) { msg(err.message); }
    });
    $("oz-maint-btn").addEventListener("click", async () => {
      const on = $("oz-maint-btn").dataset.on === "1";
      if (!confirm(on ? "¿Poner Ozark en mantenimiento?\n\nSus clientes verán el aviso al pedir códigos y sus cuentas dejan de venderse."
        : "¿Volver a activar Ozark?\n\nLos clientes podrán pedir códigos y las cuentas que se pausaron vuelven a venderse.")) return;
      try {
        const d = await call("POST", "/maintenance", { on });
        render(d);
        msg(on ? `En mantenimiento: ${d.accounts} cuenta(s) con la venta en pausa.` : `Activado: ${d.accounts} cuenta(s) vuelven a venderse.`, true);
      } catch (err) { msg(err.message); }
    });
    $("oz-test").addEventListener("click", test);
  }

  window.LiordarkOzark = { load };
})();
