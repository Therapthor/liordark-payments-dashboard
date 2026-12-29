import { pendingAlertCounts } from "../db/stock-alerts.repository";
import { Router } from "express";
import {
  listCatalogProducts,
  createCatalogProduct,
  updateCatalogProduct,
  deleteCatalogProduct,
  setCatalogProductActive,
  setCatalogProductImage,
  setCatalogOrder,
  clampProfiles,
  type CatalogProductInput,
} from "../db/catalog.repository";
import {
  listCombos,
  createCombo,
  updateCombo,
  deleteCombo,
  setComboActive,
  setComboImage,
  type ComboInput,
  type ComboItem,
} from "../db/combo.repository";
import {
  listPromoViews, promosEnabled, campaignEndsAt, setCampaign, endCampaignNow, setPromosEnabled, savePromo, setPromoEnabled, endPromoNow, deletePromo,
} from "../services/promos.service";
import { promoMailStatus, startPromoMail } from "../services/promo-mail.service";
import { announceInfo, startAnnounce, stopAnnounce } from "../services/product-announce.service";
import multer from "multer";
import { generateCatalogPdf } from "../services/catalog-pdf.service";
import { saveProductImageSet, migrateExternalProductImages, isLocalMedia, mediaFilePath, MEDIA_PREFIX } from "../services/product-media.service";
import { emitDashboardEvent } from "../utils/live-events.util";

import { plansFor } from "../services/plans.service";
const router = Router();

// GET /api/catalog/pdf — catálogo actual en PDF, con el número de
// soporte en cada página y Yape al final. Para mandarle al cliente que
// escribe al WhatsApp de soporte mientras la web no está lista.
router.get("/pdf", async (_req, res) => {
  try {
    const pdf = await generateCatalogPdf();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="catalogo-manguitope.pdf"');
    res.send(pdf);
  } catch (err: any) {
    console.error("❌ Error generando PDF del catálogo:", err?.message);
    res.status(500).json({ message: "No se pudo generar el PDF." });
  }
});

// ── PRODUCTOS ──

/** Precios a mano de los planes largos: {"3": 30}. Vacío o 0 = automático. */
function parsePlanPrices(raw: any): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const m of [3, 6, 12]) {
    const n = Math.round(Number(raw[m]) * 100) / 100;
    if (Number.isFinite(n) && n > 0 && n < 10000) out[m] = n;
  }
  return out;
}

function parseProductBody(body: any): CatalogProductInput {
  return {
    planPrices:  parsePlanPrices(body?.planPrices),
    platform:    String(body?.platform ?? "").trim(),
    title:       String(body?.title ?? "").trim(),
    price:       String(body?.price ?? "0").trim(),
    wholesalePrice:     String(body?.wholesalePrice ?? "0").trim(),
    wholesaleFullPrice: String(body?.wholesaleFullPrice ?? "0").trim(),
    hasProfiles: !!body?.hasProfiles,
    profilesPerAccount: clampProfiles(body?.profilesPerAccount ?? 5),
    exclusive:   !!body?.exclusive,
    description: String(body?.description ?? "").trim(),
    imageUrl:    String(body?.imageUrl ?? "").trim(),
    keywords:    String(body?.keywords ?? "").trim(),
  };
}

// Imagen de producto/combo: vacía, una nuestra (/media/products/…) o un
// enlace https (se pasa al servidor solo, en segundo plano).
function imageUrlError(url: string): string | null {
  if (!url) return null;
  if (isLocalMedia(url)) return mediaFilePath(url.slice(MEDIA_PREFIX.length)) ? null : "La imagen no es válida.";
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? null : "La imagen tiene que ser un enlace https:// o subirse con «📷 Subir imagen».";
}
function localizeSoon(url: string): void {
  if (/^https?:\/\//i.test(url)) setImmediate(() => { migrateExternalProductImages().catch(() => {}); });
}

// POST /api/catalog/image — «📷 Subir imagen» del panel. El navegador ya la
// manda comprimida (el servidor no puede comprimir): main (720 px, WEBP o
// JPG), small (360 px) y jpg (para WhatsApp y el PDF).
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 3 } });
router.post("/image", (req, res) => {
  imageUpload.fields([{ name: "main", maxCount: 1 }, { name: "small", maxCount: 1 }, { name: "jpg", maxCount: 1 }])(req, res, (err: any) => {
    if (err) { res.status(400).json({ message: err.code === "LIMIT_FILE_SIZE" ? "La imagen pesa demasiado (máx. 4 MB)." : "No se pudo leer la imagen." }); return; }
    const files = (req as any).files as Record<string, { buffer: Buffer }[]> | undefined;
    const main = files?.main?.[0]?.buffer;
    if (!main) { res.status(400).json({ message: "Falta la imagen." }); return; }
    try {
      const url = saveProductImageSet(String(req.body?.label ?? "producto"), {
        main, small: files?.small?.[0]?.buffer ?? null, jpg: files?.jpg?.[0]?.buffer ?? null,
      });
      res.status(201).json({ url });
    } catch (e: any) {
      res.status(400).json({ message: e?.message || "No se pudo guardar la imagen." });
    }
  });
});

