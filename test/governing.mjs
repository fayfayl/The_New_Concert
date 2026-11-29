/*
 * The governing ideology: a party-led country whose laws carry it into another
 * ideology still governs by its party's. Governing support, the government
 * happiness term and the drift multiplier follow the party; the compass name
 * follows the laws.
 *
 *   node --max-old-space-size=6144 test/governing.mjs
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { install, fire } from './dom-shim.mjs';

const problems = [];
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dom = install(root);

process.on('uncaughtException', (e) => problems.push(['uncaught', e]));
process.on('unhandledRejection', (e) => problems.push(['rejection', e]));

const t0 = Date.now();
await import('../src/main.js');
for (let i = 0; i < 12000 && !(dom.frameQueue.length && globalThis.window.game); i++) await new Promise((r) => setTimeout(r, 50));
console.log(`booted in ${Date.now() - t0}ms`);
fire(dom.el('start-enter'), 'click');

const { state, governmentChanged } = await import('../src/core/core.js');
const gm = await import('../src/game/government.js');
const prov = await import('../src/game/province.js');
const nation = await import('../src/game/nation.js');
const panel = await import('../src/ui/panel.js');
const w = state.world;

const check = (what, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`);
  if (!ok) problems.push(['governing', new Error(`${what}${detail ? ': ' + detail : ''}`)]);
};

// Kanland, led by its Socialist Party.
const ID = 'KAN';
const gov = w.government.byPolity.get(ID);
const leader = w.government.leaders.leaders.find((l) => l.id === gov.leader);
const party = w.government.partyById.get(leader.party).ideology;
check('starts governing and holding its party ideology', prov.governingIdeologyOf(w, ID)?.name === party && prov.heldIdeology(w, ID)?.name === party, party);

// Another party in office moves the compass anchor: the position shifts by the pull times the change of anchor.
{
  const ideologies = w.government.ideologies;
  const point = (name) => ideologies.ideologies.find((i) => i.name === name);
  const was = panel.governmentPosition(w, ID);
  const other = w.government.parties.parties.find((x) => x.ideology !== party && point(x.ideology));
  const own = leader.party;
  leader.party = other.id;
  governmentChanged(new Set([ID]));
  const now = panel.governmentPosition(w, ID);
  const pull = ideologies.anchorPull;
  const want = [was.position[0] + pull * (point(other.ideology).economic - point(party).economic),
    was.position[1] + pull * (point(other.ideology).authority - point(party).authority)];
  check('a new party in office governs by its ideology', prov.governingIdeologyOf(w, ID)?.name === other.ideology, `${other.name}: ${other.ideology}`);
  check('the raw sum is untouched', now.raw[0] === was.raw[0] && now.raw[1] === was.raw[1]);
  check('the position moves by the pull times the anchor change', Math.abs(now.position[0] - want[0]) < 1e-9 && Math.abs(now.position[1] - want[1]) < 1e-9,
    `(${was.position.map((x) => x.toFixed(2)).join(', ')}) to (${now.position.map((x) => x.toFixed(2)).join(', ')}), pull ${pull}`);
  leader.party = own;
  governmentChanged(new Set([ID]));
  const back = panel.governmentPosition(w, ID);
  check('the party back in office restores the anchor', back.position[0] === was.position[0] && back.position[1] === was.position[1] && prov.governingIdeologyOf(w, ID)?.name === party);
}

// Every law at its most right-wing and authoritarian option, until the laws hold another ideology.
for (const [cat, c] of Object.entries(w.government.laws.categories)) {
  if (!(cat in gov.laws)) continue;
  const opts = c.options.filter((o) => o.compass);
  if (opts.length) gov.laws[cat] = opts.reduce((a, o) => (o.compass[0] + o.compass[1] > a.compass[0] + a.compass[1] ? o : a)).name;
}
governmentChanged(new Set([ID]));
const held = prov.heldIdeology(w, ID)?.name;
const position = panel.governmentPosition(w, ID).position;
check('the laws now hold another ideology', held && held !== party, `${held} at (${position.map((x) => x.toFixed(1)).join(', ')})`);
check('it still governs by its party ideology', prov.governingIdeologyOf(w, ID)?.name === party, prov.governingIdeologyOf(w, ID)?.name);

// Governing support reads the party ideology, not the held one.
const people = nation.provincesUnder(w, ID).map((q) => w.stats?.[q.id] || {});
const national = gm.nationalSupport(people);
const gs = nation.governingSupportOf(w, ID);
check('governing support is for the party ideology', gs.ideology === party && Math.abs(gs.support - gm.governingSupport(national, party)) < 1e-9,
  `${gs.ideology} ${gs.support.toFixed(3)}, held ${held} would be ${gm.governingSupport(national, held).toFixed(3)}`);
check('political power reads the same support', nation.politicalPowerOf(w, ID).ideology === party);

// The government happiness term reads support for the party ideology.
const p = nation.provincesUnder(w, ID).find((q) => w.stats?.[q.id]?.support);
const want = gm.supportHappiness(w.stats[p.id].support, party, w.government.ideologies);
const notHeld = gm.supportHappiness(w.stats[p.id].support, held, w.government.ideologies);
check('the government happiness term uses the party ideology', Math.abs(prov.ideologyHappiness(w, p) - want) < 1e-9, `${p.id}: ${want.toFixed(3)}, held would be ${notHeld.toFixed(3)}`);
const entry = (name) => w.government.ideologies.ideologies.find((i) => i.name === name);
const label = `${panel.demonymOf(entry(party))} government`;
const parts = prov.happinessOf(w, p, w.stats[p.id], new Date(Date.UTC(1926, 5, 10))).parts;
const term = parts.find(([k]) => k === label);
check('the term is labelled for the party ideology', term && Math.abs(term[1] - want) < 1e-9 && !parts.some(([k]) => k === `${panel.demonymOf(entry(held))} government`),
  term ? `${term[0]} ${term[1].toFixed(3)}` : `no "${label}" line`);

// The drift multiplier is measured from the party ideology's point.
const after = [position[0] + 10, position[1] + 10];
const drift = prov.driftMultiplierOf(w, ID, position, after);
const fromParty = gm.driftMultiplier(position, after, w.government.ideologies, party);
const fromHeld = gm.driftMultiplier(position, after, w.government.ideologies, held);
check('drift is measured from the party ideology', Math.abs(drift - fromParty) < 1e-12 && Math.abs(fromParty - fromHeld) > 1e-6,
  `×${drift.toFixed(4)}, from ${held} it would be ×${fromHeld.toFixed(4)}`);

console.log('');
if (problems.length) {
  console.log(`${problems.length} problem(s):\n`);
  for (const [where, err] of problems) console.log(`  [${where}] ${err.message}`);
  process.exitCode = 1;
} else {
  console.log('no problems');
}
process.exit(process.exitCode || 0);
