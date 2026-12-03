import './style.css';
import { Bot, type Difficulty } from './ai/bot';
import type { BuildingDef, FactionId } from './data/types';
import { CARD_UNLOCK, CARDS_PER_PLAYER, cardOptions, defaultCards, getCard } from './data/cards';
import { FACTIONS } from './data/factions';
import { applyCommand, type Command } from './game/commands';
import { Match, otherFaction, type MatchSetup, type Mode, type OnlineSeats } from './game/match';
import { Lockstep, type NetMsg } from './net/lockstep';
import { NET_VERSION, NetLink } from './net/peer';
import { audio } from './audio/audio';
import { platform } from './platform/sdk';
import { Renderer } from './render/renderer';
import { Minimap } from './ui/minimap';
import * as L from './sim/layout';
import { TICK, TIER_TIMES, type Building } from './sim/world';
import { Hud } from './ui/hud';
import { Legend, scoutHint } from './ui/legend';
import { Tutorial, highlightTiles, tutorialDone } from './ui/tutorial';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const stage = $('#stage');
const canvas = $<HTMLCanvasElement>('#game');
const renderer = new Renderer(canvas);
const cam = renderer.cam;
const minimap = new Minimap($<HTMLCanvasElement>('#minimap'), cam);

// ---------- menu state ----------
const choice = { faction: 'union' as FactionId, enemy: 'random', mode: '1v1' as Mode, difficulty: 'normal' as Difficulty };
document.querySelectorAll<HTMLElement>('.choices').forEach((group) => {
  const key = group.dataset.group as keyof typeof choice;
  const sync = () => group.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('sel', b.dataset.value === choice[key]));
  group.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    (choice as Record<string, string>)[key] = b.dataset.value!;
    sync();
  });
  sync();
  if (key === 'faction') group.addEventListener('click', () => renderCardPick());
});

// ---------- Commander Card picker (remembered per faction) ----------
const CARD_KEY = (f: FactionId) => `bannerfall.cards.${f}`;
function loadCards(f: FactionId): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(CARD_KEY(f)) ?? 'null') as string[] | null;
    const valid = new Set(cardOptions(f).map((c) => c.id));
    if (saved && saved.length === CARDS_PER_PLAYER && saved.every((id) => valid.has(id))) return saved;
  } catch {
    /* ignore bad saves */
  }
  return defaultCards(f);
}
let pickedCards = loadCards(choice.faction);
let lastCardDesc = 'Tap or hover a card to see what it does.';

function renderCardPick() {
  const f = choice.faction;
  if (!cardOptions(f).some((c) => c.id === pickedCards[0])) pickedCards = loadCards(f);
  const box = $('#card-pick');
  box.innerHTML = '';
  for (const c of cardOptions(f)) {
    const b = document.createElement('button');
    b.className = pickedCards.includes(c.id) ? 'sel' : '';
    b.title = c.desc;
    b.innerHTML = `${c.icon} <b>${c.name}</b>${c.faction === 'any' ? '<span class="any">any faction</span>' : ''}`;
    b.addEventListener('click', () => {
      lastCardDesc = `${c.icon} ${c.name}: ${c.desc}`;
      if (pickedCards.includes(c.id)) {
        if (pickedCards.length > 1) pickedCards = pickedCards.filter((x) => x !== c.id);
      } else {
        pickedCards = [...pickedCards, c.id];
        if (pickedCards.length > CARDS_PER_PLAYER) pickedCards.shift(); // swap out the oldest pick
      }
      try {
        if (pickedCards.length === CARDS_PER_PLAYER) localStorage.setItem(CARD_KEY(f), JSON.stringify(pickedCards));
      } catch {
        /* storage blocked */
      }
      renderCardPick();
    });
    box.appendChild(b);
  }
  $('#card-desc').textContent = lastCardDesc;
  $('#card-count').textContent = `(${pickedCards.length}/${CARDS_PER_PLAYER} picked · hover for details · usable once each from 1:00)`;
}
renderCardPick();

// ---------- game state ----------
let match: Match | null = null;
let buildDef: BuildingDef | null = null;
let selected: Building | null = null;
let hover: { col: number; row: number } | null = null;
let hoverPos: { x: number; y: number } | null = null;
/** card slot being aimed, if any */
let aiming: number | null = null;

// ---------- touch support ----------
/** Touch play uses "tap to preview, tap again to confirm" for building and aiming. */
let lastPointer: string = 'mouse';
let pendingTile: { col: number; row: number } | null = null;
let pendingAim: { x: number; y: number } | null = null;
/** card slot armed by a first tap on touch (tap again to play) */
let armedCard: { idx: number; until: number } | null = null;
const isTouch = () => lastPointer === 'touch';
window.addEventListener(
  'pointerdown',
  (e) => {
    if (e.pointerType && e.pointerType !== lastPointer) {
      lastPointer = e.pointerType;
      fit();
    }
  },
  true,
);
function clearPending() {
  pendingTile = null;
  pendingAim = null;
}
let speed = 1;
let paused = false;
let acc = 0;
let lastFrame = performance.now();
let matchCount = 0;
let toastT = 0;
let scoutT = 0;
let pausedBeforeLegend = false;
let tutorial: Tutorial | null = null;
let endShown = false;
let currentIsTutorial = false;
let legendOpened = false;

const legend = new Legend(stage, () => {
  if (match && match.world.winner === null) setPaused(pausedBeforeLegend);
});

function toggleLegend() {
  if (legend.open) {
    legend.hide();
    return;
  }
  legendOpened = true;
  if (match && match.world.winner === null) {
    pausedBeforeLegend = paused;
    setPaused(true);
    const w = match.world;
    const me = w.players[match.humanId];
    legend.show(me.faction, w.players.find((p) => p.team !== me.team)?.faction);
  } else legend.show(choice.faction, choice.enemy === 'random' ? undefined : (choice.enemy as FactionId));
}

const hud = new Hud(stage, {
  selectBuild: (d) => {
    buildDef = buildDef === d ? null : d;
    selected = null;
    aiming = null;
    clearPending();
    if (buildDef) showMyGrid(true);
  },
  upgrade: () => doUpgrade(),
  overclock: () => doOverclock(),
  ability: () => doAbility(),
  card: (i) => useCard(i),
  deploy: (unit) => doDeploy(unit),
  toggleAuto: () => doToggleAuto(),
  setSpeed: (n) => (speed = n),
  togglePause: () => setPaused(!paused),
});

