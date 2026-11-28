import type { VideoSample } from "mediabunny";
import type { Clip, Crop, MediaClip, Project, Reframe, TextClip } from "../types";
import { applyCase, cssFont, isClear } from "../text";
import { fadeFactor, isActive } from "../util";

/** Imagen de un clip: elemento del navegador (vista previa) o fotograma decodificado (exportación). */
export type FrameSource = HTMLVideoElement | HTMLImageElement | VideoSample;

/** Clips visibles en t, en orden de dibujo (de abajo arriba). */
export function visibleClips(p: Project, t: number): Clip[] {
  const out: Clip[] = [];
  // La pista de arriba en la lista se dibuja encima, así que se recorren al revés.
  for (const track of [...p.tracks].reverse()) {
    if (track.kind === "audio" || track.hidden) continue;
    const clips = p.clips.filter((c) => c.trackId === track.id && isActive(c, t)).sort((a, b) => a.start - b.start);
    out.push(...clips);
  }
  return out;
}

/** Tiempo dentro del archivo fuente que corresponde al instante t del proyecto. */
export const sourceTime = (c: MediaClip, t: number) => c.inPoint + (t - c.start) * c.speed;

/** Un salto mayor que esto entre dos muestras del reencuadre es un cambio de plano: no se interpola. */
export const SHOT_JUMP = 0.3;

/** Centro del encuadre en el instante `source` del archivo, interpolando el recorrido. */
export function reframeCenter(r: Reframe, source: number): [number, number] {
  const p = r.points;
  if (!p.length) return [0.5, 0.5];
  if (source <= p[0][0]) return [p[0][1], p[0][2]];
  if (source >= p.at(-1)![0]) return [p.at(-1)![1], p.at(-1)![2]];
  let lo = 0;
  let hi = p.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid][0] <= source) lo = mid;
    else hi = mid;
  }
  const [t0, x0, y0] = p[lo];
  const [t1, x1, y1] = p[hi];
  // Entre dos planos distintos no se interpola: el salto es instantáneo, como el corte.
  if (Math.abs(x1 - x0) >= SHOT_JUMP) return [x0, y0];
  const k = t1 > t0 ? (source - t0) / (t1 - t0) : 0;
  return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
}

function sourceSize(s: FrameSource): [number, number] {
  if (s instanceof HTMLVideoElement) return [s.videoWidth, s.videoHeight];
  if (s instanceof HTMLImageElement) return [s.naturalWidth, s.naturalHeight];
  // Tamaño ya girado según los metadatos del video (p. ej. grabaciones de celular).
  return [s.displayWidth, s.displayHeight];
}

