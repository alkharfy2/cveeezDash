import type { PDFPageProxy } from 'pdfjs-dist';
import { glyphSegments, inkOutside, type GlyphSegment } from './pdf-glyph-path';
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type Point = [number, number];

/** pdf.js 5.4 compiles `re` into DrawOPS moveTo/lineTo/closePath in constructPath.
 * Accept exactly one rectangle, not its bounding box: multiple subpaths (including
 * even-odd holes), curves and arbitrary polygons cannot safely be approximated.
 * Text under those clips fails closed until restore. Non-clipping decoration is fine.
 */
function rectanglePath(data: ArrayLike<number> | null): Point[] | null {
  if (!data) return null;
  const points: Point[] = [];
  let closed = false;
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if ((op === 0 && !points.length) || (op === 1 && points.length && !closed)) {
      points.push([data[i++], data[i++]]);
    } else if (op === 3 && points.length && !closed) closed = true;
    else return null;
  }
  if (points.length === 5 && points[4].every((v, i) => v === points[0][i])) points.pop();
  if (points.length !== 4 || !points.flat().every(Number.isFinite)) return null;
  const [a, b, c, d] = points;
  const horizontalFirst = a[1] === b[1] && b[0] === c[0] && c[1] === d[1] && d[0] === a[0];
  const verticalFirst = a[0] === b[0] && b[1] === c[1] && c[0] === d[0] && d[1] === a[1];
  return horizontalFirst || verticalFirst ? points : null;
}

/** Each transformed rectangle is a convex quadrilateral. Keep all nested clips,
 * so testing every polygon is their exact intersection, even for rotated/skewed CTMs.
 * Half a PDF point allows metric/coordinate rounding, as in the page bounds gate.
 */
