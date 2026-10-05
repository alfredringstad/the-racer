import type { Vec } from './geo';

/** Douglas–Peucker: drops points that lie within `tolerance` of the line through their neighbours. Keeps both ends. */
export function simplifyLine(line: Vec[], tolerance: number): Vec[] {
  if (line.length < 3) return line.slice();
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = line[a];
    const dx = line[b][0] - ax;
    const dy = line[b][1] - ay;
    const len = Math.hypot(dx, dy);
    let far = -1;
    let farD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const px = line[i][0] - ax;
      const py = line[i][1] - ay;
      const d = len < 1e-9 ? Math.hypot(px, py) : Math.abs(px * dy - py * dx) / len;
      if (d > farD) [far, farD] = [i, d];
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}