function toast(msg: string) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.opacity = '1';
  toastT = 2.2;
}

function startMatch(asTutorial = false, seedOverride?: number, onlineSeats?: OnlineSeats) {
  tutorial?.finish();
  tutorial = null;
  legendOpened = false;
  const seed = seedOverride ?? (Date.now() ^ (matchCount * 2654435761)) >>> 0;
  const enemy: FactionId = choice.enemy === 'random' ? otherFaction(choice.faction, seed >>> 5) : (choice.enemy as FactionId);
  const setup: MatchSetup = {
    mode: asTutorial ? '1v1' : choice.mode, playerFaction: choice.faction, enemyFaction: asTutorial ? (choice.faction === 'union' ? 'bloomkin' : 'union') : enemy,
    difficulty: asTutorial ? 'easy' : choice.difficulty,
    seed, human: true, playerCards: pickedCards.length === CARDS_PER_PLAYER ? pickedCards : loadCards(choice.faction),
    online: onlineSeats,
  };
  matchCount++;
  currentIsTutorial = asTutorial;
  match = new Match(setup);
  buildDef = null;
  selected = null;
  aiming = null;
  paused = false;
  acc = 0;
  renderer.clearFx();
  prevTime = 0;
  prevCore = match.world.cores[match.world.players[match.humanId].team].hp;
  hud.setup(match.world, match.humanId);
  frameCamera();
  $('#menu').classList.add('hidden');
  $('#end').classList.add('hidden');
  endShown = false;
  const myFaction = match.world.players[match.humanId].faction;
  if (asTutorial) tutorial = new Tutorial(match, stage, () => (tutorial = null));
  else if (onlineSeats)
    toast(`Online match! You are ${FACTIONS[myFaction].name} on the ${onlineSeats.localSeat === 0 ? 'blue (left)' : 'red (right)'} side.`);
  else if (zoomed()) toast(`You are ${FACTIONS[choice.faction].name}. Pick a building below, then tap your grid. Drag to look around.`);
  else toast(`You are ${FACTIONS[choice.faction].name}. Press 1 and click a tile on your grid. Press L for the unit legend.`);
  document.body.classList.toggle('online', !!onlineSeats);
  if (onlineSeats) speed = 1;
  $('#scout').innerHTML = '';
  audio.setMusic(myFaction);
  audio.setDucked(false);
  audio.play('start');
  platform.gameplayStart();
}

function endMatch() {
  if (!match) return;
  const w = match.world;
  const won = w.winner === w.players[match.humanId].team;
  audio.play(won ? 'victory' : 'defeat');
  audio.setDucked(true);
  platform.gameplayStop();
  if (won) platform.happytime();
  $('#end-title').textContent = won ? 'Victory!' : 'Defeat';
  if (online) {
    rematch = { me: false, them: false };
    $('#again').textContent = 'Rematch';
    ($('#again') as HTMLButtonElement).disabled = false;
    $('#to-menu').textContent = 'Leave';
  } else {
    $('#again').textContent = 'Next match';
    $('#to-menu').textContent = 'Change setup';
  }
  const me = w.players[match.humanId];
  $('#end-stats').textContent = `Match time ${Math.floor(w.time / 60)}:${String(Math.floor(w.time % 60)).padStart(2, '0')} · buildings placed ${me.built} · kills ${me.kills}`;
  $('#end').classList.remove('hidden');
}

function setPaused(p: boolean) {
  if (!match || match.world.winner !== null) return;
  paused = p;
  if (online) return; // online: the menu opens, but the match keeps running for both players
  audio.setDucked(paused);
  if (paused) platform.gameplayStop();
  else platform.gameplayStart();
}

/**
 * Every player action goes through here. Offline it applies at once; online it is
 * checked locally, then sent and applied on both machines on the same future tick.
 */
function act(c: Command): boolean {
  if (!match) return false;
  const w = match.world;
  const me = match.humanId;
  if (!online) return applyCommand(w, me, c);
  let ok = false;
  switch (c.k) {
    case 'place':
      ok = w.canPlace(me, c.def, c.col, c.row).ok;
      break;
    case 'upgrade': {
      const b = w.buildings.find((x) => x.id === c.bid);
      ok = !!b && w.canUpgrade(me, b);
      break;
    }
    case 'overclock': {
      const b = w.buildings.find((x) => x.id === c.bid);
      ok = !!b && w.canOverclock(me, b);
      break;
    }
    case 'gale':
      ok = w.canGale(me);
      break;
    case 'cast':
      ok = w.canCast(me, c.idx).ok && w.validCardTarget(me, c.idx, c.x, c.y);
      break;
    case 'deploy':
      ok = w.players[me].reserve.some((r) => !c.unit || r.unit.id === c.unit);
      break;
    case 'auto':
      ok = true;
      break;
  }
  if (ok) online.ls.queue(c);
  return ok;
}

function doDeploy(unit?: string) {
  if (!match || (paused && !online) || match.world.winner !== null) return;
  if (!act({ k: 'deploy', unit })) toast('No units waiting in your unit bar');
}

function doToggleAuto() {
  if (!match || match.world.winner !== null) return;
  const on = !match.world.players[match.humanId].autoDeploy;
  act({ k: 'auto', on });
  toast(on ? 'Auto-send on: units march as soon as they are trained' : 'Auto-send off: units wait in your unit bar');
}

function doUpgrade() {
  if (!match || !selected) return;
  if (!act({ k: 'upgrade', bid: selected.id })) toast(selected.rank >= 3 ? 'Already max rank' : 'Not enough gold');
}

function useCard(i: number) {
  if (!match || (paused && !online) || match.world.winner !== null) return;
  const w = match.world;
  const slot = w.players[match.humanId].cards[i];
  if (!slot) return;
  if (aiming === i) {
    aiming = null;
    return;
  }
  const ok = w.canCast(match.humanId, i);
  if (!ok.ok) {
    toast(ok.reason!);
    audio.play('error');
    return;
  }
  const card = getCard(slot.id);
  if (card.target === 'none') {
    // touch: the first tap explains the card, the second plays it (no hover tooltips on phones)
    if (isTouch() && !(armedCard && armedCard.idx === i && performance.now() < armedCard.until)) {
      armedCard = { idx: i, until: performance.now() + 3000 };
      toast(`${card.icon} ${card.name}: ${card.desc} Tap again to play.`);
      return;
    }
    armedCard = null;
    act({ k: 'cast', idx: i, x: 0, y: 0 });
    return;
  }
  aiming = i;
  buildDef = null;
  selected = null;
  clearPending();
  const where = card.target === 'ownBuilding' ? 'one of your buildings' : card.target === 'ownHalf' ? 'a spot on your half of the bridge' : 'the battlefield';
  toast(`${card.icon} ${card.name}: click ${where} · Esc to cancel`);
}

