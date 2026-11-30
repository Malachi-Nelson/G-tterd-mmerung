// AI-against-AI wars, to see the effect of a rules change. Usage: node tools/sim.mjs [games] [ticks]
import { newGame } from '../webapp/shared/engine.js';
import { advance } from '../webapp/shared/ai.js';
import { NATIONS, MAJORS, TERRITORIES, TERR_IDS } from '../webapp/shared/map.js';

const games = Number(process.argv[2] || 100);
const ticks = Number(process.argv[3] || 84);
const marks = [21, 42, 84].filter((t) => t <= ticks);
const stats = {};
for (const nid of MAJORS) stats[nid] = { alive: {}, ind: {}, top: 0 };
for (let g = 0; g < games; g++) {
  const s = newGame({ seed: 1000 + g });
  for (let t = 1; t <= ticks; t++) {
    advance(s);
    if (marks.includes(t)) {
      for (const nid of MAJORS) {
        const ind = TERR_IDS.filter((x) => s.terr[x].owner === nid).reduce((a, x) => a + TERRITORIES[x].ind, 0);
        stats[nid].alive[t] = (stats[nid].alive[t] || 0) + (s.nations[nid].exile ? 0 : 1);
        stats[nid].ind[t] = (stats[nid].ind[t] || 0) + ind;
      }
    }
  }
  const best = MAJORS.map((nid) => [nid, TERR_IDS.filter((x) => s.terr[x].owner === nid).reduce((a, x) => a + TERRITORIES[x].ind, 0)]).sort((a, b) => b[1] - a[1])[0][0];
  stats[best].top += 1;
}
console.log(`${games} wars of ${ticks} ticks, every nation run by the AI`);
console.log('nation'.padEnd(16) + marks.map((t) => `holds capital @${t}`.padEnd(20) + `industry @${t}`.padEnd(15)).join('') + 'strongest at end');
for (const nid of MAJORS) {
  console.log(NATIONS[nid].name.padEnd(16) + marks.map((t) => `${Math.round(100 * stats[nid].alive[t] / games)}%`.padEnd(20) + (stats[nid].ind[t] / games).toFixed(1).padEnd(15)).join('') + `${Math.round(100 * stats[nid].top / games)}%`);
}
