import * as L from '../sim/layout';

/**
 * View onto the 1280x720 world. Desktop uses the identity view (whole field, z = 1).
 * Touch screens zoom in so tiles and sprites are big enough to read and tap, and the
 * player drags (or pinches) to look around. Coordinates: "view px" are logical stage
 * px of the canvas element; world px are sim coordinates.
 */
export class Camera {
  /** world coordinate at the view's top-left */
  x = 0;
  y = 0;
  /** view px per world px */
  z = 1;
  /** canvas size in view px */
  vw = L.W;
  vh = L.H;
  zMin = 1;
  zMax = 1;
  /** smooth pan target (world top-left), if any */
  private goal: { x: number; y: number } | null = null;

  setView(vw: number, vh: number, zMin: number, zMax: number) {
    this.vw = vw;
    this.vh = vh;
    this.zMin = zMin;
    this.zMax = Math.max(zMin, zMax);
    this.z = Math.min(this.zMax, Math.max(this.zMin, this.z));
    this.clamp();
  }

  /** world size currently visible */
  get ww() {
    return this.vw / this.z;
  }
  get wh() {
    return this.vh / this.z;
  }

  clamp() {
    this.x = Math.min(Math.max(0, this.x), Math.max(0, L.W - this.ww));
    this.y = Math.min(Math.max(0, this.y), Math.max(0, L.H - this.wh));
  }

  toWorld(vx: number, vy: number) {
    return { x: this.x + vx / this.z, y: this.y + vy / this.z };
  }

  /** move the view by a drag of (dx, dy) view px */
  pan(dx: number, dy: number) {
    this.goal = null;
    this.x -= dx / this.z;
    this.y -= dy / this.z;
    this.clamp();
  }

  /** zoom to nz keeping the world point under view point (vx, vy) fixed */
  zoomAt(vx: number, vy: number, nz: number) {
    this.goal = null;
    const p = this.toWorld(vx, vy);
    this.z = Math.min(this.zMax, Math.max(this.zMin, nz));
    this.x = p.x - vx / this.z;
    this.y = p.y - vy / this.z;
    this.clamp();
  }

  /**
   * Place world point (wx, wy) at view point (vx, vy).
   * smooth: glide there over the next frames instead of jumping.
   */
  lookAt(wx: number, wy: number, vx: number, vy: number, smooth = false) {
    const x = wx - vx / this.z;
    const y = wy - vy / this.z;
    if (smooth) {
      this.goal = { x, y };
      return;
    }
    this.goal = null;
    this.x = x;
    this.y = y;
    this.clamp();
  }

  /** is the world rect fully inside the view area between view y top..bottom? */
  shows(r: { x: number; y: number; w: number; h: number }, top = 0, bottom = this.vh) {
    const a = this.toWorld(0, top);
    const b = this.toWorld(this.vw, bottom);
    return r.x >= a.x - 1 && r.x + r.w <= b.x + 1 && r.y >= a.y - 1 && r.y + r.h <= b.y + 1;
  }

  update(dt: number) {
    if (!this.goal) return;
    const k = 1 - Math.exp(-dt * 10);
    this.x += (this.goal.x - this.x) * k;
    this.y += (this.goal.y - this.y) * k;
    const gx = this.goal.x;
    const gy = this.goal.y;
    this.clamp();
    const cx = Math.min(Math.max(0, gx), Math.max(0, L.W - this.ww));
    const cy = Math.min(Math.max(0, gy), Math.max(0, L.H - this.wh));
    if (Math.abs(cx - this.x) < 0.5 && Math.abs(cy - this.y) < 0.5) {
      this.x = cx;
      this.y = cy;
      this.goal = null;
    }
  }

  reset() {
    this.goal = null;
    this.z = 1;
    this.x = 0;
    this.y = 0;
  }
}
