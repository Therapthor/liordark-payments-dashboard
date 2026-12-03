// Lista de precios para WhatsApp (panel › Configuración › Catálogo › «📄 Lista de precios»).
// Lee en vivo /api/store/catalog (precio del plan de 1 mes) y /api/store/payment-methods
// (número y titular de Yape, sacados de la descripción del método). Incluye productos sin
// stock. «Descargar PDF» ajusta el alto de la página al contenido y abre imprimir → PDF.
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const status = $("lp-status");
  const btn = $("lp-download");
  const sheet = $("lp-sheet");

  // Color del puntito por plataforma (por palabra clave del título); amarillo si no coincide.
  const DOTS = [
    [/netflix/i, "#E50914"], [/disney/i, "#1F6BFF"], [/hbo|max/i, "#9B5CFF"],
    [/prime|amazon/i, "#00A8E1"], [/paramount/i, "#0064FF"], [/crunchy/i, "#F47521"],
    [/vix/i, "#FF5A00"], [/spotify/i, "#1DB954"], [/chatgpt|openai/i, "#10A37F"],
    [/claude/i, "#D97757"], [/gemini|google/i, "#4285F4"], [/capcut/i, "#EDEDED"],
    [/canva/i, "#00C4CC"], [/adobe/i, "#FF0000"], [/apple/i, "#A0A0A0"], [/youtube/i, "#FF0000"],
  ];
  // Cuadro «Música y IA»; todo lo demás (incluye Apple TV+) va en «Streaming».
  const MUSIC_AI = /spotify|deezer|tidal|youtube music|chatgpt|openai|claude|gemini|copilot|perplexity|capcut|canva|adobe/i;
  const dotFor = (t) => (DOTS.find(([re]) => re.test(t)) || [0, "#FFC93C"])[1];

  // Arregla errores de tipeo frecuentes del catálogo solo para la lista.
  const cleanTitle = (t) => {
    let s = String(t || "").replace(/Premiun/gi, "Premium").replace(/\s+-\s+/g, " ").replace(/\s+perfil$/i, "").trim();
    if (s.length > 4 && s === s.toUpperCase()) s = s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    return s;
  };

  function monthPrice(p) {
    const plan = Array.isArray(p.plans) ? p.plans.find((pl) => Number(pl.months) === 1) : null;
    const n = Number(plan ? plan.price : p.price);
    if (!isFinite(n) || n <= 0) return null;
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  }

  function row(p) {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    const dot = document.createElement("span");
    dot.className = "lp-dot";
    dot.style.background = dotFor(p.title + " " + p.platform);
    name.append(dot, document.createTextNode(cleanTitle(p.title)));
    const price = document.createElement("td");
    price.className = "lp-price";
    price.textContent = "S/ " + monthPrice(p);
    tr.append(name, price);
    return tr;
  }

  function fillPayment(methods) {
    const yape = (methods || []).find((m) => /yape/i.test(m.name)) || (methods || [])[0];
    const desc = yape ? String(yape.description || "") : "";
    const num = (desc.match(/(9\d{2}\s?\d{3}\s?\d{3})/) || [])[1];
    const holder = (desc.match(/Titular:\s*([^\n\r]+)/i) || [])[1];
    if (num) $("lp-num").textContent = num.replace(/\s/g, "").replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3");
    if (holder) $("lp-holder").textContent = holder.trim();
    else $("lp-holder-row").hidden = true;
  }

  function fitScreen() {
    sheet.style.zoom = "";
    const w = sheet.offsetWidth;
    const avail = document.documentElement.clientWidth;
    if (w > avail) sheet.style.zoom = String(avail / w);
  }

  async function load() {
    try {
      const [cat, pay] = await Promise.all([
        fetch("/api/store/catalog", { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error("catálogo"); return r.json(); }),
        fetch("/api/store/payment-methods", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { methods: [] })),
      ]);
      const products = (cat.products || []).filter((p) => monthPrice(p) !== null);
      const isMusicAi = (p) => MUSIC_AI.test(p.title + " " + p.platform);
      const profiles = products.filter((p) => !isMusicAi(p));
      const accounts = products.filter(isMusicAi);
      $("lp-profiles").replaceChildren(...profiles.map(row));
      $("lp-accounts").replaceChildren(...accounts.map(row));
      fillPayment(pay.methods);

      const now = new Date();
      const month = now.toLocaleDateString("es-PE", { month: "long", year: "numeric", timeZone: "America/Lima" });
      $("lp-date").textContent = "Planes de 1 mes · " + month.charAt(0).toUpperCase() + month.slice(1);

      status.textContent = products.length + " productos · " +
        now.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", timeZone: "America/Lima" });
      btn.disabled = false;
      fitScreen();
    } catch (e) {
      status.textContent = "No se pudieron cargar los precios. Recarga la página.";
      status.classList.add("err");
    }
  }

  // Alto de la página = alto real de la hoja (sin espacio vacío abajo).
  function download() {
    sheet.style.zoom = "";
    const mm = Math.ceil(sheet.getBoundingClientRect().height * 25.4 / 96) + 1;
    let st = $("lp-page-size");
    if (!st) { st = document.createElement("style"); st.id = "lp-page-size"; document.head.appendChild(st); }
    st.textContent = "@page { size: 210mm " + mm + "mm; margin: 0; }";
    const prev = document.title;
    document.title = "Lista de precios Manguitope";
    window.print();
    document.title = prev;
    fitScreen();
  }

  btn.addEventListener("click", download);
  window.addEventListener("resize", fitScreen);
  window.addEventListener("afterprint", fitScreen);
  load();
})();
