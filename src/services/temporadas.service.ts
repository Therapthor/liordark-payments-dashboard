import { getAdminSetting, setAdminSetting } from "../db/security.repository";

// ─────────────────────────────────────────────────────────────
// BANNERS POR TEMPORADA — fondo animado de la banda de la tienda.
// Cada evento tiene 3 diseños (public-store/js/temporadas.js los dibuja).
// Modo «manual»: el admin fija un diseño. Modo «auto»: según la fecha de
// hoy en Lima; los eventos cortos le ganan a las estaciones. Todo se guarda
// en admin_settings (clave «store_temporadas»). Lo único público es el id
// del diseño activo (/api/store/banner).
// ─────────────────────────────────────────────────────────────

export type DM = [number, number]; // [día, mes]
type Rule =
  | { type: "fixed"; from: DM; to: DM }
  | { type: "nth-sunday"; month: number; nth: number; before: number }   // n-ésimo domingo del mes y los `before` días previos
  | { type: "black-friday" };                                           // 4.º viernes de noviembre: lunes previo → lunes siguiente

export interface TpEvent {
  id: string; name: string; emoji: string; prio: number; season: boolean;
  rule: Rule; designs: [string, string, string];
}

/** Prioridad: más alta gana. Eventos (60-90) > estaciones (10). */
export const EVENTS: TpEvent[] = [
  { id: "ano-nuevo",       name: "Año Nuevo",                   emoji: "🎆", prio: 90, season: false, rule: { type: "fixed", from: [26, 12], to: [2, 1] },  designs: ["Brindis dorado", "Fuegos artificiales", "Doce uvas"] },
  { id: "navidad",         name: "Navidad",                     emoji: "🎄", prio: 70, season: false, rule: { type: "fixed", from: [1, 12], to: [25, 12] }, designs: ["Bosque helado", "Regalos y luces", "Fogata navideña"] },
  { id: "san-valentin",    name: "San Valentín",                emoji: "💘", prio: 80, season: false, rule: { type: "fixed", from: [7, 2], to: [15, 2] },   designs: ["Corazones al vuelo", "Cartas de amor", "Ramo de rosas"] },
  { id: "madre",           name: "Día de la Madre",             emoji: "🌷", prio: 80, season: false, rule: { type: "nth-sunday", month: 5, nth: 2, before: 7 }, designs: ["Flores para mamá", "Corazón de mamá", "Mariposas y ramo"] },
  { id: "padre",           name: "Día del Padre",               emoji: "👔", prio: 80, season: false, rule: { type: "nth-sunday", month: 6, nth: 3, before: 7 }, designs: ["Corbatas y bigotes", "Taller de papá", "Gol por papá"] },
  { id: "fiestas-patrias", name: "Fiestas Patrias",             emoji: "🇵🇪", prio: 80, season: false, rule: { type: "fixed", from: [20, 7], to: [31, 7] },  designs: ["Banderines", "Bandera y fuegos", "Sol de los Andes"] },
  { id: "halloween",       name: "Halloween / Canción Criolla", emoji: "🎃", prio: 80, season: false, rule: { type: "fixed", from: [25, 10], to: [1, 11] }, designs: ["Calabazas y murciélagos", "Fantasmitas", "Peña criolla"] },
  { id: "black-friday",    name: "Black Friday / Cyber",        emoji: "🛍️", prio: 80, season: false, rule: { type: "black-friday" }, designs: ["Etiquetas de oferta", "Cyber neón", "Carrito lleno"] },
  { id: "verano",          name: "Verano",                      emoji: "☀️", prio: 10, season: true,  rule: { type: "fixed", from: [21, 12], to: [20, 3] },  designs: ["Playa y sol", "Piscina", "Helados y palmeras"] },
  { id: "otono",           name: "Otoño",                       emoji: "🍂", prio: 10, season: true,  rule: { type: "fixed", from: [21, 3], to: [20, 6] },   designs: ["Hojas de otoño", "Bosque ámbar", "Montón de hojas"] },
  { id: "invierno",        name: "Invierno",                    emoji: "🧣", prio: 10, season: true,  rule: { type: "fixed", from: [21, 6], to: [22, 9] },   designs: ["Garúa limeña", "Chocolate caliente", "Nevados"] },
  { id: "primavera",       name: "Primavera",                   emoji: "🌸", prio: 10, season: true,  rule: { type: "fixed", from: [23, 9], to: [20, 12] },  designs: ["Jardín en flor", "Lluvia de pétalos", "Arcoíris"] },
];
export const CLASSIC_ID = "clasico-1";
const SETTING_KEY = "store_temporadas";
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export interface TpConfig {
  mode: "manual" | "auto";
  manual: string;                                   // id de diseño (también «clasico-1»)
  auto: Record<string, number>;                     // evento → 1..3
  enabled: Record<string, boolean>;                 // evento → usar en automático (por defecto sí)
  ranges: Record<string, { from: DM; to: DM }>;     // fechas editadas
}

