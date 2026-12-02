/**
 * Faction win rates, bot vs bot 1v1 on Normal (same games as snowball.ts), with optional knobs
 * for A/B checks. Shard across cores with the 3rd/4th args and add the JSON lines up.
 *   npx tsx scripts/factions.ts [matchesPerSide] [knobs] [shard] [shards]
 * knobs: comma list. "auto" = bots send units as trained (no waves), "nogale" = Aerie can't Gale, "-" = none.
 * Env: SET='bloomkin.sprout_patch.spawn.unit.hp=100;...' overrides faction data, SEED=n shifts the seed set.
 * Four shards in parallel:
 *   for s in 0 1 2 3; do npx tsx scripts/factions.ts 40 - $s 4 & done; wait
 */
import { FACTION_IDS, FACTIONS } from '../src/data/factions';
// SET='bloomkin.sprout_patch.spawn.unit.hp=100;...' tweaks faction data for A/B runs
for (const kv of ((globalThis as any).process.env.SET ?? '').split(';').filter(Boolean)) {
  const [path, val] = kv.split('=');
  const [f, bid, ...rest] = path.split('.');
  let o: any = FACTIONS[f as FactionId].buildings.find((b) => b.id === bid);
  for (const k of rest.slice(0, -1)) o = o[k] ??= {};
  o[rest[rest.length - 1]] = JSON.parse(val);
}
import type { FactionId } from '../src/data/types';
import { Match } from '../src/game/match';

const args = (globalThis as unknown as { process: { argv: string[] } }).process.argv.slice(2);
const N = Number(args[0] ?? 10);
const knobs = new Set((args[1] ?? '-').split(',').filter((k) => k && k !== '-'));
const shard = Number(args[2] ?? 0);
const shards = Number(args[3] ?? 1);
const SEED = Number((globalThis as any).process.env.SEED ?? 900);

const wins: Record<string, number> = {};
const games: Record<string, number> = {};
const stat: Record<string, number> = {};
const add = (k: string, v = 1) => (stat[k] = (stat[k] ?? 0) + v);
let n = 0, total = 0, time = 0, timeouts = 0;
for (let i = 0; i < FACTION_IDS.length; i++)
  for (let j = i + 1; j < FACTION_IDS.length; j++) {
    const a = FACTION_IDS[i], b = FACTION_IDS[j];
    for (const [blue, red] of [[a, b], [b, a]] as [FactionId, FactionId][])
      for (let k = 0; k < N; k++) {
        if (n++ % shards !== shard) continue;
        const m = new Match({ mode: '1v1', playerFaction: blue, enemyFaction: red, difficulty: 'normal', seed: SEED + k * 13 + i * 3 + j, human: false });
        const w = m.world;
        for (const bot of m.bots) {
          if (knobs.has('auto')) bot.waves = false;
        }
        if (knobs.has('nogale')) (w as unknown as { canGale: () => boolean }).canGale = () => false;
        const fac = [blue, red];
        while (w.winner === null && w.time < 1500) {
          m.step();
          if (Math.round(w.time * 20) % 20 === 0) {
            for (const p of w.players) {
              add(`${p.faction}.samples`);
              add(`${p.faction}.reserveUnits`, p.reserve.length);
              add(`${p.faction}.fieldUnits`, w.units.filter((u) => u.owner === p.id).length);
              const capped = p.reserve.length + w.units.filter((u) => u.team === p.team).length >= 55;
              if (capped) add(`${p.faction}.capped`);
            }
          }
        }
        total++;
        time += w.time;
        for (const f of fac) games[f] = (games[f] ?? 0) + 1;
        if (w.winner === null) { timeouts++; continue; }
        const wf = fac[w.winner];
        wins[wf] = (wins[wf] ?? 0) + 1;
        wins[`${wf}>${fac[1 - w.winner]}`] = (wins[`${wf}>${fac[1 - w.winner]}`] ?? 0) + 1;
      }
  }
console.log(JSON.stringify({ wins, games, stat, total, time, timeouts }));