// Planes largos para el panel: precio vigente, el automático y el descuento
// (para que el formulario muestre el automático mientras se cambia el de 1 mes).
function planRows(p: { platform: string }) {
  const now = plansFor(p.platform), auto = plansFor(p.platform, { auto: true }), per100 = plansFor(p.platform, { auto: true, monthly: 1e6 });
  if (!now || !auto || !per100) return null;
  const monthly = now[0]!.price;
  return now.slice(1).map((x, i) => ({ months: x.months, label: x.label, price: x.price, auto: auto[i + 1]!.price, monthly, rate: per100[i + 1]!.price / 1e6 }));
}

router.get("/products", (_req, res) => {
  const waiting = pendingAlertCounts();
  res.json({ products: listCatalogProducts().map(p => ({ ...p, plans: planRows(p), stockAlerts: waiting[p.platform.trim().toUpperCase()] ?? 0 })) });
});

router.post("/products", (req, res) => {
  const data = parseProductBody(req.body);
  if (!data.platform) { res.status(400).json({ message: "Falta el nombre de la plataforma." }); return; }
  const imgErr = imageUrlError(data.imageUrl);
  if (imgErr) { res.status(400).json({ message: imgErr }); return; }
  res.status(201).json({ product: createCatalogProduct(data) });
  localizeSoon(data.imageUrl);
});

router.put("/products/order", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) { res.status(400).json({ message: "Falta el orden." }); return; }
  setCatalogOrder(ids);
  res.json({ ok: true });
});

router.put("/products/:id", (req, res) => {
  const id = Number(req.params.id);
  const data = parseProductBody(req.body);
  if (!data.platform) { res.status(400).json({ message: "Falta el nombre de la plataforma." }); return; }
  const imgErr = imageUrlError(data.imageUrl);
  if (imgErr) { res.status(400).json({ message: imgErr }); return; }

  const product = updateCatalogProduct(id, data);
  if (!product) { res.status(404).json({ message: "Producto no encontrado." }); return; }
  res.json({ product });
  localizeSoon(data.imageUrl);
});

// Imagen subida con «📷 Subir imagen» en un producto/combo que ya existe:
// se guarda sola, sin tener que tocar «Guardar».
router.patch("/products/:id/image", (req, res) => {
  const url = String(req.body?.imageUrl ?? "").trim();
  const err = imageUrlError(url);
  if (err) { res.status(400).json({ message: err }); return; }
  const product = setCatalogProductImage(Number(req.params.id), url);
  if (!product) { res.status(404).json({ message: "Producto no encontrado." }); return; }
  res.json({ product });
});
router.patch("/combos/:id/image", (req, res) => {
  const url = String(req.body?.imageUrl ?? "").trim();
  const err = imageUrlError(url);
  if (err) { res.status(400).json({ message: err }); return; }
  const combo = setComboImage(Number(req.params.id), url);
  if (!combo) { res.status(404).json({ message: "Combo no encontrado." }); return; }
  res.json({ combo });
});

router.patch("/products/:id/active", (req, res) => {
  const product = setCatalogProductActive(Number(req.params.id), !!req.body?.active);
  if (!product) { res.status(404).json({ message: "Producto no encontrado." }); return; }
  // Prender/apagar cambia la lista «Sin stock» del panel: que se refresque ya.
  emitDashboardEvent({ type: "stock_changed" });
  res.json({ product });
});

// 📣 Avisar a todos de un producto (campanita + correo). Lo envía el dueño a mano.
router.get("/products/:id/announce", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(announceInfo(Number(req.params.id), req.query.limited !== "0"));
});
router.post("/products/:id/announce", (req, res) => {
  const r = startAnnounce(Number(req.params.id), req.body?.limited !== false, req.body?.resend === true);
  if (!r.ok) { res.status(r.status).json({ message: r.message }); return; }
  res.json(r);
});
router.post("/products/:id/announce/stop", (req, res) => { stopAnnounce(Number(req.params.id)); res.json({ ok: true }); });

router.delete("/products/:id", (req, res) => {
  deleteCatalogProduct(Number(req.params.id));
  res.status(204).end();
});

