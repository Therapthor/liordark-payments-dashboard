import { db } from "./db";

// ─────────────────────────────────────────────────────────────
// CATÁLOGO PROPIO DEL PANEL (Configuración > Catálogo)
//
// Catálogo de la tienda y del bot. Alimenta el
// desplegable de plataforma en Accesos. Editar/agregar/quitar acá
// todavía NO cambia nada en WhatsApp — es la base para cuando se
// decida conectarlo más adelante.
// ─────────────────────────────────────────────────────────────

export type CatalogProduct = {
  id:                number;
  platform:          string;
  title:             string;
  price:             string;
  wholesalePrice:    string; // precio mayorista — perfil, consume créditos del mayorista
  wholesaleFullPrice: string; // precio mayorista — cuenta completa a pedido
  hasProfiles: boolean;
  profilesPerAccount: number;
  exclusive:   boolean;
  sortOrder:   number;
  description: string;
  imageUrl:    string;
  keywords:    string;
  planPrices:  Record<string, number>; // planes largos con precio a mano (meses → S/)
  active:      boolean;
  createdAt:   string;
  updatedAt:   string;
};

export type CatalogProductInput = {
  platform:    string;
  title:       string;
  price:       string;
  wholesalePrice:     string;
  wholesaleFullPrice: string;
  hasProfiles: boolean;
  profilesPerAccount: number;
  exclusive:   boolean;
  description: string;
  imageUrl:    string;
  keywords:    string;
  planPrices?: Record<string, number> | undefined; // sin definir = no se toca
};

export function clampProfiles(n: unknown): number {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(10, Math.max(1, v)) : 5;
}

function parsePlanPrices(raw: unknown): Record<string, number> {
  try {
    const o = JSON.parse(String(raw || "{}"));
    return Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => /^\d+$/.test(k) && Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  } catch { return {}; }
}

function toProduct(row: any): CatalogProduct {
  return {
    id:          row.id,
    platform:    row.platform,
    title:       row.title,
    price:       row.price,
    wholesalePrice:     row.wholesale_price ?? "0",
    wholesaleFullPrice: row.wholesale_full_price ?? "0",
    hasProfiles: !!row.has_profiles,
    profilesPerAccount: clampProfiles(row.profiles_per_account),
    exclusive:   !!row.exclusive,
    sortOrder:   Number(row.sort_order) || 0,
    description: row.description,
    imageUrl:    row.image_url,
    keywords:    row.keywords ?? "",
    planPrices:  parsePlanPrices(row.plan_prices),
    active:      !!row.active,
    createdAt:   row.created_at,
    updatedAt:   row.updated_at,
  };
}

/** activeOnly=true excluye los productos apagados — es lo que usa el desplegable de Accesos. */
export function listCatalogProducts(activeOnly = false): CatalogProduct[] {
  const where = activeOnly ? "WHERE active = 1" : "";
  return (db.prepare(`
    SELECT * FROM catalog_products ${where} ORDER BY sort_order ASC, platform ASC
  `).all() as any[]).map(toProduct);
}

/** Solo la imagen (al subirla desde el panel se guarda sola). */
export function setCatalogProductImage(id: number, imageUrl: string): CatalogProduct | null {
  db.prepare(`UPDATE catalog_products SET image_url = ?, updated_at = datetime('now') WHERE id = ?`).run(imageUrl, id);
  const row = db.prepare(`SELECT * FROM catalog_products WHERE id = ?`).get(id);
  return row ? toProduct(row) : null;
}

export function setCatalogProductActive(id: number, active: boolean): CatalogProduct | null {
  db.prepare(`
    UPDATE catalog_products SET active = ?, updated_at = datetime('now') WHERE id = ?
  `).run(active ? 1 : 0, id);
  const row = db.prepare(`SELECT * FROM catalog_products WHERE id = ?`).get(id);
  return row ? toProduct(row) : null;
}

