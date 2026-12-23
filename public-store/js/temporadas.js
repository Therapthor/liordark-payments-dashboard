/* Banners por temporada de la tienda (.store-band > .band-bg).
   Solo pinta el FONDO de la banda: textos, botones y fichas no se tocan.
   El diseño activo lo decide el panel (Configuración › 🎨 Banners de la tienda)
   y llega por /api/store/banner. Todo es SVG/CSS inline, sin imágenes.
   Reemplaza al antiguo navidad.js («Bosque helado» ahora es navidad-1).
   API: Temporadas.apply(id)  ·  Temporadas.render(el, id)  ·  Temporadas.mock(el, id, {mobile})
        Temporadas.catalog (eventos y diseños)  ·  Temporadas.init() (tienda) */
(function () {
  "use strict";
  let uid = 0;
  const id = (p) => `${p}${++uid}`;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const f1 = (n) => (+n).toFixed(1);
  const isSmall = () => { try { return matchMedia("(max-width:759px)").matches; } catch { return false; } };
  const el = (html, style = "", cls = "") => `<div class="tp-el ${cls}" style="${style}">${html}</div>`;

  /* ═══ Manguito 3D con accesorios ═══════════════════════════════════════
     opts: hat (santa beanie muffs party crown hearts witch pumpkin chullo beach criollo hardhat flowers headset tophat sprout)
           tone [c1,c2] del sombrero · neck (scarf sash tie bow lei) · neckTone · face (sunglasses mustache) · eyes (happy heart) · look */
  const BODY = "M62 24 C92 22 112 48 110 78 C108 108 86 126 60 124 C32 122 12 100 14 72 C16 44 34 26 62 24Z";
  const HEART = "M0 6 C-12 -2 -10 -11 -3.5 -9.5 C-1.5 -9 0 -7.5 0 -6 C0 -7.5 1.5 -9 3.5 -9.5 C10 -11 12 -2 0 6Z";
  function mango(o = {}) {
    const g = id("mg"), b = id("mb"), l = id("ml"), h = id("mh"), hs = id("mhs"), sh = id("msh"), sc = id("msc"), pm = id("mpm"), gd = id("mgd"), st = id("mst");
    const look = o.look || 0;
    const tone = o.tone || (o.hat === "beanie" ? ["#3FA56A", "#1F6B44"] : o.hat === "muffs" ? ["#E23B3B", "#9E1A1F"] : ["#F04A42", "#A3161C"]);
    const T = (a) => `url(#${a})`;
    const hats = {
      santa: `<path d="M30 46 Q40 8 78 8 Q104 10 114 36 Q104 28 94 30 Q98 40 94 48 Z" fill="${T(h)}"/><path d="M44 22 Q60 12 78 12" stroke="#fff" stroke-opacity=".25" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="24" y="38" width="76" height="17" rx="8.5" fill="${T(hs)}"/><circle cx="113" cy="38" r="9" fill="${T(pm)}"/>`,
      beanie: `<path d="M26 52 Q26 14 62 12 Q98 14 98 52 Z" fill="${T(h)}"/><path d="M40 22 Q50 16 62 15" stroke="#fff" stroke-opacity=".3" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="22" y="42" width="80" height="15" rx="7.5" fill="${T(hs)}"/>${[30, 40, 50, 60, 70, 80, 90].map(x => `<rect x="${x}" y="44" width="3" height="11" rx="1.5" fill="#000" opacity=".12"/>`).join("")}<circle cx="62" cy="9" r="9" fill="${T(pm)}"/>`,
      muffs: `<path d="M22 60 Q22 6 62 6 Q102 6 102 60" stroke="${T(h)}" stroke-width="6" fill="none" stroke-linecap="round"/><circle cx="20" cy="64" r="12" fill="${T(pm)}"/><circle cx="104" cy="64" r="12" fill="${T(pm)}"/>`,
      party: `<g transform="rotate(-8 62 40)"><path d="M40 42 L62 -6 L84 42 Z" fill="${T(h)}"/><path d="M50 30 L74 24 M46 38 L79 32" stroke="#fff" stroke-opacity=".7" stroke-width="3.5"/>${[[56, 14], [66, 20], [60, 34], [72, 38]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.4" fill="#FFE27A"/>`).join("")}<circle cx="62" cy="-7" r="7" fill="#FFE27A"/><path d="M36 43 Q62 52 88 43" stroke="#FFE27A" stroke-width="4" fill="none"/></g>`,
      crown: `<defs><linearGradient id="${gd}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF0A0"/><stop offset="1" stop-color="#E4A21A"/></linearGradient></defs><path d="M36 44 L34 12 L49 28 L62 6 L75 28 L90 12 L88 44 Z" fill="${T(gd)}" stroke="#C98A12" stroke-width="1.6" stroke-linejoin="round"/><rect x="34" y="38" width="54" height="8" rx="3" fill="#E4A21A"/><circle cx="62" cy="40" r="3.4" fill="#E23B3B"/><circle cx="46" cy="41" r="2.6" fill="#3FA56A"/><circle cx="78" cy="41" r="2.6" fill="#3B82F6"/><circle cx="34" cy="11" r="3" fill="#FFF0A0"/><circle cx="62" cy="5" r="3" fill="#FFF0A0"/><circle cx="90" cy="11" r="3" fill="#FFF0A0"/>`,
      hearts: `<path d="M24 56 Q62 -6 100 56" stroke="#F4A3C0" stroke-width="5.5" fill="none" stroke-linecap="round"/><path d="M44 20 L40 6 M80 20 L84 6" stroke="#F4A3C0" stroke-width="2.4"/><g transform="translate(40 4) scale(1.15)"><path d="${HEART}" fill="${T(h)}"/></g><g transform="translate(84 4) scale(1.15)"><path d="${HEART}" fill="${T(h)}"/></g>`,
      witch: `<ellipse cx="62" cy="42" rx="46" ry="9" fill="#4B2C80"/><path d="M38 42 Q46 24 56 8 Q62 -6 76 -2 Q70 4 72 12 Q80 28 86 42Z" fill="#5B3A8E"/><path d="M40 36 Q62 44 84 36 L86 42 Q62 50 38 43Z" fill="#FF8A1F"/><rect x="56" y="35" width="12" height="11" rx="2" fill="none" stroke="#FFD866" stroke-width="2.4"/>`,
      pumpkin: `<ellipse cx="62" cy="22" rx="30" ry="19" fill="#FF8A1F"/><path d="M62 4 Q50 22 62 40 M48 8 Q36 22 46 38 M76 8 Q88 22 78 38" stroke="#D9640E" stroke-width="2.4" fill="none"/><path d="M60 5 Q58 -4 66 -8" stroke="#2F7A3D" stroke-width="5" fill="none" stroke-linecap="round"/><ellipse cx="50" cy="14" rx="8" ry="4" fill="#fff" opacity=".35"/>`,
      chullo: `<clipPath id="${st}"><path d="M26 56 Q26 12 62 10 Q98 12 98 56Z"/></clipPath><path d="M26 56 Q26 12 62 10 Q98 12 98 56Z" fill="${T(h)}"/><g clip-path="${T(st)}" fill="none" stroke-width="5">${["#FFD866", "#1F6B44", "#fff"].map((c, i) => `<path d="M20 ${22 + i * 10} L30 ${14 + i * 10} L40 ${22 + i * 10} L50 ${14 + i * 10} L60 ${22 + i * 10} L70 ${14 + i * 10} L80 ${22 + i * 10} L90 ${14 + i * 10} L100 ${22 + i * 10}" stroke="${c}"/>`).join("")}</g><path d="M26 52 L14 90 L30 96 L40 56Z" fill="${T(h)}"/><path d="M98 52 L110 90 L94 96 L84 56Z" fill="${T(h)}"/><path d="M18 76 L34 82 M110 76 L94 82" stroke="#FFD866" stroke-width="4"/><circle cx="22" cy="98" r="5" fill="#FFD866"/><circle cx="102" cy="98" r="5" fill="#FFD866"/><path d="M62 10 q-8 -10 0 -16 q8 6 0 16" fill="#FFD866"/>`,
      beach: `<ellipse cx="62" cy="40" rx="58" ry="12" fill="#E8C070"/><ellipse cx="62" cy="38" rx="58" ry="11" fill="#F6D98E"/><path d="M38 38 Q38 8 62 8 Q86 8 86 38Z" fill="#F6D98E"/><path d="M38 38 Q62 46 86 38 L86 32 Q62 40 38 32Z" fill="${T(h)}"/><path d="M12 40 Q62 50 112 40" stroke="#D9A94B" stroke-width="1.6" fill="none"/><path d="M44 18 Q62 12 80 18" stroke="#fff" stroke-opacity=".5" stroke-width="3" fill="none" stroke-linecap="round"/>`,
      criollo: `<ellipse cx="62" cy="42" rx="52" ry="10" fill="#E9D49A"/><ellipse cx="62" cy="40" rx="52" ry="9" fill="#F7EBC6"/><path d="M40 40 Q40 10 62 10 Q84 10 84 40Z" fill="#F7EBC6"/><path d="M40 38 Q62 46 84 38 L84 30 Q62 38 40 30Z" fill="${T(h)}"/><path d="M14 41 Q62 50 110 41" stroke="#D6BC74" stroke-width="1.6" fill="none"/>`,
      hardhat: `<path d="M28 54 Q28 10 62 10 Q96 10 96 54Z" fill="${T(h)}"/><rect x="58" y="6" width="8" height="46" rx="3" fill="#fff" opacity=".3"/><path d="M20 54 H104" stroke="${T(h)}" stroke-width="8" stroke-linecap="round"/><path d="M42 24 Q50 16 58 15" stroke="#fff" stroke-opacity=".5" stroke-width="3.4" fill="none" stroke-linecap="round"/>`,
      flowers: `<path d="M22 54 Q62 0 102 54" stroke="#4FA86B" stroke-width="4.5" fill="none" stroke-linecap="round"/>${[[30, 40, "#FF8FB3"], [42, 24, "#fff"], [56, 14, "#FFD866"], [70, 14, "#FF8FB3"], [84, 24, "#fff"], [96, 40, "#FFD866"]].map(([x, y, c]) => `<g transform="translate(${x} ${y})">${[0, 72, 144, 216, 288].map(a => `<ellipse cx="0" cy="-5.5" rx="3.6" ry="5.4" fill="${c}" transform="rotate(${a})"/>`).join("")}<circle r="3" fill="${c === "#FFD866" ? "#E8661C" : "#FFD866"}"/></g>`).join("")}`,
      headset: `<path d="M22 66 Q22 4 62 4 Q102 4 102 66" stroke="#2B2F3A" stroke-width="6" fill="none" stroke-linecap="round"/><rect x="12" y="52" width="16" height="28" rx="8" fill="#3B82F6"/><rect x="96" y="52" width="16" height="28" rx="8" fill="#3B82F6"/><path d="M104 78 Q100 98 76 100" stroke="#2B2F3A" stroke-width="3.4" fill="none" stroke-linecap="round"/><circle cx="74" cy="100" r="4.4" fill="#E2552B"/>`,
      tophat: `<ellipse cx="62" cy="40" rx="40" ry="8" fill="#2B2F3A"/><rect x="40" y="-6" width="44" height="46" rx="4" fill="#3A3F4D"/><ellipse cx="62" cy="-5" rx="22" ry="5" fill="#4A5060"/><rect x="40" y="26" width="44" height="9" fill="#E23B3B"/>`,
      sprout: `<path d="M62 26 q-1 -12 1 -20" stroke="#3FA56A" stroke-width="4.4" stroke-linecap="round" fill="none"/><path d="M63 8 Q44 -4 30 8 Q46 20 63 8Z" fill="${T(l)}"/><path d="M63 8 Q80 -6 96 6 Q80 20 63 8Z" fill="${T(l)}"/>`,
    };
    const hat = hats[o.hat] || `<path d="M60 26 q2 -10 -2 -16" stroke="#6B3E14" stroke-width="5" stroke-linecap="round" fill="none"/><path d="M60 16 Q76 2 94 10 Q80 26 60 16Z" fill="${T(l)}"/>`;
    const nt = o.neckTone || ["#E23B3B", "#A3161C"];
    const necks = {
      scarf: `<path d="M26 98 Q60 112 98 96 L100 108 Q60 124 24 110Z" fill="${T(sc)}"/><path d="M78 104 L86 132 L74 134 L68 108Z" fill="${T(sc)}"/>${[36, 52, 68, 84].map(x => `<path d="M${x} 101 l3 13" stroke="#fff" stroke-opacity=".75" stroke-width="3.2"/>`).join("")}<path d="M76 124 l10 -2" stroke="#fff" stroke-opacity=".75" stroke-width="3"/>`,
      sash: `<path d="M12 94 L22 86 L110 112 L100 124Z" fill="#D9262C"/><path d="M16 94 L106 120" stroke="#fff" stroke-width="5.4" opacity=".95" transform="translate(-1 -3)"/><path d="M12 94 L22 86 L110 112 L100 124Z" fill="none" stroke="#9E1A1F" stroke-width="1.1"/>`,
      tie: `<path d="M55 104 L69 104 L66 111 L71 134 L62 144 L53 134 L58 111Z" fill="${T(sc)}"/><path d="M56 104 H68 L66 111 H58Z" fill="#000" opacity=".15"/><path d="M60 120 L70 124 M59 128 L69 132" stroke="#fff" stroke-opacity=".5" stroke-width="2.4"/>`,
      bow: `<path d="M62 108 L38 98 L38 120Z M62 108 L86 98 L86 120Z" fill="${T(sc)}"/><circle cx="62" cy="108" r="6" fill="${nt[1]}"/>`,
      lei: `${[24, 34, 44, 54, 62, 70, 80, 90, 100].map((x, i) => { const y = 102 + Math.sin(i / 8 * Math.PI) * 14; return `<g transform="translate(${x} ${y.toFixed(1)})">${[0, 72, 144, 216, 288].map(a => `<ellipse cx="0" cy="-4.4" rx="3" ry="4.4" fill="${["#FF8FB3", "#FFD866", "#fff", "#FF6F6F"][i % 4]}" transform="rotate(${a})"/>`).join("")}<circle r="2.2" fill="#E8661C"/></g>`; }).join("")}`,
    };
    const face = o.face === "sunglasses" ? `<rect x="35" y="66" width="26" height="19" rx="8" fill="#232734"/><rect x="63" y="66" width="26" height="19" rx="8" fill="#232734"/><path d="M61 72 H63" stroke="#232734" stroke-width="3"/><path d="M40 70 L50 69 M68 70 L78 69" stroke="#fff" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round"/><path d="M35 72 L22 66 M89 72 L102 66" stroke="#232734" stroke-width="2.6"/>` : "";
    const eyes = o.face === "sunglasses" ? "" : o.eyes === "happy"
      ? `<path d="M${44 + look} 78 Q${50 + look} 68 ${56 + look} 78 M${68 + look} 78 Q${74 + look} 68 ${80 + look} 78" stroke="#2B1B0E" stroke-width="3.6" fill="none" stroke-linecap="round"/>`
      : o.eyes === "heart" ? `<g transform="translate(${50 + look} 76) scale(.95)"><path d="${HEART}" fill="#E2335A"/></g><g transform="translate(${74 + look} 76) scale(.95)"><path d="${HEART}" fill="#E2335A"/></g>`
      : `<ellipse cx="${50 + look}" cy="76" rx="5.4" ry="7" fill="#2B1B0E"/><ellipse cx="${74 + look}" cy="76" rx="5.4" ry="7" fill="#2B1B0E"/><circle cx="${52 + look}" cy="73" r="2" fill="#fff"/><circle cx="${76 + look}" cy="73" r="2" fill="#fff"/>`;
    const mouth = o.mouth === "open" ? `<path d="M${54 + look} 86 Q${62 + look} 99 ${70 + look} 86Z" fill="#7A1F1F"/>` : `<path d="M${55 + look} 87 Q${62 + look} 94 ${69 + look} 87" stroke="#2B1B0E" stroke-width="3.2" fill="none" stroke-linecap="round"/>`;
    const must = o.face === "mustache" ? `<path d="M44 84 Q54 76 62 83 Q70 76 80 84 Q72 90 62 86 Q52 90 44 84Z" fill="#5A3416"/>` : "";
    const neck = necks[o.neck] || "";
    return `<svg viewBox="-6 -8 138 150" class="tp-mg" aria-hidden="true"><defs>
      <radialGradient id="${g}" cx="36%" cy="30%" r="78%"><stop offset="0" stop-color="#FFF3B0"/><stop offset=".32" stop-color="#FFD33F"/><stop offset=".7" stop-color="#FFA61A"/><stop offset="1" stop-color="#E8661C"/></radialGradient>
      <radialGradient id="${b}" cx="82%" cy="86%" r="60%"><stop offset="0" stop-color="#E8452A" stop-opacity=".55"/><stop offset="1" stop-color="#E8452A" stop-opacity="0"/></radialGradient>
      <linearGradient id="${l}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7DD35A"/><stop offset="1" stop-color="#1F6B44"/></linearGradient>
      <linearGradient id="${h}" x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stop-color="${tone[0]}"/><stop offset="1" stop-color="${tone[1]}"/></linearGradient>
      <linearGradient id="${hs}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D9E6F2"/></linearGradient>
      <radialGradient id="${pm}" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#CBDCEB"/></radialGradient>
      <linearGradient id="${sc}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${nt[0]}"/><stop offset="1" stop-color="${nt[1]}"/></linearGradient>
      <filter id="${sh}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.4"/></filter></defs>
      ${o.noShadow ? "" : `<ellipse cx="62" cy="128" rx="38" ry="6" fill="#4A2A10" opacity=".22" filter="url(#${sh})"/>`}
      <path d="${BODY}" fill="${T(g)}"/><path d="${BODY}" fill="${T(b)}"/>
      <ellipse cx="40" cy="50" rx="13" ry="7" transform="rotate(-32 40 50)" fill="#fff" opacity=".7" filter="url(#${sh})"/>
      <circle cx="34" cy="62" r="2.6" fill="#fff" opacity=".8"/>
      ${hat}${eyes}${face}
      <ellipse cx="40" cy="88" rx="7" ry="4.2" fill="${o.blush || "#FF6F6F"}" opacity="${o.blush ? .7 : .5}"/><ellipse cx="84" cy="88" rx="7" ry="4.2" fill="${o.blush || "#FF6F6F"}" opacity="${o.blush ? .7 : .5}"/>
      ${mouth}${must}${neck}</svg>`;
  }
  /* El manguito de «Bosque helado» (mismas piezas de siempre) */
  const mg = (o, w, style = "") => `<div class="tp-mgw" style="width:${w}px;${style}">${mango(o)}</div>`;

  /* ═══ Partículas con profundidad (3 capas: lejos / medio / cerca) ═════════ */
  const LAYER = [{ s: .62, v: 1.5 }, { s: 1, v: 1 }, { s: 1.55, v: .68 }];
  const H = (c) => `<svg viewBox="-12 -11 24 19"><path d="${HEART}" fill="${c}"/></svg>`;
  const KIND = {
    snow:     { move: "fall", size: [5, 8], dur: 13, colors: ["#fff"], cls: "tp-dot" },
    confetti: { move: "fall", size: [6, 10], dur: 9, in: "flip", colors: ["#E2552B", "#FFC93C", "#1F6B44", "#fff", "#FF8FB3", "#3B82F6"] },
    ribbon:   { move: "fall", size: [10, 14], dur: 10, in: "spin", colors: ["#E2552B", "#FFC93C", "#1F6B44", "#FF8FB3"], svg: c => `<svg viewBox="0 0 12 40"><path d="M6 0 Q12 10 6 20 Q0 30 6 40" stroke="${c}" stroke-width="3.6" fill="none" stroke-linecap="round"/></svg>` },
    heart:    { move: "rise", size: [10, 16], dur: 10, in: "sway", colors: ["#FF5C8A", "#FF8FB3", "#E2335A", "#fff"], svg: H },
    petal:    { move: "fall", size: [7, 11], dur: 11, in: "flip", colors: ["#FFB3CB", "#fff", "#FF8FB3"], cls: "tp-petal" },
    leaf:     { move: "fall", size: [12, 18], dur: 11, in: "flip", colors: ["#E8661C", "#C2410C", "#E9A92B", "#B45309", "#D97706"], svg: c => `<svg viewBox="0 0 24 24"><path d="M12 2 C20 6 22 15 12 22 C2 15 4 6 12 2Z" fill="${c}"/><path d="M12 5 V22" stroke="#7a3a0a" stroke-opacity=".45" stroke-width="1.4"/></svg>` },
    bubble:   { move: "rise", size: [6, 11], dur: 9, in: "sway", colors: ["#fff"], cls: "tp-bub" },
    star:     { move: "twk", size: [7, 13], dur: 3, colors: ["#FFC93C", "#fff", "#FF8FB3", "#FFE27A"], svg: c => `<svg viewBox="-10 -10 20 20"><path d="M0 -10 L2.4 -2.4 L10 0 L2.4 2.4 L0 10 L-2.4 2.4 L-10 0 L-2.4 -2.4Z" fill="${c}"/></svg>` },
    rain:     { move: "rain", size: [1.4, 2.2], dur: 1.1, colors: ["#fff"], cls: "tp-rain" },
    note:     { move: "rise", size: [14, 22], dur: 9, in: "sway", colors: ["#E2552B", "#1F6B44", "#B4320F", "#E9A92B"], note: true },
    ember:    { move: "rise", size: [3, 6], dur: 4, colors: ["#FFB21A", "#FF7A1A", "#FFD866"], cls: "tp-dot" },
    bat:      { move: "fly", size: [26, 40], dur: 16, in: "flap", colors: ["#5B3A8E"], svg: c => `<svg viewBox="0 0 40 20"><path d="M20 6 C16 -2 8 0 0 4 C6 5 8 9 10 14 C13 10 16 10 18 15 C19 12 21 12 22 15 C24 10 27 10 30 14 C32 9 34 5 40 4 C32 0 24 -2 20 6Z" fill="${c}"/></svg>` },
    bird:     { move: "fly", size: [14, 22], dur: 20, in: "flap", colors: ["#fff"], svg: c => `<svg viewBox="0 0 30 12"><path d="M0 8 Q7 -2 15 8 Q23 -2 30 8" stroke="${c}" stroke-width="2.6" fill="none" stroke-linecap="round"/></svg>` },
    butterfly:{ move: "fly", size: [20, 30], dur: 24, in: "flap", colors: ["#FF8FB3", "#B793F0", "#FFC93C", "#5AB8E8"], svg: c => `<svg viewBox="0 0 30 24"><path d="M15 12 C10 -2 0 0 2 9 C3 14 9 14 15 12Z M15 12 C20 -2 30 0 28 9 C27 14 21 14 15 12Z" fill="${c}"/><path d="M15 12 C11 18 6 24 4 20 C3 16 9 14 15 12Z M15 12 C19 18 24 24 26 20 C27 16 21 14 15 12Z" fill="${c}" opacity=".75"/><path d="M15 6 V18" stroke="#4a2a10" stroke-width="1.6"/></svg>` },
    candy:    { move: "fall", size: [12, 18], dur: 10, in: "spin", colors: ["#E2552B", "#FFC93C", "#7DD35A", "#B793F0"], svg: c => `<svg viewBox="0 0 30 16"><path d="M8 8 L0 2 V14Z M22 8 L30 2 V14Z" fill="${c}"/><circle cx="15" cy="8" r="6.5" fill="${c}"/><path d="M11 4 L19 12" stroke="#fff" stroke-width="2.4" opacity=".8"/></svg>` },
    tag:      { move: "fall", size: [14, 20], dur: 9, in: "flip", colors: ["#2B1B0E", "#fff", "#E2552B"], svg: c => `<svg viewBox="0 0 24 24"><path d="M3 3 H13 L22 12 L12 22 L3 13Z" fill="${c}"/><circle cx="8" cy="8" r="2" fill="${c === "#fff" ? "#E2552B" : "#FFC93C"}"/></svg>` },
    pixel:    { move: "rise", size: [5, 9], dur: 8, colors: ["#19C2E8", "#E2379F", "#FFC93C", "#7B5CFF"], cls: "tp-px" },
    tie:      { move: "fall", size: [14, 20], dur: 12, in: "sway", colors: ["#3B6FD6", "#E23B3B", "#1F6B44", "#7B5CFF"], svg: c => `<svg viewBox="0 0 20 34"><path d="M7 0 H13 L12 6 L16 26 L10 34 L4 26 L8 6Z" fill="${c}"/><path d="M6 14 L14 17 M5 21 L15 24" stroke="#fff" stroke-opacity=".6" stroke-width="2"/></svg>` },
    stache:   { move: "fall", size: [18, 26], dur: 12, in: "sway", colors: ["#5A3416", "#7A4A22"], svg: c => `<svg viewBox="0 0 36 14"><path d="M1 12 Q8 -2 18 8 Q28 -2 35 12 Q27 8 18 12 Q9 8 1 12Z" fill="${c}"/></svg>` },
  };
  function ptc(kind, n, o = {}) {
    const k = KIND[kind];
    if (isSmall()) n = Math.max(3, Math.round(n * .5));
    const sz = o.size || k.size, cols = o.colors || k.colors;
    let out = "";
    for (let i = 0; i < n; i++) {
      const L = LAYER[i % 3], col = pick(cols);
      const size = rnd(sz[0], sz[1]) * (kind === "rain" ? 1 : L.s);
      const dur = (o.dur || k.dur) * rnd(.8, 1.25) * L.v;
      const inner = k.note ? `<span style="color:${col}">${pick(["♪", "♫", "♬"])}</span>` : k.svg ? k.svg(col) : "";
      out += `<i class="tp-p tp-${k.move} ${k.cls || ""} l${i % 3}" style="--x:${f1(rnd(0, 100))}%;--y:${f1(rnd(4, 92))}%;--sz:${f1(size)}px;--dur:${f1(dur)}s;--dl:${f1(-rnd(0, dur))}s;--sw:${f1(rnd(-34, 34))}px;--c:${col}"><b class="tp-in${k.in ? " " + k.in : ""}">${inner}</b></i>`;
    }
    return `<div class="tp-ptc">${out}</div>`;
  }

  /* ═══ Piezas de escena (SVG inline) ═══════════════════════════════════════ */
  const lg = (i, c1, c2, x2 = 0, y2 = 1) => `<linearGradient id="${i}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>`;
  const rg = (i, c1, c2, cx = "35%", cy = "30%") => `<radialGradient id="${i}" cx="${cx}" cy="${cy}" r="75%"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></radialGradient>`;

  function pine(scale = 1) {
    const t = id("pt"), s = id("ps");
    return `<svg viewBox="0 0 100 140" class="tp-pine" style="--s:${scale}" aria-hidden="true">
      <defs><linearGradient id="${t}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2E8A5A"/><stop offset=".55" stop-color="#1F6B44"/><stop offset="1" stop-color="#14492E"/></linearGradient>
      <linearGradient id="${s}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#D6E6F3"/></linearGradient></defs>
      <rect x="45" y="118" width="10" height="18" rx="3" fill="#6B3E14"/>
      <path d="M50 4 L86 62 L66 60 L94 104 L70 102 L98 124 L2 124 L30 102 L6 104 L34 60 L14 62Z" fill="url(#${t})"/>
      <path d="M50 4 L66 30 Q58 26 54 32 Q48 24 40 30 L50 4Z" fill="url(#${s})"/>
      <path d="M34 60 Q42 54 50 60 Q58 54 66 60 L72 70 Q62 64 56 70 Q50 64 42 70 Q36 66 28 70Z" fill="url(#${s})" opacity=".95"/>
      <path d="M30 102 Q40 96 50 102 Q60 96 70 102 L78 110 Q66 104 58 110 Q50 104 40 110 Q32 106 22 110Z" fill="url(#${s})" opacity=".95"/>
    </svg>`;
  }
  /* Colinas (de nieve, pasto, arena…) */
  function hills(c1, c2, back, h = 120) {
    const a = id("ha"), b = id("hb");
    return `<svg class="tp-hills" viewBox="0 0 1440 120" preserveAspectRatio="none" aria-hidden="true">
      <defs>${lg(a, back, c2)}${lg(b, c1, c2)}</defs>
      <path d="M0 56 C180 20 320 70 520 44 C720 18 860 64 1060 38 C1240 16 1340 46 1440 30 V120 H0Z" fill="url(#${a})" opacity=".85"/>
      <path d="M0 84 C220 50 420 96 640 70 C860 44 1040 92 1240 66 C1340 54 1400 62 1440 58 V120 H0Z" fill="url(#${b})"/></svg>`;
  }
  const cloud = (c = "#fff", o = 1) => `<svg viewBox="0 0 120 60" aria-hidden="true"><path d="M20 52 Q2 52 4 38 Q6 26 22 28 Q24 10 44 10 Q58 4 70 16 Q92 8 100 28 Q118 28 116 44 Q114 52 100 52Z" fill="${c}" opacity="${o}"/></svg>`;
  const sparkle = (c = "#fff") => `<svg viewBox="-10 -10 20 20"><path d="M0 -10 L2.4 -2.4 L10 0 L2.4 2.4 L0 10 L-2.4 2.4 L-10 0 L-2.4 -2.4Z" fill="${c}"/></svg>`;

  function sun(c1 = "#FFE27A", c2 = "#FFB21A", rays = "#FFD13A", face = false) {
    const g = id("sg");
    const r = Array.from({ length: 14 }, (_, i) => `<path d="M0 -58 L7 -44 H-7Z" fill="${rays}" transform="rotate(${i * 360 / 14})"/>`).join("");
    return `<svg viewBox="-70 -70 140 140" aria-hidden="true"><defs>${rg(g, c1, c2)}</defs><g class="tp-spin-s">${r}</g><circle r="38" fill="url(#${g})"/>${face ? `<circle cx="-12" cy="-4" r="3.4" fill="#7a3a0a"/><circle cx="12" cy="-4" r="3.4" fill="#7a3a0a"/><path d="M-10 10 Q0 20 10 10" stroke="#7a3a0a" stroke-width="3" fill="none" stroke-linecap="round"/><ellipse cx="-22" cy="8" rx="6" ry="3.6" fill="#E2552B" opacity=".4"/><ellipse cx="22" cy="8" rx="6" ry="3.6" fill="#E2552B" opacity=".4"/>` : ""}</svg>`;
  }
  /* Mar: dos olas que se desplazan; arena con borde curvo */
  function wave(c, op = 1, amp = 8) {
    const d = `M0 20 ${Array.from({ length: 8 }, (_, i) => `Q${i * 100 + 25} ${20 - amp} ${i * 100 + 50} 20 T${i * 100 + 100} 20`).join(" ")} V60 H0Z`;
    return `<svg viewBox="0 0 800 60" preserveAspectRatio="none" class="tp-wavesvg" aria-hidden="true"><path d="${d}" fill="${c}" opacity="${op}"/></svg>`;
  }
  const waves = (c1, c2) => `<div class="tp-sea"><div class="tp-wv w1">${wave(c1, .9, 9)}${wave(c1, .9, 9)}</div><div class="tp-wv w2">${wave(c2, 1, 7)}${wave(c2, 1, 7)}</div></div>`;
  function sand(c1 = "#FBE7B0", c2 = "#EBC57A") {
    const a = id("sd");
    return `<svg class="tp-hills" viewBox="0 0 1440 120" preserveAspectRatio="none" aria-hidden="true"><defs>${lg(a, c1, c2)}</defs><path d="M0 46 C240 20 440 62 700 40 C980 18 1200 56 1440 34 V120 H0Z" fill="url(#${a})"/><path d="M0 46 C240 20 440 62 700 40 C980 18 1200 56 1440 34" stroke="#fff" stroke-width="5" stroke-opacity=".6" fill="none"/></svg>`;
  }
  function palm(flip = false) {
    const t = id("pa");
    return `<svg viewBox="0 0 140 190" class="tp-palm" style="${flip ? "transform:scaleX(-1)" : ""}" aria-hidden="true"><defs>${lg(t, "#A9743B", "#7A4A22", 1, 0)}</defs>
      <path d="M66 190 Q60 120 74 58 L84 58 Q74 120 82 190Z" fill="url(#${t})"/>${[0, 1, 2, 3, 4, 5, 6, 7].map(i => `<path d="M${64 + i * 1} ${180 - i * 17} q14 -3 24 0" stroke="#5E3818" stroke-width="2" opacity=".5" fill="none"/>`).join("")}
      <g class="tp-fronds">${[[-70, "#2F9E5B"], [-35, "#3FB36B"], [0, "#2F9E5B"], [35, "#3FB36B"], [70, "#2F9E5B"], [-105, "#238247"], [105, "#238247"]].map(([a, c]) => `<path d="M79 58 Q${79 + 18} ${58 - 36} 79 ${58 - 60} Q${79 - 18} ${58 - 36} 79 58Z" fill="${c}" transform="rotate(${a} 79 58)"/>`).join("")}</g>
      <circle cx="74" cy="62" r="5" fill="#6B3E14"/><circle cx="85" cy="64" r="5" fill="#6B3E14"/></svg>`;
  }
  const beachBall = () => { const g = id("bb"); return `<svg viewBox="-20 -20 40 40" aria-hidden="true"><defs>${rg(g, "#fff", "#E6E6E6")}</defs><circle r="18" fill="url(#${g})"/><path d="M0 -18 Q-10 0 0 18 Q10 0 0 -18Z" fill="#E2552B"/><path d="M-17 -6 Q0 -2 17 -6 L15 3 Q0 6 -15 3Z" fill="#3B82F6" transform="rotate(30)"/><path d="M0 -18 Q-9 0 0 18" fill="#FFC93C" transform="rotate(60)"/><circle r="18" fill="none" stroke="#000" stroke-opacity=".08"/><ellipse cx="-6" cy="-8" rx="5" ry="3" fill="#fff" opacity=".6"/></svg>`; };
  const umbrellaBeach = () => `<svg viewBox="0 0 150 130" aria-hidden="true"><path d="M74 36 L80 130" stroke="#8A5A2B" stroke-width="5" stroke-linecap="round"/><path d="M6 60 Q74 -16 144 60 Q124 50 109 60 Q92 48 74 60 Q56 48 40 60 Q24 50 6 60Z" fill="#fff"/><path d="M6 60 Q36 14 74 6 Q50 30 40 60Q24 50 6 60Z M74 6 Q98 30 109 60 Q124 50 144 60 Q112 14 74 6Z" fill="#E2552B"/><path d="M6 60 Q74 -16 144 60" stroke="#fff" stroke-opacity=".4" stroke-width="2" fill="none"/></svg>`;
  function floatRing() {
    const g = id("fr");
    return `<svg viewBox="0 0 170 80" aria-hidden="true"><defs>${lg(g, "#fff", "#E8EEF4")}</defs><ellipse cx="85" cy="48" rx="82" ry="30" fill="#E2552B"/><g fill="url(#${g})">${[0, 1, 2, 3, 4, 5].map(i => `<path d="M${14 + i * 28} 48 Q${28 + i * 28} 20 ${42 + i * 28} 48 Q${28 + i * 28} 76 ${14 + i * 28} 48Z" opacity="${i % 2 ? .0 : 1}" transform="translate(0 0)"/>`).join("")}</g><ellipse cx="85" cy="44" rx="82" ry="30" fill="none" stroke="#fff" stroke-width="3" opacity=".5"/><ellipse cx="85" cy="48" rx="46" ry="14" fill="#8FE3F2"/><ellipse cx="85" cy="48" rx="46" ry="14" fill="none" stroke="#C0392B" stroke-width="3"/></svg>`;
  }
  const duck = () => `<svg viewBox="0 0 60 56" aria-hidden="true"><ellipse cx="28" cy="40" rx="24" ry="14" fill="#FFD13A"/><circle cx="40" cy="20" r="13" fill="#FFD13A"/><path d="M50 20 L60 24 L50 27Z" fill="#FF8A1F"/><circle cx="43" cy="17" r="2" fill="#2B1B0E"/><path d="M12 36 Q22 44 32 34" stroke="#E5A800" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`;
  function iceCream(top, cone = "#E3A04A") {
    return `<svg viewBox="0 0 50 100" aria-hidden="true"><path d="M8 40 L25 96 L42 40Z" fill="${cone}"/><path d="M8 40 L25 96 M42 40 L25 96 M15 40 L25 70 M35 40 L25 70" stroke="#B87A28" stroke-width="1.6" opacity=".6"/><path d="M4 42 Q2 22 14 20 Q14 6 28 6 Q40 6 40 18 Q50 22 46 42 Q40 36 36 44 Q30 36 24 44 Q18 36 14 44 Q8 38 4 42Z" fill="${top}"/><ellipse cx="18" cy="20" rx="6" ry="3" fill="#fff" opacity=".45"/><circle cx="30" cy="28" r="1.6" fill="#fff" opacity=".7"/><path class="tp-drip" d="M34 44 q4 6 0 10 q-4 -4 0 -10" fill="${top}"/></svg>`;
  }
  const flute = (tilt) => `<svg viewBox="0 0 30 90" style="transform:rotate(${tilt}deg)" aria-hidden="true"><path d="M5 4 H25 L22 54 Q15 62 8 54Z" fill="#fff" fill-opacity=".55" stroke="#C98A12" stroke-width="1.6"/><path d="M7 20 H23 L22 54 Q15 60 8 54Z" fill="#FFD866" opacity=".9"/><path d="M15 60 V82 M7 86 H23" stroke="#C98A12" stroke-width="3" stroke-linecap="round"/><circle cx="12" cy="30" r="1.6" fill="#fff"/><circle cx="18" cy="40" r="1.6" fill="#fff"/><circle cx="14" cy="48" r="1.4" fill="#fff"/></svg>`;
  function balloon(c, c2) {
    const g = id("bl");
    return `<svg viewBox="0 0 40 80" aria-hidden="true"><defs>${rg(g, c2, c)}</defs><path d="M20 62 Q10 40 8 28 Q8 4 20 4 Q32 4 32 28 Q30 40 20 62Z" fill="url(#${g})"/><path d="M17 62 L23 62 L21 67 L19 67Z" fill="${c}"/><path d="M20 67 Q14 74 20 80" stroke="#555" stroke-width="1.2" fill="none" stroke-opacity=".6"/><ellipse cx="14" cy="18" rx="3.4" ry="6" fill="#fff" opacity=".5" transform="rotate(20 14 18)"/></svg>`;
  }
  function burst(c, c2) {
    return `<svg viewBox="-50 -50 100 100" class="tp-fwsvg" aria-hidden="true"><g stroke="${c}" stroke-width="3.2" stroke-linecap="round">${Array.from({ length: 16 }, (_, i) => `<path d="M0 -${i % 2 ? 22 : 16} L0 -${i % 2 ? 40 : 34}" transform="rotate(${i * 22.5})"/>`).join("")}</g><g fill="${c2}">${Array.from({ length: 16 }, (_, i) => `<circle cx="0" cy="-${i % 2 ? 46 : 42}" r="2.4" transform="rotate(${i * 22.5 + 11})"/>`).join("")}</g><circle r="3.4" fill="#fff"/></svg>`;
  }
  function clock() {
    const g = id("ck");
    return `<svg viewBox="-60 -60 120 120" aria-hidden="true"><defs>${rg(g, "#fff", "#F2E8D5")}</defs><circle r="56" fill="#E4A21A"/><circle r="50" fill="url(#${g})"/>${Array.from({ length: 12 }, (_, i) => `<path d="M0 -44 V-38" stroke="#2B1B0E" stroke-width="${i % 3 ? 2 : 4}" stroke-linecap="round" transform="rotate(${i * 30})"/>`).join("")}<g class="tp-hand-h"><path d="M0 4 V-26" stroke="#2B1B0E" stroke-width="5" stroke-linecap="round"/></g><g class="tp-hand-m"><path d="M0 6 V-38" stroke="#E2552B" stroke-width="3.4" stroke-linecap="round"/></g><circle r="4.4" fill="#2B1B0E"/></svg>`;
  }
  const grape = () => { const g = id("gp"); return `<svg viewBox="-9 -9 18 18" aria-hidden="true"><defs>${rg(g, "#C9A6F2", "#6A3DB0")}</defs><circle r="8" fill="url(#${g})"/><ellipse cx="-3" cy="-3.4" rx="2.4" ry="1.6" fill="#fff" opacity=".6"/></svg>`; };

  function giftBox(c1, c2, rib = "#FFD866") {
    const g = id("gf");
    return `<svg viewBox="0 0 60 60" aria-hidden="true"><defs>${lg(g, c1, c2)}</defs><rect x="4" y="22" width="52" height="36" rx="4" fill="url(#${g})"/><rect x="2" y="14" width="56" height="12" rx="3" fill="${c1}"/><rect x="2" y="14" width="56" height="12" rx="3" fill="#fff" opacity=".18"/><rect x="26" y="14" width="8" height="44" fill="${rib}"/><path d="M30 14 Q16 -4 12 8 Q12 16 30 14 Q48 16 48 8 Q44 -4 30 14Z" fill="${rib}" stroke="#00000022"/></svg>`;
  }
  function xtree() {
    const g = id("xt");
    return `<svg viewBox="0 0 100 150" class="tp-xtree" aria-hidden="true"><defs>${lg(g, "#2E8A5A", "#14492E", 1, 0)}</defs><rect x="44" y="128" width="12" height="18" fill="#6B3E14"/>${[[50, 18, 86, 52], [50, 44, 92, 84], [50, 72, 98, 118]].map(([x, y, w, h2]) => `<path d="M${x} ${y} L${w} ${h2} H${100 - w} Z" fill="url(#${g})"/>`).join("")}<path d="M50 6 L54 16 L64 17 L56 23 L59 33 L50 27 L41 33 L44 23 L36 17 L46 16Z" fill="#FFD13A" class="tp-twk-s"/>${[[38, 42, "#E23B3B"], [62, 56, "#FFD13A"], [42, 74, "#3B82F6"], [64, 88, "#E23B3B"], [34, 104, "#FFD13A"], [58, 112, "#fff"], [72, 104, "#3B82F6"]].map(([x, y, c], i) => `<circle cx="${x}" cy="${y}" r="4.4" fill="${c}" class="tp-blink" style="--d:${i * .4}s"/>`).join("")}</svg>`;
  }
  function lights(w = W, colors = ["#FF5C5C", "#FFD13A", "#4FD08A", "#4DA3FF", "#FF8FD0"]) {
    const n = Math.round(w / 56), pts = [];
    let path = "M0 6";
    for (let i = 0; i < 3; i++) path += ` Q${w / 6 + i * w / 3} 70 ${(i + 1) * w / 3} 6`;
    for (let i = 0; i <= n; i++) {
      const t = i / n, seg = Math.min(2, Math.floor(t * 3)), lt = t * 3 - seg;
      const x0 = seg * w / 3, x1 = (seg + 1) * w / 3, cx = w / 6 + seg * w / 3;
      const x = (1 - lt) ** 2 * x0 + 2 * (1 - lt) * lt * cx + lt ** 2 * x1, y = (1 - lt) ** 2 * 6 + 2 * (1 - lt) * lt * 70 + lt ** 2 * 6;
      pts.push(`<g transform="translate(${f1(x)} ${f1(y)})"><path d="M0 0 V8" stroke="#555" stroke-width="2"/><ellipse cy="14" rx="5" ry="7.5" fill="${colors[i % colors.length]}" class="tp-blink" style="--d:${f1((i % 5) * .35)}s;filter:drop-shadow(0 0 5px ${colors[i % colors.length]})"/></g>`);
    }
    return `<svg viewBox="0 0 ${w} 90" preserveAspectRatio="none" class="tp-lights" aria-hidden="true"><path d="${path}" stroke="#4a4a4a" stroke-width="2.4" fill="none"/>${pts.join("")}</svg>`;
  }
  function campfire() {
    const g = id("cf");
    return `<svg viewBox="0 0 110 120" aria-hidden="true"><defs>${lg(g, "#FFE27A", "#FF5A1F")}</defs><ellipse cx="55" cy="108" rx="46" ry="8" fill="#4A2A10" opacity=".25"/><g class="tp-flame"><path d="M55 8 C70 30 86 46 80 74 C76 92 64 98 55 98 C44 98 32 92 30 74 C26 52 44 36 55 8Z" fill="url(#${g})"/></g><g class="tp-flame f2"><path d="M55 40 C64 54 70 64 66 78 C63 88 58 92 55 92 C50 92 45 88 43 78 C41 64 50 54 55 40Z" fill="#FFF3B0"/></g><path d="M16 100 L96 84" stroke="#6B3E14" stroke-width="10" stroke-linecap="round"/><path d="M14 86 L92 102" stroke="#85501F" stroke-width="10" stroke-linecap="round"/></svg>`;
  }

  /* Corazón, sobre, rosa, flores */
  const heartBig = (c1 = "#FF8FB3", c2 = "#E2335A") => { const g = id("hb"); return `<svg viewBox="-14 -12 28 22" aria-hidden="true"><defs>${rg(g, c1, c2, "35%", "25%")}</defs><path d="${HEART}" fill="url(#${g})"/><ellipse cx="-5" cy="-5.6" rx="2.6" ry="1.6" fill="#fff" opacity=".6" transform="rotate(-25 -5 -5)"/></svg>`; };
  const envelope = () => `<svg viewBox="0 0 60 44" aria-hidden="true"><rect x="2" y="4" width="56" height="38" rx="5" fill="#FFF8EC" stroke="#E8B4C0" stroke-width="2"/><path d="M3 7 L30 26 L57 7" stroke="#E8B4C0" stroke-width="2.4" fill="none"/><g transform="translate(30 27) scale(.9)"><path d="${HEART}" fill="#E2335A"/></g></svg>`;
  function rose(c1 = "#FF5C7C", c2 = "#C2183F") {
    const g = id("rs");
    return `<svg viewBox="0 0 50 130" aria-hidden="true"><defs>${rg(g, c1, c2)}</defs><path d="M25 44 Q22 90 26 130" stroke="#2F7A3D" stroke-width="4" fill="none"/><path d="M24 88 Q8 80 6 66 Q20 70 24 88Z M25 100 Q42 94 44 80 Q28 84 25 100Z" fill="#3FA56A"/><circle cx="25" cy="26" r="20" fill="url(#${g})"/><path d="M25 12 Q38 18 34 30 Q26 38 16 30 Q12 20 22 16 Q32 18 30 26 Q26 30 22 26" stroke="${c2}" stroke-width="2.2" fill="none" stroke-linecap="round" opacity=".7"/><ellipse cx="16" cy="18" rx="4" ry="2.4" fill="#fff" opacity=".4"/></svg>`;
  }
  function flower(c = "#FF8FB3", center = "#FFD866", n = 6, h = 70) {
    return `<svg viewBox="0 0 40 ${h}" aria-hidden="true"><path d="M20 22 Q18 ${h * .6} 21 ${h}" stroke="#2F9E5B" stroke-width="3.4" fill="none"/><path d="M20 ${h * .7} Q6 ${h * .6} 4 ${h * .46} Q18 ${h * .5} 20 ${h * .7}Z" fill="#3FB36B"/><g transform="translate(20 18)">${Array.from({ length: n }, (_, i) => `<ellipse cx="0" cy="-9" rx="5.4" ry="9" fill="${c}" transform="rotate(${i * 360 / n})"/>`).join("")}<circle r="5" fill="${center}"/></g></svg>`;
  }
  function tulip(c = "#FF5C8A", c2 = "#D81B60", h = 80) {
    const g = id("tl");
    return `<svg viewBox="0 0 36 ${h}" aria-hidden="true"><defs>${lg(g, c, c2)}</defs><path d="M18 26 Q17 ${h * .6} 18 ${h}" stroke="#2F9E5B" stroke-width="3.4" fill="none"/><path d="M18 ${h * .8} Q4 ${h * .7} 3 ${h * .5} Q16 ${h * .58} 18 ${h * .8}Z" fill="#3FB36B"/><path d="M6 8 Q6 28 18 30 Q30 28 30 8 L24 14 L18 4 L12 14Z" fill="url(#${g})"/></svg>`;
  }
  function bouquet() {
    const g = id("bq");
    return `<svg viewBox="0 0 90 120" aria-hidden="true"><defs>${lg(g, "#FFE3EC", "#F5A9C2")}</defs><path d="M44 70 L10 116 H80Z" fill="url(#${g})" stroke="#E58AA8" stroke-width="2"/><path d="M44 70 L28 116 M44 70 L60 116" stroke="#E58AA8" stroke-width="1.6" opacity=".7"/>${[[22, 62, "#fff", 13], [66, 62, "#FF8FB3", 13], [44, 50, "#FFD866", 14], [30, 38, "#FF8FB3", 12], [58, 38, "#fff", 12], [44, 28, "#FF5C8A", 12]].map(([x, y, c, r]) => `<g transform="translate(${x} ${y})">${Array.from({ length: 6 }, (_, i) => `<ellipse cx="0" cy="${-r * .55}" rx="${r * .36}" ry="${r * .6}" fill="${c}" transform="rotate(${i * 60})" stroke="#00000012"/>`).join("")}<circle r="${r * .3}" fill="${c === "#FFD866" ? "#E8661C" : "#FFD866"}"/></g>`).join("")}<path d="M34 100 Q44 110 54 100 L52 116 H36Z" fill="#E2335A"/></svg>`;
  }
  const arrow = () => `<svg viewBox="0 0 90 20" aria-hidden="true"><path d="M8 10 H78" stroke="#7a4a22" stroke-width="3" stroke-linecap="round"/><g transform="translate(84 10) rotate(90) scale(.9)"><path d="${HEART}" fill="#E2335A"/></g><path d="M8 10 L2 3 M8 10 L2 17 M16 10 L10 3 M16 10 L10 17" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>`;

  /* Papá */
  const gear = (c = "#8A99A8", teeth = 10, r = 30) => `<svg viewBox="-40 -40 80 80" aria-hidden="true"><g fill="${c}">${Array.from({ length: teeth }, (_, i) => `<rect x="-5" y="-${r + 7}" width="10" height="14" rx="2.4" transform="rotate(${i * 360 / teeth})"/>`).join("")}<circle r="${r}"/></g><circle r="${r * .42}" fill="#F6E7CF"/><circle r="${r * .22}" fill="${c}"/></svg>`;
  const hammer = () => `<svg viewBox="0 0 80 80" aria-hidden="true"><rect x="36" y="20" width="9" height="58" rx="4" fill="#B5733A" transform="rotate(0)"/><rect x="12" y="8" width="50" height="20" rx="4" fill="#7E8EA0"/><rect x="12" y="8" width="50" height="7" rx="3" fill="#fff" opacity=".3"/></svg>`;
  const ball = () => { const g = id("fb"); return `<svg viewBox="-20 -20 40 40" aria-hidden="true"><defs>${rg(g, "#fff", "#DDE3E8")}</defs><circle r="18" fill="url(#${g})" stroke="#2B1B0E" stroke-width="1.4"/><path d="M0 -7 L6.6 -2.2 L4 5.7 H-4 L-6.6 -2.2Z" fill="#2B1B0E"/><path d="M0 -7 V-17 M6.6 -2.2 L16 -5 M4 5.7 L10 13.5 M-4 5.7 L-10 13.5 M-6.6 -2.2 L-16 -5" stroke="#2B1B0E" stroke-width="1.6"/></svg>`; };
  const trophy = () => { const g = id("tr"); return `<svg viewBox="0 0 60 80" aria-hidden="true"><defs>${lg(g, "#FFF0A0", "#E4A21A")}</defs><path d="M14 6 H46 V30 Q46 48 30 50 Q14 48 14 30Z" fill="url(#${g})"/><path d="M14 12 H4 Q4 28 16 32 M46 12 H56 Q56 28 44 32" stroke="#E4A21A" stroke-width="4" fill="none"/><rect x="26" y="50" width="8" height="12" fill="#E4A21A"/><rect x="16" y="62" width="28" height="10" rx="3" fill="#C98A12"/><path d="M30 14 l3 7 7 .8 -5 5 1.4 7 -6.4 -3.6 -6.4 3.6 1.4 -7 -5 -5 7 -.8z" fill="#fff" opacity=".6"/></svg>`; };
  /* Fiestas Patrias */
  function bunting(w = W, c1 = "#D9262C", c2 = "#FFFFFF", n = 0) {
    n = n || Math.round(w / 58);
    const flags = [];
    for (let i = 0; i < n; i++) {
      const x = (i + .5) * w / n, t = x / w, y = 2 + Math.sin(t * Math.PI) * 30;
      flags.push(`<path d="M${f1(x - 17)} ${f1(y)} H${f1(x + 17)} L${f1(x)} ${f1(y + 34)}Z" fill="${i % 2 ? c2 : c1}" stroke="#00000018" stroke-width="1"/>`);
    }
    return `<svg viewBox="0 0 ${w} 80" preserveAspectRatio="none" class="tp-bunting" aria-hidden="true">${flags.join("")}</svg>`;
  }
  const flagPe = () => `<svg viewBox="0 0 120 90" aria-hidden="true"><rect x="0" y="0" width="40" height="80" fill="#D9262C"/><rect x="40" y="0" width="40" height="80" fill="#fff"/><rect x="80" y="0" width="40" height="80" fill="#D9262C"/><circle cx="60" cy="40" r="11" fill="none" stroke="#2F9E5B" stroke-width="3"/><circle cx="60" cy="40" r="5" fill="#E4A21A"/></svg>`;
  function mountains(c1, c2, snow = "#fff") {
    const a = id("mt");
    return `<svg class="tp-hills" viewBox="0 0 1440 160" preserveAspectRatio="none" aria-hidden="true"><defs>${lg(a, c1, c2)}</defs><path d="M0 160 V90 L120 36 L190 70 L300 12 L420 84 L520 40 L640 100 L760 30 L880 90 L1000 20 L1120 84 L1240 40 L1340 78 L1440 50 V160Z" fill="url(#${a})"/><path d="M300 12 L338 34 L316 38 L300 30 L284 40 L262 36Z M760 30 L796 52 L776 54 L760 46 L744 56 L724 52Z M1000 20 L1040 44 L1018 46 L1000 38 L982 48 L960 44Z M120 36 L148 52 L130 52 L120 46 L108 54 L92 50Z" fill="${snow}"/></svg>`;
  }
  const andenes = (c1, c2) => `<svg class="tp-hills" viewBox="0 0 1440 120" preserveAspectRatio="none" aria-hidden="true"><path d="M0 120 V70 H160 V54 H340 V38 H520 V54 H700 V70 H900 V50 H1100 V34 H1280 V50 H1440 V120Z" fill="${c1}"/><path d="M0 120 V92 H220 V78 H420 V66 H640 V82 H860 V70 H1060 V58 H1260 V74 H1440 V120Z" fill="${c2}"/></svg>`;
  const condor = () => `<svg viewBox="0 0 120 40" aria-hidden="true"><path d="M60 22 C50 10 30 6 0 14 C18 14 28 20 36 30 C44 26 52 28 60 34 C68 28 76 26 84 30 C92 20 102 14 120 14 C90 6 70 10 60 22Z" fill="#4A3A5A"/><circle cx="60" cy="24" r="4" fill="#fff"/></svg>`;
  const llama = () => `<svg viewBox="0 0 90 100" aria-hidden="true"><g class="tp-tail"><path d="M10 52 Q2 48 4 40" stroke="#F3E6D0" stroke-width="6" stroke-linecap="round" fill="none"/></g><rect x="22" y="70" width="7" height="26" rx="3.4" fill="#E9D7B8"/><rect x="36" y="72" width="7" height="24" rx="3.4" fill="#F3E6D0"/><rect x="54" y="72" width="7" height="24" rx="3.4" fill="#E9D7B8"/><rect x="66" y="70" width="7" height="26" rx="3.4" fill="#F3E6D0"/><ellipse cx="42" cy="58" rx="34" ry="20" fill="#F3E6D0"/><path d="M58 50 Q64 20 66 8 L78 8 Q78 28 74 54Z" fill="#F3E6D0"/><ellipse cx="73" cy="8" rx="11" ry="7.4" fill="#F3E6D0"/><path d="M68 3 L66 -7 M76 3 L80 -7" stroke="#F3E6D0" stroke-width="4" stroke-linecap="round"/><circle cx="76" cy="6" r="1.8" fill="#2B1B0E"/><ellipse cx="82" cy="10" rx="3" ry="2.2" fill="#E8B4A0"/><path d="M36 44 Q46 36 58 46 L56 66 Q44 74 30 66Z" fill="#E2552B"/><path d="M38 48 H56 M36 56 H54" stroke="#FFD866" stroke-width="2.4"/></svg>`;
  function rainbow() {
    const cols = ["#FF5C5C", "#FF9E3D", "#FFD93D", "#5CD07F", "#4DA3FF", "#8C6BE8"];
    return `<svg viewBox="0 0 200 110" class="tp-rb" aria-hidden="true">${cols.map((c, i) => `<path d="M${14 + i * 7} 104 A${86 - i * 7} ${86 - i * 7} 0 0 1 ${186 - i * 7} 104" stroke="${c}" stroke-width="7.4" fill="none" pathLength="100"/>`).join("")}</svg>`;
  }
  const blossomBranch = () => `<svg viewBox="0 0 260 160" aria-hidden="true"><path d="M0 8 Q70 14 120 60 Q170 100 200 150" stroke="#7A4A2A" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M80 30 Q130 40 150 24 M130 74 Q168 70 200 84" stroke="#7A4A2A" stroke-width="4" fill="none" stroke-linecap="round"/>${[[30, 14], [60, 24], [92, 38], [124, 56], [150, 24], [176, 36], [150, 90], [182, 84], [206, 90], [120, 40], [100, 62], [196, 130], [172, 112], [76, 14]].map(([x, y], i) => `<g transform="translate(${x} ${y}) rotate(${i * 25})">${Array.from({ length: 5 }, (_, k) => `<ellipse cx="0" cy="-6" rx="4.4" ry="6.4" fill="${i % 3 ? "#FFC2D6" : "#fff"}" transform="rotate(${k * 72})"/>`).join("")}<circle r="2.4" fill="#E2335A"/></g>`).join("")}</svg>`;
  const bee = () => `<svg viewBox="0 0 40 30" aria-hidden="true"><ellipse cx="7" cy="9" rx="6" ry="9" fill="#fff" opacity=".8" transform="rotate(-30 7 9)" class="tp-wing"/><ellipse cx="20" cy="9" rx="6" ry="9" fill="#fff" opacity=".8" transform="rotate(20 20 9)" class="tp-wing"/><ellipse cx="18" cy="18" rx="13" ry="9" fill="#FFC93C"/><path d="M12 10 V26 M19 9 V27 M26 11 V25" stroke="#2B1B0E" stroke-width="3.4"/><circle cx="31" cy="17" r="3.2" fill="#2B1B0E"/></svg>`;
  const mushroom = () => `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M14 20 H26 L25 38 H15Z" fill="#F6E7CF"/><path d="M2 22 Q2 4 20 4 Q38 4 38 22Z" fill="#E2552B"/><circle cx="12" cy="14" r="3" fill="#fff"/><circle cx="24" cy="10" r="2.6" fill="#fff"/><circle cx="30" cy="17" r="2.2" fill="#fff"/></svg>`;
  function autumnTree(c1, c2) {
    const g = id("at");
    return `<svg viewBox="0 0 100 140" class="tp-atree" aria-hidden="true"><defs>${rg(g, c1, c2, "35%", "30%")}</defs><path d="M46 140 Q48 100 44 76 L56 76 Q52 100 56 140Z" fill="#7A4A22"/><circle cx="50" cy="48" r="34" fill="url(#${g})"/><circle cx="26" cy="62" r="22" fill="url(#${g})"/><circle cx="76" cy="60" r="24" fill="url(#${g})"/><circle cx="50" cy="28" r="20" fill="${c1}" opacity=".8"/></svg>`;
  }
  const leafPile = () => { const cs = ["#E8661C", "#C2410C", "#E9A92B", "#B45309", "#D97706"]; return `<svg viewBox="0 0 160 70" aria-hidden="true">${Array.from({ length: 26 }, (_, i) => { const x = 14 + (i * 37) % 132, y = 56 - Math.sin((x / 160) * Math.PI) * 38 + (i % 4) * 5; return `<g transform="translate(${x} ${f1(y)}) rotate(${(i * 53) % 360})"><path d="M0 -10 C10 -6 11 6 0 12 C-11 6 -10 -6 0 -10Z" fill="${cs[i % 5]}"/></g>`; }).join("")}</svg>`; };

  /* Halloween / criolla */
  function pumpkin(face = true, glow = "#FFE27A") {
    const g = id("pk");
    return `<svg viewBox="0 0 70 62" aria-hidden="true"><defs>${rg(g, "#FFA94D", "#E8661C")}</defs><ellipse cx="35" cy="36" rx="32" ry="24" fill="url(#${g})"/><path d="M35 12 Q22 36 35 60 M20 15 Q6 36 18 56 M50 15 Q64 36 52 56" stroke="#C2410C" stroke-width="2.4" fill="none" opacity=".7"/><path d="M33 12 Q32 2 40 -1" stroke="#2F7A3D" stroke-width="5" fill="none" stroke-linecap="round"/>${face ? `<g class="tp-glowf" fill="${glow}"><path d="M17 30 L27 30 L22 40Z"/><path d="M43 30 L53 30 L48 40Z"/><path d="M20 46 Q35 58 50 46 L46 46 L43 50 L39 46 L35 51 L31 46 L27 50 L24 46Z"/></g>` : ""}</svg>`;
  }
  const ghost = () => `<svg viewBox="0 0 50 60" aria-hidden="true"><path d="M4 56 V24 Q4 2 25 2 Q46 2 46 24 V56 L39 49 L32 56 L25 49 L18 56 L11 49Z" fill="#fff" stroke="#C8B6E8" stroke-width="1.6"/><ellipse cx="18" cy="24" rx="3.4" ry="5" fill="#3A2366"/><ellipse cx="32" cy="24" rx="3.4" ry="5" fill="#3A2366"/><ellipse cx="25" cy="36" rx="4" ry="5.4" fill="#3A2366"/><ellipse cx="12" cy="32" rx="4" ry="2.4" fill="#FFB3CB" opacity=".7"/><ellipse cx="38" cy="32" rx="4" ry="2.4" fill="#FFB3CB" opacity=".7"/></svg>`;
  const web = () => `<svg viewBox="0 0 120 120" aria-hidden="true"><g stroke="#fff" stroke-opacity=".75" stroke-width="1.6" fill="none"><path d="M0 0 L120 120 M0 0 L120 50 M0 0 L50 120 M0 0 L120 90 M0 0 L90 120"/><path d="M24 0 Q20 20 0 24 M52 0 Q46 46 0 52 M82 0 Q74 74 0 82 M112 0 Q100 100 0 112"/></g></svg>`;
  const spider = () => `<svg viewBox="0 0 40 50" aria-hidden="true"><path d="M20 0 V20" stroke="#fff" stroke-opacity=".8" stroke-width="1.4"/><circle cx="20" cy="30" r="9" fill="#3A2366"/><circle cx="20" cy="22" r="5.6" fill="#3A2366"/><g stroke="#3A2366" stroke-width="2" fill="none" stroke-linecap="round"><path d="M12 28 L2 22 L0 32 M12 32 L3 38 M28 28 L38 22 L40 32 M28 32 L37 38"/></g><circle cx="17.6" cy="21" r="1.6" fill="#fff"/><circle cx="22.4" cy="21" r="1.6" fill="#fff"/></svg>`;
  const moon = () => { const g = id("mn"); return `<svg viewBox="-40 -40 80 80" aria-hidden="true"><defs>${rg(g, "#FFFBE0", "#F6E8A8")}</defs><circle r="34" fill="url(#${g})"/><circle cx="-10" cy="-8" r="6" fill="#E7D88A" opacity=".6"/><circle cx="12" cy="10" r="8" fill="#E7D88A" opacity=".5"/><circle cx="6" cy="-18" r="3.4" fill="#E7D88A" opacity=".6"/></svg>`; };
  const guitar = () => { const g = id("gt"); return `<svg viewBox="0 0 60 130" aria-hidden="true"><defs>${lg(g, "#E8A04A", "#B5651D", 1, 0)}</defs><rect x="26" y="0" width="8" height="64" rx="2" fill="#5A3416"/><path d="M30 56 C8 56 6 80 18 86 C4 96 6 128 30 128 C54 128 56 96 42 86 C54 80 52 56 30 56Z" fill="url(#${g})" stroke="#8A4A12" stroke-width="2"/><circle cx="30" cy="92" r="9" fill="#2B1B0E"/><rect x="22" y="112" width="16" height="5" rx="2" fill="#5A3416"/><path d="M28 6 V112 M32 6 V112" stroke="#fff" stroke-opacity=".7" stroke-width=".9"/></svg>`; };
  const cajon = () => `<svg viewBox="0 0 70 60" aria-hidden="true"><path d="M6 6 H64 V58 H6Z" fill="#C98A4A" stroke="#8A5A22" stroke-width="2"/><path d="M6 6 L14 -2 H72 L64 6Z" fill="#E1AA6A"/><path d="M64 6 L72 -2 V50 L64 58Z" fill="#A8702E"/><circle cx="35" cy="30" r="9" fill="#3a2410"/></svg>`;
  const farol = (c = "#E2552B") => `<svg viewBox="0 0 40 70" aria-hidden="true"><path d="M20 0 V10" stroke="#555" stroke-width="2"/><path d="M12 10 H28 L34 50 H6Z" fill="${c}"/><path d="M12 10 H28 L34 50 H6Z" fill="#fff" opacity=".18"/><ellipse cx="20" cy="30" rx="8" ry="12" fill="#FFE27A" class="tp-blink" style="--d:.4s"/><rect x="8" y="50" width="24" height="6" rx="2" fill="#7a3a0a"/></svg>`;

  /* Black Friday / Cyber */
  const priceTag = (txt, c = "#2B1B0E", ink = "#FFC93C") => `<svg viewBox="0 0 80 90" aria-hidden="true"><path d="M40 0 V14" stroke="#7a5a1a" stroke-width="2.4"/><path d="M12 22 Q12 14 20 14 H60 Q68 14 68 22 V80 Q68 88 60 88 H20 Q12 88 12 80Z" fill="${c}"/><circle cx="40" cy="26" r="5" fill="#FFF8EC"/><text x="40" y="60" text-anchor="middle" font-family="Outfit,system-ui,sans-serif" font-weight="800" font-size="${txt.length > 3 ? 19 : 25}" fill="${ink}">${txt}</text><text x="40" y="78" text-anchor="middle" font-family="Outfit,system-ui,sans-serif" font-weight="800" font-size="10" fill="#fff" opacity=".85">OFF</text></svg>`;
  const starburst = (c = "#E2552B") => { const pts = Array.from({ length: 24 }, (_, i) => { const a = i * Math.PI / 12, r = i % 2 ? 40 : 58; return `${f1(Math.cos(a) * r)},${f1(Math.sin(a) * r)}`; }).join(" "); return `<svg viewBox="-60 -60 120 120" aria-hidden="true"><polygon points="${pts}" fill="${c}"/><text y="9" text-anchor="middle" font-family="Outfit,system-ui,sans-serif" font-weight="800" font-size="27" fill="#fff">-70%</text></svg>`; };
  const cart = () => `<svg viewBox="0 0 130 100" aria-hidden="true"><path d="M2 8 H20 L34 70 H108 L120 22 H26" stroke="#2B1B0E" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M28 24 H118 L108 66 H36Z" fill="#fff" fill-opacity=".55" stroke="#2B1B0E" stroke-width="3"/><path d="M48 24 L52 66 M68 24 V66 M88 24 L84 66 M32 44 H114" stroke="#2B1B0E" stroke-width="1.6" opacity=".4"/><circle cx="44" cy="86" r="9" fill="#2B1B0E"/><circle cx="98" cy="86" r="9" fill="#2B1B0E"/><circle cx="44" cy="86" r="3.4" fill="#FFC93C"/><circle cx="98" cy="86" r="3.4" fill="#FFC93C"/></svg>`;
  const box = (c = "#C98A4A") => `<svg viewBox="0 0 40 36" aria-hidden="true"><path d="M2 10 L20 2 L38 10 V30 L20 36 L2 30Z" fill="${c}"/><path d="M2 10 L20 18 L38 10 M20 18 V36" stroke="#00000030" stroke-width="1.4" fill="none"/><path d="M12 6 L30 14 V20 L12 12Z" fill="#fff" opacity=".7"/></svg>`;
  const mug = () => { const g = id("mu"); return `<svg viewBox="0 0 110 100" aria-hidden="true"><defs>${lg(g, "#F6F0E6", "#D8CDBB", 1, 0)}</defs><path d="M92 28 Q116 30 112 52 Q108 72 84 70" stroke="#E2552B" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M8 20 H92 V64 Q92 98 50 98 Q8 98 8 64Z" fill="url(#${g})"/><path d="M8 20 H92 V34 H8Z" fill="#E2552B"/><ellipse cx="50" cy="20" rx="42" ry="9" fill="#8A4A22"/><ellipse cx="50" cy="19" rx="38" ry="6.4" fill="#A8602E"/><path d="M18 40 V62 Q18 82 30 90" stroke="#fff" stroke-opacity=".6" stroke-width="4" fill="none" stroke-linecap="round"/></svg>`; };
  const steam = () => `<svg viewBox="0 0 30 80" aria-hidden="true"><path d="M14 80 C2 66 26 54 14 40 C4 28 24 18 14 4" stroke="#fff" stroke-opacity=".85" stroke-width="5" fill="none" stroke-linecap="round"/></svg>`;
  const marsh = () => `<svg viewBox="0 0 24 20" aria-hidden="true"><rect x="2" y="2" width="20" height="16" rx="6" fill="#fff"/><rect x="2" y="2" width="20" height="6" rx="3" fill="#FFF3F0"/></svg>`;
  const umbrellaRain = (c1 = "#E2552B", c2 = "#FFC93C") => `<svg viewBox="0 0 150 130" aria-hidden="true"><path d="M74 40 V108 Q74 118 64 116" stroke="#4A2A10" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M4 56 Q74 -26 146 56 Q126 46 110 56 Q92 44 74 56 Q56 44 38 56 Q22 46 4 56Z" fill="${c1}"/><path d="M74 6 Q96 24 110 56 Q92 44 74 56Z M74 6 Q52 24 38 56 Q56 44 74 56Z" fill="${c2}" opacity=".9"/><path d="M12 48 Q74 -14 136 48" stroke="#fff" stroke-opacity=".4" stroke-width="3" fill="none"/></svg>`;

  /* ═══ Diseños ═════════════════════════════════════════════════════════════
     Cada diseño: { sky: fondo, html(): capas }. La escena principal (S) va en el
     hueco entre los textos y las fichas; deco() va en los bordes (solo PC ancha). */
  const S = (inner, cls = "") => `<div class="tp-scene ${cls}">${inner}</div>`;
  const DECO = (side, inner, cls = "") => `<div class="tp-deco ${side} ${cls}">${inner}</div>`;
  const E = (svg, l, b, w, anim = "", extra = "") => `<div class="tp-el ${anim}" style="left:${l}px;bottom:${b}px;width:${w}px;${extra}">${svg}</div>`;
  const ET = (svg, l, t, w, anim = "", extra = "") => `<div class="tp-el ${anim}" style="left:${l}px;top:${t}px;width:${w}px;${extra}">${svg}</div>`;
  const FULL = (inner, cls = "", style = "") => `<div class="tp-full ${cls}" style="${style}">${inner}</div>`;
  const nextYear = () => { const d = new Date(); return d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear(); };
  const sp = (n, colors, o = {}) => ptc("star", n, { colors, ...o });
  const cloudsRow = (n, c = "#fff", y = [6, 50]) => Array.from({ length: n }, (_, i) => `<div class="tp-cloud" style="top:${f1(rnd(y[0], y[1]))}%;width:${Math.round(rnd(90, 190))}px;--dur:${Math.round(rnd(70, 130))}s;--dl:${-Math.round(rnd(0, 100))}s">${cloud(c, .9)}</div>`).join("");
  const FIELD = (n, fn) => `<div class="tp-field">${Array.from({ length: n }, (_, i) => fn(i)).join("")}</div>`;

  const D = {};
  /* ── Clásico ── */
  D["clasico-1"] = { sky: "", html: () => "" };

  /* ── Año Nuevo ── */
  D["ano-nuevo-1"] = { sky: "linear-gradient(180deg,#FFF6D6 0%,#FFE9A0 62%,#FFD866 100%)", html: () =>
    `${ptc("bubble", 20, { colors: ["#FFF6C9"] })}${ptc("confetti", 42)}${sp(14, ["#FFC93C", "#fff", "#FFE27A"])}
     ${DECO("r", E(balloon("#FFB21A", "#FFE27A"), 0, 10, 46, "sway") + E(balloon("#E2552B", "#FF9A7A"), 40, 34, 50, "sway d2") + E(balloon("#fff", "#FFF3D0"), 86, 8, 42, "sway d3"))}
     ${DECO("l", E(balloon("#4FD08A", "#B6F2CF"), 30, 14, 44, "sway d2") + E(balloon("#FFB21A", "#FFE27A"), 70, 40, 40, "sway"))}
     ${hills("#FFE9A8", "#F6C24B", "#FFF3CC")}
     ${S(E(mango({ hat: "party", tone: ["#E2552B", "#A3161C"], neck: "bow", neckTone: ["#FFD13A", "#E4A21A"], eyes: "happy", mouth: "open" }), 18, 10, 112, "bob") +
         E(flute(18), 124, 4, 34, "clink-l") + E(flute(-18), 150, 4, 34, "clink-r") + E(sparkle("#FFC93C"), 144, 84, 26, "pop") + E(sparkle("#fff"), 170, 100, 16, "pop d2") + E(sparkle("#FFB21A"), 128, 106, 14, "pop d3"))}` };
  D["ano-nuevo-2"] = { sky: "linear-gradient(180deg,#FFE9D6 0%,#FFD6BC 58%,#FFC49E 100%)", html: () =>
    `${[["#E2552B", "#FFC93C", 62, 10, 0], ["#1F9E5B", "#fff", 80, 6, 1.2], ["#FFB21A", "#E2552B", 90, 40, 2.4], ["#7B5CFF", "#FF8FB3", 54, 34, 3.4], ["#E2335A", "#FFE27A", 44, 6, 4.4]].map(([a, b, x, y, d]) => `<div class="tp-fw" style="left:${x}%;top:${y}%;--d:${d}s">${burst(a, b)}</div>`).join("")}
     ${sp(16, ["#FFC93C", "#fff", "#FFE27A"])}${ptc("confetti", 24)}
     ${hills("#FFD3B0", "#F2A57C", "#FFE6D2")}
     ${S(E(mango({ hat: "party", tone: ["#7B5CFF", "#4B2FB0"], face: "sunglasses", neck: "scarf", neckTone: ["#FFD13A", "#E4A21A"], mouth: "open" }), 22, 10, 112, "bob") +
         E(`<svg viewBox="0 0 70 70"><path d="M2 68 L34 34" stroke="#8A6A4A" stroke-width="3" stroke-linecap="round"/></svg>`, 120, 20, 60) + E(sparkle("#FFC93C"), 148, 60, 30, "spin") + E(sparkle("#fff"), 172, 80, 14, "pop") + E(sparkle("#FF8FB3"), 134, 92, 14, "pop d2") +
         E(`<svg viewBox="0 0 20 60"><path d="M10 0 L16 14 V54 H4 V14Z" fill="#E2552B"/><path d="M4 22 H16" stroke="#fff" stroke-width="3"/></svg>`, 188, 16, 18, "rocket"))}` };
  D["ano-nuevo-3"] = { sky: "linear-gradient(180deg,#F6EEFF 0%,#FFEFD6 70%,#FFE3A8 100%)", html: () =>
    `${ptc("ribbon", 16)}${ptc("confetti", 30, { colors: ["#7B5CFF", "#FFC93C", "#4FD08A", "#fff", "#E2335A"] })}${sp(12, ["#FFC93C", "#B793F0", "#fff"])}
     ${hills("#F3E4FF", "#D5B8F5", "#FBF3FF")}
     ${DECO("r", E(grape(), 0, 20, 30, "bob") + E(grape(), 22, 4, 26, "bob d2") + E(grape(), 44, 22, 30, "bob d3") + E(grape(), 68, 6, 26, "bob"))}
     ${S(E(clock(), 108, 40, 112, "tick") +
         E(mango({ hat: "crown", eyes: "happy", neck: "bow", neckTone: ["#7B5CFF", "#4B2FB0"], mouth: "open" }), 6, 10, 104, "bob") +
         Array.from({ length: 12 }, (_, i) => E(grape(), 4 + i * 17.5, 0, 17, "grape", `--d:${i * .28}s`)).join(""))}` };

  /* ── Verano (hemisferio sur) ── */
  D["verano-1"] = { sky: "linear-gradient(180deg,#8FD6FF 0%,#C6EEFF 46%,#FFF3C8 100%)", html: () =>
    `<div class="tp-sunw">${sun()}</div>${cloudsRow(3, "#fff", [4, 40])}${ptc("bird", 3, { colors: ["#fff"] })}${waves("#59C6EA", "#3FB0DD")}${sand()}
     ${DECO("r", E(palm(), 0, 16, 120, "sway-s"))}${DECO("l", E(palm(true), 0, 16, 110, "sway-s d2"))}
     ${sp(14, ["#fff"], { dur: 2.6 })}
     ${S(E(umbrellaBeach(), 124, 10, 100, "sway-s") + E(mango({ hat: "beach", tone: ["#E2552B", "#A3161C"], face: "sunglasses", neck: "lei" }), 22, 6, 108, "bob") + E(beachBall(), 6, 8, 36, "bounce") )}` };
  D["verano-2"] = { sky: "linear-gradient(180deg,#7FE0F0 0%,#B6F1F6 60%,#D9FBFA 100%)", html: () =>
    `<div class="tp-caustic"></div><div class="tp-tiles"></div>${ptc("bubble", 26, { colors: ["#fff"] })}${sp(14, ["#fff"], { dur: 2.4 })}
     ${DECO("r", E(duck(), 10, 40, 50, "bob") + E(`<div class="tp-ripple"></div>`, 0, 34, 70))}${DECO("l", E(beachBall(), 20, 50, 46, "bob d2"))}
     ${S(E(`<div class="tp-ripple r1"></div><div class="tp-ripple r2"></div>`, 10, 0, 200) + E(floatRing(), 28, 4, 176, "bob-s") + E(mango({ hat: "beach", tone: ["#3B82F6", "#1F4FB0"], face: "sunglasses", noShadow: true }), 66, 28, 98, "bob-s d2") + E(duck(), 6, 48, 34, "bob d3"))}` };
  D["verano-3"] = { sky: "linear-gradient(180deg,#FFE29B 0%,#FFCBA2 62%,#FFB89A 100%)", html: () =>
    `<div class="tp-sunset">${sun("#FFF3B0", "#FF9E3D", "#FFC058")}</div>${ptc("petal", 14, { colors: ["#FF6F6F", "#FF8FB3", "#FFB21A"], size: [9, 14] })}${sp(10, ["#fff", "#FFF3B0"])}${waves("#FFB07A", "#FF9A6A")}${sand("#FFE9B8", "#F0C27A")}
     ${DECO("l", E(palm(true), 0, 16, 120, "sway-s"))}${DECO("r", E(palm(), 0, 16, 118, "sway-s d2"))}
     ${S(E(iceCream("#FF8FB3"), 128, 8, 38, "bob") + E(iceCream("#8FE3C0", "#D9964A"), 160, 4, 40, "bob d2") + E(iceCream("#FFF3C8"), 194, 10, 34, "bob d3") + E(mango({ hat: "beach", tone: ["#2FA6A0", "#1B6F6A"], neck: "lei", eyes: "happy", mouth: "open" }), 14, 6, 112, "bob"))}` };

  /* ── San Valentín ── */
  D["san-valentin-1"] = { sky: "linear-gradient(180deg,#FFE5EC 0%,#FFD2DF 100%)", html: () =>
    `${ptc("heart", 36)}${sp(12, ["#fff", "#FFB3CB"])}${hills("#FFE3EA", "#FFB3C6", "#FFF0F4")}
     ${S(E(heartBig("#FF9DBA", "#E2335A"), 28, 10, 170, "beat") + E(mango({ hat: "hearts", tone: ["#FF5C8A", "#E2335A"], eyes: "heart", blush: "#FF5C8A" }), 62, 8, 106, "bob") + E(heartBig("#FFB3CB", "#FF5C8A"), 6, 100, 30, "floaty") + E(heartBig("#FF8FB3", "#E2335A"), 196, 74, 26, "floaty d2") + E(heartBig("#fff", "#FFB3CB"), 168, 124, 20, "floaty d3"))}` };
  D["san-valentin-2"] = { sky: "linear-gradient(180deg,#FFF3F5 0%,#FFDCE6 100%)", html: () =>
    `${Array.from({ length: 5 }, (_, i) => `<div class="tp-env" style="--y:${12 + i * 17}%;--dur:${24 + i * 4}s;--dl:${-i * 6}s;width:${40 + (i % 3) * 14}px">${envelope()}</div>`).join("")}${ptc("petal", 20, { colors: ["#FF8FB3", "#E2335A", "#FFB3CB"], size: [8, 12] })}${ptc("heart", 12, { size: [8, 12] })}${hills("#FFE9EE", "#F9B6C8", "#FFF5F7")}
     ${S(E(arrow(), -30, 100, 120, "cupid") + E(mango({ eyes: "heart", neck: "bow", neckTone: ["#E2335A", "#9E1A3B"], blush: "#FF5C8A" }), 30, 8, 108, "bob") + E(envelope(), 140, 12, 64, "bob d2", "transform-origin:50% 100%") + E(envelope(), 160, 40, 50, "bob d3") + E(heartBig(), 150, 100, 30, "beat"))}` };
  D["san-valentin-3"] = { sky: "linear-gradient(180deg,#FFE3E3 0%,#FFCADA 70%,#FFEAD6 100%)", html: () =>
    `${Array.from({ length: 9 }, (_, i) => `<div class="tp-bokeh" style="left:${f1(rnd(2, 96))}%;top:${f1(rnd(6, 80))}%;width:${Math.round(rnd(24, 70))}px;--dl:${f1(-rnd(0, 6))}s">${heartBig("#fff", "#FFB3CB")}</div>`).join("")}${ptc("petal", 34, { colors: ["#E2335A", "#FF5C7C", "#FFB3CB"], size: [8, 13] })}${hills("#FFE3E0", "#F8A8BD", "#FFF0EC")}
     ${DECO("r", E(rose(), 0, 12, 40, "sway-s") + E(rose("#FFB3CB", "#E2335A"), 38, 6, 36, "sway-s d2"))}${DECO("l", E(rose("#FFB3CB", "#E2335A"), 20, 6, 38, "sway-s d2") + E(rose(), 60, 12, 36, "sway-s"))}
     ${S(E(mango({ eyes: "heart", blush: "#FF5C8A", hat: "hearts", tone: ["#FF8FB3", "#E2335A"] }), 14, 14, 104, "bob") + E(bouquet(), 112, 4, 106, "sway-s") + E(rose(), 188, 8, 28, "sway-s d2"))}` };

  /* ── Otoño ── */
  D["otono-1"] = { sky: "linear-gradient(180deg,#FFF1D6 0%,#FFDDAE 100%)", html: () =>
    `${ptc("leaf", 36)}${hills("#F4C36B", "#D98A2B", "#FBE0A8")}
     ${DECO("l", E(autumnTree("#F59E2B", "#C2410C"), 0, 14, 120, "sway-s"))}${DECO("r", E(autumnTree("#E9A92B", "#B45309"), 0, 14, 124, "sway-s d2"))}
     ${S(E(mango({ hat: "sprout", neck: "scarf", neckTone: ["#E9A92B", "#B45309"], eyes: "happy" }), 62, 12, 108, "bob") + E(leafPile(), 18, 0, 190))}` };
  D["otono-2"] = { sky: "linear-gradient(180deg,#FFE9C9 0%,#F8CE93 100%)", html: () =>
    `<div class="tp-rays"></div>${FIELD(8, i => E(autumnTree(["#F59E2B", "#E9A92B", "#D9640E", "#C2410C"][i % 4], ["#C2410C", "#B45309", "#9A3412", "#7C2D12"][i % 4]), 0, 74 + (i % 2) * 8, 150 - (i % 3) * 16, "sway-s", `left:${i * 14 - 2}%;--d:${i * .5}s;opacity:.55;filter:blur(.6px)`))}${ptc("leaf", 16)}${hills("#EBA65A", "#C9701F", "#F7D6A0")}
     ${DECO("l", E(autumnTree("#F59E2B", "#C2410C"), 0, 14, 124, "sway-s"))}${DECO("r", E(autumnTree("#D9640E", "#9A3412"), 0, 14, 128, "sway-s d2"))}
     ${S(E(mushroom(), 150, 8, 40, "bob d2") + E(mushroom(), 190, 4, 28, "bob d3") + E(mango({ hat: "beanie", tone: ["#E9892B", "#B4510F"], neck: "scarf", neckTone: ["#F6E7CF", "#D9C09A"] }), 30, 8, 112, "bob"))}` };
  D["otono-3"] = { sky: "linear-gradient(180deg,#F6EDD7 0%,#EAD4A6 100%)", html: () =>
    `${[0, 1, 2, 3, 4].map(i => `<svg class="tp-wind" viewBox="0 0 300 30" style="top:${14 + i * 14}%;--dl:${-i * 2.2}s" aria-hidden="true"><path d="M0 15 Q40 0 80 15 T160 15 T240 15 Q270 24 290 10" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" opacity=".8"/></svg>`).join("")}${ptc("leaf", 30, { dur: 7 })}${hills("#EDC27A", "#C98F3A", "#F6E3B4")}
     ${S(E(leafPile(), 18, 0, 190) + E(mango({ eyes: "happy", mouth: "open", hat: "sprout" }), 60, 6, 106, "jump"))}` };

  /* ── Día de la Madre ── */
  D["madre-1"] = { sky: "linear-gradient(180deg,#FFE9F1 0%,#FFD3E3 100%)", html: () =>
    `${ptc("petal", 24, { colors: ["#FFB3CB", "#fff", "#FF8FB3", "#FFD866"] })}${sp(10, ["#fff", "#FFD866"])}${hills("#FFE0EC", "#FFA8C6", "#FFF1F6")}
     <div class="tp-garden">${Array.from({ length: 16 }, (_, i) => E(i % 3 === 0 ? tulip(["#FF5C8A", "#FFB21A", "#B793F0"][i % 3], "#D81B60", 70) : flower(["#FF8FB3", "#fff", "#FFD866", "#B793F0"][i % 4], i % 2 ? "#FFD866" : "#E8661C", 6, 64), 0, 0, 34 + (i % 4) * 6, "sway-s", `left:${i * 6.4}%;--d:${i * .3}s`)).join("")}</div>
     ${S(E(mango({ hat: "flowers", eyes: "happy", blush: "#FF6F8A" }), 14, 14, 106, "bob") + E(`<svg viewBox="0 0 120 50"><path d="M4 8 H116 L106 24 L116 42 H4 L14 24Z" fill="#E2335A"/><text x="60" y="31" text-anchor="middle" font-family="Outfit,system-ui,sans-serif" font-weight="800" font-size="19" fill="#fff">Mamá</text></svg>`, 110, 66, 106, "sway-s") + E(heartBig(), 176, 18, 30, "beat"))}` };
  D["madre-2"] = { sky: "linear-gradient(180deg,#FFF0E5 0%,#FFD6CF 100%)", html: () =>
    `<div class="tp-orbit">${Array.from({ length: 8 }, (_, i) => `<div class="tp-orb" style="--a:${i * 45}deg"><div style="width:${14 + (i % 2) * 6}px">${heartBig(i % 2 ? "#fff" : "#FFB3CB", "#FF5C8A")}</div></div>`).join("")}</div>${ptc("heart", 14, { colors: ["#FF8FB3", "#fff", "#FF5C8A"] })}${sp(10, ["#fff", "#FFD866"])}${hills("#FFE8DC", "#FFB9B0", "#FFF3EC")}
     ${S(E(heartBig("#FF9DBA", "#E2335A"), 8, 4, 210, "beat") + E(mango({ eyes: "happy", hat: "flowers", blush: "#FF5C8A", mouth: "open" }), 56, 40, 104, "bob") )}` };
  D["madre-3"] = { sky: "linear-gradient(180deg,#F3EAFF 0%,#FFE3F0 100%)", html: () =>
    `${ptc("butterfly", 7, { dur: 22 })}${ptc("petal", 16, { colors: ["#fff", "#E3CCFF", "#FFB3CB"] })}${sp(10, ["#fff", "#E3CCFF"])}${hills("#F0E3FF", "#D5B8F5", "#F9F3FF")}
     ${DECO("r", E(flower("#B793F0", "#FFD866", 6, 80), 0, 14, 44, "sway-s") + E(tulip("#FF8FB3", "#E2335A", 80), 40, 10, 40, "sway-s d2"))}${DECO("l", E(tulip("#B793F0", "#7B5CFF", 80), 20, 12, 40, "sway-s d2") + E(flower("#FF8FB3", "#FFD866", 6, 80), 62, 8, 44, "sway-s"))}
     ${S(E(mango({ neck: "lei", eyes: "happy", hat: "flowers", blush: "#FF6F8A" }), 16, 14, 104, "bob") + E(bouquet(), 116, 6, 104, "sway-s") + E(`<div style="width:30px">${(KIND.butterfly.svg)("#FF8FB3")}</div>`, 176, 110, 30, "flit"))}` };

  /* ── Día del Padre ── */
  D["padre-1"] = { sky: "linear-gradient(180deg,#E6F1FF 0%,#C6DDF8 100%)", html: () =>
    `${ptc("tie", 14)}${ptc("stache", 9)}${sp(10, ["#fff", "#9DC2F2"])}${hills("#D8E8FA", "#9DBFE8", "#EEF5FD")}
     ${S(E(mango({ hat: "tophat", face: "mustache", neck: "bow", neckTone: ["#3B6FD6", "#1F4FB0"] }), 54, 10, 112, "bob") + E(`<svg viewBox="0 0 150 40"><path d="M10 28 Q75 -4 140 28" stroke="#fff" stroke-width="3" fill="none" stroke-dasharray="4 7" opacity=".8"/></svg>`, 40, 120, 150) + E(`<div style="width:30px">${KIND.tie.svg("#E23B3B")}</div>`, 8, 20, 30, "sway-s") + E(`<div style="width:30px">${KIND.tie.svg("#1F6B44")}</div>`, 188, 24, 30, "sway-s d2"))}` };
  D["padre-2"] = { sky: "linear-gradient(180deg,#F6E7CF 0%,#E8CFA6 100%)", html: () =>
    `<div class="tp-peg"></div>${sp(10, ["#FFD866", "#fff"], { dur: 1.8 })}${hills("#E9CF9F", "#C7A06A", "#F3E3C4")}
     ${DECO("r", E(gear("#8A99A8", 10, 30), 0, 40, 90, "spin-s") + E(gear("#E2552B", 8, 22), 70, 94, 60, "spin-r"))}${DECO("l", E(gear("#E4A21A", 9, 26), 24, 40, 80, "spin-r"))}
     ${S(E(gear("#8A99A8", 12, 30), 118, 60, 100, "spin-s") + E(gear("#E2552B", 8, 22), 190, 124, 56, "spin-r") + E(mango({ hat: "hardhat", tone: ["#3B82F6", "#1F4FB0"], face: "mustache", neck: "tie", neckTone: ["#E2552B", "#A3161C"] }), 12, 10, 108, "bob") + E(hammer(), 98, 10, 64, "hit"))}` };
  D["padre-3"] = { sky: "linear-gradient(180deg,#D4F1D8 0%,#A7DDB1 100%)", html: () =>
    `<div class="tp-stripes"></div>${ptc("confetti", 24, { colors: ["#D9262C", "#fff", "#FFC93C"] })}${sp(10, ["#fff", "#FFE27A"])}${hills("#8ED19B", "#4FAE6A", "#B7E6BF")}
     <div class="tp-pennants">${bunting(W, "#D9262C", "#FFFFFF")}</div>
     ${DECO("r", E(trophy(), 20, 18, 66, "bob"))}
     ${S(E(`<div class="tp-shadow"></div>`, 136, 2, 60) + E(ball(), 138, 6, 52, "kick") + E(mango({ neck: "sash", eyes: "happy", mouth: "open", hat: "sprout" }), 18, 10, 110, "bob"))}` };

  /* ── Invierno ── */
  D["invierno-1"] = { sky: "linear-gradient(180deg,#DCE6EE 0%,#C3D3E0 100%)", html: () =>
    `${cloudsRow(4, "#F4F8FB", [2, 34])}${ptc("rain", 44, { colors: ["#5F7C97", "#7C93A8"], dur: .9 })}${hills("#B3C6D6", "#8FA7BC", "#CEDCE8")}
     ${S(E(`<div class="tp-ripple r1"></div><div class="tp-ripple r2"></div>`, 20, -4, 190) + E(mango({ hat: "beanie", tone: ["#5B7FA8", "#33557E"], neck: "scarf", neckTone: ["#E2552B", "#A3161C"], look: 2 }), 62, 14, 100, "bob-s") + E(umbrellaRain(), 36, 38, 154, "sway-s"))}` };
  D["invierno-2"] = { sky: "linear-gradient(180deg,#F8E6D0 0%,#EBCFAE 100%)", html: () =>
    `${Array.from({ length: 10 }, () => `<div class="tp-bokeh warm" style="left:${f1(rnd(2, 96))}%;top:${f1(rnd(6, 72))}%;width:${Math.round(rnd(30, 80))}px;--dl:${f1(-rnd(0, 6))}s"></div>`).join("")}${ptc("snow", 14)}${sp(8, ["#fff", "#FFE27A"])}${hills("#EBCBA0", "#C99A62", "#F5E1C6")}
     ${S(E(mug(), 54, 6, 130, "") + E(mango({ hat: "beanie", tone: ["#B4510F", "#7C2D12"], noShadow: true, eyes: "happy" }), 74, 54, 76, "bob-s") + E(steam(), 84, 92, 20, "steam") + E(steam(), 120, 96, 18, "steam d2") + E(marsh(), 66, 60, 26, "bob d3") + E(marsh(), 130, 56, 22, "bob"))}` };
  D["invierno-3"] = { sky: "linear-gradient(180deg,#CBE4F9 0%,#EAF4FC 74%,#F7FBFF 100%)", html: () =>
    `<div class="tp-sunw small">${sun("#FFFBE0", "#FFE9A0", "#FFF3C0")}</div>${cloudsRow(3, "#fff", [4, 30])}${ptc("snow", 18)}${mountains("#9FBBD9", "#6F93BB")}${hills("#fff", "#D6E6F3", "#EEF5FB")}
     ${S(E(llama(), 122, 8, 92, "bob-s") + E(mango({ hat: "chullo", tone: ["#E2552B", "#A3161C"], neck: "scarf", neckTone: ["#FFD866", "#E4A21A"] }), 18, 10, 106, "bob"))}` };

  /* ── Fiestas Patrias ── */
  D["fiestas-patrias-1"] = { sky: "linear-gradient(180deg,#FFF8F0 0%,#FFE3DA 100%)", html: () =>
    `${ptc("confetti", 34, { colors: ["#D9262C", "#fff", "#D9262C", "#FFC93C"] })}${ptc("ribbon", 10, { colors: ["#D9262C", "#fff"] })}${hills("#FFE5DD", "#F2A8A0", "#FFF3EE")}
     <div class="tp-bunt a">${bunting(W, "#D9262C", "#FFFFFF")}</div>
     ${S(E(mango({ hat: "party", tone: ["#D9262C", "#9E1A1F"], neck: "sash", eyes: "happy", mouth: "open" }), 56, 10, 110, "bob") + E(flagPe(), 6, 20, 54, "wave-s") + E(flagPe(), 176, 18, 44, "wave-s d2"))}` };
  D["fiestas-patrias-2"] = { sky: "linear-gradient(180deg,#FFFFFF 0%,#FFE9E6 100%)", html: () =>
    `${[["#D9262C", "#FFC93C", 66, 8, 0], ["#D9262C", "#fff", 84, 30, 1.6], ["#E4A21A", "#D9262C", 52, 26, 3.2]].map(([a, b, x, y, d]) => `<div class="tp-fw" style="left:${x}%;top:${y}%;--d:${d}s">${burst(a, b)}</div>`).join("")}${ptc("confetti", 22, { colors: ["#D9262C", "#fff"] })}${sp(10, ["#D9262C", "#FFC93C"])}${hills("#FFE8E4", "#F2A8A0", "#FFF5F3")}
     ${DECO("r", E(`<div class="tp-flagw">${flagPe()}</div><div class="tp-pole"></div>`, 10, 14, 110, "", "height:170px"))}
     ${S(E(`<div class="tp-flagw big">${flagPe()}</div><div class="tp-pole"></div>`, 160, 6, 74, "", "height:150px") + E(mango({ hat: "party", tone: ["#fff", "#E0E0E0"], neck: "sash", eyes: "happy" }), 20, 10, 112, "bob"))}` };
  D["fiestas-patrias-3"] = { sky: "linear-gradient(180deg,#FFE9B8 0%,#FFD0A0 100%)", html: () =>
    `<div class="tp-sunw big">${sun("#FFF3B0", "#FFB21A", "#FF9E3D", true)}</div><div class="tp-condor">${condor()}</div>${ptc("petal", 14, { colors: ["#D9262C", "#fff", "#D9262C"], size: [8, 12] })}${sp(10, ["#fff", "#FFE27A"])}${andenes("#E2B27A", "#C98A52")}${hills("#D9A06A", "#B9733A", "#EBC79A")}
     ${S(E(llama(), 128, 6, 86, "bob-s") + E(mango({ hat: "chullo", tone: ["#D9262C", "#9E1A1F"], neck: "sash" }), 22, 10, 104, "bob"))}` };

  /* ── Primavera ── */
  D["primavera-1"] = { sky: "linear-gradient(180deg,#E7F9DC 0%,#FFF8C6 100%)", html: () =>
    `${ptc("petal", 14, { colors: ["#FFB3CB", "#fff", "#FFD866"] })}${sp(10, ["#fff", "#FFE27A"])}${Array.from({ length: 3 }, (_, i) => `<div class="tp-bee" style="--dl:${-i * 5}s;--y:${22 + i * 18}%">${bee()}</div>`).join("")}${hills("#BDEB9A", "#7CCB5A", "#DDF5C6")}
     <div class="tp-garden grow">${Array.from({ length: 18 }, (_, i) => E(i % 4 === 0 ? tulip(["#FF5C8A", "#FFB21A", "#B793F0", "#FF6F6F"][i % 4], "#D81B60", 70) : flower(["#FF8FB3", "#fff", "#FFD866", "#B793F0", "#FF6F6F"][i % 5], "#FFD866", 6, 64), 0, 0, 34 + (i % 4) * 6, "sway-s", `left:${i * 5.6}%;--d:${i * .27}s`)).join("")}</div>
     ${S(E(mango({ hat: "sprout", eyes: "happy" }), 62, 18, 108, "bob"))}` };
  D["primavera-2"] = { sky: "linear-gradient(180deg,#E3F4FF 0%,#F4FFEF 100%)", html: () =>
    `<div class="tp-branch l">${blossomBranch()}</div><div class="tp-branch r">${blossomBranch()}</div>${ptc("petal", 46, { colors: ["#FFC2D6", "#fff", "#FFB3CB"], size: [8, 13] })}${hills("#CDEFB8", "#92D27C", "#E8F8DA")}
     ${S(E(mango({ hat: "flowers", eyes: "happy", blush: "#FF8FB3" }), 64, 12, 104, "bob") + E(`<div style="width:22px">${KIND.butterfly.svg("#B793F0")}</div>`, 190, 96, 22, "flit") )}` };
  D["primavera-3"] = { sky: "linear-gradient(180deg,#CFEFFF 0%,#F0FFF4 100%)", html: () =>
    `<div class="tp-rainbow">${rainbow()}</div>${cloudsRow(3, "#fff", [6, 40])}${ptc("rain", 18, { colors: ["#CFEFFF"], dur: 1.3 })}${sp(14, ["#fff", "#FFE27A", "#FFB3CB"])}${hills("#C9F1B8", "#8ED68A", "#E4F9DB")}
     ${S(E(`<div style="filter:drop-shadow(0 6px 8px rgba(80,120,160,.25))">${cloud("#fff", 1)}</div>`, 24, 8, 180, "bob-s d2") + E(mango({ hat: "sprout", face: "sunglasses", neck: "lei", noShadow: true }), 62, 34, 100, "bob-s"))}` };

  /* ── Halloween / Canción Criolla ── */
  D["halloween-1"] = { sky: "linear-gradient(180deg,#FFD9B0 0%,#FFB87A 100%)", html: () =>
    `<div class="tp-moon">${moon()}</div>${ptc("bat", 5, { colors: ["#5B3A8E"] })}${sp(10, ["#fff", "#FFE27A"])}<div class="tp-web">${web()}</div><div class="tp-spider">${spider()}</div>${hills("#F59E4A", "#D9640E", "#FFC48A")}
     ${DECO("r", E(pumpkin(), 0, 12, 70, "bob") + E(pumpkin(), 66, 6, 50, "bob d2"))}${DECO("l", E(pumpkin(), 20, 8, 60, "bob d2"))}
     ${S(E(pumpkin(), 140, 6, 66, "bob") + E(pumpkin(), 192, 4, 40, "bob d3") + E(mango({ hat: "witch", eyes: "happy", mouth: "open", neck: "bow", neckTone: ["#FF8A1F", "#C2410C"] }), 18, 10, 114, "bob"))}` };
  D["halloween-2"] = { sky: "linear-gradient(180deg,#EADFF7 0%,#CDB8EA 100%)", html: () =>
    `<div class="tp-web r">${web()}</div>${Array.from({ length: 6 }, (_, i) => `<div class="tp-ghost" style="--x:${8 + i * 17}%;--s:${34 + (i % 3) * 14}px;--dl:${-i * 1.3}s;--dur:${6 + (i % 3)}s">${ghost()}</div>`).join("")}${ptc("candy", 20)}${sp(10, ["#fff", "#FFE27A"])}${hills("#BFA4E4", "#9573CC", "#DACBF2")}
     ${S(E(ghost(), 150, 40, 60, "bob d2") + E(mango({ hat: "pumpkin", eyes: "happy", mouth: "open" }), 28, 8, 112, "bob") + E(`<div style="width:34px">${KIND.candy.svg("#E2552B")}</div>`, 120, 24, 34, "sway-s"))}` };
  D["halloween-3"] = { sky: "linear-gradient(180deg,#FFF1D9 0%,#FFD0B5 100%)", html: () =>
    `<div class="tp-bunt a">${bunting(W, "#D9262C", "#FFFFFF")}</div>${Array.from({ length: 6 }, (_, i) => `<div class="tp-farol" style="left:${6 + i * 17}%;--d:${i * .5}s">${farol(["#E2552B", "#D9262C", "#FFB21A"][i % 3])}</div>`).join("")}${ptc("note", 14)}${sp(10, ["#FFC93C", "#fff"])}${hills("#F7C49A", "#E08A5A", "#FFE3CC")}
     ${S(E(cajon(), 150, 6, 66) + E(guitar(), 116, 10, 40, "strum") + E(mango({ hat: "criollo", tone: ["#D9262C", "#9E1A1F"], neck: "scarf", neckTone: ["#D9262C", "#9E1A1F"], eyes: "happy", mouth: "open" }), 16, 8, 108, "bob"))}` };

  /* ── Black Friday / Cyber ── */
  D["black-friday-1"] = { sky: "linear-gradient(180deg,#FFD84D 0%,#FFC21A 100%)", html: () =>
    `<div class="tp-burst">${starburst()}</div>${[["-50%", 36, 6], ["-30%", 46, 2], ["OFERTA", 56, 8], ["-70%", 66, 3]].map(([t, x, y], i) => `<div class="tp-tagw" style="left:${x}%;--dl:${-i * .9}s;top:-${y}px">${priceTag(t, i % 2 ? "#E2552B" : "#2B1B0E", i % 2 ? "#fff" : "#FFC93C")}</div>`).join("")}${ptc("tag", 14)}${ptc("confetti", 22, { colors: ["#2B1B0E", "#fff", "#E2552B"] })}${sp(12, ["#fff"])}${hills("#FFE27A", "#F0A81A", "#FFEFA0")}
     ${S(E(mango({ face: "sunglasses", neck: "tie", neckTone: ["#2B1B0E", "#000"], mouth: "open" }), 18, 10, 110, "bob") + E(`<svg viewBox="0 0 70 80"><path d="M6 24 H64 L60 76 H10Z" fill="#E2552B"/><path d="M22 24 V16 Q22 4 35 4 Q48 4 48 16 V24" stroke="#2B1B0E" stroke-width="4" fill="none"/><text x="35" y="58" text-anchor="middle" font-family="Outfit,system-ui,sans-serif" font-weight="800" font-size="19" fill="#fff">%</text></svg>`, 138, 12, 70, "swing") + E(sparkle("#fff"), 188, 120, 22, "pop") + E(sparkle("#fff"), 124, 126, 14, "pop d2"))}` };
  D["black-friday-2"] = { sky: "linear-gradient(180deg,#DDF6FF 0%,#C9E6FF 55%,#E6D9FF 100%)", html: () =>
    `<div class="tp-hex"></div>${ptc("pixel", 30)}<div class="tp-scan"></div><div class="tp-cybergrid"></div>${sp(10, ["#19C2E8", "#E2379F", "#fff"])}
     ${DECO("r", E(`<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="30" stroke="#E2379F" stroke-width="4" fill="none"/><circle cx="40" cy="40" r="18" stroke="#19C2E8" stroke-width="4" fill="none" stroke-dasharray="10 8"/></svg>`, 20, 40, 80, "spin-s"))}
     ${S(E(`<svg viewBox="0 0 230 30"><rect x="6" y="10" width="218" height="10" rx="5" fill="#fff" opacity=".65"/><rect x="6" y="10" width="218" height="10" rx="5" fill="none" stroke="#19C2E8" stroke-width="2"/><rect class="tp-load" x="8" y="12" width="40" height="6" rx="3" fill="#E2379F"/></svg>`, 0, 0, 230) + E(mango({ hat: "headset", face: "sunglasses", neck: "tie", neckTone: ["#19C2E8", "#0B8AAE"] }), 66, 14, 104, "bob") + E(`<svg viewBox="0 0 60 40"><path d="M2 38 L22 4 H58 L38 38Z" fill="#fff" opacity=".7" stroke="#19C2E8" stroke-width="2.4"/><path d="M26 14 H48 M22 22 H44 M18 30 H40" stroke="#E2379F" stroke-width="2.4"/></svg>`, 14, 62, 56, "floaty") + E(`<svg viewBox="0 0 60 40"><path d="M2 38 L22 4 H58 L38 38Z" fill="#fff" opacity=".7" stroke="#E2379F" stroke-width="2.4"/><path d="M26 14 H48 M22 22 H44" stroke="#19C2E8" stroke-width="2.4"/></svg>`, 172, 100, 50, "floaty d2"))}` };
  D["black-friday-3"] = { sky: "linear-gradient(180deg,#FFE3D2 0%,#FFC9B0 100%)", html: () =>
    `${ptc("confetti", 28, { colors: ["#E2552B", "#fff", "#2B1B0E", "#FFC93C"] })}${ptc("tag", 12)}${sp(12, ["#fff", "#FFE27A"])}${hills("#FFD6BD", "#F2A47E", "#FFEADD")}
     ${S(E(`<div class="tp-cartw">${cart()}</div>`, 52, 10, 140) + E(box(), 84, 74, 36, "drop") + E(box("#E2552B"), 116, 78, 34, "drop d2") + E(mango({ face: "sunglasses", noShadow: true }), 66, 56, 74, "bob-s") + E(box("#FFC93C"), 160, 74, 30, "drop d3") + E(sparkle("#fff"), 14, 100, 22, "pop") + E(sparkle("#FFC93C"), 200, 112, 18, "pop d2"))}` };

  /* ── Navidad ── */
  D["navidad-1"] = { sky: "linear-gradient(180deg, #E6F3FF 0%, #CFE6F7 55%, #BFDDF0 100%)", cls: "bosque", html: () =>
    `<div class="tp-aurora"></div>${snowBosque(52)}
     ${DECO("l", pine(0.8), "pine1")}
     <div class="tp-forest">${pine(0.9)}${pine(1.2)}${pine(0.75)}</div>
     ${hills("#FFFFFF", "#D3E4F2", "#F2F8FD")}
     ${S(`<div class="sled">${mango({ hat: "beanie", neck: "scarf", look: 2 })}<svg viewBox="0 0 160 40" class="runner"><path d="M8 18 H128 Q150 18 152 4" stroke="#B4320F" stroke-width="6" fill="none" stroke-linecap="round"/><rect x="18" y="2" width="110" height="10" rx="4" fill="#9A5B2E"/><path d="M30 12 V18 M110 12 V18" stroke="#B4320F" stroke-width="5"/></svg></div>`, "s3")}` };
  D["navidad-2"] = { sky: "linear-gradient(180deg,#FFF3E0 0%,#FFE0D2 100%)", html: () =>
    `<div class="tp-lightsw">${lights()}</div>${ptc("snow", 26)}${sp(12, ["#FFD13A", "#fff"])}${hills("#fff", "#F4D9CC", "#FFF1E8")}
     ${DECO("r", E(xtree(), 0, 14, 104, "sway-s"))}${DECO("l", E(xtree(), 10, 14, 96, "sway-s d2"))}
     ${S(E(giftBox("#2F9E5B", "#1F6B44"), 126, 6, 64) + E(giftBox("#E2352B", "#A3161C", "#FFD866"), 166, 4, 52) + E(giftBox("#3B82F6", "#1F4FB0", "#fff"), 140, 62, 46, "bob d3") + E(mango({ hat: "santa", neck: "scarf", eyes: "happy", mouth: "open" }), 12, 8, 112, "bob"))}` };
  D["navidad-3"] = { sky: "linear-gradient(180deg,#D6E8FF 0%,#F6E5D4 100%)", html: () =>
    `<div class="tp-glowfire"></div>${ptc("snow", 36)}${ptc("ember", 12)}<div class="tp-forest low">${pine(1)}${pine(1.3)}${pine(.8)}${pine(1.1)}</div>${hills("#FFFFFF", "#E1D9D6", "#F6F1EF")}
     ${DECO("l", pine(1), "pine1")}
     ${S(E(campfire(), 130, 6, 78, "") + E(ptc("ember", 8, { size: [3, 6], dur: 2.6 }), 130, 60, 78, "", "height:100px") + E(mango({ hat: "muffs", neck: "scarf", look: 3, eyes: "happy" }), 14, 8, 108, "bob") + E(`<svg viewBox="0 0 90 40"><path d="M2 36 L74 8" stroke="#8A5A2B" stroke-width="2.6" stroke-linecap="round"/><rect x="72" y="2" width="12" height="12" rx="4" fill="#fff" transform="rotate(-20 78 8)"/></svg>`, 82, 66, 70, "sway-s"))}` };

  /* Nieve de «Bosque helado» (idéntica a la de siempre: copos con cristal) */
  function snowBosque(n) {
    const flake = `<svg viewBox="-12 -12 24 24"><g stroke="#fff" stroke-width="1.6" stroke-linecap="round">${[0, 60, 120].map(a => `<g transform="rotate(${a})"><path d="M0 -10 V10"/><path d="M-3 -7 L0 -4 L3 -7 M-3 7 L0 4 L3 7"/></g>`).join("")}</g></svg>`;
    if (isSmall()) n = Math.round(n * .55);
    let out = "";
    for (let i = 0; i < n; i++) {
      const layer = i % 3, size = [5, 9, 15][layer] + Math.random() * [3, 5, 8][layer], dur = [16, 11, 8][layer] + Math.random() * 5;
      const crystal = layer > 0 && Math.random() < 0.5;
      out += `<span class="tp-flake l${layer}${crystal ? " cr" : ""}" style="left:${f1(rnd(0, 100))}%;width:${f1(size)}px;height:${f1(size)}px;--dur:${f1(dur)}s;--dl:${f1(-rnd(0, dur))}s;--sw:${(Math.random() * 40 - 20).toFixed(0)}px">${crystal ? flake : ""}</span>`;
    }
    return `<div class="tp-snowb">${out}</div>`;
  }

  /* ═══ Motor ══════════════════════════════════════════════════════════════ */
  let W = 1440; // ancho de la banda al dibujar (guirnaldas y luces se adaptan)
  const EVENTS = [
    { id: "clasico", name: "Clásico", emoji: "🥭", designs: ["Naranja mango"] },
    { id: "ano-nuevo", name: "Año Nuevo", emoji: "🎆", designs: ["Brindis dorado", "Fuegos artificiales", "Doce uvas"] },
    { id: "verano", name: "Verano", emoji: "☀️", designs: ["Playa y sol", "Piscina", "Helados y palmeras"] },
    { id: "san-valentin", name: "San Valentín", emoji: "💘", designs: ["Corazones al vuelo", "Cartas de amor", "Ramo de rosas"] },
    { id: "otono", name: "Otoño", emoji: "🍂", designs: ["Hojas de otoño", "Bosque ámbar", "Montón de hojas"] },
    { id: "madre", name: "Día de la Madre", emoji: "🌷", designs: ["Flores para mamá", "Corazón de mamá", "Mariposas y ramo"] },
    { id: "padre", name: "Día del Padre", emoji: "👔", designs: ["Corbatas y bigotes", "Taller de papá", "Gol por papá"] },
    { id: "invierno", name: "Invierno", emoji: "🧣", designs: ["Garúa limeña", "Chocolate caliente", "Nevados"] },
    { id: "fiestas-patrias", name: "Fiestas Patrias", emoji: "🇵🇪", designs: ["Banderines", "Bandera y fuegos", "Sol de los Andes"] },
    { id: "primavera", name: "Primavera", emoji: "🌸", designs: ["Jardín en flor", "Lluvia de pétalos", "Arcoíris"] },
    { id: "halloween", name: "Halloween / Canción Criolla", emoji: "🎃", designs: ["Calabazas y murciélagos", "Fantasmitas", "Peña criolla"] },
    { id: "black-friday", name: "Black Friday / Cyber", emoji: "🛍️", designs: ["Etiquetas de oferta", "Cyber neón", "Carrito lleno"] },
    { id: "navidad", name: "Navidad", emoji: "🎄", designs: ["Bosque helado", "Regalos y luces", "Fogata navideña"] },
  ];
  const ALL = [];
  EVENTS.forEach(e => e.designs.forEach((n, i) => ALL.push({ id: `${e.id}-${i + 1}`, event: e.id, eventName: e.name, emoji: e.emoji, n: i + 1, name: n })));
  const valid = (d) => typeof d === "string" && !!D[d];

  const watched = new WeakMap();
  function watch(bg, wrap) {
    const upd = () => {
      const r = bg.getBoundingClientRect();
      wrap.style.setProperty("--W", Math.round(r.width + 120) + "px");
      wrap.style.setProperty("--H", Math.round(r.height + 30) + "px");
      return r.width;
    };
    upd();
    let ro = null, io = null;
    try {
      let last = bg.getBoundingClientRect().width, t = 0;
      ro = new ResizeObserver(() => {
        const w = upd();
        if (Math.abs(w - last) > 140 && wrap.dataset.d) { // cambió de tamaño de verdad: se redibuja (guirnaldas, cantidad de partículas)
          clearTimeout(t); t = setTimeout(() => { last = w; if (wrap.isConnected) draw(bg, wrap.dataset.d, true); }, 200);
        }
      });
      ro.observe(bg);
      io = new IntersectionObserver(es => wrap.classList.toggle("tp-paused", !es[0].isIntersecting));
      io.observe(bg);
    } catch { /* navegador viejo: sin pausa ni redibujado */ }
    watched.set(wrap, { ro, io });
  }
  function unwatch(wrap) {
    const w = watched.get(wrap);
    if (w) { try { w.ro && w.ro.disconnect(); w.io && w.io.disconnect(); } catch { /* ok */ } }
  }
  /** Dibuja el diseño `d` dentro de `bg` (la .band-bg). Devuelve false si es el clásico. */
  function draw(bg, d, instant) {
    bg.querySelectorAll(":scope > .tp-wrap").forEach(w => { unwatch(w); w.remove(); });
    if (!valid(d) || d === "clasico-1") return false;
    W = Math.round(bg.getBoundingClientRect().width) || 1280;
    const x = D[d];
    bg.insertAdjacentHTML("beforeend", `<div class="tp-wrap ${x.cls || ""}${instant ? " tp-instant" : ""}" data-d="${d}"><div class="tp-sky" style="background:${x.sky}"></div>${x.html()}</div>`);
    watch(bg, bg.lastElementChild);
    return true;
  }
  /** Tienda: pinta el diseño en la banda real. */
  function apply(d, instant) {
    const band = document.querySelector(".store-band");
    const bg = band && band.querySelector(".band-bg");
    if (!bg) return;
    const on = draw(bg, d, instant);
    band.classList.toggle("tp-on", on);
    band.dataset.tp = on ? d : "clasico-1";
    current = on ? d : "clasico-1";
  }
  let current = "";

  /* Vista previa: una banda de mentira (a tamaño real, escalada para caber) con
     textos y fichas falsas, para ver cómo queda sin tocar la tienda. */
  function mockHtml(mobile) {
    const chips = ["NF", "D+", "HBO", "PV", "CR", "SP"], cols = ["#FFE0E3", "#E1E6FF", "#EBE0FF", "#DDF4FA", "#FFE6D6", "#DDF7E6"];
    return `<div class="tp-mock${mobile ? " m" : ""}"><div class="band-bg"></div>
      <div class="mk-top"><span class="mk-logo"></span><span class="mk-brand"><b>Manguitope</b><i>Tienda de streaming</i></span><span class="mk-pill dark">Tienda</span><span class="mk-sp"></span>${mobile ? "" : '<span class="mk-pill">Ingresar</span><span class="mk-pill soft">Mayorista</span>'}</div>
      <div class="mk-kicker">Tienda oficial</div><div class="mk-title">Tu streaming favorito, al toque</div>
      <div class="mk-sub">Elige tu plataforma, paga con Yape y recibe tus accesos en «Mis cuentas».</div>
      ${mobile ? "" : '<div class="mk-chips"><span>Pago con Yape</span><span>Combos hasta −20%</span><span>Soporte desde la web</span></div>'}
      ${mobile ? "" : `<div class="mk-art">${chips.map((c, i) => `<span style="background:${cols[i]}">${c}</span>`).join("")}</div>`}
      <div class="mk-card"></div></div>`;
  }
  /** Dibuja una vista previa escalada dentro de `host`. Devuelve una función para destruirla. */
  function preview(host, d, o = {}) {
    const mobile = !!o.mobile, w = mobile ? 390 : 1280, h = mobile ? 277 : 400;
    host.classList.add("tp-prev");
    host.style.aspectRatio = `${w} / ${h}`;
    host.innerHTML = `<div class="tp-prev-in" style="width:${w}px;height:${h}px">${mockHtml(mobile)}</div>`;
    const inner = host.firstElementChild, mock = inner.firstElementChild;
    const fit = () => { const s = host.clientWidth / w; inner.style.transform = `scale(${s || 1})`; };
    fit();
    let ro = null;
    try { ro = new ResizeObserver(fit); ro.observe(host); } catch { /* sin observador */ }
    draw(mock.querySelector(".band-bg"), d, true);
    return () => { if (ro) ro.disconnect(); const wr = host.querySelector(".tp-wrap"); if (wr) unwatch(wr); host.innerHTML = ""; };
  }

  /* Arranque en la tienda: el clásico (naranja) mientras carga; luego el diseño de hoy. */
  const LS = "ldp_tp";
  function init() {
    if (!document.querySelector(".store-band")) return;
    let cached = "";
    try { cached = localStorage.getItem(LS) || ""; } catch { /* sin almacenamiento */ }
    try { cached = JSON.parse(document.getElementById("boot-data").textContent).banner.d || cached; } catch { /* otra página o sin datos */ }
    if (valid(cached)) apply(cached, true); // el último que se vio: sin parpadeo en visitas repetidas
    fetch("/api/store/banner", { credentials: "omit" })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        const d = j && j.d;
        if (!valid(d)) throw new Error("sin diseño");
        if (d !== current) apply(d);
        try { localStorage.setItem(LS, d); } catch { /* ok */ }
      })
      .catch(() => { if (current) apply("clasico-1"); try { localStorage.removeItem(LS); } catch { /* ok */ } });
  }

  window.Temporadas = { apply, draw, preview, init, valid, catalog: { events: EVENTS, designs: ALL } };
  if (!window.TEMPORADAS_NO_INIT) {
    if (document.readyState === "loading" && !document.querySelector(".store-band")) document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})();