function drawMedia(ctx: CanvasRenderingContext2D, p: Project, c: MediaClip, src: FrameSource, t: number): Rect | null {
  const [sw, sh] = sourceSize(src);
  if (!sw || !sh) return null;
  const crop = c.crop ?? NO_CROP;
  const kw = Math.max(0.02, 1 - crop.left - crop.right);
  const kh = Math.max(0.02, 1 - crop.top - crop.bottom);
  // Con reencuadre la parte visible llena todo el cuadro (sin franjas) y se desplaza para seguir a la
  // persona. Sin él, recortar no cambia el tamaño ni el sitio de lo que queda: solo quita los bordes.
  const fit = (c.reframe ? Math.max(p.width / (sw * kw), p.height / (sh * kh)) : Math.min(p.width / sw, p.height / sh)) * c.scale;
  const fullW = sw * fit;
  const fullH = sh * fit;
  const w = fullW * kw;
  const h = fullH * kh;
  let cx = p.width / 2 + (c.x * p.width) / 2 + ((crop.left - crop.right) / 2) * fullW;
  let cy = p.height / 2 + (c.y * p.height) / 2 + ((crop.top - crop.bottom) / 2) * fullH;
  if (c.reframe) {
    const [rx, ry] = reframeCenter(c.reframe, sourceTime(c, t));
    // El recorrido está en fracción del original: se pasa a fracción de la parte recortada.
    const fx = (rx - crop.left) / kw;
    const fy = (ry - crop.top) / kh;
    // La persona va al centro; «Horizontal» y «Vertical» sirven para corregirlo a mano.
    // Sin pasarse del borde: el cuadro siempre queda cubierto.
    const limit = (center: number, size: number, frame: number) =>
      size >= frame ? Math.min(size / 2, Math.max(frame - size / 2, center)) : frame / 2;
    cx = limit(p.width / 2 + (c.x * p.width) / 2 + (0.5 - fx) * w, w, p.width);
    cy = limit(p.height / 2 + (c.y * p.height) / 2 + (0.5 - fy) * h, h, p.height);
  }
  const [offX, offY, grow, alpha] = enterState(c, t, { cx, cy, w, h }, p);
  cx += offX;
  cy += offY;
  const side = Math.min(w, h);
  const radius = (side / 2) * Math.min(1, Math.max(0, c.corner ?? 0));
  const clipped = !!c.crop || radius > 0;
  const shadow = Math.min(1, Math.max(0, c.shadow ?? 0));
  const border = Math.max(0, c.borderWidth ?? 0) * side;

  /** Pinta la parte visible (recortada y con su forma) con su centro en el origen. */
  const paint = (g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) => {
    g.filter = `brightness(${c.brightness}) contrast(${c.contrast}) saturate(${c.saturation})`;
    if (clipped) {
      shapePath(g, w, h, radius);
      g.clip();
    }
    // Se dibuja el original entero, corrido para que la parte recortada caiga en el recuadro.
    const dx = -w / 2 - crop.left * fullW;
    const dy = -h / 2 - crop.top * fullH;
    if (src instanceof HTMLVideoElement || src instanceof HTMLImageElement) g.drawImage(src, dx, dy, fullW, fullH);
    else src.draw(g, dx, dy, fullW, fullH);
  };

  ctx.save();
  ctx.globalAlpha = c.opacity * fadeFactor(c, t) * alpha;
  ctx.translate(cx, cy);
  if (c.rotation) ctx.rotate((c.rotation * Math.PI) / 180);
  if (grow !== 1) ctx.scale(grow, grow);
  if (shadow > 0) {
    // La sombra sigue la silueta de lo que se dibuja (también la transparencia de un PNG).
    ctx.shadowColor = `rgba(0, 0, 0, ${0.25 + 0.5 * shadow})`;
    ctx.shadowBlur = side * 0.12 * shadow * grow;
    ctx.shadowOffsetY = side * 0.03 * shadow * grow;
  }
  if (shadow > 0 && clipped) {
    // El recorte cortaría también la sombra: la imagen se arma aparte y se pega con su sombra.
    const layer = scratch(Math.ceil(w), Math.ceil(h));
    const g = layer.getContext("2d")!;
    g.save();
    g.clearRect(0, 0, layer.width, layer.height);
    g.translate(w / 2, h / 2);
    paint(g);
    g.restore();
    ctx.drawImage(layer, 0, 0, w, h, -w / 2, -h / 2, w, h);
  } else {
    ctx.save();
    paint(ctx);
    ctx.restore();
  }
  if (border > 0) {
    ctx.shadowColor = "transparent";
    ctx.lineWidth = border;
    ctx.strokeStyle = c.borderColor ?? "#ffffff";
    // Por dentro del contorno, para que el borde no agrande la imagen.
    shapePath(ctx, w - border, h - border, Math.max(0, radius - border / 2));
    ctx.stroke();
  }
  ctx.restore();
  return { x: cx - (w * grow) / 2, y: cy - (h * grow) / 2, w: w * grow, h: h * grow };
}

function shapePath(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number, radius: number) {
  g.beginPath();
  if (radius > 0) g.roundRect(-w / 2, -h / 2, w, h, radius);
  else g.rect(-w / 2, -h / 2, w, h);
}

let scratchCanvas: OffscreenCanvas | null = null;