function doAbility() {
  if (!match || (paused && !online)) return;
  if (!act({ k: 'gale' })) {
    const p = match.world.players[match.humanId];
    if (FACTIONS[p.faction].mechanic === 'gale') toast(`Gale recharging (${Math.ceil(p.abilityCd)}s)`);
  }
}

function doOverclock() {
  if (!match || !selected) return;
  if (!act({ k: 'overclock', bid: selected.id })) toast('Overclock not ready');
}

$('#start').addEventListener('click', () => startMatch());
$('#tutorial-btn').addEventListener('click', () => startMatch(true));
$('#menu-legend').addEventListener('click', toggleLegend);
$('#legend-btn').addEventListener('click', toggleLegend);
$('#again').addEventListener('click', () => {
  if (!online) return startMatch();
  rematch.me = true;
  online.link.send({ t: 'rematch' });
  ($('#again') as HTMLButtonElement).disabled = true;
  $('#again').textContent = rematch.them ? 'Starting…' : 'Waiting for opponent…';
  maybeStartRematch();
});
$('#to-menu').addEventListener('click', () => exitToMenu());
$('#pm-resume').addEventListener('click', () => setPaused(false));
$('#pm-legend').addEventListener('click', toggleLegend);
$('#pm-restart').addEventListener('click', () => startMatch(currentIsTutorial));
$('#pm-exit').addEventListener('click', () => exitToMenu());

function exitToMenu() {
  leaveOnline();
  audio.setMusic('menu');
  audio.setDucked(false);
  tutorial?.finish();
  tutorial = null;
  if (match) platform.gameplayStop();
  match = null;
  paused = false;
  buildDef = null;
  selected = null;
  $('#scout').innerHTML = '';
  $('#toast').style.opacity = '0';
  $('#end').classList.add('hidden');
  $('#pause-menu').classList.add('hidden');
  $('#menu').classList.remove('hidden');
  frameCamera();
}

// HUD buttons must never keep keyboard focus: otherwise Space/Enter would
// "click" the focused button as well as trigger the hotkey (double pause toggle).
stage.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('button')) e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') e.preventDefault();
});

// ---------- input ----------
/** canvas-relative pointer position in view px (logical stage px of the canvas) */
function toView(e: { clientX: number; clientY: number }) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * cam.vw, y: ((e.clientY - r.top) / r.height) * cam.vh };
}
function toWorld(e: { clientX: number; clientY: number }) {
  const v = toView(e);
  return cam.toWorld(v.x, v.y);
}

function tileAt(x: number, y: number) {
  if (!match) return null;
  const g = match.world.grid(match.humanId);
  const col = Math.floor((x - g.x) / L.TILE);
  const row = Math.floor((y - g.y) / L.TILE);
  return col >= 0 && row >= 0 && col < g.cols && row < g.rows ? { col, row } : null;
}

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return; // touch hover = the pending tile, see frame()
  const p = toWorld(e);
  hover = tileAt(p.x, p.y);
  hoverPos = p;
});
canvas.addEventListener('pointerleave', () => {
  hover = null;
  hoverPos = null;
});
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  cancelAll();
});

function cancelAll() {
  buildDef = null;
  selected = null;
  aiming = null;
  armedCard = null;
  clearPending();
}
$('#cancel-btn').addEventListener('click', cancelAll);

