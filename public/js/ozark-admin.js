// Configuración › 🎬 Ozark (sdnetpanel). Servidor: routes/ozark.routes.ts (/api/ozark).
// El correo y la clave nunca vuelven al navegador: solo se muestra «configurado».
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  let wired = false;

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
      ? `<p class="bk-state ok">✅ Configurado</p>`
      : `<p class="bk-state warn">⚠️ Falta el correo y la clave de Ozark.</p>`;
    $("oz-del").hidden = !d.configured;
    $("oz-maint").classList.toggle("is-on", !!d.maintenance);
    $("oz-maint-text").textContent = d.maintenance
      ? "🛠️ En mantenimiento: los clientes ven el aviso y sus cuentas no se venden."
      : "▶ Funcionando: los clientes pueden pedir sus códigos.";
    $("oz-maint-btn").textContent = d.maintenance ? "▶ Volver a activar" : "🛠️ Poner en mantenimiento";
    $("oz-maint-btn").dataset.on = d.maintenance ? "" : "1";
    $("oz-test").disabled = !d.configured;
    $("oz-email").placeholder = d.configured ? "Configurado ✓ (escribe uno nuevo para cambiar)" : "Correo de Ozark";
    $("oz-pass").placeholder = d.configured ? "Configurada ✓ (escribe una nueva para cambiar)" : "Clave de Ozark";
  }

  async function load() {
    wire();
    try { render(await call("GET", "")); } catch (err) { msg(err.message); }
  }

  function wire() {
    if (wired) return;
    wired = true;
    $("oz-save").addEventListener("click", async () => {
      msg("");
      try {
        render(await call("POST", "/credentials", { email: $("oz-email").value, password: $("oz-pass").value }));
        $("oz-email").value = ""; $("oz-pass").value = "";
        msg("Guardado. Toca «Probar conexión» para comprobar que entra.", true);
      } catch (err) { msg(err.message); }
    });
    $("oz-del").addEventListener("click", async () => {
      if (!confirm("¿Quitar el correo y la clave de Ozark? Las cuentas con esa fuente dejarán de buscar códigos.")) return;
      try { render(await call("DELETE", "/credentials")); msg("Datos quitados.", true); } catch (err) { msg(err.message); }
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
    $("oz-test").addEventListener("click", async () => {
      const btn = $("oz-test");
      btn.disabled = true; msg("Conectando con Ozark…", true);
      try {
        const r = await call("POST", "/test");
        const parts = (r.detail || []).map(s => `${s.name}: ${s.options}`).join(" · ");
        msg(`✅ Entró bien. Ve ${r.services} servicios y ${r.options} opciones (sin «Restablecer contraseña»). ${parts}`, true);
      } catch (err) { msg(err.message); }
      btn.disabled = false;
    });
  }

  window.LiordarkOzark = { load };
})();