/** Lienzo auxiliar reutilizado entre fotogramas; solo crece. */
function scratch(w: number, h: number): OffscreenCanvas {
  if (!scratchCanvas) scratchCanvas = new OffscreenCanvas(w, h);
  if (scratchCanvas.width < w) scratchCanvas.width = w;
  if (scratchCanvas.height < h) scratchCanvas.height = h;
  return scratchCanvas;
}

/** Duración de la animación de entrada (s). */
export const ENTER_TIME = 0.5;

/**
 * Estado de la animación de entrada en t: desplazamiento (x, y), escala y opacidad. Las que entran
 * por un lado empiezan justo fuera del cuadro.
 */
function enterState(c: MediaClip, t: number, b: { cx: number; cy: number; w: number; h: number }, p: Project): [number, number, number, number] {
  const k = Math.min(1, Math.max(0, (t - c.start) / Math.min(ENTER_TIME, c.duration / 2)));
  if (!c.enter || k >= 1) return [0, 0, 1, 1];
  const out = 1 - (1 - k) ** 3;
  switch (c.enter) {
    case "grow":
      return [0, 0, 0.3 + 0.7 * out, out];
    case "pop": {
      // Se pasa un poco de tamaño y vuelve, como un rebote.
      const back = 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
      return [0, 0, Math.max(0.01, back), Math.min(1, k * 3)];
    }
    case "left":
      return [-(1 - out) * (b.cx + b.w / 2), 0, 1, 1];
    case "right":
      return [(1 - out) * (p.width - b.cx + b.w / 2), 0, 1, 1];
    case "up":
      return [0, (1 - out) * (p.height - b.cy + b.h / 2), 1, 1];
  }
}

