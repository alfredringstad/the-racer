// The Kaktusplanteringen (Karl Johans park): a half-moon flowerbed of succulents, drawn as a top-down sprite. After the city's aerial
// photo: a rounded bed with an ochre arabesque on a pale centre, five rosettes of houseleeks and a dark edge, inside a horseshoe border
// of low plants and agaves. The bed is flat on its north side and round to the south, as the OSM outline is.
import { Img } from './png';
import { PALETTE as P } from '../../src/game/palette';
import { BED } from '../../src/game/kaktusbed';

/** Deterministic noise in 0..1 from two integers. */
function noise(x: number, y: number, seed = 0): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const pick = <T>(list: readonly T[], r: number): T => list[Math.min(list.length - 1, Math.floor(r * list.length))];

export type Plant = 'agave' | 'agaveGreen' | 'barrelYellow' | 'barrelPink' | 'rosette' | 'rosetteLilac' | 'houseleek' | 'sprout';
export const PLANTS: readonly Plant[] = ['agave', 'agaveGreen', 'barrelYellow', 'barrelPink', 'rosette', 'rosetteLilac', 'houseleek', 'sprout'];
export const PLANT_SIZE = 13;

/** One plant centred on (cx, cy). */
export function drawPlant(img: Img, cx: number, cy: number, kind: Plant, size = 1) {
  switch (kind) {
    case 'agave':
    case 'agaveGreen': {
      const body = kind === 'agave' ? P.cactusBlue : P.awningGreen;
      const light = kind === 'agave' ? P.cactusBlueLight : P.cactusLime;
      // Eight spiky leaves radiating from a dark heart.
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + 0.2;
        for (let r = 1; r <= 5.2 * size; r += 0.5) img.set(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), r > 4 * size ? light : body);
      }
      img.rect(cx - 1, cy - 1, 3, 3, P.cactusDark);
      img.set(cx, cy, body);
      break;
    }
    case 'barrelYellow':
    case 'barrelPink': {
      const flower = kind === 'barrelYellow' ? P.gold : P.cactusPink;
      for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
        const d = x * x + y * y;
        if (d > 10) continue;
        img.set(cx + x, cy + y, d > 7 ? P.cactusDark : (x + y) % 2 ? P.awningGreen : P.cactusSage);
      }
      // Ribs and spines, and a crown of flowers on top.
      for (const [x, y] of [[0, -3], [3, 0], [0, 3], [-3, 0]]) img.set(cx + x, cy + y, P.cactusLime);
      img.rect(cx - 1, cy - 1, 3, 3, flower);
      img.set(cx, cy, P.uiText);
      break;
    }
    case 'rosette':
    case 'rosetteLilac': {
      const petals = kind === 'rosette' ? [P.cactusSage, P.cactusLime] : [P.cactusLilac, P.cactusBlueLight];
      for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
        const d = Math.hypot(x, y);
        if (d > 3.4) continue;
        img.set(cx + x, cy + y, d > 2.6 ? P.cactusDark : (Math.round(Math.atan2(y, x) * 2.5) + Math.round(d)) % 2 ? petals[0] : petals[1]);
      }
      img.set(cx, cy, P.cactusDark);
      break;
    }
    case 'houseleek': {
      // A houseleek (Sempervivum) in flower: green rosette with a yellow centre.
      for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
        const d = Math.hypot(x, y);
        if (d > 3.4) continue;
        img.set(cx + x, cy + y, d > 2.4 ? P.cactusDark : d > 1.4 ? P.awningGreen : P.gold);
      }
      img.set(cx, cy, P.uiText);
      break;
    }
    case 'sprout':
      img.rect(cx - 1, cy - 1, 3, 3, P.cactusLime);
      img.set(cx, cy - 2, P.cactusSage);
      img.set(cx, cy + 2, P.cactusSage);
      img.set(cx - 2, cy, P.cactusSage);
      img.set(cx + 2, cy, P.cactusSage);
      break;
  }
}

/** All the plants in a row, for reuse (and for repainting them in Aseprite). */
export function drawCacti(): Img {
  const img = new Img(PLANT_SIZE * PLANTS.length, PLANT_SIZE);
  PLANTS.forEach((k, i) => drawPlant(img, i * PLANT_SIZE + 6, 6, k));
  return img;
}

// --- the bed

const BED_W = BED.width;
const BED_H = BED.height;
/** Where the bed's flat north edge meets its centre line, in sprite px (the game anchors the bed there). */
const BED_ANCHOR = { x: BED.anchorX, y: BED.anchorY };

const A = 50; // half width of the central bed
const B = 58; // depth of the central bed (south of the flat edge)
const POW = 2.3; // a little squarer than an ellipse, like the real bed
const GAP = 3; // lawn between the bed and the horseshoe border
const BAND = 7; // width of the border

/** 0 at the centre of the bed's half-moon, 1 on its edge, scaled by `grow` px (for the border). */
function bedField(x: number, y: number, grow = 0): number {
  const dx = Math.abs(x - BED_ANCHOR.x) / (A + grow);
  const dy = (y - BED_ANCHOR.y) / (B + grow);
  return Math.pow(dx, POW) + Math.pow(Math.max(dy, 0), POW);
}

