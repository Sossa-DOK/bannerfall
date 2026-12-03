import * as L from '../../sim/layout';
import { ART } from './atlas';

/** Static battlefield art at 640x360 (1 art px = ART game px): sky, floating islands, lightbridge, build tiles. */

const AW = L.W / ART;
const AH = L.H / ART;
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function rnd(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function px(g: CanvasRenderingContext2D, c: string, x: number, y: number, w = 1, h = 1) {
  g.fillStyle = c;
  g.fillRect(x, y, w, h);
}

function sky(g: CanvasRenderingContext2D) {
  const cols = ['#0d152b', '#121d3a', '#18284b', '#1f345d', '#284269'];
  for (let y = 0; y < AH; y++) {
    const t = (y / AH) * (cols.length - 1);
    const i0 = Math.floor(t);
    const f = t - i0;
    // draw the row as runs of equal colour
    let runStart = 0;
    let runCol = '';
    for (let x = 0; x <= AW; x++) {
      const c = x === AW ? '' : f * 16 > BAYER[y & 3][x & 3] ? cols[Math.min(i0 + 1, cols.length - 1)] : cols[i0];
      if (c !== runCol) {
        if (runCol) px(g, runCol, runStart, y, x - runStart, 1);
        runCol = c;
        runStart = x;
      }
    }
  }
  const r = rnd(7);
  for (let s = 0; s < 70; s++) px(g, r() < 0.2 ? '#cfe6ff' : '#5c6f9a', Math.floor(r() * AW), Math.floor(r() * 130));
  // distant shards
  for (let s = 0; s < 9; s++) {
    const sx = Math.floor(r() * AW);
    const sy = 40 + Math.floor(r() * 260);
    const sw = 6 + Math.floor(r() * 16);
    for (let k = 0; k < sw / 2 + 2; k++) {
      const ww = Math.max(1, sw - k * 2);
      px(g, k === 0 ? '#34507a' : '#1a2b4c', Math.floor(sx - ww / 2), sy + k, ww, 1);
    }
  }
}

function island(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, seed: number) {
  const r = rnd(seed);
  const depth: number[] = [];
  let off = 0;
  for (let x = 0; x < w; x++) {
    if (x % 4 === 0) off = Math.floor(r() * 9) - 4;
    const e = Math.min(x, w - 1 - x);
    depth.push(Math.max(0, Math.floor(Math.min(46, e * 0.4) + off)));
  }
  for (let x = 0; x < w; x++)
    for (let y = 0; y < depth[x]; y++) {
      const d = y / Math.max(1, depth[x]);
      px(g, d > 0.7 ? '#140f1c' : d > 0.35 ? '#1c1628' : '#241d31', x0 + x, y0 + h + y);
    }
  const R = 12;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const cx = x < R ? R - x : x >= w - R ? x - (w - 1 - R) : 0;
      const cy = y < R ? R - y : y >= h - R ? y - (h - 1 - R) : 0;
      if (cx * cx + cy * cy > R * R) continue;
      const edge = cx * cx + cy * cy > (R - 1) * (R - 1) || x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const n = r();
      px(g, edge ? '#140f1c' : y < 3 ? '#5d9a5a' : y < 5 ? '#355f45' : y > h - 5 ? '#241d31' : '#342a45', x0 + x, y0 + y);
      if (!edge && y >= 6 && y <= h - 6 && x < w - 2 && n < 0.012) {
        px(g, '#4a3d5e', x0 + x, y0 + y, 2, 1);
        px(g, '#241d31', x0 + x, y0 + y + 1, 2, 1);
      }
    }
  // grass tufts and little crystals
  for (let i = 0; i < 9; i++) {
    const x = x0 + 6 + Math.floor(r() * (w - 12));
    const y = y0 + 10 + Math.floor(r() * (h - 20));
    if (i % 3 === 0) {
      px(g, '#140f1c', x - 1, y - 4, 4, 5);
      px(g, '#7fd8cb', x, y - 3, 1, 3);
      px(g, '#c2f2ff', x, y - 3);
      px(g, '#348c8c', x + 1, y - 2, 1, 2);
    } else {
      px(g, '#5d9a5a', x, y - 2, 1, 2);
      px(g, '#5d9a5a', x + 2, y - 3, 1, 3);
      px(g, '#355f45', x + 1, y - 1);
      px(g, '#355f45', x + 3, y - 1);
    }
  }
}

function bridge(g: CanvasRenderingContext2D) {
  const x0 = L.CORE_X[0] / ART;
  const x1 = L.CORE_X[1] / ART;
  const top = (L.LANE_Y - L.LANE_HALF) / ART;
  const bot = (L.LANE_Y + L.LANE_HALF) / ART;
  const mid = L.LANE_Y / ART;
  for (let y = top; y < bot; y++) {
    if (y === top || y === bot - 1) px(g, '#c2f2ff', x0, y, x1 - x0, 1);
    else if (y === top + 1 || y === bot - 2) px(g, '#4ea6dc', x0, y, x1 - x0, 1);
    else if (y === top + 2 || y === bot - 3) px(g, '#22507e', x0, y, x1 - x0, 1);
    else {
      px(g, '#1d4772', x0, y, x1 - x0, 1);
      for (let x = x0 + ((x0 + y) & 1); x < x1; x += 2) px(g, '#1a3f69', x, y);
    }
  }
  for (let x = x0; x < x1; x += 12) px(g, '#2c6596', x, mid, 6, 1);
  for (let x = x0 + 8; x < x1; x += 24) {
    px(g, '#ffffff', x, top, 2, 1);
    px(g, '#ffffff', x, bot - 1, 2, 1);
  }
}

function tiles(g: CanvasRenderingContext2D, r: L.GridRect) {
  const T = L.TILE / ART;
  const gx = r.x / ART;
  const gy = r.y / ART;
  for (let j = 0; j < r.rows; j++)
    for (let i = 0; i < r.cols; i++) {
      const x = gx + i * T;
      const y = gy + j * T;
      px(g, '#1c1628', x, y, T, T);
      px(g, '#43375a', x + 1, y + 1, T - 2, T - 2);
      px(g, '#57496f', x + 1, y + 1, T - 2, 1);
      px(g, '#57496f', x + 1, y + 1, 1, T - 2);
      px(g, '#2f2641', x + 1, y + T - 2, T - 2, 1);
      px(g, '#2f2641', x + T - 2, y + 1, 1, T - 2);
      px(g, '#3a2f4f', x + 5 + ((i * 7 + j * 3) % 9), y + 6 + ((i * 5 + j) % 8), 2, 1);
    }
}

const cache = new Map<string, HTMLCanvasElement>();

/** Background for a given set of build grids (team, slot), cached. */
export function battlefield(grids: { team: number; slot: number }[]): HTMLCanvasElement {
  const key = grids.map((p) => `${p.team}${p.slot}`).sort().join(',');
  let cv = cache.get(key);
  if (cv) return cv;
  cv = document.createElement('canvas');
  cv.width = AW;
  cv.height = AH;
  const g = cv.getContext('2d')!;
  sky(g);
  island(g, 10, 75, 190, 210, 11);
  island(g, AW - 200, 75, 190, 210, 23);
  bridge(g);
  for (const p of grids) tiles(g, L.gridRect(p.team, p.slot));
  cache.set(key, cv);
  return cv;
}
