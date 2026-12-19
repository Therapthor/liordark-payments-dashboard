// Panel › Configuración › Manguito Pro › Mantenimiento (prender/apagar).
(function () {
  const box = document.getElementById("mgm-on"), st = document.getElementById("mgm-status");
  if (!box) return;
  const chip = document.getElementById("mg2-maint");
  const paint = on => { box.checked = !!on; if (chip) chip.hidden = !on; st.textContent = on ? "🛠️ En mantenimiento: los clientes no pueden usarlo." : "✅ Abierto para los clientes."; };
  async function call(method, body) {
    const res = await fetch("/api/manguito-admin/maintenance", {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "No se pudo guardar.");
    return data;
  }
  call("GET").then(d => paint(d.on)).catch(() => { st.textContent = "⚠️ No se pudo cargar."; });
  box.addEventListener("change", async () => {
    const want = box.checked;
    if (!want && !confirm("¿Abrir Manguito Pro a los clientes?")) { box.checked = true; return; }
    box.disabled = true;
    try { paint((await call("POST", { on: want })).on); } catch (e) { alert(e.message); box.checked = !want; }
    box.disabled = false;
  });
})();