// ---- touch gestures: drag pans, pinch zooms, a tap that didn't move acts ----
/** how far (CSS px) a finger may move and still count as a tap */
const TAP_SLOP = 12;
const touches = new Map<number, { x: number; y: number; sx: number; sy: number }>();
let gesture: 'none' | 'tap' | 'pan' | 'pinch' = 'none';
let pinchStart = { d: 1, z: 1 };

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') {
    if (e.button === 0) tapAt(e, false);
    return;
  }
  canvas.setPointerCapture?.(e.pointerId);
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
  if (touches.size === 1) gesture = 'tap';
  else if (touches.size === 2 && zoomed()) {
    gesture = 'pinch';
    const [a, b] = [...touches.values()];
    pinchStart = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), z: cam.z };
  } else gesture = 'none';
});
canvas.addEventListener('pointermove', (e) => {
  const t = touches.get(e.pointerId);
  if (!t) return;
  const r = canvas.getBoundingClientRect();
  const k = cam.vw / r.width; // view px per CSS px
  if (gesture === 'tap' && Math.hypot(e.clientX - t.sx, e.clientY - t.sy) > TAP_SLOP) gesture = zoomed() ? 'pan' : 'none';
  if (gesture === 'pan') cam.pan((e.clientX - t.x) * k, (e.clientY - t.y) * k);
  if (gesture === 'pinch' && touches.size === 2) {
    const [a0, b0] = [...touches.values()];
    const midBefore = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
    t.x = e.clientX;
    t.y = e.clientY;
    const [a, b] = [...touches.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const v = toView({ clientX: mid.x, clientY: mid.y });
    cam.zoomAt(v.x, v.y, (pinchStart.z * d) / pinchStart.d);
    cam.pan((mid.x - midBefore.x) * k, (mid.y - midBefore.y) * k);
    return;
  }
  t.x = e.clientX;
  t.y = e.clientY;
});
function endTouch(e: PointerEvent, cancelled: boolean) {
  if (!touches.has(e.pointerId)) return;
  touches.delete(e.pointerId);
  if (gesture === 'tap' && !cancelled && touches.size === 0) tapAt(e, true);
  if (touches.size === 0) gesture = 'none';
  else if (gesture === 'pinch') gesture = 'none'; // lifting one finger of a pinch must not become a tap
}
canvas.addEventListener('pointerup', (e) => endTouch(e, false));
canvas.addEventListener('pointercancel', (e) => endTouch(e, true));

function tapAt(e: { clientX: number; clientY: number; shiftKey?: boolean }, touch: boolean) {
  if (!match || match.world.winner !== null) return;
  const w = match.world;
  const p = toWorld(e);
  const t = tileAt(p.x, p.y);
  if (aiming !== null) {
    if (w.validCardTarget(match.humanId, aiming, p.x, p.y)) {
      if (touch && !(pendingAim && Math.hypot(pendingAim.x - p.x, pendingAim.y - p.y) < 40)) {
        pendingAim = p; // first tap: preview the circle here
        toast('Tap the same spot again to drop it · ✕ Cancel to stop');
        return;
      }
      act({ k: 'cast', idx: aiming, x: p.x, y: p.y });
      aiming = null;
      clearPending();
    } else {
      const c = getCard(w.players[match.humanId].cards[aiming].id);
      toast(c.target === 'ownBuilding' ? 'Click one of your buildings below rank 3' : 'Aim on your own half of the bridge');
      audio.play('error');
    }
    return;
  }
  if (buildDef && touch && !t) {
    // a tap that misses the grid must not drop what you were about to build
    toast(`Tap a tile on your grid to build ${buildDef.name} · ✕ Cancel to stop`);
    return;
  }
  if (buildDef && t) {
    const res = w.canPlace(match.humanId, buildDef.id, t.col, t.row);
    if (res.ok && touch && !(pendingTile && pendingTile.col === t.col && pendingTile.row === t.row)) {
      pendingTile = t; // first tap: show the ghost and range; tap the same tile again to build
      toast(`Tap the same tile again to build ${buildDef.name}`);
      return;
    }
    if (res.ok) {
      pendingTile = null;
      act({ k: 'place', def: buildDef.id, col: t.col, row: t.row });
      audio.play('build', p.x);
      if (!e.shiftKey) buildDef = null; // shift-click to place several
    } else if (res.reason === 'Tile taken' && !touch) {
      buildDef = null;
      selected = w.buildingAt(match.humanId, t.col, t.row) ?? null;
    } else {
      toast(res.reason === 'Tile taken' ? `That tile is taken: pick an empty one for ${buildDef.name}` : res.reason!);
      audio.play('error');
    }
    return;
  }
  // select any building under the cursor (yours or not, for info)
  selected = w.buildings.find((b) => Math.abs(b.x - p.x) < L.TILE / 2 && Math.abs(b.y - p.y) < L.TILE / 2) ?? null;
  buildDef = null;
}

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) {
    if (e.key === 'Enter' && e.target.id === 'join-code') void joinGame();
    return;
  }
  if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
  if (e.key === ' ' || e.key === 'Enter') e.preventDefault();
  if (e.repeat) return;
  if (e.key === 'l' || e.key === 'L') {
    toggleLegend();
    return;
  }
  if (legend.open) {
    if (e.key === 'Escape') legend.hide();
    return;
  }
  if (!match) {
    if (e.key === 'Enter' && !$('#menu').classList.contains('hidden')) startMatch();
    return;
  }
  if (e.key === ' ' || e.key === 'p' || e.key === 'P') {
    setPaused(!paused);
    return;
  }
  if (paused) {
    if (e.key === 'Escape') setPaused(false);
    return;
  }
  const fac = FACTIONS[match.world.players[match.humanId].faction];
  const n = Number(e.key);
  const cardKey = 'qwe'.indexOf(e.key.toLowerCase());
  if (n >= 1 && n <= fac.buildings.length) {
    const d = fac.buildings[n - 1];
    buildDef = buildDef === d ? null : d;
    selected = null;
    aiming = null;
    if (buildDef) showMyGrid(true);
  } else if (cardKey >= 0 && e.key.length === 1) {
    useCard(cardKey);
  } else if (e.key === 'Escape') {
    if (aiming !== null) {
      aiming = null;
      clearPending();
    }
    else if (buildDef || selected) {
      buildDef = null;
      selected = null;
    } else setPaused(true);
  } else if (e.key === 'u' || e.key === 'U') doUpgrade();
  else if (e.key === 'o' || e.key === 'O') doOverclock();
  else if (e.key === 'g' || e.key === 'G') doAbility();
  else if (e.key === 'd' || e.key === 'D') doDeploy();
  else if (e.key === 'a' || e.key === 'A') doToggleAuto();
  else if (e.key === 'm' || e.key === 'M') toggleAudio('muted');
});

// Don't fast-forward after the tab was hidden. (No gameplayStop on focus loss, per CrazyGames rules.)
document.addEventListener('visibilitychange', () => {
  audio.setHidden(document.hidden);
  lastFrame = performance.now();
});

// ---------- layout ----------
function touchDevice() {
  const t = platform.deviceType();
  if (t) return t !== 'desktop';
  return lastPointer === 'touch' || window.matchMedia('(pointer: coarse)').matches;
}

let layoutTouch = false;
/** is the battlefield zoomed/pannable (touch layout)? */
function zoomed() {
  return layoutTouch;
}

/** HUD-free band of the stage (view px): below the top bar, above the unit/card bar */
const BAND_TOP = 88; // top bar + the scout hint line under it
const BAND_BOTTOM = 530;

/** Default touch view: zoom so your grid and the lane next to it fill the free band, on your side. */
function frameCamera() {
  if (!zoomed()) return;
  const band = BAND_BOTTOM - BAND_TOP;
  if (!match) {
    // menu backdrop: whole bridge, centred
    cam.zoomAt(0, 0, cam.zMin);
    cam.lookAt(L.W / 2, L.LANE_Y, cam.vw / 2, cam.vh / 2);
    return;
  }
  const p = match.world.players[match.humanId];
  const g = L.gridRect(p.team, p.slot);
  // vertical span to keep in view: your grid (with its name label) + the lane
  const top = Math.min(g.y - 22, L.LANE_Y - L.LANE_HALF - 8);
  const bottom = Math.max(g.y + g.h + 22, L.LANE_Y + L.LANE_HALF + 8);
  cam.zoomAt(0, 0, band / (bottom - top));
  const cx = p.team === 0 ? 0 : L.W;
  cam.lookAt(cx, (top + bottom) / 2, p.team === 0 ? 0 : cam.vw, (BAND_TOP + BAND_BOTTOM) / 2);
}