export function allDesignIds(): string[] {
  return [CLASSIC_ID, ...EVENTS.flatMap(e => [1, 2, 3].map(n => `${e.id}-${n}`))];
}
export function parseDesignId(id: string): { event: TpEvent | null; n: number } | null {
  if (id === CLASSIC_ID) return { event: null, n: 1 };
  const m = /^([a-z-]+)-([123])$/.exec(id);
  const ev = m && EVENTS.find(e => e.id === m[1]);
  return ev ? { event: ev, n: Number(m![2]) } : null;
}

function validDM(v: unknown): v is DM {
  if (!Array.isArray(v) || v.length !== 2) return false;
  const [d, m] = v.map(Number);
  return Number.isInteger(d) && Number.isInteger(m) && m >= 1 && m <= 12 && d >= 1 && d <= DAYS_IN_MONTH[m! - 1]!;
}

export function readConfig(): TpConfig {
  const base: TpConfig = { mode: "auto", manual: CLASSIC_ID, auto: {}, enabled: {}, ranges: {} };
  try {
    const raw = JSON.parse(getAdminSetting(SETTING_KEY) ?? "{}");
    if (raw.mode === "manual" || raw.mode === "auto") base.mode = raw.mode;
    if (typeof raw.manual === "string" && parseDesignId(raw.manual)) base.manual = raw.manual;
    for (const e of EVENTS) {
      const n = Number(raw.auto?.[e.id]);
      if (n >= 1 && n <= 3) base.auto[e.id] = Math.floor(n);
      if (raw.enabled?.[e.id] === false) base.enabled[e.id] = false;
      const r = raw.ranges?.[e.id];
      if (r && validDM(r.from) && validDM(r.to)) base.ranges[e.id] = { from: [Number(r.from[0]), Number(r.from[1])], to: [Number(r.to[0]), Number(r.to[1])] };
    }
  } catch { /* ajuste vacío o dañado: valores por defecto */ }
  return base;
}

/** Cambios parciales desde el panel; ignora lo que no sea válido. */
export function saveConfig(patch: any): TpConfig {
  const c = readConfig();
  if (patch?.mode === "manual" || patch?.mode === "auto") c.mode = patch.mode;
  if (typeof patch?.manual === "string" && parseDesignId(patch.manual)) c.manual = patch.manual;
  for (const [k, v] of Object.entries<any>(patch?.auto ?? {})) {
    if (EVENTS.some(e => e.id === k) && [1, 2, 3].includes(Number(v))) c.auto[k] = Number(v);
  }
  for (const [k, v] of Object.entries<any>(patch?.enabled ?? {})) {
    if (EVENTS.some(e => e.id === k)) { if (v === false) c.enabled[k] = false; else delete c.enabled[k]; }
  }
  for (const [k, v] of Object.entries<any>(patch?.ranges ?? {})) {
    if (!EVENTS.some(e => e.id === k)) continue;
    if (v === null) delete c.ranges[k];
    else if (v && validDM(v.from) && validDM(v.to)) c.ranges[k] = { from: [Number(v.from[0]), Number(v.from[1])], to: [Number(v.to[0]), Number(v.to[1])] };
  }
  if (patch?.resetRanges === true) c.ranges = {};
  setAdminSetting(SETTING_KEY, JSON.stringify(c));
  return c;
}

// ── Fechas (todo en días UTC, sin horas: no hay saltos por zona horaria) ──
const DAY = 86_400_000;
const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

