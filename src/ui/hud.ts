import { cap, strongVs, weakVs } from '../data/damage';
import { CARD_UNLOCK, getCard } from '../data/cards';
import { FACTIONS } from '../data/factions';
import { drawBuildingIcon, drawUnitShape } from '../render/shapes';
import { drawSpriteIcon, hasSprite } from '../render/pixel/atlas';
import { PIXEL_ART } from '../render/pixel/mode';
import { TEAM_COLORS } from '../render/renderer';
import type { BuildingDef } from '../data/types';
import { OVERTIME_AT, TIER_TIMES, INCOME_INTERVAL, MAX_RANK, OVERCLOCK_TIME, RESERVE_CAP, rankMult, type Building, type World } from '../sim/world';

export interface HudHandlers {
  selectBuild(def: BuildingDef | null): void;
  upgrade(): void;
  overclock(): void;
  ability(): void;
  card(idx: number): void;
  /** send units from the unit bar: one type, or all when omitted */
  deploy(unit?: string): void;
  toggleAuto(): void;
  setSpeed(n: number): void;
  togglePause(): void;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function describe(def: BuildingDef): string {
  const lines = [def.desc];
  const atk = def.spawn?.unit.attack ?? def.tower?.attack;
  const u = def.spawn?.unit;
  if (u?.heal) lines.push(`${u.name}: ${Math.round(u.hp)} HP, heals ${u.heal} per second, ${cap(u.armor)} armor${u.flying ? ', flying' : ''}`);
  else if (u) lines.push(`${u.name}: ${Math.round(u.hp)} HP, ${u.dmg} dmg, ${cap(u.attack)} attack / ${cap(u.armor)} armor${u.flying ? ', flying' : ''}`);
  if (def.tower) lines.push(`${def.tower.dmg} dmg, range ${def.tower.range}, ${cap(def.tower.attack)} attack`);
  if (atk && !u?.heal) {
    const s = strongVs(atk).map(cap).join(', ');
    const wk = weakVs(atk).map(cap).join(', ');
    if (s) lines.push(`Strong vs ${s}`);
    if (wk) lines.push(`Weak vs ${wk}`);
  }
  return lines.join('\n');
}

export class Hud {
  private buttons: { def: BuildingDef; el: HTMLButtonElement }[] = [];
  private last = '';