function bezier(img: Img, pts: [number, number][], colour: number, mirrored = true) {
  const [p0, p1, p2, p3] = pts;
  for (let t = 0; t <= 1; t += 0.01) {
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    for (const sx of mirrored ? [1, -1] : [1]) img.rect(Math.round(BED_ANCHOR.x + sx * x), Math.round(BED_ANCHOR.y + y), 2, 2, colour);
  }
}

function rosette(img: Img, cx: number, cy: number, seed: number) {
  const R = 7;
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
    const d = Math.hypot(x, y);
    if (d > R + 0.3) continue;
    const ang = Math.atan2(y, x);
    let c: number = P.cactusSage;
    if (d > R - 1) c = P.cactusDark;
    else if (d > 4.2) c = Math.round(ang * 4.5 + d) % 2 ? P.cactusLime : P.awningGreen;
    else if (d > 2.3) c = Math.round(ang * 3.5) % 2 ? P.cactusOchre : P.gold;
    else c = d > 1 ? P.gold : P.uiText;
    img.set(cx + x, cy + y, c);
  }
  void seed;
}

export function drawKaktusBed(): Img {
  const img = new Img(BED_W, BED_H);
  const cx = BED_ANCHOR.x;
  const top = BED_ANCHOR.y;

  // The central bed: sage base, speckled with other succulents, a dark edge.
  const SPECKS = [P.cactusSage, P.cactusSage, P.cactusSage, P.cactusSage, P.cactusSage, P.awningGreen, P.awningGreen, P.cactusLilac, P.cactusBlue, P.cactusOchre];
  for (let y = top; y < BED_H; y++) for (let x = 0; x < BED_W; x++) {
    const f = bedField(x, y);
    if (f > 1) continue;
    const edge = bedField(x, y) > Math.pow(1 - 3 / A, POW) ? 1 : 0;
    const n = noise(x, y, 1);
    img.set(x, y, edge ? (n < 0.25 ? P.cactusSage : P.cactusDark) : pick(SPECKS, n));
  }

  // The pale lime centre, with a lighter fleck here and there.
  for (let y = top; y < BED_H; y++) for (let x = 0; x < BED_W; x++) {
    const dx = (x - cx) / 17;
    const dy = (y - (top + 28)) / 14;
    if (dx * dx + dy * dy > 1 || bedField(x, y) > 1) continue;
    img.set(x, y, noise(x, y, 2) < 0.2 ? P.cactusSage : P.cactusLime);
  }

  // The arabesque in ochre with a rust shadow, mirrored left and right.
  const scrolls: [number, number][][] = [
    [[-2, 22], [-10, 12], [-24, 14], [-26, 26]],
    [[-26, 26], [-28, 35], [-18, 40], [-12, 33]],
    [[-3, 36], [-8, 42], [-14, 48], [-26, 43]],
    [[-35, 22], [-42, 28], [-40, 38], [-35, 44]],
  ];
  for (const c of scrolls) {
    bezier(img, c.map(([x, y]) => [x, y + 1] as [number, number]), P.cactusRust);
    bezier(img, c, P.cactusOchre);
  }
  // A small heart in the middle of the pale centre.
  img.pattern(cx - 3, top + 25, ['.rr.rr.', 'rppprpr', 'rpppppr', '.rpppr.', '..rpr..', '...r...'], { r: P.cactusRust, p: P.cactusPink });

  // Five rosettes of houseleeks.
  for (const [dx, y] of [[0, 52], [-28, 41], [28, 41], [-40, 16], [40, 16]]) rosette(img, cx + dx, top + y - 4, dx);

  // A few barrel cacti and houseleeks poking out of the speckle.
  const spots: [number, number, Plant][] = [[-16, 50, 'barrelPink'], [17, 50, 'barrelYellow'], [-8, 12, 'houseleek'], [9, 12, 'houseleek'], [-20, 30, 'sprout'], [21, 30, 'sprout']];
  for (const [dx, y, k] of spots) drawPlant(img, cx + dx, top + y, k);

  // The horseshoe: a dark green band of low plants round the south of the bed, with agaves at intervals.
  const PLANTS_IN_BAND = [P.cactusLilac, P.cactusLilac, P.cactusOchre, P.cactusSage, P.awningGreen, P.cactusRust, P.cactusBlue, P.cactusLime];
  for (let y = top - 2; y < BED_H; y++) for (let x = 0; x < BED_W; x++) {
    const inner = bedField(x, y, GAP);
    const outer = bedField(x, y, GAP + BAND);
    if (inner <= 1 || outer > 1) continue;
    img.set(x, y, noise(x, y, 3) < 0.35 ? P.cactusDark : pick(PLANTS_IN_BAND, noise(x, y, 4)));
  }
  // Agaves and barrel cacti along the middle of the band, evenly spaced by arc length.
  const mid = GAP + BAND / 2;
  const pts: { x: number; y: number }[] = [];
  for (let a = 0; a <= Math.PI; a += 0.01) {
    const x = cx + Math.cos(a) * (A + mid);
    const y = top + Math.sin(a) * (B + mid);
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) >= 21) pts.push({ x, y });
  }
  pts.forEach((q, i) => {
    const kind: Plant = i % 3 === 0 ? 'agave' : i % 3 === 1 ? 'barrelYellow' : 'agaveGreen';
    drawPlant(img, Math.round(q.x), Math.round(q.y), kind, kind.startsWith('agave') ? 1.5 : 1); // agaves stand out of the band, like in the photo
  });
  return img;
}
