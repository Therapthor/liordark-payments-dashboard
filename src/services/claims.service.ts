import { sendEmail } from "./email.service";
import { mangoEmail, infoBox, infoRows, para, note, esc, WHATSAPP_LABEL } from "./mango-email";
import type { Claim } from "../db/claims.repository";

// Correos del Libro de Reclamaciones: copia de la hoja al consumidor y la
// respuesta del dueño. Nunca se escriben datos del consumidor en los logs.

const KIND_LABEL: Record<string, string> = { reclamo: "Reclamo", queja: "Queja" };

function sheetRows(c: Claim): string {
  const rows = [
    { label: "N.º de hoja", value: c.number, strong: true },
    { label: "Fecha", value: c.claimDate },
    { label: "Consumidor", value: c.name },
    { label: c.docType, value: c.docNumber },
    { label: "Domicilio", value: c.address },
    { label: "Teléfono", value: c.phone },
    ...(c.isMinor ? [{ label: "Apoderado (menor de edad)", value: `${c.guardianName} · ${c.guardianDocType} ${c.guardianDocNumber}` }] : []),
    { label: c.itemKind === "servicio" ? "Servicio contratado" : "Producto contratado", value: c.itemDesc },
    { label: "Monto reclamado", value: c.amount ? `S/ ${c.amount}` : "" },
    { label: "Tipo", value: KIND_LABEL[c.kind] ?? c.kind },
    { label: "Detalle", value: c.detail },
    { label: "Pedido del consumidor", value: c.request },
  ];
  return infoBox(infoRows(rows));
}

/** Copia de la hoja al correo del consumidor. */
export function sendClaimCopy(c: Claim): Promise<boolean> {
  const html = mangoEmail({
    preheader: `Recibimos tu ${KIND_LABEL[c.kind]?.toLowerCase() ?? "reclamo"} N.º ${c.number}.`,
    kicker: "Libro de Reclamaciones", title: `Recibimos tu ${KIND_LABEL[c.kind]?.toLowerCase() ?? "reclamo"}`,
    intro: "Esta es la copia de tu hoja. Te responderemos en un plazo máximo de 15 días hábiles.",
    tone: "sky", icon: "📒",
    body: sheetRows(c) + note("Responderemos a este mismo correo. Si necesitas algo más, escríbenos al WhatsApp oficial " + esc(WHATSAPP_LABEL) + "."),
    footnote: "Manguitope · RUC 10751975398 · liordark.com",
  });
  const text = `Libro de Reclamaciones — Manguitope (RUC 10751975398)\nHoja N.º ${c.number} · ${c.claimDate}\n${KIND_LABEL[c.kind] ?? c.kind}\nDetalle: ${c.detail}\nPedido: ${c.request}\nTe responderemos en un plazo máximo de 15 días hábiles.`;
  return sendEmail(c.email, `Libro de Reclamaciones · Hoja N.º ${c.number}`, html, { kind: "claim", text });
}

/** Respuesta del dueño al consumidor. */
export function sendClaimResponse(c: Claim): Promise<boolean> {
  const body = para(esc(c.response).replace(/\n/g, "<br>")) + sheetRows(c);
  const html = mangoEmail({
    preheader: `Respuesta a tu hoja N.º ${c.number}.`,
    kicker: "Libro de Reclamaciones", title: `Respuesta a tu ${KIND_LABEL[c.kind]?.toLowerCase() ?? "reclamo"}`,
    intro: `Hoja N.º ${c.number}`, tone: "leaf", icon: "📒", body,
    footnote: "Manguitope · RUC 10751975398 · liordark.com",
  });
  const text = `Libro de Reclamaciones — Manguitope (RUC 10751975398)\nRespuesta a tu hoja N.º ${c.number}:\n\n${c.response}`;
  return sendEmail(c.email, `Respuesta a tu hoja N.º ${c.number} · Libro de Reclamaciones`, html, { kind: "claim", text });
}
