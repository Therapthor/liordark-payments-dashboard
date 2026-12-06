/* Fondo navideño «Bosque helado» de la banda de la tienda (.store-band > .band-bg).
   Solo pinta el fondo: no toca textos, botones ni fichas. Para quitarlo después
   de Navidad: borrar este archivo, css/navidad.css y sus dos líneas en index.html. */
(function () {
  let uid = 0;
  const id = (p) => `${p}${++uid}`;

  /* ── Manguito 3D ─────────────────────────────────────────── */
  function mango(opts = {}) {
    const g = id("mg"), b = id("mb"), l = id("ml"), h = id("mh"), hs = id("mhs"), sh = id("msh"), sc = id("msc"), pm = id("mpm"), bl = id("mbl"), glow = opts.glow;
    const look = opts.look || 0; // desplaza los ojos (mirar a un lado)
    const hat = opts.hat === "santa" ? `
      <path d="M30 46 Q40 8 78 8 Q104 10 114 36 Q104 28 94 30 Q98 40 94 48 Z" fill="url(#${h})"/>
      <path d="M44 22 Q60 12 78 12" stroke="#fff" stroke-opacity=".25" stroke-width="4" fill="none" stroke-linecap="round"/>
      <rect x="24" y="38" width="76" height="17" rx="8.5" fill="url(#${hs})"/>
      <circle cx="113" cy="38" r="9" fill="url(#${pm})"/>`
      : opts.hat === "beanie" ? `
      <path d="M26 52 Q26 14 62 12 Q98 14 98 52 Z" fill="url(#${h})"/>
      <path d="M40 22 Q50 16 62 15" stroke="#fff" stroke-opacity=".3" stroke-width="4" fill="none" stroke-linecap="round"/>
      <rect x="22" y="42" width="80" height="15" rx="7.5" fill="url(#${hs})"/>
      ${[30, 40, 50, 60, 70, 80, 90].map(x => `<rect x="${x}" y="44" width="3" height="11" rx="1.5" fill="#000" opacity=".12"/>`).join("")}
      <circle cx="62" cy="9" r="9" fill="url(#${pm})"/>`
      : opts.hat === "muffs" ? `
      <path d="M22 60 Q22 6 62 6 Q102 6 102 60" stroke="url(#${h})" stroke-width="6" fill="none" stroke-linecap="round"/>
      <circle cx="20" cy="64" r="12" fill="url(#${pm})"/><circle cx="104" cy="64" r="12" fill="url(#${pm})"/>`
      : `<path d="M60 26 q2 -10 -2 -16" stroke="#6B3E14" stroke-width="5" stroke-linecap="round" fill="none"/>
         <path d="M60 16 Q76 2 94 10 Q80 26 60 16Z" fill="url(#${l})"/>`;
    const hatTone = opts.hat === "beanie" ? ["#3FA56A", "#1F6B44"] : opts.hat === "muffs" ? ["#E23B3B", "#9E1A1F"] : ["#F04A42", "#A3161C"];
    const scarf = opts.scarf ? `
      <path d="M26 98 Q60 112 98 96 L100 108 Q60 124 24 110Z" fill="url(#${sc})"/>
      <path d="M78 104 L86 132 L74 134 L68 108Z" fill="url(#${sc})"/>
      ${[36, 52, 68, 84].map(x => `<path d="M${x} 101 l3 13" stroke="#fff" stroke-opacity=".75" stroke-width="3.2"/>`).join("")}
      <path d="M76 124 l10 -2" stroke="#fff" stroke-opacity=".75" stroke-width="3"/>` : "";
    const scarfTone = opts.scarfTone || ["#E23B3B", "#A3161C"];
    return `<svg viewBox="-6 -8 138 150" class="nv-mango" aria-hidden="true">
      <defs>
        <radialGradient id="${g}" cx="36%" cy="30%" r="78%"><stop offset="0" stop-color="#FFF3B0"/><stop offset=".32" stop-color="#FFD33F"/><stop offset=".7" stop-color="#FFA61A"/><stop offset="1" stop-color="#E8661C"/></radialGradient>
        <radialGradient id="${b}" cx="82%" cy="86%" r="60%"><stop offset="0" stop-color="#E8452A" stop-opacity=".55"/><stop offset="1" stop-color="#E8452A" stop-opacity="0"/></radialGradient>
        ${glow ? `<radialGradient id="${bl}" cx="${glow.x}" cy="${glow.y}" r="70%"><stop offset="0" stop-color="#FFB347" stop-opacity=".55"/><stop offset="1" stop-color="#FF7A1A" stop-opacity="0"/></radialGradient>` : ""}
        <linearGradient id="${l}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7DD35A"/><stop offset="1" stop-color="#1F6B44"/></linearGradient>
        <linearGradient id="${h}" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="${hatTone[0]}"/><stop offset="1" stop-color="${hatTone[1]}"/></linearGradient>
        <linearGradient id="${hs}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D9E6F2"/></linearGradient>
        <radialGradient id="${pm}" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#CBDCEB"/></radialGradient>
        <linearGradient id="${sc}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${scarfTone[0]}"/><stop offset="1" stop-color="${scarfTone[1]}"/></linearGradient>
        <filter id="${sh}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.4"/></filter>
      </defs>
      <ellipse cx="62" cy="128" rx="38" ry="6" fill="#4A2A10" opacity=".22" filter="url(#${sh})"/>
      <path d="M62 24 C92 22 112 48 110 78 C108 108 86 126 60 124 C32 122 12 100 14 72 C16 44 34 26 62 24Z" fill="url(#${g})"/>
      <path d="M62 24 C92 22 112 48 110 78 C108 108 86 126 60 124 C32 122 12 100 14 72 C16 44 34 26 62 24Z" fill="url(#${b})"/>
      ${glow ? `<path d="M62 24 C92 22 112 48 110 78 C108 108 86 126 60 124 C32 122 12 100 14 72 C16 44 34 26 62 24Z" fill="url(#${bl})"/>` : ""}
      <ellipse cx="40" cy="50" rx="13" ry="7" transform="rotate(-32 40 50)" fill="#fff" opacity=".7" filter="url(#${sh})"/>
      <circle cx="34" cy="62" r="2.6" fill="#fff" opacity=".8"/>
      ${hat}
      <ellipse cx="${50 + look}" cy="76" rx="5.4" ry="7" fill="#2B1B0E"/><ellipse cx="${74 + look}" cy="76" rx="5.4" ry="7" fill="#2B1B0E"/>
      <circle cx="${52 + look}" cy="73" r="2" fill="#fff"/><circle cx="${76 + look}" cy="73" r="2" fill="#fff"/>
      <ellipse cx="40" cy="88" rx="7" ry="4.2" fill="#FF6F6F" opacity=".5"/><ellipse cx="84" cy="88" rx="7" ry="4.2" fill="#FF6F6F" opacity=".5"/>
      <path d="M${55 + look} 87 Q${62 + look} 94 ${69 + look} 87" stroke="#2B1B0E" stroke-width="3.2" fill="none" stroke-linecap="round"/>
      ${scarf}
    </svg>`;
  }

  /* ── Pino con nieve ──────────────────────────────────────── */
  function pine(scale = 1) {
    const t = id("pt"), s = id("ps");
    return `<svg viewBox="0 0 100 140" class="nv-pine" style="--s:${scale}" aria-hidden="true">
      <defs><linearGradient id="${t}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2E8A5A"/><stop offset=".55" stop-color="#1F6B44"/><stop offset="1" stop-color="#14492E"/></linearGradient>
      <linearGradient id="${s}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#D6E6F3"/></linearGradient></defs>
      <rect x="45" y="118" width="10" height="18" rx="3" fill="#6B3E14"/>
      <path d="M50 4 L86 62 L66 60 L94 104 L70 102 L98 124 L2 124 L30 102 L6 104 L34 60 L14 62Z" fill="url(#${t})"/>
      <path d="M50 4 L66 30 Q58 26 54 32 Q48 24 40 30 L50 4Z" fill="url(#${s})"/>
      <path d="M34 60 Q42 54 50 60 Q58 54 66 60 L72 70 Q62 64 56 70 Q50 64 42 70 Q36 66 28 70Z" fill="url(#${s})" opacity=".95"/>
      <path d="M30 102 Q40 96 50 102 Q60 96 70 102 L78 110 Q66 104 58 110 Q50 104 40 110 Q32 106 22 110Z" fill="url(#${s})" opacity=".95"/>
    </svg>`;
  }

  /* ── Copos (3 capas = profundidad) ───────────────────────── */
  function flakeSvg() {
    return `<svg viewBox="-12 -12 24 24"><g stroke="#fff" stroke-width="1.6" stroke-linecap="round">${[0, 60, 120].map(a => `<g transform="rotate(${a})"><path d="M0 -10 V10"/><path d="M-3 -7 L0 -4 L3 -7 M-3 7 L0 4 L3 7"/></g>`).join("")}</g></svg>`;
  }
  function snow(n, { crystals = 0.35 } = {}) {
    let out = "";
    for (let i = 0; i < n; i++) {
      const layer = i % 3; // 0 lejos, 1 medio, 2 cerca
      const size = [5, 9, 15][layer] + Math.random() * [3, 5, 8][layer];
      const left = Math.random() * 100;
      const dur = [16, 11, 8][layer] + Math.random() * 5;
      const delay = -Math.random() * dur;
      const sway = (Math.random() * 40 - 20).toFixed(0);
      const crystal = layer > 0 && Math.random() < crystals;
      out += `<span class="nv-flake l${layer}${crystal ? " cr" : ""}" style="left:${left.toFixed(2)}%;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;--dur:${dur.toFixed(1)}s;--delay:${delay.toFixed(1)}s;--sway:${sway}px">${crystal ? flakeSvg() : ""}</span>`;
    }
    return `<div class="nv-snow">${out}</div>`;
  }
  function hills(c1 = "#FFFFFF", c2 = "#DCE9F5", back = "#EEF5FB") {
    const a = id("ha"), b = id("hb");
    return `<svg class="nv-hills" viewBox="0 0 1440 120" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${a}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${back}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
      <linearGradient id="${b}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
      <path d="M0 56 C180 20 320 70 520 44 C720 18 860 64 1060 38 C1240 16 1340 46 1440 30 V120 H0Z" fill="url(#${a})" opacity=".85"/>
      <path d="M0 84 C220 50 420 96 640 70 C860 44 1040 92 1240 66 C1340 54 1400 62 1440 58 V120 H0Z" fill="url(#${b})"/>
    </svg>`;
  }
  /* ── Fondo elegido: «Bosque helado» ── */
  const P = {
    3: { // Bosque helado
      name: "Bosque helado",
      bg: "linear-gradient(180deg, #E6F3FF 0%, #CFE6F7 55%, #BFDDF0 100%)",
      html: () => `<div class="nv-aurora"></div>${snow(52, { crystals: 0.5 })}
        <div class="nv-side nv-l">${pine(0.8)}</div>
        <div class="nv-forest">${pine(0.9)}${pine(1.2)}${pine(0.75)}</div>
        ${hills("#FFFFFF", "#D3E4F2", "#F2F8FD")}
        <div class="nv-scene nv-s3"><div class="sled">${mango({ hat: "beanie", scarf: true, look: 2 })}
          <svg viewBox="0 0 160 40" class="runner"><path d="M8 18 H128 Q150 18 152 4" stroke="#B4320F" stroke-width="6" fill="none" stroke-linecap="round"/><rect x="18" y="2" width="110" height="10" rx="4" fill="#9A5B2E"/><path d="M30 12 V18 M110 12 V18" stroke="#B4320F" stroke-width="5"/></svg></div></div>`,
    },
  };

  function apply(n) {
    const band = document.querySelector(".store-band");
    const bg = band && band.querySelector(".band-bg");
    const p = P[n];
    if (!bg || !p) return;
    band.classList.add("nv", "nv-" + n);
    band.style.background = p.bg;
    bg.innerHTML = p.html();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => apply(3));
  else apply(3);
})();
