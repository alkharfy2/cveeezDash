type Point = [number, number];
export type GlyphSegment = Point[];

/** pdf.js's disabled-font-face renderer supplies absolute SVG M/L/Q/C/Z paths
 * in em units. Parse data, never execute it. Unknown syntax cannot prove ink fits.
 */
export function glyphSegments(path: string): GlyphSegment[] | null {
  const number = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?\\d*)(?:[eE][-+]?\\d+)?';
  const token = new RegExp(`[MLQCZ]|${number}`, 'g');
  if (path.replace(token, '').replace(/[\s,]/g, '')) return null;
  const tokens = path.match(token) ?? [], segments: GlyphSegment[] = [];
  let current: Point = [0, 0], start: Point = current;
  for (let i = 0; i < tokens.length;) {
    const command = tokens[i++], count = { M: 1, L: 1, Q: 2, C: 3, Z: 0 }[command];
    if (count === undefined) return null;
    const points: Point[] = [];
    for (let j = 0; j < count; j++) {
      const x = Number(tokens[i++]), y = Number(tokens[i++]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      points.push([x, y]);
    }
    if (command === 'M') { current = points[0]; start = current; }
    else if (command === 'Z') { segments.push([current, start]); current = start; }
    else { segments.push([current, ...points]); current = points.at(-1)!; }
  }
  return segments;
}

const evaluate = (values: number[], t: number): number => {
  const remaining = [...values];
  for (let n = remaining.length - 1; n > 0; n--)
    for (let i = 0; i < n; i++) remaining[i] = remaining[i] * (1 - t) + remaining[i + 1] * t;
  return remaining[0];
};

/** Exact minimum of a line/quadratic/cubic Bezier's projection onto a clip edge
 * normal. Testing the control box would reject curves whose ink stays inside.
 */
function minimum(values: number[]): number {
  const at = [0, 1];
  if (values.length === 3) {
    const [p, q, r] = values, divisor = p - 2 * q + r;
    if (divisor) at.push((p - q) / divisor);
  } else if (values.length === 4) {
    const [p, q, r, s] = values;
    const a = -p + 3 * q - 3 * r + s, b = 2 * (p - 2 * q + r), c = q - p;
    if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) at.push(-c / b); }
    else {
      const discriminant = b * b - 4 * a * c;
      if (discriminant >= 0) at.push((-b + Math.sqrt(discriminant)) / (2 * a), (-b - Math.sqrt(discriminant)) / (2 * a));
    }
  }
  return Math.min(...at.filter(t => t >= 0 && t <= 1).map(t => evaluate(values, t)));
}

/** Half a point covers PDF coordinate rounding; it does NOT expand to the font's
 * ascent/descent. Poppins A at 24 pt has ascent 25.2 pt but real ink height 16.848 pt:
 * the civil fixture's page clip starts at y=36; its metric top=32.55, ink top=40.902.
 */
export function inkOutside(segments: GlyphSegment[], polygon: Point[], tolerance = 0.5): boolean {
  const area = polygon.reduce((sum, a, i) => { const b = polygon[(i + 1) % polygon.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0);
  if (Math.abs(area) < 1e-8) return true;
  return polygon.some((a, i) => {
    const b = polygon[(i + 1) % polygon.length], dx = b[0] - a[0], dy = b[1] - a[1], direction = Math.sign(area);
    return segments.some(segment => minimum(segment.map(([x, y]) => direction * (dx * (y - a[1]) - dy * (x - a[0]))))
      < -tolerance * Math.hypot(dx, dy));
  });
}
