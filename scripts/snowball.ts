/**
 * Snowball check: how often does the side that is ahead at minute N go on to win?
 * Bot vs bot, every faction pair, both sides of the map. Lower "leader wins" = more comebacks.
 *   npx tsx scripts/snowball.ts [matchesPerSide] [homeKillBonus]
 * homeKillBonus overrides KILL_HOME.bonus (0 = mechanic off) so before/after can be compared.
 */
import { FACTION_IDS } from '../src/data/factions';
import type { FactionId } from '../src/data/types';
import { Match } from '../src/game/match';
import { KILL_HOME, type World } from '../src/sim/world';

const args = (globalThis as unknown as { process: { argv: string[] } }).process.argv.slice(2);
const N = Number(args[0] ?? 10);
if (args[1] !== undefined) KILL_HOME.bonus = Number(args[1]);

const CHECKS = [2, 3, 4, 5]; // minutes
const LEAD = 0.15; // a "real" lead: 15%+ more net worth than the other team

/** Gold in the bank plus everything sunk into living buildings (base cost + upgrades). */
function netWorth(w: World, team: number) {
  let v = 0;
  for (const p of w.players) if (p.team === team) v += p.gold;
  for (const b of w.buildings) {
    if (!b.alive || b.team !== team) continue;
    v += b.def.cost * (1 + 0.6 * ((b.rank * (b.rank - 1)) / 2));
  }
  return v;
}

const leads: Record<number, { games: number; leaderWon: number }> = {};
for (const c of CHECKS) leads[c] = { games: 0, leaderWon: 0 };
const coreLeads: Record<number, { games: number; leaderWon: number }> = {};
for (const c of CHECKS) coreLeads[c] = { games: 0, leaderWon: 0 };
const facWins: Record<string, number> = {};
const facGames: Record<string, number> = {};
let total = 0;
let totalTime = 0;
let timeouts = 0;

for (let i = 0; i < FACTION_IDS.length; i++) {
  for (let j = i + 1; j < FACTION_IDS.length; j++) {
    const a = FACTION_IDS[i];
    const b = FACTION_IDS[j];
    for (const [blue, red] of [[a, b], [b, a]] as [FactionId, FactionId][]) {
      for (let k = 0; k < N; k++) {
        const m = new Match({ mode: '1v1', playerFaction: blue, enemyFaction: red, difficulty: 'normal', seed: 900 + k * 13 + i * 3 + j, human: false });
        const w = m.world;
        const leader: Record<number, number | null> = {};
        const coreLeader: Record<number, number | null> = {};
        let next = 0;
        while (w.winner === null && w.time < 1500) {
          m.step();
          if (next < CHECKS.length && w.time >= CHECKS[next] * 60) {
            const c = CHECKS[next++];
            const n0 = netWorth(w, 0);
            const n1 = netWorth(w, 1);
            leader[c] = n0 > n1 * (1 + LEAD) ? 0 : n1 > n0 * (1 + LEAD) ? 1 : null;
            const h0 = w.cores[0].hp / w.cores[0].maxHp;
            const h1 = w.cores[1].hp / w.cores[1].maxHp;
            coreLeader[c] = h0 - h1 >= 0.15 ? 0 : h1 - h0 >= 0.15 ? 1 : null;
          }
        }
        total++;
        totalTime += w.time;
        facGames[blue] = (facGames[blue] ?? 0) + 1;
        facGames[red] = (facGames[red] ?? 0) + 1;
        if (w.winner === null) {
          timeouts++;
          continue;
        }
        const wf = w.winner === 0 ? blue : red;
        facWins[wf] = (facWins[wf] ?? 0) + 1;
        for (const c of CHECKS) {
          if (leader[c] != null) {
            leads[c].games++;
            if (leader[c] === w.winner) leads[c].leaderWon++;
          }
          if (coreLeader[c] != null) {
            coreLeads[c].games++;
            if (coreLeader[c] === w.winner) coreLeads[c].leaderWon++;
          }
        }
      }
    }
  }
}

const pct = (x: number, n: number) => (n ? `${Math.round((x / n) * 100)}%` : '·');
console.log(`KILL_HOME.bonus = ${KILL_HOME.bonus}   ${total} games, ${timeouts} timeouts, avg ${(totalTime / total / 60).toFixed(1)} min`);
for (const c of CHECKS) {
  const l = leads[c];
  const h = coreLeads[c];
  console.log(
    `  min ${c}: net-worth leader wins ${pct(l.leaderWon, l.games)} (${l.games} games with a lead)   ` +
      `core-HP leader wins ${pct(h.leaderWon, h.games)} (${h.games})`,
  );
}
console.log('  faction win%: ' + FACTION_IDS.map((f) => `${f} ${pct(facWins[f] ?? 0, facGames[f] ?? 0)}`).join('  '));
