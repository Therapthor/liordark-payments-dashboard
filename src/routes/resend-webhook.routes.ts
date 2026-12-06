import type { Request, Response } from "express";
import { isWebhookConfigured, getWebhookSecret, recordResendEvent, verifySvix } from "../services/resend-webhook.service";

// POST /api/resend/webhook — público, pero solo acepta mensajes con firma Svix válida
// (cuerpo crudo, ver index.ts). No escribe nada en los logs: ni cuerpos ni direcciones.
export function resendWebhookHandler(req: Request, res: Response): void {
  if (!isWebhookConfigured()) { res.status(404).end(); return; }
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  const ok = verifySvix(getWebhookSecret(), {
    id: req.header("svix-id"), timestamp: req.header("svix-timestamp"), signature: req.header("svix-signature"),
  }, raw);
  if (!ok) { res.status(401).json({ message: "Firma inválida" }); return; }
  try { recordResendEvent(JSON.parse(raw)); } catch { /* cuerpo raro: se confirma igual para que Resend no reintente */ }
  res.json({ ok: true });
}
