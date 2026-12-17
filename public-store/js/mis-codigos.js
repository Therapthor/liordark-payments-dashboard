(() => {
  const token = location.pathname.split("/").filter(Boolean)[1] || "";
  const $ = id => document.getElementById(id);
  const api = (path, method, body) => fetch("/api/code-panel/" + encodeURIComponent(token) + path, {
    method: method || "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async r => ({ status: r.status, data: await r.json().catch(() => ({})) }));

  let data = null, chosen = "", optionsLoaded = false, busy = false;

  function show(id) { ["s-loading", "s-panel", "s-expired"].forEach(s => { $(s).hidden = s !== id; }); }
  function toast(text) {
    const el = document.createElement("div");
    el.className = "toast"; el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2400);
  }
  function fmtDate(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || "");
    if (!m) return "";
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
    return d.toLocaleDateString("es-PE", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  }
  function limaTime(iso) {
    return new Date(iso).toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "numeric", minute: "2-digit" });
  }

  function paint() {
    const d = data;
    $("p-title").textContent = "🔢 Tus códigos — " + d.platform;
    $("p-sub").textContent = (d.profileName ? "Perfil: " + d.profileName + " · " : "") + "Vence el " + fmtDate(d.expiresAt);
    $("p-ask").textContent = d.openUrl ? "Ver mi consulta abierta" : "Pedir código";
    $("p-ask").disabled = busy || (!d.openUrl && d.remaining <= 0);
    const exhausted = !d.openUrl && d.remaining <= 0;
    $("p-left").textContent = exhausted ? "Ya usaste tus consultas de hoy."
      : "Te quedan " + d.remaining + (d.remaining === 1 ? " consulta" : " consultas") + " hoy.";
    $("p-more").hidden = !exhausted;
    $("p-more").disabled = !!d.resetRequested;
    $("p-more").textContent = d.resetRequested ? "Solicitud enviada ✔" : "Pedir más intentos hoy";
    $("p-opts").hidden = !(d.needsOption && !d.openUrl && !exhausted);
    const ul = $("p-hist");
    ul.textContent = "";
    if (!d.history.length) {
      const li = document.createElement("li"); li.className = "empty"; li.textContent = "Todavía no hay códigos hoy."; ul.appendChild(li);
    }
    for (const h of d.history) {
      const li = document.createElement("li");
      const v = document.createElement("span"); v.className = "v";
      if (h.kind === "link") { v.className = "v note"; v.textContent = "Enlace de aprobación — ábrelo desde Pedir código"; }
      else v.textContent = h.value;
      const t = document.createElement("span"); t.className = "t"; t.textContent = limaTime(h.at);
      li.append(v, t); ul.appendChild(li);
    }
  }

  async function load(first) {
    const { status, data: d } = await api("").catch(() => ({ status: 0, data: {} }));
    if (status === 410 || status === 404) { if (window.LiordarkCat) window.LiordarkCat.set($("x-cat"), "sad"); show("s-expired"); return false; }
    if (status !== 200) { if (first) toast("Sin conexión. Intenta de nuevo."); return true; }
    data = d; paint(); show("s-panel");
    if (d.needsOption && !optionsLoaded) loadOptions();
    return true;
  }

  async function loadOptions() {
    optionsLoaded = true;
    const { status, data: d } = await api("/options").catch(() => ({ status: 0, data: {} }));
    if (status !== 200) { optionsLoaded = false; return; }
    const box = $("p-opts-list"); box.textContent = "";
    for (const o of d.options || []) {
      const id = o.id ?? o.action ?? o.value ?? o, label = o.label ?? o.name ?? String(id);
      const b = document.createElement("button");
      b.type = "button"; b.textContent = label;
      b.addEventListener("click", () => {
        chosen = String(id);
        box.querySelectorAll("button").forEach(x => x.classList.remove("sel")); b.classList.add("sel");
      });
      box.appendChild(b);
    }
  }

  $("p-ask").addEventListener("click", async () => {
    if (busy) return;
    if (data.openUrl) { location.href = data.openUrl; return; }
    if (data.needsOption && !chosen) { toast("Elige primero qué quieres solicitar."); return; }
    busy = true; paint();
    const { status, data: d } = await api("/open", "POST", { action: chosen }).catch(() => ({ status: 0, data: {} }));
    busy = false;
    if (status === 200 && d.url) { location.href = d.url; return; }
    if (status === 410) { show("s-expired"); return; }
    toast(d.message || "No pudimos abrir la consulta. Intenta de nuevo.");
    load();
  });

  $("p-more").addEventListener("click", async () => {
    const { status, data: d } = await api("/reset-request", "POST", {}).catch(() => ({ status: 0, data: {} }));
    if (status === 201) { toast("Listo, ya avisamos a Soporte."); data.resetRequested = true; paint(); }
    else toast(d.message || "No pudimos enviar la solicitud.");
  });

  // El historial solo lee la base de datos (no consulta proveedores).
  setInterval(() => { if (!document.hidden && !busy) load(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
  load(true);
})();
