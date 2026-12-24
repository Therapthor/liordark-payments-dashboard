// NOMBRES MAL TECLEADOS en la parte del usuario del correo («alejadro…» → «alejandro…»).
// Solo lo claro: a un nombre común de 7+ letras le falta UNA letra del medio o tiene dos
// seguidas cambiadas de orden. Es una sugerencia: nunca se corrige sola.
// Misma lista y mismo criterio que public-store/js/correos.js.
const NAMES = ("alejandro alejandra fernando fernanda rodriguez rodrigues hernandez fernandez gonzales gonzalez gutierrez martinez ramirez " +
  "sebastian cristian christian cristina christina valentina guillermo francisco francisca alexander alexandra alexandro alexandre leonardo santiago mauricio " +
  "patricia veronica gabriela gabriel estefania stefania stephanie jonathan jhonatan jonatan jennifer jenifer katherine catherine " +
  "margarita alessandro alessandra leandro leandra alesandro alesandra katerine caterine fernandes hernandes cristiano orlando armando arnaldo").split(" ");

const VARIANTS = (() => {
  const m = new Map<string, string>();
  const valid = (v: string) => NAMES.some(n => n.includes(v));
  for (const n of NAMES) {
    if (n.length < 7) continue;
    for (let i = 1; i < n.length - 1; i++) {
      const out = [n.slice(0, i) + n.slice(i + 1)];
      if (i < n.length - 2) out.push(n.slice(0, i) + n[i + 1] + n[i] + n.slice(i + 2));
      for (const v of out) if (v !== n && !valid(v) && !m.has(v)) m.set(v, n);
    }
  }
  return new Map([...m].sort((a, b) => b[0].length - a[0].length));
})();

/** «pedroalejadro25» → «pedroalejandro25», o "" si no hay nada claro. */
export function fixUserName(user: string): string {
  for (const [bad, good] of VARIANTS) {
    const at = user.indexOf(bad);
    if (at >= 0) return user.slice(0, at) + good + user.slice(at + bad.length);
  }
  return "";
}