/** Touch: make sure your build grid is on screen (e.g. after picking a building). */
function showMyGrid(smooth: boolean) {
  if (!zoomed() || !match) return;
  const p = match.world.players[match.humanId];
  const g = L.gridRect(p.team, p.slot);
  const r = { x: g.x - 10, y: g.y - 22, w: g.w + 20, h: g.h + 30 };
  if (cam.shows(r, BAND_TOP, BAND_BOTTOM)) return;
  const mid = (BAND_TOP + BAND_BOTTOM) / 2;
  if (p.team === 0) cam.lookAt(r.x - 50, r.y + r.h / 2, 0, mid, smooth);
  else cam.lookAt(r.x + r.w + 50, r.y + r.h / 2, cam.vw, mid, smooth);
}

/** widest logical stage: on extra-wide screens (phones in landscape with the browser bar showing)
 *  the HUD spreads into the side margins instead of everything shrinking to fit the height */
const MAX_STAGE_W = 1920;

function fit() {
  // fit the stage inside the safe area (phone notches / home indicator). The play field is a fixed
  // 1280x720 canvas; the stage around it grows wider than 16:9 when the screen is wider.
  const r = $('#safe').getBoundingClientRect();
  const w = r.width || window.innerWidth;
  const h = r.height || window.innerHeight;
  const sw = Math.round(Math.min(MAX_STAGE_W, Math.max(L.W, (w / h) * L.H)));
  const s = Math.min(w / sw, h / L.H);
  stage.style.width = `${sw}px`;
  stage.style.transform = `translate(${r.left + (w - sw * s) / 2}px, ${r.top + (h - L.H * s) / 2}px) scale(${s})`;
  const touch = touchDevice();
  const wasZoomed = zoomed();
  if (touch) {
    // touch: the canvas fills the whole stage and the camera zooms in, so tiles are finger-sized
    // and pixel art is big. Zoom range: whole bridge width .. tiles about 64 CSS px.
    canvas.style.left = '0px';
    canvas.style.width = `${sw}px`;
    renderer.resize(s, sw, L.H);
    cam.setView(sw, L.H, sw / L.W, Math.max(sw / L.W, 1.6 / s));
  } else {
    canvas.style.left = `${(sw - L.W) / 2}px`;
    canvas.style.width = `${L.W}px`;
    renderer.resize(s);
    cam.reset();
    cam.setView(L.W, L.H, 1, 1);
  }
  layoutTouch = touch;
  if (touch && !wasZoomed) frameCamera();
  // bigger HUD when the stage is shrunk (phones, small iframes like 821x462) or on touch screens
  document.body.classList.toggle('compact', s < 0.8 || touch);
  document.body.classList.toggle('touch', touch);
}
window.addEventListener('orientationchange', () => setTimeout(fit, 200));
window.addEventListener('resize', fit);
fit();

// ---------- loop ----------
function frame(nowMs: number) {
  const dt = Math.min(0.1, (nowMs - lastFrame) / 1000);
  lastFrame = nowMs;
  const now = nowMs / 1000;

  if (toastT > 0) {
    toastT -= dt;
    if (toastT <= 0) $('#toast').style.opacity = '0';
  }

  if (match) {
    const w = match.world;
    const portrait = window.matchMedia('(orientation: portrait) and (pointer: coarse)').matches;
    $('#cancel-btn').classList.toggle('hidden', !(buildDef || aiming !== null || selected));
    if (!online && !paused && !portrait && w.winner === null) {
      acc += dt * speed;
      let steps = 0;
      while (acc >= TICK && steps < 40) {
        match.step();
        afterTick(now);
        acc -= TICK;
        steps++;
        if (w.winner !== null) break;
      }
    }
    if (online) {
      tickNow = now;
      if (!portrait) online.ls.update(dt);
      updateNetStatus();
    }
    if (w.winner !== null && !endShown) {
      endShown = true;
      endMatch();
    }
    if (selected && !selected.alive) selected = null;
    $('#pause-menu').classList.toggle('hidden', !(paused && !legend.open && w.winner === null));
    tutorial?.update(paused ? 0 : dt, { buildDef, legendOpened });
    const highlight = tutorial ? highlightTiles(match, tutorial.gridHighlight) : null;
    if (isTouch()) {
      hover = pendingTile;
      hoverPos = pendingAim;
    }
    let aim = null;
    if (aiming !== null && hoverPos) {
      const c = getCard(w.players[match.humanId].cards[aiming].id);
      aim = { x: hoverPos.x, y: hoverPos.y, r: c.radius ?? 22, valid: w.validCardTarget(match.humanId, aiming, hoverPos.x, hoverPos.y) };
    }
    minimap.el.classList.toggle('hidden', !zoomed());
    cam.update(dt);
    renderer.draw(w, { humanId: match.humanId, hover, buildDef, selected, highlight, aim }, now);
    if (zoomed()) minimap.draw(w, match.humanId);
    hud.update(w, match.humanId, buildDef, selected, speed, paused, aiming);
    scoutT -= dt;
    if (scoutT <= 0) {
      scoutT = 1;
      $('#scout').innerHTML = w.winner === null && !tutorial ? scoutHint(w, match.humanId) : '';
    }
  } else {
    // menu backdrop: bots fighting a 2v2 in the background
    minimap.el.classList.add('hidden');
    let idle = idleWorld;
    if (idle.world.winner !== null) idle = idleWorld = newIdle();
    idle.step();
    renderer.ingest(idle.world.events, -1, now);
    renderer.draw(idle.world, { humanId: -1, hover: null, buildDef: null, selected: null }, now);
  }
  requestAnimationFrame(frame);
}

const newIdle = () => new Match({ mode: '2v2', playerFaction: 'union', enemyFaction: 'bloomkin', difficulty: 'normal', seed: (Math.random() * 1e9) >>> 0, human: false });
let idleWorld = newIdle();

// ---------- online 1v1 (peer-to-peer lockstep) ----------
type StartMsg = { t: 'start'; v: string; seed: number; host: OnlineSeats['host']; guest: OnlineSeats['guest'] };
let online: { link: NetLink; ls: Lockstep; seat: 0 | 1; guestSetup?: OnlineSeats['guest'] } | null = null;
let rematch = { me: false, them: false };
let lobbyAbort: AbortController | null = null;