const NO_CROP: Crop = { left: 0, top: 0, right: 0, bottom: 0 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Parte cada renglón en líneas que caben en maxWidth; una palabra más larga que el ancho queda sola. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

const requested = new Set<string>();

/** Si la fuente aún no está cargada, la pide; el siguiente fotograma ya la usa. */
function ensureFont(font: string, sample: string) {
  if (typeof document === "undefined" || !document.fonts || requested.has(font)) return;
  if (document.fonts.check(font, sample)) return;
  requested.add(font);
  void document.fonts.load(font, sample).finally(() => requested.delete(font));
}

function boxPath(ctx: CanvasRenderingContext2D, r: Rect, radius: number) {
  ctx.beginPath();
  const rr = Math.min(r.w, r.h) / 2 * Math.min(1, Math.max(0, radius));
  if (rr > 0 && ctx.roundRect) ctx.roundRect(r.x, r.y, r.w, r.h, rr);
  else ctx.rect(r.x, r.y, r.w, r.h);
}

/** Dibuja un texto (o subtítulo); se usa también para las miniaturas de estilos. */
export function drawText(ctx: CanvasRenderingContext2D, p: Pick<Project, "width" | "height">, c: TextClip, t: number): Rect {
  ctx.save();
  ctx.globalAlpha = fadeFactor(c, t) * c.opacity;
  const text = applyCase(c.text, c.textCase);
  const font = cssFont(c);
  ensureFont(font, text || "Aa");
  ctx.font = font;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const spacing = c.letterSpacing * c.fontSize;
  const spaced = "letterSpacing" in ctx;
  if (spaced) ctx.letterSpacing = `${spacing}px`;
  // El espaciado se suma también tras la última letra; se descuenta para que el renglón quede centrado.
  const measure = (l: string) => Math.max(0, ctx.measureText(l).width - (spaced && l ? spacing : 0));
  const margin = Math.min(p.width, p.height) * 0.05;
  // El texto salta de línea antes de salirse del encuadre (clave en formato vertical).
  const lines = wrap(ctx, text, p.width - margin * 2);
  const widths = lines.map(measure);
  const lineHeight = c.fontSize * c.lineHeight;
  const padX = c.fontSize * c.bgPadding;
  const padY = padX / 2;
  const blockH = lineHeight * lines.length + padY * 2;
  const width = Math.max(0, ...widths);
  const cx = Math.min(Math.max(p.width / 2 + (c.x * p.width) / 2, margin + width / 2), p.width - margin - width / 2);
  // El bloque entero se mantiene dentro del cuadro aunque tenga varias líneas.
  const wantedCy = p.height / 2 + (c.y * p.height) / 2;
  const cy = Math.min(Math.max(wantedCy, margin + blockH / 2), p.height - margin - blockH / 2);
  const box: Rect = { x: cx - width / 2 - padX, y: cy - blockH / 2, w: width + padX * 2, h: blockH };

  ctx.translate(cx, cy);
  if (c.rotation) ctx.rotate((c.rotation * Math.PI) / 180);
  const top = -blockH / 2 + padY + lineHeight / 2;
  const lineX = (w: number) => (c.align === "left" ? -width / 2 : c.align === "right" ? width / 2 - w : -w / 2);

  if (!isClear(c.background)) {
    ctx.fillStyle = c.background;
    if (c.bgShape === "lines") {
      lines.forEach((l, i) => {
        if (!l) return;
        boxPath(ctx, { x: lineX(widths[i]) - padX, y: top + i * lineHeight - lineHeight / 2 - padY / 2, w: widths[i] + padX * 2, h: lineHeight + padY }, c.bgRadius);
        ctx.fill();
      });
    } else {
      boxPath(ctx, { x: -width / 2 - padX, y: -blockH / 2, w: width + padX * 2, h: blockH }, c.bgRadius);
      ctx.fill();
    }
  }

  let fill: string | CanvasGradient = c.color;
  if (c.gradient) {
    const g = ctx.createLinearGradient(0, top - c.fontSize / 2, 0, top + (lines.length - 1) * lineHeight + c.fontSize / 2);
    g.addColorStop(0, c.color);
    g.addColorStop(1, c.gradient);
    fill = g;
  }
  const shadow = !isClear(c.shadowColor);
  const setShadow = (on: boolean) => {
    ctx.shadowColor = on ? c.shadowColor : "transparent";
    ctx.shadowBlur = on ? c.shadowBlur * c.fontSize : 0;
    ctx.shadowOffsetX = on ? c.shadowX * c.fontSize : 0;
    ctx.shadowOffsetY = on ? c.shadowY * c.fontSize : 0;
  };
  const decorate = (x: number, y: number, w: number) => {
    if (c.decoration === "none" || !w) return;
    const h = Math.max(1, c.fontSize * 0.06);
    ctx.fillRect(x, y + (c.decoration === "underline" ? c.fontSize * 0.42 : 0) - h / 2, w, h);
  };
  const stroke = c.strokeWidth > 0;
  if (stroke) {
    // El contorno va debajo del relleno, así solo se ve la mitad exterior.
    setShadow(shadow);
    ctx.strokeStyle = c.strokeColor;
    ctx.lineWidth = c.strokeWidth * c.fontSize * 2;
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    lines.forEach((l, i) => ctx.strokeText(l, lineX(widths[i]), top + i * lineHeight));
  }
  setShadow(shadow && !stroke);
  ctx.fillStyle = fill;
  lines.forEach((l, i) => {
    const x = lineX(widths[i]);
    const y = top + i * lineHeight;
    ctx.fillText(l, x, y);
    decorate(x, y, widths[i]);
  });
  ctx.restore();
  return box;
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  p: Project,
  t: number,
  sourceFor: (c: MediaClip) => FrameSource | null,
  /** Recibe el recuadro de cada clip dibujado (coordenadas del proyecto, sin el giro), para poder tocarlo. */
  onBox?: (c: Clip, box: Rect) => void,
) {
  ctx.save();
  ctx.fillStyle = p.background;
  ctx.fillRect(0, 0, p.width, p.height);
  for (const c of visibleClips(p, t)) {
    if (c.type === "text") onBox?.(c, drawText(ctx, p, c, t));
    else {
      const src = sourceFor(c);
      const box = src && drawMedia(ctx, p, c, src, t);
      if (box) onBox?.(c, box);
    }
  }
  ctx.restore();
}
