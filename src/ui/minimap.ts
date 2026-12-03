import * as L from '../sim/layout';
import type { World } from '../sim/world';
import type { Camera } from '../render/camera';
import { TEAM_COLORS } from '../render/renderer';

/** logical size (stage px) */
const MW = 300;
const MH = 66;
/** world y range shown (islands + lane; the sky is left out) */
const Y0 = 130;
const Y1 = 590;
const sx = MW / L.W;
const sy = MH / (Y1 - Y0);

/**
 * Touch layout only: a strip of the whole battlefield with units as dots and the current
 * view as a frame. Tap or drag on it to look there.
 */
export class Minimap {
  private c: CanvasRenderingContext2D;

  constructor(readonly el: HTMLCanvasElement, private cam: Camera) {
    el.width = MW * 2;
    el.height = MH * 2;
    this.c = el.getContext('2d')!;
    const go = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const wx = ((e.clientX - r.left) / r.width) * L.W;
      const wy = Y0 + ((e.clientY - r.top) / r.height) * (Y1 - Y0);
      cam.lookAt(wx, wy, cam.vw / 2, cam.vh / 2);
    };
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture?.(e.pointerId);
      go(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.buttons || e.pointerType === 'touch') if (el.hasPointerCapture?.(e.pointerId)) go(e);
    });
  }

  draw(w: World, humanId: number) {
    const c = this.c;
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, MW, MH);
    c.fillStyle = 'rgba(11,16,32,0.82)';
    c.fillRect(0, 0, MW, MH);
    const X = (x: number) => x * sx;
    const Y = (y: number) => (y - Y0) * sy;
    // lane
    c.fillStyle = 'rgba(120,190,255,0.25)';
    c.fillRect(X(L.CORE_X[0]), Y(L.LANE_Y - L.LANE_HALF), X(L.CORE_X[1] - L.CORE_X[0]), (L.LANE_HALF * 2) * sy);
    // grids
    for (const p of w.players) {
      const g = L.gridRect(p.team, p.slot);
      c.strokeStyle = TEAM_COLORS[p.team];
      c.globalAlpha = p.id === humanId ? 1 : 0.5;
      c.lineWidth = 1;
      c.strokeRect(X(g.x) + 0.5, Y(g.y) + 0.5, g.w * sx, g.h * sy);
    }
    c.globalAlpha = 1;
    for (const b of w.buildings) {
      if (!b.alive) continue;
      c.fillStyle = TEAM_COLORS[b.team];
      c.globalAlpha = 0.55;
      c.fillRect(X(b.x) - 3, Y(b.y) - 2, 6, 4);
    }
    c.globalAlpha = 1;
    // cores
    for (const core of w.cores) {
      c.fillStyle = core.alive ? TEAM_COLORS[core.team] : '#555';
      c.beginPath();
      c.arc(X(core.x), Y(core.y), 5, 0, Math.PI * 2);
      c.fill();
    }
    // units
    for (const u of w.units) {
      c.fillStyle = TEAM_COLORS[u.team];
      c.fillRect(X(u.x) - 1.5, Y(u.y) - 1.5, 3, 3);
    }
    // current view
    const cam = this.cam;
    const vx = X(cam.x);
    const vy = Math.max(0, Y(cam.y));
    const vw = cam.ww * sx;
    const vh = Math.min(MH, Y(cam.y + cam.wh)) - vy;
    c.strokeStyle = '#ffffff';
    c.lineWidth = 1.5;
    c.strokeRect(vx + 0.75, vy + 0.75, vw - 1.5, vh - 1.5);
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.lineWidth = 1;
    c.strokeRect(0.5, 0.5, MW - 1, MH - 1);
  }
}
