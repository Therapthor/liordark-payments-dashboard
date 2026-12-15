/* Regenera los PDF legales de la tienda desde sus páginas HTML.
 *
 *   node tools/generar-pdfs-legales.js
 *
 * Genera public-store/terminos.pdf y public-store/privacidad.pdf (A4) con el
 * MISMO texto de terminos.html / privacidad.html (las reglas @media print de
 * css/legal.css ocultan la barra y los botones). Hay que volver a correrlo y
 * subir los PDF cada vez que cambie el texto de esas páginas.
 * Requiere Playwright (ya instalado en el entorno: require('playwright')).
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..", "public-store");
const PAGES = [["terminos", "Términos y condiciones — Manguitope"], ["privacidad", "Política de privacidad — Manguitope"]];
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".woff2": "font/woff2", ".webp": "image/webp", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]);
  if (!path.extname(p)) p += ".html";
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch();
  try {
    for (const [name, title] of PAGES) {
      const page = await browser.newPage();
      await page.goto(base + "/" + name, { waitUntil: "networkidle" });
      await page.emulateMedia({ media: "print" });
      await page.evaluate(() => document.fonts.ready);
      await page.pdf({
        path: path.join(ROOT, name + ".pdf"), format: "A4", printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate: `<div style="font-size:8px;width:100%;text-align:center;color:#7a6650">${title} · Manguitope · RUC 10751975398 · Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>`,
        margin: { top: "16mm", bottom: "18mm", left: "14mm", right: "14mm" },
      });
      console.log("OK", name + ".pdf");
    }
  } finally {
    await browser.close();
    server.close();
  }
})();