function inside(point: Point, polygon: Point[]): boolean {
  const area = polygon.reduce((sum, a, i) => { const b = polygon[(i + 1) % polygon.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0);
  if (Math.abs(area) < 1e-8) return false;
  return polygon.every((a, i) => {
    const b = polygon[(i + 1) % polygon.length], dx = b[0] - a[0], dy = b[1] - a[1];
    const cross = dx * (point[1] - a[1]) - dy * (point[0] - a[0]);
    return Math.sign(area) * cross >= -0.5 * Math.hypot(dx, dy);
  });
}

/** Text content extraction ignores CSS clips. Inspect every glyph in the public
 * operator stream too, including runs pdf.js discards as entirely off-page.
 * Check actual glyph ink against clips, not a font-wide metric box. For missing
 * outlines, check origins and horizontal advances; page text-content geometry is
 * independently checked by pdf-gate. No customer glyphs/coordinates reach logs.
 */
export async function inspectTextGeometry(page: PDFPageProxy, pdfjs: PdfJs): Promise<'clipped' | 'non_painting' | null> {
  const ops = await page.getOperatorList(), O = pdfjs.OPS, U = pdfjs.Util;
  const viewport = page.getViewport({ scale: 1 }), identity = () => [1, 0, 0, 1, 0, 0];
  let state = { ctm: identity(), tm: identity(), line: identity(), size: 12, hScale: 1,
    charSpace: 0, wordSpace: 0, leading: 0, rise: 0, fontId: '', renderMode: 0, fillAlpha: 1, strokeAlpha: 1,
    clips: [] as Point[][], unknownClip: false };
  const stack: typeof state[] = [];
  let pendingClip = false;
  const outlines = new Map<string, GlyphSegment[] | null>();
  const pageBounds: Point[] = [[0, 0], [viewport.width, 0], [viewport.width, viewport.height], [0, viewport.height]];
  const matrixArgs = (args: unknown[]) => Array.from((args.length === 1 ? args[0] : args) as ArrayLike<number>);
  const transformPoints = (points: Point[]) => {
    const m = U.transform(viewport.transform, state.ctm);
    return points.map(([x, y]): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  };
  const move = (x: number, y: number) => { state.line = U.transform(state.line, [1, 0, 0, 1, x, y]); state.tm = [...state.line]; };
  const outside = (point: Point) => !point.every(Number.isFinite) || point[0] < -0.5 || point[1] < -0.5
    || point[0] > viewport.width + 0.5 || point[1] > viewport.height + 0.5 || state.clips.some(p => !inside(point, p));
  for (let i = 0; i < ops.fnArray.length; i++) {
    const op = ops.fnArray[i], args = (ops.argsArray[i] ?? []) as unknown[];
    if (op === O.save || op === O.paintFormXObjectBegin) {
      stack.push(structuredClone(state));
      if (op === O.paintFormXObjectBegin) {
        if (args[0]) state.ctm = U.transform(state.ctm, Array.from(args[0] as ArrayLike<number>));
        if (args[1]) {
          const [x0, y0, x1, y1] = Array.from(args[1] as ArrayLike<number>);
          state.clips.push(transformPoints([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]));
        }
      }
    } else if (op === O.restore || op === O.paintFormXObjectEnd) state = stack.pop() ?? state;
    else if (op === O.transform) state.ctm = U.transform(state.ctm, matrixArgs(args));
    else if (op === O.clip || op === O.eoClip) pendingClip = true;
    else if (op === O.constructPath) {
      // In pinned pdf.js 5.4, clip/eoClip precedes constructPath, which includes
      // the consuming operation (usually endPath) and compiled DrawOPS data.
      if (pendingClip) {
        const points = rectanglePath((args[1] as [ArrayLike<number> | null])?.[0]);
        if (points) state.clips.push(transformPoints(points)); else state.unknownClip = true;
      }
      pendingClip = false;
    } else if (op === O.beginText) { state.tm = identity(); state.line = identity(); }
    else if (op === O.setTextMatrix) { state.tm = matrixArgs(args); state.line = [...state.tm]; }
    else if (op === O.moveText || op === O.setLeadingMoveText) {
      if (op === O.setLeadingMoveText) state.leading = -Number(args[1]);
      move(Number(args[0]), Number(args[1]));
    } else if (op === O.nextLine) move(0, -state.leading);
    else if (op === O.setFont) {
      state.size = Number(args[1]);
      state.fontId = String(args[0]);
      const font = page.commonObjs.get(state.fontId) as { vertical?: boolean };
      // Sanad has no vertical fonts; do not approve geometry we cannot model.
      if (font?.vertical) state.unknownClip = true;
    } else if (op === O.setTextRenderingMode) state.renderMode = Number(args[0]);
    else if (op === O.setGState) {
      for (const [key, value] of args[0] as [string, number][]) {
        if (key === 'ca') state.fillAlpha = value;
        if (key === 'CA') state.strokeAlpha = value;
      }
    } else if (op === O.setHScale) state.hScale = Number(args[0]) / 100;
    else if (op === O.setCharSpacing) state.charSpace = Number(args[0]);
    else if (op === O.setWordSpacing) state.wordSpace = Number(args[0]);
    else if (op === O.setLeading) state.leading = Number(args[0]);
    else if (op === O.setTextRise) state.rise = Number(args[0]);
    else if (op === O.showText || op === O.showSpacedText || op === O.nextLineShowText || op === O.nextLineSetSpacingShowText) {
      if (op === O.nextLineShowText || op === O.nextLineSetSpacingShowText) move(0, -state.leading);
      if (op === O.nextLineSetSpacingShowText) { state.wordSpace = Number(args[0]); state.charSpace = Number(args[1]); }
      const glyphs = args[op === O.nextLineSetSpacingShowText ? 2 : 0] as (number | null | { unicode: string; width: number; fontChar: string })[];
      if (!Array.isArray(glyphs)) continue;
      const m = U.transform(viewport.transform, U.transform(state.ctm, state.tm));
      const font = page.commonObjs.get(state.fontId) as { loadedName: string };
      const point = (x: number, y: number): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      let advance = 0;
      for (const glyph of glyphs) {
        if (typeof glyph === 'number') { advance -= glyph / 1000 * state.size; continue; }
        if (!glyph) { advance += state.wordSpace; continue; }
        const width = glyph.width / 1000 * state.size;
        if (glyph.unicode?.trim()) {
          const mode = state.renderMode & 3;
          const fills = (mode === 0 || mode === 2) && state.fillAlpha > 0;
          const strokes = (mode === 1 || mode === 2) && state.strokeAlpha > 0;
          if (!fills && !strokes) return 'non_painting';
          if (state.unknownClip || pendingClip) return 'clipped';
          const x0 = advance * state.hScale, x1 = (advance + width) * state.hScale;
          const pathId = `${font.loadedName}_path_${glyph.fontChar}`;
          if (page.commonObjs.has(pathId)) {
            if (!outlines.has(pathId)) {
              const path = page.commonObjs.get(pathId) as unknown;
              outlines.set(pathId, typeof path === 'string' ? glyphSegments(path) : null);
            }
            const segments = outlines.get(pathId);
            if (!segments) return 'clipped';
            const ink = segments.map(segment => segment.map(([x, y]) =>
              point(x0 + x * state.size * state.hScale, state.rise + y * state.size)));
            if ((!ink.length && [point(x0, state.rise), point(x1, state.rise)].some(outside))
              || ink.flat().some(p => !p.every(Number.isFinite))
              || [pageBounds, ...state.clips].some(clip => inkOutside(ink, clip))) return 'clipped';
          } else if ([point(x0, state.rise), point(x1, state.rise)].some(outside)) return 'clipped';
        }
        advance += width + state.charSpace + (glyph.unicode === ' ' ? state.wordSpace : 0);
      }
      state.tm = U.transform(state.tm, [1, 0, 0, 1, advance * state.hScale, 0]);
    }
  }
  return null;
}
