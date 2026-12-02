/**
 * Unit bar A/B check: bots that deploy in waves vs bots that send units as soon as they're trained,
 * plus a "hoarder" that never deploys (only the full-bar overflow marches).
 *   npx tsx scripts/waves.ts [matchesPerPair] [scenario]
 * Scenarios: waves-vs-auto (default), hoard-vs-waves, waves-vs-waves, auto-vs-auto
 */
import { FACTION_IDS } from '../src/data/factions';
import { Bot } from '../src/ai/bot';
import { Match } from '../src/game/match';

type Style = 'waves' | 'auto' | 'hoard';
const args = (globalThis as unknown as { process: { argv: string[] } }).process.argv.slice(2);
const N = Number(args[0] ?? 3);
const scenario = args[1] ?? 'waves-vs-auto';
const [aStyle, bStyle] = scenario.split('-vs-') as [Style, Style];

function style(b: Bot, s: Style) {
  if (s === 'auto') b.waves = false;
  if (s === 'hoard') (b as unknown as { manageReserve: () => void }).manageReserve = () => {};
}

let aWins = 0, bWins = 0, draws = 0, time = 0, games = 0, peakReserve = 0;
for (let i = 0; i < FACTION_IDS.length; i++)
  for (let j = 0; j < FACTION_IDS.length; j++)
    for (let k = 0; k < N; k++)
      for (const side of [0, 1]) {
        const m = new Match({ mode: '1v1', playerFaction: FACTION_IDS[i], enemyFaction: FACTION_IDS[j], difficulty: 'normal', seed: 700 + k * 17 + i * 5 + j, human: false });
        style(m.bots[side], aStyle);
        style(m.bots[1 - side], bStyle);
        while (m.world.winner === null && m.world.time < 1500) {
          m.step();
          for (const p of m.world.players) peakReserve = Math.max(peakReserve, p.reserve.length);
        }
        games++;
        time += m.world.time;
        if (m.world.winner === null) draws++;
        else if (m.world.winner === side) aWins++;
        else bWins++;
      }
const avg = time / games;
console.log(
  `${aStyle} ${aWins} – ${bStyle} ${bWins} – draws ${draws}  (${((100 * aWins) / games).toFixed(0)}% for ${aStyle})  ` +
    `avg ${Math.floor(avg / 60)}:${String(Math.round(avg % 60)).padStart(2, '0')}  peak bar ${peakReserve} units`,
);
