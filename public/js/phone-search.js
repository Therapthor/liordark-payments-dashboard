// Búsqueda por celular: «900 000 001», «900000001», «+51 900 000 001» y
// «51 900000001» son el MISMO número. Se quitan espacios, guiones, paréntesis
// y «+»; si quedan 11 dígitos que empiezan con 51, se dejan los 9 últimos.
window.LiordarkPhone = (() => {
  "use strict";
  const digits = (raw) => {
    const d = String(raw == null ? "" : raw).replace(/\D/g, "");
    return d.length === 11 && d.startsWith("51") ? d.slice(2) : d;
  };
  // ¿El celular guardado contiene lo buscado? (`wanted` ya normalizado con digits())
  const matches = (stored, wanted) => !!wanted && digits(stored).includes(wanted);
  return { digits, matches };
})();
