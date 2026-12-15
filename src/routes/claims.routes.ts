import { Router } from "express";
import {
  cleanClaimInput, createClaim, listClaims, countPendingClaims, getClaim, saveClaimResponse, recentClaimsByEmail,
} from "../db/claims.repository";
import { sendClaimCopy, sendClaimResponse } from "../services/claims.service";
import { emitDashboardEvent } from "../utils/live-events.util";

// Libro de Reclamaciones virtual. Público: POST /api/store/claim (con límite
// por IP, ver index.ts). Panel: /api/claims (requiere sesión del panel).
export const claimsPublicRoutes = Router();

claimsPublicRoutes.post("/", (req, res) => {
  const out = cleanClaimInput(req.body);
  if ("error" in out) { res.status(400).json({ message: out.error }); return; }
  if (recentClaimsByEmail(out.input.email) >= 3) {
    res.status(429).json({ message: "Ya enviaste varias hojas hoy. Escríbenos por WhatsApp si necesitas algo más." });
    return;
  }
  try {
    const claim = createClaim(out.input);
    void sendClaimCopy(claim).catch(() => { /* la hoja ya quedó guardada */ });
    emitDashboardEvent({ type: "claim_pending", id: claim.id });
    res.json({ number: claim.number, date: claim.claimDate });
  } catch {
    console.error("claims: no se pudo guardar una hoja");
    res.status(500).json({ message: "No pudimos registrar tu hoja. Intenta de nuevo o escríbenos por WhatsApp." });
  }
});

const admin = Router();

admin.get("/", (_req, res) => {
  res.json({ claims: listClaims(), pending: countPendingClaims() });
});

admin.post("/:id/respond", async (req, res) => {
  const id = Number(req.params.id);
  const response = String(req.body?.response ?? "").trim().slice(0, 4000);
  const claim = getClaim(id);
  if (!claim) { res.status(404).json({ message: "Hoja no encontrada." }); return; }
  if (response.length < 5) { res.status(400).json({ message: "Escribe la respuesta." }); return; }
  const saved = saveClaimResponse(id, response)!;
  const sent = await sendClaimResponse(saved).catch(() => false);
  res.json({ claim: saved, emailSent: sent, pending: countPendingClaims() });
});

export default admin;