// ── COMBOS ──

function parseComboItems(rawItems: any): ComboItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .map((it: any) => {
      const quantity = Number(it?.quantity);
      return {
        platform: String(it?.platform ?? "").trim(),
        quantity: Number.isFinite(quantity) && quantity > 0 ? Math.round(quantity) : 1,
      };
    })
    .filter((it: ComboItem) => it.platform);
}

function parseComboBody(body: any): ComboInput {
  return {
    name:        String(body?.name ?? "").trim(),
    price:       String(body?.price ?? "0").trim(),
    description: String(body?.description ?? "").trim(),
    imageUrl:    String(body?.imageUrl ?? "").trim(),
    items:       parseComboItems(body?.items),
  };
}

router.get("/combos", (_req, res) => {
  res.json({ combos: listCombos() });
});

router.post("/combos", (req, res) => {
  const data = parseComboBody(req.body);
  if (!data.name)          { res.status(400).json({ message: "Falta el nombre del combo." }); return; }
  if (data.items.length < 2) { res.status(400).json({ message: "Un combo necesita al menos 2 plataformas." }); return; }
  const imgErr = imageUrlError(data.imageUrl);
  if (imgErr) { res.status(400).json({ message: imgErr }); return; }
  res.status(201).json({ combo: createCombo(data) });
  localizeSoon(data.imageUrl);
});

router.put("/combos/:id", (req, res) => {
  const id = Number(req.params.id);
  const data = parseComboBody(req.body);
  if (!data.name)          { res.status(400).json({ message: "Falta el nombre del combo." }); return; }
  if (data.items.length < 2) { res.status(400).json({ message: "Un combo necesita al menos 2 plataformas." }); return; }
  const imgErr = imageUrlError(data.imageUrl);
  if (imgErr) { res.status(400).json({ message: imgErr }); return; }

  const combo = updateCombo(id, data);
  if (!combo) { res.status(404).json({ message: "Combo no encontrado." }); return; }
  res.json({ combo });
  localizeSoon(data.imageUrl);
});

router.patch("/combos/:id/active", (req, res) => {
  const combo = setComboActive(Number(req.params.id), !!req.body?.active);
  if (!combo) { res.status(404).json({ message: "Combo no encontrado." }); return; }
  res.json({ combo });
});

router.delete("/combos/:id", (req, res) => {
  deleteCombo(Number(req.params.id));
  res.status(204).end();
});

// ── Promociones (solo tienda, solo plan de 1 mes) ──
router.get("/promos", (_req, res) => {
  res.json({ enabled: promosEnabled(), campaignEndsAt: campaignEndsAt(), promos: listPromoViews() });
});
router.put("/promos/enabled", (req, res) => {
  setPromosEnabled(!!req.body?.enabled);
  res.json({ enabled: promosEnabled() });
});
router.post("/promos", (req, res) => {
  const r = savePromo({ platform: req.body?.platform, promoPrice: req.body?.promoPrice, mode: req.body?.mode });
  if (!r.ok) { res.status(400).json({ message: r.message }); return; }
  res.json({ promos: listPromoViews() });
});
router.put("/promos/campaign", (req, res) => {
  const r = setCampaign({ mode: req.body?.mode, until: req.body?.until });
  if (!r.ok) { res.status(400).json({ message: r.message }); return; }
  res.json({ campaignEndsAt: campaignEndsAt(), promos: listPromoViews() });
});
router.post("/promos/campaign/end", (_req, res) => {
  endCampaignNow();
  res.json({ campaignEndsAt: campaignEndsAt(), promos: listPromoViews() });
});
router.get("/promos/mail", (_req, res) => { res.json(promoMailStatus()); });
router.post("/promos/mail/start", (req, res) => {
  const r = startPromoMail(!!req.body?.resend);
  if (!r.ok) { res.status(r.status).json({ message: r.message, ...(r.alreadySent ? { alreadySent: r.alreadySent } : {}) }); return; }
  res.json({ ok: true, total: r.total });
});
router.patch("/promos/:platform/enabled", (req, res) => {
  if (!setPromoEnabled(req.params.platform, !!req.body?.enabled)) { res.status(404).json({ message: "Promo no encontrada o ya terminada." }); return; }
  res.json({ promos: listPromoViews() });
});
router.post("/promos/:platform/end", (req, res) => {
  if (!endPromoNow(req.params.platform)) { res.status(404).json({ message: "Promo no encontrada o ya terminada." }); return; }
  res.json({ promos: listPromoViews() });
});
router.delete("/promos/:platform", (req, res) => {
  deletePromo(req.params.platform);
  res.json({ promos: listPromoViews() });
});

export default router;