export function getCatalogProductByPlatform(platform: string): CatalogProduct | null {
  const row = db.prepare(`
    SELECT * FROM catalog_products WHERE UPPER(TRIM(platform)) = UPPER(TRIM(?))
  `).get(platform);
  return row ? toProduct(row) : null;
}

function savePlanPrices(id: number, prices: Record<string, number>): void {
  db.prepare(`UPDATE catalog_products SET plan_prices = ? WHERE id = ?`).run(Object.keys(prices).length ? JSON.stringify(prices) : "", id);
}

export function createCatalogProduct(p: CatalogProductInput): CatalogProduct {
  const result = db.prepare(`
    INSERT INTO catalog_products (platform, title, price, wholesale_price, wholesale_full_price, has_profiles, description, image_url, keywords, profiles_per_account, exclusive, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT CASE WHEN MAX(sort_order) > 0 THEN MAX(sort_order) + 1 ELSE 0 END FROM catalog_products))
  `).run(p.platform, p.title, p.price, p.wholesalePrice, p.wholesaleFullPrice, p.hasProfiles ? 1 : 0, p.description, p.imageUrl, p.keywords, clampProfiles(p.profilesPerAccount), p.exclusive ? 1 : 0);

  if (p.planPrices) savePlanPrices(Number(result.lastInsertRowid), p.planPrices);
  return toProduct(db.prepare(`SELECT * FROM catalog_products WHERE id = ?`).get(result.lastInsertRowid));
}

export function updateCatalogProduct(id: number, p: CatalogProductInput): CatalogProduct | null {
  db.prepare(`
    UPDATE catalog_products
    SET platform = ?, title = ?, price = ?, wholesale_price = ?, wholesale_full_price = ?,
        has_profiles = ?, profiles_per_account = ?, exclusive = ?, description = ?, image_url = ?, keywords = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(p.platform, p.title, p.price, p.wholesalePrice, p.wholesaleFullPrice, p.hasProfiles ? 1 : 0, clampProfiles(p.profilesPerAccount), p.exclusive ? 1 : 0, p.description, p.imageUrl, p.keywords, id);
  if (p.planPrices) savePlanPrices(id, p.planPrices);

  const row = db.prepare(`SELECT * FROM catalog_products WHERE id = ?`).get(id);
  return row ? toProduct(row) : null;
}

/** Guarda el orden: ids en el orden deseado (los que falten quedan al final). */
export function setCatalogOrder(ids: number[]): void {
  const up = db.prepare(`UPDATE catalog_products SET sort_order = ? WHERE id = ?`);
  db.transaction(() => { ids.forEach((id, i) => up.run(i + 1, id)); })();
}

export function deleteCatalogProduct(id: number): void {
  db.prepare(`DELETE FROM catalog_products WHERE id = ?`).run(id);
}

/**
 * Primera vez que se usa este catálogo, se llena con lo que ya devuelve el
 * catálogo del bot (nombre + si usa perfiles) — así el desplegable de
 * Accesos sigue funcionando con las mismas plataformas de siempre en vez
 * de aparecer vacío. Precio/descripción/imagen quedan en blanco para que
 * se completen a mano en Configuración > Catálogo. Si la tabla ya tiene
 * algo (el usuario ya la editó), no se toca.
 */
export function seedCatalogIfEmpty(platforms: { platform: string; hasProfiles: boolean }[]): void {
  const { count } = db.prepare(`SELECT COUNT(*) AS count FROM catalog_products`).get() as { count: number };
  if (count > 0 || platforms.length === 0) return;

  const insert = db.prepare(`
    INSERT INTO catalog_products (platform, title, price, has_profiles, description, image_url)
    VALUES (?, '', '0', ?, '', '')
  `);
  const insertMany = db.transaction((rows: typeof platforms) => {
    for (const r of rows) insert.run(r.platform, r.hasProfiles ? 1 : 0);
  });
  insertMany(platforms);
  console.log("🗄️  Catálogo del panel sembrado con " + platforms.length + " plataformas del bot");
}
