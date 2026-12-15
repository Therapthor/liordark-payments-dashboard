import { EventEmitter } from "events";

// Pub/sub en memoria hacia el FRONTEND del panel (distinto del que nos
// conecta al bot) — cada pestaña abierta se suscribe acá.
const emitter = new EventEmitter();
emitter.setMaxListeners(50);

export type DashboardLiveEvent =
  | { type: "payment"; payment: unknown }
  | { type: "stats"; stats: unknown }
  | { type: "connection"; status: "connected" | "reconnecting" }
  | { type: "status_update"; id: number; status: string }
  | { type: "payment_removed"; id: number }
  | { type: "order_approved"; message: string; createdAt: string }
  | { type: "customer_registered"; phone: string; isGuest: boolean }
  | { type: "order_needs_review"; orderName: string; platform: string }
  | { type: "support_report"; id: number; platform: string }
  // Chat de soporte con IA: pide persona, llegó un mensaje o se cerró (ver support-ai.service.ts).
  | { type: "support_chat"; id: number; kind: "waiting" | "message" | "closed" }
  // Bandeja de códigos: llegó un correo nuevo (ver codes-brain.service.ts).
  | { type: "code_inbox"; item: unknown }
  // «Aprobar solo» terminó de confirmar algo: la Bandeja se vuelve a leer.
  | { type: "code_inbox_refresh" }
  | { type: "code_request"; request: unknown }
  // Cambió el stock vendible de alguna plataforma (ver stock-watch.service.ts).
  | { type: "stock_changed" }
  | { type: "review_pending" }
  // Llegó una hoja al Libro de Reclamaciones (Configuración › Reclamaciones).
  | { type: "claim_pending"; id: number }
  // Un cliente bloqueado pidió que lo desbloqueen (Soportes › pedidos de desbloqueo).
  | { type: "unlock_request"; id: number }
  | { type: "wholesaler_membership"; wholesalerId: number }
  | { type: "wholesaler_registered"; phone: string; name: string }
  // Un cliente lleva varios minutos esperando su código sin que llegue.;

export function onDashboardEvent(listener: (evt: DashboardLiveEvent) => void): () => void {
  emitter.on("event", listener);
  return () => emitter.off("event", listener);
}

export function emitDashboardEvent(evt: DashboardLiveEvent): void {
  emitter.emit("event", evt);
}