/** Hoy en Lima como YYYY-MM-DD. */
export function todayLima(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(now);
}
function parseYmd(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split("-").map(Number);
  return { y: y!, m: m!, d: d! };
}
/** n-ésimo día de la semana (0=domingo … 5=viernes) del mes. */
function nthWeekday(y: number, m: number, wd: number, nth: number): number {
  const first = new Date(utc(y, m, 1)).getUTCDay();
  return utc(y, m, 1 + ((wd - first + 7) % 7) + (nth - 1) * 7);
}
const dmOf = (t: number): DM => { const d = new Date(t); return [d.getUTCDate(), d.getUTCMonth() + 1]; };

/** Rango [inicio, fin] (inclusive) que termina o empieza en el año `y`; sin cambios editados. */
function defaultSpan(ev: TpEvent, y: number): [number, number] {
  const r = ev.rule;
  if (r.type === "nth-sunday") {
    const sun = nthWeekday(y, r.month, 0, r.nth);
    return [sun - r.before * DAY, sun];
  }
  if (r.type === "black-friday") {
    const fri = nthWeekday(y, 11, 5, 4);
    return [fri - 4 * DAY, fri + 3 * DAY];
  }
  return fixedSpan(r.from, r.to, y);
}
function fixedSpan(from: DM, to: DM, y: number): [number, number] {
  const start = utc(y, from[1], from[0]);
  const wraps = from[1] > to[1] || (from[1] === to[1] && from[0] > to[0]);
  return [start, utc(wraps ? y + 1 : y, to[1], to[0])];
}
function spansFor(ev: TpEvent, cfg: TpConfig, y: number): [number, number] {
  const o = cfg.ranges[ev.id];
  return o ? fixedSpan(o.from, o.to, y) : defaultSpan(ev, y);
}

/** Evento que manda en esa fecha (YYYY-MM-DD en Lima), o null. */
export function eventForDate(ymd: string, cfg: TpConfig = readConfig()): TpEvent | null {
  const { y, m, d } = parseYmd(ymd);
  const t = utc(y, m, d);
  let best: TpEvent | null = null;
  for (const ev of EVENTS) {
    if (cfg.enabled[ev.id] === false) continue;
    const hit = [y - 1, y].some(yy => { const [a, b] = spansFor(ev, cfg, yy); return t >= a && t <= b; });
    if (hit && (!best || ev.prio > best.prio)) best = ev;
  }
  return best;
}

export interface TpActive { design: string; event: string | null; eventName: string; designName: string; n: number; source: "manual" | "auto"; }

export function activeDesign(ymd: string = todayLima(), cfg: TpConfig = readConfig()): TpActive {
  let id = CLASSIC_ID, source: "manual" | "auto" = cfg.mode;
  if (cfg.mode === "manual") id = cfg.manual;
  else {
    const ev = eventForDate(ymd, cfg);
    if (ev) id = `${ev.id}-${cfg.auto[ev.id] ?? 1}`;
  }
  const p = parseDesignId(id)!;
  return {
    design: id, event: p.event?.id ?? null, eventName: p.event?.name ?? "Clásico",
    designName: p.event ? p.event.designs[p.n - 1]! : "Naranja mango", n: p.n, source,
  };
}

/** Para el panel: eventos con sus fechas (las variables, calculadas para el año en curso). */
export function adminState(ymd: string = todayLima()) {
  const cfg = readConfig();
  const { y } = parseYmd(ymd);
  return {
    config: cfg,
    today: ymd,
    active: activeDesign(ymd, cfg),
    events: EVENTS.map(e => {
      const [a, b] = spansFor(e, cfg, y);
      const def = defaultSpan(e, y);
      const custom = !!cfg.ranges[e.id];
      return {
        id: e.id, name: e.name, emoji: e.emoji, season: e.season, designs: e.designs,
        dynamic: e.rule.type !== "fixed",
        custom,
        range: { from: dmOf(a), to: dmOf(b) },
        defaultRange: { from: dmOf(def[0]), to: dmOf(def[1]) },
        enabled: cfg.enabled[e.id] !== false,
        autoDesign: cfg.auto[e.id] ?? 1,
      };
    }),
  };
}