  constructor(private root: HTMLElement, private h: HudHandlers) {
    $('#speed', root).addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b?.dataset.speed) this.h.setSpeed(Number(b.dataset.speed));
    });
    $('#pause-btn', root).addEventListener('click', () => this.h.togglePause());
    $('#sel-upgrade', root).addEventListener('click', () => this.h.upgrade());
    $('#sel-overclock', root).addEventListener('click', () => this.h.overclock());
    $('#ability-btn', root).addEventListener('click', () => this.h.ability());
    $('#deploy-btn', root).addEventListener('click', () => this.h.deploy());
    $('#auto-btn', root).addEventListener('click', () => this.h.toggleAuto());
    $('#unit-chips', root).addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-unit]');
      if (b) this.h.deploy(b.dataset.unit);
    });
  }

  private chipsKey = '';

  /** Unit bar: one chip per unit type waiting (tap to send just that type), a fill meter and Deploy all. */
  private updateUnitBar(w: World, humanId: number) {
    const p = w.players[humanId];
    const counts = new Map<string, { n: number; def: (typeof p.reserve)[number]['unit'] }>();
    for (const r of p.reserve) {
      const c = counts.get(r.unit.id);
      if (c) c.n++;
      else counts.set(r.unit.id, { n: 1, def: r.unit });
    }
    const key = [...counts].map(([id, c]) => `${id}:${c.n}`).join(',');
    if (key !== this.chipsKey) {
      this.chipsKey = key;
      const box = $('#unit-chips', this.root);
      box.replaceChildren(
        ...[...counts].map(([id, c]) => {
          const b = document.createElement('button');
          b.dataset.unit = id;
          b.title = `Send only ${c.def.name}s`;
          const cv = document.createElement('canvas');
          cv.width = 44;
          cv.height = 44;
          const cx = cv.getContext('2d')!;
          if (PIXEL_ART && hasSprite(id)) drawSpriteIcon(cx, id, 44, 44, p.team, p.team === 1);
          else {
            cx.scale(2, 2);
            drawUnitShape(cx, id, 11, 11, Math.min(8, c.def.size * 0.75), TEAM_COLORS[p.team], 1.5, p.team === 0 ? 1 : -1);
          }
          const n = document.createElement('b');
          n.textContent = String(c.n);
          b.append(cv, n);
          return b;
        }),
      );
      if (!counts.size) box.textContent = 'Unit bar empty';
    }
    const used = w.reserveSupply(humanId);
    const full = used >= RESERVE_CAP - 0.5;
    const bar = $('#unitbar', this.root);
    bar.classList.toggle('full', full && !p.autoDeploy);
    bar.classList.toggle('auto', p.autoDeploy);
    const dep = $<HTMLButtonElement>('#deploy-btn', this.root);
    dep.disabled = !p.reserve.length;
    const html = `⚔ Deploy<span class="k"> (D)</span><span class="cnt">${Math.floor(used)}/${RESERVE_CAP}${full && !p.autoDeploy ? ' full' : ''}</span><i style="width:${Math.min(100, (used / RESERVE_CAP) * 100)}%"></i>`;
    if (dep.innerHTML !== html) dep.innerHTML = html;
    $('#auto-btn', this.root).classList.toggle('on', p.autoDeploy);
  }

  private cardButtons: HTMLButtonElement[] = [];

  private setupCards(w: World, humanId: number) {
    const bar = $('#cardbar', this.root);
    bar.innerHTML = '';
    this.cardButtons = w.players[humanId].cards.map((slot, i) => {
      const c = getCard(slot.id);
      const b = document.createElement('button');
      b.title = `${c.name}: ${c.desc}`;
      b.innerHTML = `<span class="k">${'QWE'[i]}</span><span class="ic">${c.icon}</span><span><b>${c.name}</b><span class="st"></span></span>`;
      b.addEventListener('click', () => this.h.card(i));
      bar.appendChild(b);
      return b;
    });
  }

  setup(w: World, humanId: number) {
    this.setupCards(w, humanId);
    const fac = FACTIONS[w.players[humanId].faction];
    const bar = $('#build-buttons', this.root);
    bar.innerHTML = '';
    this.buttons = fac.buildings.map((def, i) => {
      const el = document.createElement('button');
      el.className = `bbtn kind-${def.kind}`;
      el.title = describe(def);
      el.innerHTML = `<span class="hk">${i + 1}</span><span class="tier">T${def.tier}</span>
        <canvas class="icon" width="68" height="52"></canvas>
        <span class="nm">${def.name}</span><span class="cost">${def.cost}g</span><span class="lock"></span>`;
      const cv = el.querySelector('canvas')!;
      const cx = cv.getContext('2d')!;
      if (PIXEL_ART && hasSprite(def.id)) drawSpriteIcon(cx, def.id, 68, 52, w.players[humanId].team, false);
      else {
        cx.scale(2, 2);
        drawBuildingIcon(cx, def, 17, 14, 30, fac.color);
      }
      el.addEventListener('click', () => this.h.selectBuild(def));
      bar.appendChild(el);
      return { def, el };
    });
    $('#mechanic', this.root).textContent = fac.mechanicText;
    $('#ability-btn', this.root).classList.toggle('hidden', fac.mechanic !== 'gale');
    this.last = '';
  }

  update(w: World, humanId: number, buildDef: BuildingDef | null, sel: Building | null, speed: number, paused: boolean, aiming: number | null = null) {
    const p = w.players[humanId];
    this.updateUnitBar(w, humanId);
    const key = [Math.floor(p.gold), Math.floor(w.time * 4), buildDef?.id, sel?.id, sel?.rank, Math.round(sel?.hp ?? 0), speed, paused, aiming, p.cards.map((c) => +c.used).join('')].join('|');
    if (key === this.last) return;
    this.last = key;

    $('#gold', this.root).textContent = String(Math.floor(p.gold));
    const inc = Math.round(w.income(humanId));
    $('#income', this.root).textContent = `+${inc} / ${INCOME_INTERVAL}s${w.comebackMult(p.team) > 1 ? ' (comeback +40%)' : ''}`;
    $('#clock', this.root).textContent = fmtTime(w.time);
    const t2 = TIER_TIMES[2] - w.time;
    const t3 = TIER_TIMES[3] - w.time;
    const ot = w.overtimeMult();
    $('#tier', this.root).textContent =
      t2 > 0 ? `Tier 2 in ${fmtTime(t2)}` : t3 > 0 ? `Tier 3 in ${fmtTime(t3)}` : ot > 1 ? `OVERTIME: damage ×${ot.toFixed(2)}` : `Overtime in ${fmtTime(OVERTIME_AT - w.time)}`;
    for (let t = 0; t < 2; t++) {
      const core = w.cores[t];
      ($(`#core${t} i`, this.root) as HTMLElement).style.width = `${Math.max(0, (core.hp / core.maxHp) * 100)}%`;
      $(`#core${t} b`, this.root).textContent = `${Math.max(0, Math.ceil(core.hp))}`;
    }

    for (const { def, el } of this.buttons) {
      const locked = !w.tierUnlocked(def.tier);
      el.classList.toggle('locked', locked);
      el.classList.toggle('poor', !locked && p.gold < def.cost);
      el.classList.toggle('active', buildDef === def);
      ($('.lock', el) as HTMLElement).textContent = locked ? fmtTime(TIER_TIMES[def.tier] - w.time) : '';
    }

    this.root.querySelectorAll<HTMLButtonElement>('#speed button').forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === speed));
    $('#pause-btn', this.root).textContent = paused ? '▶ Resume' : '❚❚ Pause';
    p.cards.forEach((slot, i) => {
      const b = this.cardButtons[i];
      if (!b) return;
      const locked = w.time < CARD_UNLOCK;
      b.classList.toggle('used', slot.used);
      b.classList.toggle('locked', !slot.used && locked);
      b.classList.toggle('aiming', aiming === i);
      b.querySelector('.st')!.textContent = slot.used
        ? 'used'
        : locked
          ? `ready in ${Math.ceil(CARD_UNLOCK - w.time)}s`
          : aiming === i
            ? 'click to aim · Esc cancels'
            : 'ready';
    });
    if (FACTIONS[p.faction].mechanic === 'gale') {
      const ab = $<HTMLButtonElement>('#ability-btn', this.root);
      ab.disabled = !w.canGale(humanId);
      ab.textContent = p.abilityCd > 0 ? `🌬 Gale in ${Math.ceil(p.abilityCd)}s` : '🌬 Gale (G) — ready';
    }

    const panel = $('#sel-panel', this.root);
    if (!sel || !sel.alive) {
      panel.classList.add('empty');
      $('#sel-title', panel).textContent = buildDef ? `Placing: ${buildDef.name}` : 'Nothing selected';
      $('#sel-info', panel).textContent = buildDef
        ? describe(buildDef)
        : document.body.classList.contains('touch')
          ? 'Pick a building, then tap a tile on your grid twice. Tap your own building to upgrade it. Drag the battlefield or the map strip to look around.'
          : 'Pick a building (1–8), then click a tile on your highlighted grid. Click your own building to upgrade it.';
      ($('#sel-actions', panel) as HTMLElement).style.display = 'none';
      return;
    }
    panel.classList.remove('empty');
    const fac = FACTIONS[p.faction];
    $('#sel-title', panel).textContent = `${sel.def.name} — rank ${sel.rank}/${MAX_RANK}`;
    const info: string[] = [`HP ${Math.ceil(sel.hp)} / ${Math.ceil(sel.maxHp)}`];
    if (sel.def.spawn) info.push(`${sel.def.spawn.count ?? 1}× ${sel.def.spawn.unit.name} every ${sel.def.spawn.interval}s (stats ×${rankMult(sel.rank).toFixed(1)})`);
    if (sel.def.tower) info.push(`${Math.round(sel.def.tower.dmg * rankMult(sel.rank))} dmg, range ${sel.def.tower.range}`);
    if (sel.def.kind === 'econ') info.push(`Adds income each tick`);
    if (sel.ocT > 0) info.push(`OVERCLOCKED ${Math.ceil(sel.ocT)}s`);
    const infoEl = $('#sel-info', panel);
    infoEl.replaceChildren(...info.map((t) => Object.assign(document.createElement('div'), { textContent: t })));
    ($('#sel-actions', panel) as HTMLElement).style.display = '';

    const up = $<HTMLButtonElement>('#sel-upgrade', panel);
    up.style.display = sel.owner === humanId ? '' : 'none';
    if (sel.rank >= MAX_RANK) {
      up.textContent = 'Max rank';
      up.disabled = true;
    } else {
      setLabel(up, 'Upgrade', 'U', `${w.upgradeCost(sel)}g`);
      up.disabled = !w.canUpgrade(humanId, sel);
    }
    const oc = $<HTMLButtonElement>('#sel-overclock', panel);
    const canOcKind = fac.mechanic === 'overclock' && sel.def.kind !== 'tower' && sel.owner === humanId;
    oc.style.display = canOcKind ? '' : 'none';
    if (canOcKind) {
      oc.disabled = !w.canOverclock(humanId, sel);
      if (sel.ocT > 0) oc.textContent = `Overclocked (${Math.ceil(sel.ocT)}s)`;
      else if (sel.ocCd > 0) oc.textContent = `Overclock in ${Math.ceil(sel.ocCd)}s`;
      else setLabel(oc, 'Overclock', 'O', `25% HP, ${OVERCLOCK_TIME}s`);
      oc.title = `Runs 2× faster for ${OVERCLOCK_TIME}s, costs 25% HP`;
    }
  }
}

/** "Name (K) — detail": hotkey and detail sit in spans so the compact/touch layout can hide them */
function setLabel(btn: HTMLElement, name: string, key: string, detail: string) {
  const html = `${name}<span class="k"> (${key})</span><span class="det"> — ${detail}</span>`;
  if (btn.innerHTML !== html) btn.innerHTML = html;
}
