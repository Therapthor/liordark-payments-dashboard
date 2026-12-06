// Normaliza un celular a formato completo con código de país (51 + 9
// dígitos) — WhatsApp (wa.me / api.whatsapp.com) necesita el número
// completo para abrir el chat correcto; un celular guardado como
// "921143796" (sin el 51) en vez de "51921143796" genera un link que no
// abre la conversación correcta. Los celulares de Perú son siempre 9
// dígitos, así que un valor de exactamente 9 dígitos es claramente el
// número local sin prefijo.
export function normalizePeruPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 9 ? "51" + digits : digits;
}

/**
 * Celular INTERNO («000» + 8 dígitos): lo recibe quien ingresa solo con correo, porque la tabla de
 * clientes exige un celular. NO es un número real: nunca se manda SMS, WhatsApp ni se arma un wa.me
 * con él. Todo aviso a esos clientes va por correo y campanita.
 */
export function isInternalPhone(phone: string): boolean {
  return /^000\d{8}$/.test(String(phone ?? "").replace(/\D/g, ""));
}

/**
 * Dígitos para BUSCAR por celular: ignora espacios, guiones, paréntesis y «+»
 * y, si queda 51 + 9 dígitos (11), deja solo los 9. Así «900 000 001»,
 * «+51 900 000 001» y «51900000001» son el mismo número. Una búsqueda
 * parcial («430 941») queda como «430941».
 */
export function phoneSearchDigits(raw: string): string {
  const d = String(raw ?? "").replace(/\D/g, "");
  return d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
}

/** Expresión SQL: la columna sin espacios, guiones, paréntesis ni «+» (para comparar con phoneSearchDigits). */
export function sqlCleanPhone(col: string): string {
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '+', ''), '(', ''), ')', ''), '.', '')`;
}

/** ¿El celular guardado coincide con lo buscado (ya normalizado con phoneSearchDigits)? Acepta parciales. */
export function phoneMatches(stored: string, wantedDigits: string): boolean {
  return !!wantedDigits && phoneSearchDigits(stored).includes(wantedDigits);
}
