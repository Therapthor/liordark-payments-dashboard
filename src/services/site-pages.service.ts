// Páginas de la tienda y del mayorista sin esperas al recargar.
//  · Cada JS/CSS se pide con «?v=<huella del archivo>»: el navegador lo guarda
//    un año y no vuelve a preguntar; un deploy cambia la huella y baja el nuevo.
//  · La portada ya trae dentro sus datos públicos (productos, banner…), así se
//    dibuja de una vez en lugar de pedirlos uno detrás de otro.
import path from "path";
import fs from "fs";
import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";

const LONG_CACHE_EXT = /\.(png|jpe?g|webp|gif|svg|ico|woff2?|ttf)$/i;
const hashes = new Map<string, { mtime: number; size: number; hash: string }>();

/** Huella del contenido; se recalcula sola si el archivo cambió. */
function fileHash(file: string): string | null {
  try {
    const st = fs.statSync(file);
    const hit = hashes.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.hash;
    const hash = crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
    hashes.set(file, { mtime: st.mtimeMs, size: st.size, hash });
    return hash;
  } catch { return null; }
}

/** Opciones para express.static: guardado un año SOLO si la huella pedida es la del archivo de hoy. */
export const siteStaticOptions = {
  setHeaders: (res: any, filePath: string) => {
    const v = res.req?.query?.v;
    const same = typeof v === "string" && /\.(js|css)$/i.test(filePath) && v === fileHash(filePath);
    res.setHeader("Cache-Control", same ? "public, max-age=31536000, immutable"
      : LONG_CACHE_EXT.test(filePath) ? "public, max-age=604800" : "no-cache");
  },
};

const BOOT_MARK = "<!--boot-data-->";
/** Sirve los .html de `root` con las huellas puestas y, en la portada, los datos de `boot`. */
export function sitePages(root: string, boot?: () => unknown) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let rel: string;
    try { rel = decodeURIComponent(req.path); } catch { return next(); }
    if (rel.endsWith("/")) rel += "index.html";
    if (!/^\/(?:[\w-]+\/)*[\w-]+\.html$/.test(rel)) return next();
    const file = path.join(root, rel);
    let html: string;
    try { html = fs.readFileSync(file, "utf8"); } catch { return next(); }
    html = html.replace(/\b(src|href)="(\/(?:js|css)\/[\w./-]+\.(?:js|css))(?:\?[^"]*)?"/g, (m, attr: string, url: string) => {
      const h = url.includes("..") ? null : fileHash(path.join(root, url));
      return h ? `${attr}="${url}?v=${h}"` : m;
    });
    if (html.includes(BOOT_MARK)) {
      let data = "";
      // Datos, no código (application/json); «<» escapado para que nada cierre la etiqueta.
      try { if (boot) data = `<script type="application/json" id="boot-data">${JSON.stringify(boot()).replace(/</g, "\\u003c")}</script>`; }
      catch (err: any) { console.error("portada sin datos:", err?.message); }
      html = html.replace(BOOT_MARK, () => data);
    }
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(html);
  };
}