/** Never trust a peer's card list blindly: fall back to defaults if anything is off. */
function cleanSeat(f: unknown, cards: unknown): OnlineSeats['host'] {
  const faction = (FACTIONS as Record<string, unknown>)[f as string] ? (f as FactionId) : 'union';
  const valid = new Set(cardOptions(faction).map((c) => c.id));
  const list = Array.isArray(cards) ? cards.filter((c): c is string => typeof c === 'string' && valid.has(c)) : [];
  return { faction, cards: list.length === CARDS_PER_PLAYER && new Set(list).size === list.length ? list : defaultCards(faction) };
}

function lobbyStatus(msg: string, error = false) {
  $('#online-status').textContent = msg;
  $('#online-status').classList.toggle('error', error);
}

function openLobby() {
  $('#online').classList.remove('hidden');
  $('#host-code').classList.add('hidden');
  lobbyStatus(`You'll play as ${FACTIONS[choice.faction].name} with your picked Commander Cards.`);
}

function closeLobby() {
  lobbyAbort?.abort();
  lobbyAbort = null;
  $('#online').classList.add('hidden');
}

async function hostGame() {
  lobbyAbort?.abort();
  lobbyAbort = new AbortController();
  lobbyStatus('Creating a room…');
  try {
    const link = await NetLink.host((code) => {
      $('#code-text').textContent = code;
      $('#host-code').classList.remove('hidden');
      lobbyStatus('Waiting for your friend to join…');
    }, lobbyAbort.signal);
    lobbyStatus('Friend connected! Starting…');
    link.onMessage = (msg) => {
      if (msg?.t !== 'hello') return;
      if (msg.v !== NET_VERSION) {
        link.send({ t: 'error', msg: 'Different game versions — both players need to refresh the page.' });
        lobbyStatus('Your friend is on a different version of the game. Both refresh and try again.', true);
        link.close();
        return;
      }
      const guest = cleanSeat(msg.faction, msg.cards);
      const start: StartMsg = { t: 'start', v: NET_VERSION, seed: (Math.random() * 2 ** 31) >>> 0, host: { faction: choice.faction, cards: currentCards() }, guest };
      link.send(start);
      beginOnline(link, 0, start, guest);
    };
    link.onClose = (r) => lobbyStatus(r, true);
  } catch (e) {
    if ((e as Error).message !== 'cancelled') lobbyStatus((e as Error).message, true);
  }
}

async function joinGame() {
  const code = ($('#join-code') as HTMLInputElement).value.trim().toUpperCase();
  if (code.length < 5) {
    lobbyStatus('Enter the 5-letter room code your friend sent you.', true);
    return;
  }
  lobbyAbort?.abort();
  lobbyAbort = new AbortController();
  lobbyStatus(`Joining ${code}…`);
  try {
    const link = await NetLink.join(code, lobbyAbort.signal);
    lobbyStatus('Connected! Waiting for the host…');
    link.onMessage = (msg) => {
      if (msg?.t === 'error') lobbyStatus(msg.msg, true);
      if (msg?.t !== 'start') return;
      if (msg.v !== NET_VERSION) {
        lobbyStatus('Different game versions — both players need to refresh the page.', true);
        link.close();
        return;
      }
      beginOnline(link, 1, msg as StartMsg);
    };
    link.onClose = (r) => lobbyStatus(r, true);
    link.send({ t: 'hello', v: NET_VERSION, faction: choice.faction, cards: currentCards() });
  } catch (e) {
    if ((e as Error).message !== 'cancelled') lobbyStatus((e as Error).message, true);
  }
}

function currentCards() {
  return pickedCards.length === CARDS_PER_PLAYER ? pickedCards : loadCards(choice.faction);
}

function beginOnline(link: NetLink, seat: 0 | 1, start: StartMsg, guestSetup?: OnlineSeats['guest']) {
  lobbyAbort = null;
  $('#online').classList.add('hidden');
  const host = cleanSeat(start.host.faction, start.host.cards);
  const guest = cleanSeat(start.guest.faction, start.guest.cards);
  startMatch(false, start.seed, { localSeat: seat, host, guest });
  const m = match!;
  const ls = new Lockstep(m, link, seat, () => afterTick(tickNow));
  online = { link, ls, seat, guestSetup: guestSetup ?? online?.guestSetup };
  rematch = { me: false, them: false };
  link.onMessage = (msg: NetMsg | { t: string; [k: string]: unknown }) => {
    switch (msg.t) {
      case 'bye':
        opponentLeft('Your opponent left the match.');
        break;
      case 'rematch':
        rematch.them = true;
        if (rematch.me) $('#again').textContent = 'Starting…';
        else toast('Your opponent wants a rematch!');
        maybeStartRematch();
        break;
      case 'start':
        if (online?.seat === 1) beginOnline(link, 1, msg as StartMsg);
        break;
      default:
        online?.ls.receive(msg as NetMsg);
    }
  };
  link.onClose = (reason) => opponentLeft(reason === 'Opponent disconnected' ? 'Your opponent disconnected.' : reason);
}

/** The host starts the rematch once both players have asked for one. */
function maybeStartRematch() {
  if (!online || online.seat !== 0 || !rematch.me || !rematch.them || !match) return;
  const w = match.world;
  const start: StartMsg = {
    t: 'start', v: NET_VERSION, seed: (Math.random() * 2 ** 31) >>> 0,
    host: { faction: w.players[0].faction, cards: w.players[0].cards.map((c) => c.id) },
    guest: { faction: w.players[1].faction, cards: w.players[1].cards.map((c) => c.id) },
  };
  online.link.send(start);
  beginOnline(online.link, 0, start);
}

function opponentLeft(msg: string) {
  if (!online) return;
  const stillPlaying = match && match.world.winner === null;
  online = null;
  document.body.classList.remove('online');
  $('#net').textContent = '';
  if (stillPlaying && match) {
    endShown = true;
    platform.gameplayStop();
    audio.play('victory');
    audio.setDucked(true);
    $('#end-title').textContent = 'Opponent left';
    $('#end-stats').textContent = msg;
    $('#again').textContent = 'Play vs AI';
    ($('#again') as HTMLButtonElement).disabled = false;
    $('#to-menu').textContent = 'Main menu';
    $('#pause-menu').classList.add('hidden');
    $('#end').classList.remove('hidden');
  } else {
    toast(msg);
    if (!$('#end').classList.contains('hidden')) {
      ($('#again') as HTMLButtonElement).disabled = true;
      $('#again').textContent = 'Opponent left';
    }
  }
}

