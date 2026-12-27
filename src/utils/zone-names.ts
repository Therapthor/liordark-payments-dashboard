// Amazon escribe la hora con el nombre de la zona del dispositivo:
// «Dec 26, 2026 08:19 PM Peru Standard Time», «… Central European Standard
// Time». JavaScript no entiende esos nombres: se arma una tabla (nombre →
// minutos sobre UTC) con las zonas que ya conoce Node, una sola vez.
let table: Map<string, number> | null = null;

const clean = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

function build(): Map<string, number> {
  const out = new Map<string, number>();
  const year = new Date().getUTCFullYear();
  const days = [new Date(Date.UTC(year, 0, 15, 12)), new Date(Date.UTC(year, 6, 15, 12))]; // invierno y verano
  const part = (f: Intl.DateTimeFormat, d: Date) => f.formatToParts(d).find(p => p.type === "timeZoneName")?.value ?? "";
  for (const timeZone of Intl.supportedValuesOf("timeZone")) {
    const offset = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
    const names = ["en-US", "es-PE"].map(l => new Intl.DateTimeFormat(l, { timeZone, timeZoneName: "long" }));
    for (const d of days) {
      const m = part(offset, d).match(/^GMT(?:([+-])(\d{2}):(\d{2}))?$/);
      if (!m) continue;
      const min = m[1] ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
      for (const n of names) { const k = clean(part(n, d)); if (k && !/^gmt/.test(k) && !out.has(k)) out.set(k, min); }
    }
  }
  return out;
}

/** «Peru Standard Time» → -300 (minutos sobre UTC), o null si no se conoce. */
export function zoneOffsetMinutes(name: string): number | null {
  const k = clean(name);
  if (/^(utc|gmt|coordinated universal time|greenwich mean time|tiempo universal coordinado)$/.test(k)) return 0;
  table ??= build();
  return table.get(k) ?? null;
}
