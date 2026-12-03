import { NO_OUTLINE, PAL, SPRITES, TEAM_CLOTH } from './sprites';

/** One art pixel = ART game pixels. */
export const ART = 2;

interface Built {
  w: number;
  h: number;
  g: string[][];
}

const built = new Map<string, Built>();

/** Trim empty rows/columns, then add the 1px outline around every outlined pixel. */
function build(name: string): Built {
  let src = SPRITES[name];
  if (!src) throw new Error(`no sprite ${name}`);
  const cols = Math.max(...src.map((r) => r.length));
  src = src.map((r) => r.padEnd(cols, '.'));
  while (src.length && /^\.*$/.test(src[0])) src = src.slice(1);
  while (src.length && /^\.*$/.test(src[src.length - 1])) src = src.slice(0, -1);
  let x0 = 0;
  let x1 = cols - 1;
  while (x0 < x1 && src.every((r) => r[x0] === '.')) x0++;
  while (x1 > x0 && src.every((r) => r[x1] === '.')) x1--;
  src = src.map((r) => r.slice(x0, x1 + 1));
  const h = src.length + 2;
  const w = src[0].length + 2;
  const g: string[][] = [];
  for (let y = 0; y < h; y++) g.push(Array(w).fill('.'));
  for (let y = 0; y < src.length; y++) for (let x = 0; x < src[0].length; x++) g[y + 1][x + 1] = src[y][x];
  const solid = (y: number, x: number) => y >= 0 && y < h && x >= 0 && x < w && g[y][x] !== '.' && g[y][x] !== '0' && !NO_OUTLINE.has(g[y][x]);
  const out = g.map((r) => r.slice());
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (g[y][x] === '.' && (solid(y - 1, x) || solid(y + 1, x) || solid(y, x - 1) || solid(y, x + 1))) out[y][x] = '0';
  return { w, h, g: out };
}

function get(name: string): Built {
  let b = built.get(name);
  if (!b) {
    b = build(name);
    built.set(name, b);
  }
  return b;
}

export function hasSprite(name: string) {
  return name in SPRITES;
}

/** Size in art pixels. */
export function spriteSize(name: string) {
  const b = get(name);
  return { w: b.w, h: b.h };
}

export type Variant = 'normal' | 'echo' | 'flash';

function hex(c: string) {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a: string, b: string, k: number) {
  const x = hex(a);
  const y = hex(b);
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(',')})`;
}

const canvases = new Map<string, HTMLCanvasElement>();

/** A canvas holding the sprite at 1 art px per canvas px, team cloth applied, optionally mirrored. */
export function spriteCanvas(name: string, team: number, flip: boolean, variant: Variant = 'normal'): HTMLCanvasElement {
  const key = `${name}|${team}|${flip ? 1 : 0}|${variant}`;
  let cv = canvases.get(key);
  if (cv) return cv;
  const b = get(name);
  cv = document.createElement('canvas');
  cv.width = b.w;
  cv.height = b.h;
  const c = cv.getContext('2d')!;
  const cloth = TEAM_CLOTH[team] ?? TEAM_CLOTH[0];
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++) {
      const ch = b.g[y][flip ? b.w - 1 - x : x];
      if (ch === '.') continue;
      let col = ch === 'T' || ch === 'U' || ch === 'W' ? cloth[ch] : PAL[ch];
      if (!col) continue;
      if (variant === 'echo') col = ch === '0' ? '#1d3a3a' : mix(col, '#a8ffe0', 0.65);
      else if (variant === 'flash') col = ch === '0' ? '#140f1c' : '#ffffff';
      c.fillStyle = col;
      c.fillRect(x, y, 1, 1);
    }
  canvases.set(key, cv);
  return cv;
}

/**
 * Draw a sprite in game coordinates, centred on (cx, cy), at ART game px per art px.
 * Positions snap to the art grid so every sprite shares one pixel grid.
 */
export function drawSprite(c: CanvasRenderingContext2D, name: string, cx: number, cy: number, team: number, flip: boolean, variant: Variant = 'normal') {
  const b = get(name);
  const w = b.w * ART;
  const h = b.h * ART;
  const x = Math.round((cx - w / 2) / ART) * ART;
  const y = Math.round((cy - h / 2) / ART) * ART;
  c.imageSmoothingEnabled = false;
  c.drawImage(spriteCanvas(name, team, flip, variant), x, y, w, h);
}

/** Same, anchored at the bottom centre (feet / foundations). */
export function drawSpriteFeet(c: CanvasRenderingContext2D, name: string, cx: number, by: number, team: number, flip: boolean, variant: Variant = 'normal') {
  drawSprite(c, name, cx, by - (get(name).h * ART) / 2, team, flip, variant);
}

/**
 * HUD icon: draw the sprite into a small canvas at the largest whole scale that fits (box in canvas px),
 * centred. Resets the transform.
 */
export function drawSpriteIcon(c: CanvasRenderingContext2D, name: string, boxW: number, boxH: number, team: number, flip: boolean, maxScale = 4) {
  const b = get(name);
  const s = Math.max(1, Math.min(maxScale, Math.floor(Math.min(boxW / b.w, boxH / b.h))));
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.imageSmoothingEnabled = false;
  const w = b.w * s;
  const h = b.h * s;
  c.drawImage(spriteCanvas(name, team, flip), Math.floor((boxW - w) / 2), Math.floor((boxH - h) / 2), w, h);
}