function leaveOnline() {
  if (!online) return;
  online.link.close();
  online = null;
  document.body.classList.remove('online');
  $('#net').textContent = '';
}

function updateNetStatus() {
  if (!online) return;
  const ls = online.ls;
  if (ls.desync && match && !endShown) {
    endShown = true;
    $('#end-title').textContent = 'Out of sync';
    $('#end-stats').textContent = `The two games drifted apart (${ls.desync}). Sorry! Please start a new match.`;
    ($('#again') as HTMLButtonElement).disabled = true;
    $('#to-menu').textContent = 'Leave';
    $('#end').classList.remove('hidden');
    return;
  }
  const rtt = ls.rtt ? ` · ${Math.round(ls.rtt)} ms` : '';
  $('#net').textContent = ls.stalled > 0.6 ? '⏳ Waiting for opponent…' : `🌐 Online${rtt}`;
  $('#net').classList.toggle('waiting', ls.stalled > 0.6);
}

$('#online-btn').addEventListener('click', openLobby);
$('#online-cancel').addEventListener('click', closeLobby);
$('#host-btn').addEventListener('click', hostGame);
$('#join-btn').addEventListener('click', joinGame);
$('#copy-code').addEventListener('click', () => {
  void navigator.clipboard?.writeText($('#code-text').textContent ?? '').then(() => lobbyStatus('Code copied! Waiting for your friend to join…'));
});
($('#join-code') as HTMLInputElement).addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  el.value = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
});
window.addEventListener('beforeunload', () => online?.link.close());

// Dev-only automated two-browser test (?nettest=host|join). Stripped from production builds.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('nettest')) {
  void import('./net/nettest').then((t) =>
    t.runNetTest({
      hostGame,
      joinGame: (code: string) => {
        ($('#join-code') as HTMLInputElement).value = code;
        return joinGame();
      },
      act,
      getMatch: () => match,
      getOnline: () => online,
    }),
  );
}

// ---------- per-tick feedback (offline loop and online lockstep share this) ----------
let tickNow = 0;
let prevTime = 0;
let prevCore = 0;
function afterTick(now: number) {
  if (!match) return;
  const w = match.world;
  const me = match.humanId;
  renderer.ingest(w.events, me, now);
  for (const ev of w.events) audio.event(ev, me);
  const core = w.cores[w.players[me].team].hp;
  if (core < prevCore - 1) audio.play('alarm');
  for (const [at, msg] of TIMED_ANNOUNCEMENTS)
    if (prevTime < at && w.time >= at) {
      audio.play('tier');
      toast(msg);
    }
  for (const ev of w.events)
    if (ev.type === 'wave' && w.players[ev.owner].team !== w.players[me].team && ev.n >= 6) {
      toast(`⚔ ${w.players[ev.owner].name} sent a wave of ${ev.n}!`);
    } else if (ev.type === 'card' && ev.owner !== me) {
      const c = getCard(ev.card);
      toast(`${w.players[ev.owner].name} played ${c.icon} ${c.name}`);
    }
  prevTime = w.time;
  prevCore = core;
}

// ---------- audio ----------
const TIMED_ANNOUNCEMENTS: [number, string][] = [
  [CARD_UNLOCK, '🃏 Commander Cards are ready (Q / W / E)'],
  [TIER_TIMES[2], '⬆ Tier 2 buildings unlocked!'],
  [TIER_TIMES[3], '⬆⬆ Tier 3 buildings unlocked!'],
];

// Browsers only allow audio after a user gesture (iOS also needs a fresh one after backgrounding).
for (const ev of ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click'])
  window.addEventListener(ev, () => audio.unlock(), { capture: true, passive: true });
document.addEventListener(
  'click',
  (e) => {
    if ((e.target as HTMLElement).closest('button')) audio.play('click');
  },
  true,
);

function toggleAudio(key: 'sound' | 'music' | 'muted') {
  audio.unlock();
  audio.toggle(key);
  syncAudioButtons();
}

function syncAudioButtons() {
  const a = audio.state;
  const forced = audio.effectivelyMuted && !a.muted; // muted by CrazyGames
  $('#mute-btn').textContent = audio.effectivelyMuted ? '🔇' : '🔊';
  $('#mute-btn').title = forced ? 'Muted by CrazyGames settings' : 'Mute all sound (M)';
  $('#pm-sound').textContent = `🔊 Sound effects: ${a.sound ? 'On' : 'Off'}`;
  $('#pm-music').textContent = `🎵 Music: ${a.music ? 'On' : 'Off'}`;
  $('#menu-sound').textContent = a.sound ? '🔊' : '🔈';
  $('#menu-sound').title = `Sound effects: ${a.sound ? 'On' : 'Off'}`;
  $('#menu-sound').classList.toggle('off', !a.sound);
  $('#menu-music').textContent = '🎵';
  $('#menu-music').title = `Music: ${a.music ? 'On' : 'Off'}`;
  $('#menu-music').classList.toggle('off', !a.music);
}
$('#mute-btn').addEventListener('click', () => toggleAudio('muted'));
$('#pm-sound').addEventListener('click', () => toggleAudio('sound'));
$('#pm-music').addEventListener('click', () => toggleAudio('music'));
$('#menu-sound').addEventListener('click', () => toggleAudio('sound'));
$('#menu-music').addEventListener('click', () => toggleAudio('music'));
syncAudioButtons();

const SHOT = new URLSearchParams(location.search).has('shot') ? new URLSearchParams(location.search) : null;

platform.init().finally(() => {
  platform.watchMute((m) => {
    audio.setSdkMuted(m);
    syncAudioButtons();
  });
  if (SHOT) {
    runScreenshotMode(SHOT);
    return; // frozen frame: no game loop
  }
  // First visit: skip the menu and go straight into the guided tutorial (max 1 click to gameplay).
  if (!tutorialDone()) startMatch(true);
  requestAnimationFrame(frame);
});

// ---------- screenshot mode ----------
function forceGale(m: Match) {
  m.world.players[m.humanId].abilityCd = 0;
  m.world.gale(m.humanId);
}

/** Play a card from the human's hand on the densest group of enemy units. */
function castOnCrowd(m: Match, card: string) {
  const w = m.world;
  const idx = w.players[m.humanId].cards.findIndex((c) => c.id === card);
  const foes = w.units.filter((u) => u.team !== w.players[m.humanId].team);
  let best = foes[0];
  let bestN = -1;
  for (const a of foes) {
    const n = foes.filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < 90).length;
    if (n > bestN) [best, bestN] = [a, n];
  }
  if (idx >= 0 && best) w.cast(m.humanId, idx, best.x, best.y);
}

