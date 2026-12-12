import { GIFEncoder } from "gifenc";

// ─────────────────────────────────────────────────────────────
// RELOJ DEL CORREO DE PROMOS — GIF animado de 60 cuadros (1 s cada uno) que
// cuenta hacia atrás hasta el fin de la campaña, con los colores de la franja
// del correo (fondo mango, dígitos ink, barra verde). JS puro (gifenc), sin
// librerías nativas; las letras y números están dibujados a mano (fuente 5×7).
// Solo cambian los pixeles que cambian entre cuadros, por eso pesa poco.
// No lleva datos de ningún cliente: solo la hora de fin de la campaña.
// ─────────────────────────────────────────────────────────────

const W = 1024, H = 120, SCALE = 5;
const MANGO = [255, 201, 60], INK = [43, 27, 14], GREEN = [31, 107, 68], TRACK = [217, 168, 48];
const PALETTE = [MANGO, INK, GREEN, TRACK, [0, 0, 0]];
const C_BG = 0, C_INK = 1, C_GREEN = 2, C_TRACK = 3, C_TRANSP = 4;

// Fuente 5×7 (cada fila son 5 bits, el bit más alto es la columna izquierda).
const FONT: Record<string, number[]> = {
  "0": [14, 17, 19, 21, 25, 17, 14], "1": [4, 12, 4, 4, 4, 4, 14], "2": [14, 17, 1, 2, 4, 8, 31],
  "3": [30, 1, 1, 14, 1, 1, 30], "4": [2, 6, 10, 18, 31, 2, 2], "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14], "7": [31, 1, 2, 4, 8, 8, 8], "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12], ":": [0, 4, 4, 0, 4, 4, 0], " ": [0, 0, 0, 0, 0, 0, 0],
  T: [31, 4, 4, 4, 4, 4, 4], E: [31, 16, 16, 30, 16, 16, 31], R: [30, 17, 17, 30, 20, 18, 17],
  M: [17, 27, 21, 21, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14], N: [17, 25, 21, 19, 17, 17, 17],
  A: [14, 17, 17, 31, 17, 17, 17], P: [30, 17, 17, 30, 16, 16, 16], O: [14, 17, 17, 17, 17, 17, 14],
  C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
};
const GAP = 1; // columnas de separación entre letras

function textWidth(t: string): number { return t.length * (5 + GAP) * SCALE - GAP * SCALE; }

function drawText(buf: Uint8Array, text: string, y: number, color: number): void {
  let x = Math.round((W - textWidth(text)) / 2);
  for (const ch of text) {
    const glyph = FONT[ch] ?? FONT[" "]!;
    for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
      if (!(glyph[row]! & (1 << (4 - col)))) continue;
      for (let dy = 0; dy < SCALE; dy++) {
        const o = (y + row * SCALE + dy) * W + x + col * SCALE;
        buf.fill(color, o, o + SCALE);
      }
    }
    x += (5 + GAP) * SCALE;
  }
}

function drawBar(buf: Uint8Array, frac: number): void {
  const x0 = 32, x1 = W - 32, y0 = 92, y1 = 106;
  for (let y = y0; y < y1; y++) buf.fill(C_TRACK, y * W + x0, y * W + x1);
  const fillTo = x0 + Math.round((x1 - x0) * Math.max(0, Math.min(1, frac)));
  for (let y = y0; y < y1; y++) buf.fill(C_GREEN, y * W + x0, y * W + fillTo);
}

function clockText(leftMs: number): string {
  const s = Math.max(0, Math.floor(leftMs / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return "TERMINA EN " + (d >= 1 ? d + "D " : "") + p(h) + ":" + p(m) + ":" + p(sec);
}

function frame(leftMs: number): Uint8Array {
  const buf = new Uint8Array(W * H).fill(C_BG);
  drawText(buf, clockText(leftMs), 26, C_INK);
  drawBar(buf, leftMs / 86_400_000);
  return buf;
}

const cache = new Map<string, { sec: number; gif: Buffer }>();

/** GIF de 60 cuadros contando hacia atrás desde `nowMs` hasta `endMs`. Caché de 1 s por campaña. */
export function promoTimerGif(endMs: number, nowMs = Date.now()): Buffer {
  const sec = Math.floor(nowMs / 1000);
  const key = String(endMs);
  const hit = cache.get(key);
  if (hit && hit.sec === sec) return hit.gif;

  const enc = GIFEncoder();
  let prev: Uint8Array | null = null;
  for (let i = 0; i < 60; i++) {
    const left = endMs - (sec + i) * 1000;
    if (left <= 0 && i > 0) break; // llegó a cero: el último cuadro se queda
    const cur = frame(Math.max(0, left));
    let out = cur;
    if (prev) { // solo los pixeles que cambian (el resto es transparente → pesa muy poco)
      out = new Uint8Array(cur.length);
      for (let k = 0; k < cur.length; k++) out[k] = cur[k] === prev[k] ? C_TRANSP : cur[k]!;
    }
    enc.writeFrame(out, W, H, { palette: PALETTE, delay: 1000, repeat: -1, transparent: !!prev, transparentIndex: C_TRANSP, dispose: 1 });
    prev = cur;
  }
  enc.finish();
  const gif = Buffer.from(enc.bytes());
  if (cache.size > 50) cache.clear();
  cache.set(key, { sec, gif });
  return gif;
}

/** Imagen fija «PROMOCION TERMINADA». */
export function promoEndedGif(): Buffer {
  const hit = cache.get("ended");
  if (hit) return hit.gif;
  const buf = new Uint8Array(W * H).fill(C_BG);
  drawText(buf, "PROMOCION TERMINADA", 44, C_INK);
  const enc = GIFEncoder();
  enc.writeFrame(buf, W, H, { palette: PALETTE });
  enc.finish();
  const gif = Buffer.from(enc.bytes());
  cache.set("ended", { sec: 0, gif });
  return gif;
}