/**
 * GIF recording (screenshot mode + gif): renders `frames` frames, advancing `every`
 * ticks per frame, and POSTs each one (PNG, battlefield only) to a local collector
 * (scripts/gif.py) with synchronous XHR so headless Firefox waits for all of them.
 * Extra params: frames, every, w (output width), crop=x,y,w,h, galeAt / cardAt (frame numbers), collector.
 */
function recordGif(q: URLSearchParams, m: Match, pilot: Bot, card: string | null) {
  const w = m.world;
  const frames = Number(q.get('frames') ?? 60);
  const every = Number(q.get('every') ?? 2);
  const outW = Number(q.get('w') ?? 640);
  const galeAt = q.has('galeAt') ? Number(q.get('galeAt')) : -1;
  const cardAt = q.has('cardAt') ? Number(q.get('cardAt')) : -1;
  const url = q.get('collector') ?? 'http://127.0.0.1:5299/frame';
  // crop=x,y,w,h in game pixels (default: whole field)
  const [cx, cy, cw, ch] = (q.get('crop') ?? `0,0,${L.W},${L.H}`).split(',').map(Number);
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = Math.round((outW * ch) / cw);
  const oc = out.getContext('2d')!;
  const fps = 20 / every;
  for (let f = 0; f < frames && w.winner === null; f++) {
    const now = 1000 + f / fps;
    if (f === galeAt) forceGale(m);
    if (f === cardAt && card) castOnCrowd(m, card);
    for (let k = 0; k < every; k++) {
      pilot.update(TICK);
      m.step();
      renderer.ingest(w.events, m.humanId, now - (every - 1 - k) * TICK);
    }
    renderer.draw(w, { humanId: m.humanId, hover: null, buildDef: null, selected: null, highlight: null, aim: null }, now);
    const k = canvas.width / L.W; // canvas backing pixels per game pixel
    oc.drawImage(canvas, cx * k, cy * k, cw * k, ch * k, 0, 0, out.width, out.height);
    // small watermark
    oc.font = `900 ${Math.round(outW / 28)}px "Arial Black", system-ui, sans-serif`;
    oc.textAlign = 'right';
    oc.lineWidth = 4;
    oc.strokeStyle = '#0b1020';
    oc.fillStyle = '#ffd27a';
    oc.strokeText('BANNERFALL', out.width - 10, out.height - 10);
    oc.fillText('BANNERFALL', out.width - 10, out.height - 10);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${url}?n=${f}`, false); // sync on purpose: keeps the page "loading" until done
    xhr.send(out.toDataURL('image/png'));
  }
  document.title = 'gif frames done';
}
/**
 * Renders one frozen mid-match frame for store-page screenshots, e.g.
 *   /?shot&f=union&e=bloomkin&mode=1v1&t=210&seed=4&sel=1
 * Params: f / e factions, mode 1v1|2v2, t seconds to fast-forward, seed,
 * sel=1 select your best barracks, legend=1 open the unit legend,
 * gale=1 fire Gale just before the shot, card=<id> play that card on the
 * densest enemy group just before the shot.
 * Your side is played by an autopilot bot. Nothing is saved.
 */
function runScreenshotMode(q: URLSearchParams) {
  const f = (q.get('f') ?? 'union') as FactionId;
  const e = (q.get('e') ?? 'bloomkin') as FactionId;
  choice.faction = f;
  choice.enemy = e;
  choice.mode = (q.get('mode') ?? '1v1') as Mode;
  choice.difficulty = 'normal';
  const card = q.get('card');
  pickedCards = card ? [card, ...defaultCards(f).filter((c) => c !== card)].slice(0, CARDS_PER_PLAYER) : defaultCards(f);
  startMatch(false, Number(q.get('seed') ?? 1));
  const m = match!;
  const w = m.world;
  $('#toast').style.display = 'none';
  const pilot = new Bot(w, m.humanId, 'normal');
  pilot.useCards = false; // keep the card bar showing ready cards
  const ticks = Math.round(Number(q.get('t') ?? 180) / TICK);
  const gif = q.has('gif');
  const nowS = performance.now() / 1000;
  for (let i = 0; i < ticks && w.winner === null; i++) {
    const left = ticks - i;
    if (left === 8 && q.has('gale') && !gif) forceGale(m);
    if (left === 10 && card && !gif) castOnCrowd(m, card);
    pilot.update(TICK);
    m.step();
    // feed the last ~half second of events to the renderer so shots and bursts are visible
    if (left <= 12) renderer.ingest(w.events, m.humanId, nowS - left * TICK);
  }
  if (gif) {
    recordGif(q, m, pilot, card);
    return;
  }
  if (q.has('sel')) {
    selected =
      w.buildings
        .filter((b) => b.owner === m.humanId && b.def.kind === 'barracks')
        .sort((a, b) => b.def.tier - a.def.tier || b.rank - a.rank)[0] ?? null;
  }
  $('#scout').innerHTML = scoutHint(w, m.humanId);
  hud.update(w, m.humanId, null, selected, 1, false, null);
  renderer.draw(w, { humanId: m.humanId, hover: null, buildDef: null, selected, highlight: null, aim: null }, nowS);
  if (zoomed()) {
    minimap.el.classList.remove('hidden');
    minimap.draw(w, m.humanId);
  }
  if (q.has('legend')) legend.show(f, e);
  document.title = `shot ready ${Math.floor(w.time)}s`;
}

// Dev-only hook for automated touch tests (world <-> screen mapping). Stripped from production builds.
if (import.meta.env.DEV)
  (window as unknown as { __bf: unknown }).__bf = {
    cam,
    match: () => match,
    toClient(wx: number, wy: number) {
      const r = canvas.getBoundingClientRect();
      return { x: r.left + ((wx - cam.x) * cam.z * r.width) / cam.vw, y: r.top + ((wy - cam.y) * cam.z * r.height) / cam.vh };
    },
  };
