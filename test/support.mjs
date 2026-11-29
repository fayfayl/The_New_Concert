/*
 * Daily ideological support: the government gains or loses on happiness,
 * spirits, acts and leaders add their daily figures, every movement is
 * weighted by fit and shared in proportion, and each province stays summed
 * to 100. Laws and policies move support toward the ideology they create.
 *
 *   node --max-old-space-size=6144 test/support.mjs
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

const { state, governmentChanged, CLOCK_EPOCH, DAY_MS, finish } = await import('../src/core/core.js');
const gm = await import('../src/game/government.js');
const prov = await import('../src/game/province.js');
const nation = await import('../src/game/nation.js');
const sup = await import('../src/game/support.js');
const w = state.world;
const game = globalThis.window.game;
const table = new Map(w.government.ideologies.ideologies.map((i) => [i.name, i]));
const today = new Date(CLOCK_EPOCH);

const check = (what, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`);
  if (!ok) problems.push(['support', new Error(`${what}${detail ? ': ' + detail : ''}`)]);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const sum = (s) => Object.values(s).reduce((a, b) => a + b, 0);
const provincesOf = (id) => w.table.provinces.filter((q) => q.owner === id && w.stats[q.id]?.support);
const meanOver = (qs, f) => {
  let n = 0, t = 0;
  for (const q of qs) { const pop = w.stats[q.id].population || 0; n += pop; t += pop * f(q); }
  return n ? t / n : 0;
};

// The government's happiness rule: (happiness - 50) / 500 * support / baseline a day, before fit.
const BASELINE = w.government.ideologies.supportHappiness.baseline;
check('the baseline is the supportHappiness baseline', BASELINE === 21, String(BASELINE));
check('gain: happiness 70 at support 21 gives +0.04 a day before fit', near(sup.happinessMove(70, 21, BASELINE), 0.04));
check('gain: happiness 70 at support 60.5 gives +0.02 a day before fit', near(sup.happinessMove(70, 60.5, BASELINE), 0.02));
check('gain: happiness 70 at support 100 gives nothing', near(sup.happinessMove(70, 100, BASELINE), 0));
check('loss: happiness 30 at support 21 takes 0.04 a day before fit', near(sup.happinessMove(30, 21, BASELINE), -0.04));
check('loss: happiness 30 at support 10.5 takes 0.02 a day before fit', near(sup.happinessMove(30, 10.5, BASELINE), -0.02));
check('loss: happiness 30 at support 0 takes nothing', near(sup.happinessMove(30, 0, BASELINE), 0));
{
  const p = provincesOf('KAN')[0];
  const st = w.stats[p.id];
  const { parts } = prov.happinessOf(w, p, st, today);
  const own = prov.ideologyHappiness(w, p);
  const raw = prov.HAPPINESS_BASE + parts.reduce((a, [, n]) => a + n, 0) - own;
  const share = st.support[prov.governingIdeologyOf(w, 'KAN').name] || 0;
  const h = Math.max(0, Math.min(100, raw));
  const want = (h - 50) / 500 * (h < 50 ? share / BASELINE : (100 - share) / (100 - BASELINE));
  check('the rule reads happiness without the government term, scaled by the share', near(sup.governmentDrift(w, p, st, today), want), `${p.id}: term ${own.toFixed(2)}, happiness ${h.toFixed(2)}, share ${share.toFixed(2)}, drift ${want.toFixed(5)}`);
}

// Sharing in proportion, at a rate of 1.
{
  const s = { A: 50, B: 30, C: 20 };
  sup.moveSupport(s, 'A', 10, null, null);
  check('a gain is taken from the rest in proportion', near(s.A, 60) && near(s.B, 24) && near(s.C, 16), JSON.stringify(s));
  const t = { A: 50, B: 30, C: 20 };
  sup.moveSupport(t, 'A', -10, null, null);
  check('a loss is shared among the rest in proportion', near(t.A, 40) && near(t.B, 36) && near(t.C, 24), JSON.stringify(t));
  const u = { A: 50, B: 50, C: 0 };
  sup.moveSupport(u, 'A', -10, null, null);
  check('a movement with no following gains nothing', near(u.C, 0) && near(u.B, 60), JSON.stringify(u));
  const v = { A: 100 };
  sup.moveSupport(v, 'A', -5, null, null);
  check('with no other following a loss goes to unaligned', near(v.A, 95) && near(v[gm.UNALIGNED], 5), JSON.stringify(v));
  const x = { A: 70, B: 30 };
  sup.moveSupport(x, 'C', 4, null, null);
  check('a gain for a movement with none starts a following', near(x.C, 4) && near(sum(x), 100), JSON.stringify(x));
}

// Fit: a gain is weighted by 0.5 + fit, a loss by 1.5 - fit.
{
  const p = provincesOf('TWD')[0];
  const st = w.stats[p.id];
  const traits = sup.supportTraits(w, p, st);
  const ideo = table.get('Fascism');
  const rate = gm.supportRate(traits.urbanisation, ideo, traits.mining, traits.factory, traits.harsh);
  const s = { Fascism: 20, Liberalism: 80 };
  const moved = sup.moveSupport(s, 'Fascism', 1, ideo, traits);
  check('a gain is weighted by 0.5 + fit', near(moved, rate.gain) && near(s.Fascism, 20 + rate.gain), `gain ×${rate.gain.toFixed(3)}`);
  const t = { Fascism: 20, Liberalism: 80 };
  const lost = sup.moveSupport(t, 'Fascism', -1, ideo, traits);
  check('a loss is weighted by 1.5 - fit', near(lost, -rate.loss) && near(t.Fascism, 20 - rate.loss), `loss ×${rate.loss.toFixed(3)}`);
  check('gain and loss weights sum to 2', near(rate.gain + rate.loss, 2));
}

// Clamping and renormalising.
{
  const s = { A: 90, B: 10 };
  sup.moveSupport(s, 'A', 20, null, null);
  check('a gain is capped at what the rest hold', near(s.A, 100) && near(s.B, 0), JSON.stringify(s));
  const t = { A: 80, B: 40, C: -5 };
  sup.normaliseSupport(t);
  check('shares are held between 0 and 100 and summed to 100', t.C === 0 && near(sum(t), 100) && Object.values(t).every((v) => v >= 0 && v <= 100), JSON.stringify(t));
}

// A spirit's figure spreads over the country's provinces with its mean held.
{
  const id = 'AMY';
  const qs = provincesOf(id);
  const key = sup.supportKey('National syndicalism');
  const mean = meanOver(qs, (q) => prov.spiritEffect(w, q, key).reduce((a, [, n]) => a + n, 0));
  const vals = qs.map((q) => prov.spiritEffect(w, q, key).reduce((a, [, n]) => a + n, 0));
  check('a spirit figure is spread with its population mean held', near(mean, 0.015, 1e-9) && Math.max(...vals) > Math.min(...vals), `mean ${mean.toFixed(4)}, ${Math.min(...vals).toFixed(4)} to ${Math.max(...vals).toFixed(4)}`);
}

// A leader's figure is charged in each of the leader's provinces.
{
  const id = 'TWD';
  const leader = w.government.leaders.leaders.find((l) => l.id === w.government.byPolity.get(id).leader);
  const entry = Object.entries(leader?.effects?.ideologySupportPerDay || {})[0];
  if (entry) {
    const [name, n] = entry;
    const vals = provincesOf(id).map((q) => prov.leaderParts(w, q, sup.supportKey(name)).reduce((a, [, v]) => a + v, 0));
    check('a leader figure is charged in every province', vals.every((v) => near(v, n)), `${leader.name}: ${name} ${n}`);
  } else {
    check('a leader figure is charged in every province', true, 'no leader in TWD carries one');
  }
}

// Propaganda: +0.02 a day to the governing ideology in every province.
{
  const id = 'AUS';
  const governing = prov.governingIdeologyOf(w, id).name;
  const vals = provincesOf(id).map((q) => prov.actEffect(w, q, sup.supportKey(governing))
    .filter(([label]) => /propaganda/i.test(label)).reduce((a, [, n]) => a + n, 0));
  check('Propaganda adds 0.02 a day to the governing ideology in every province', vals.length > 0 && vals.every((v) => near(v, 0.02)), `${governing}, ${vals.length} provinces`);
  check('Propaganda names the governing ideology', sup.supportNames(w, id).includes(governing));
}

// Acts aimed at every movement do not fire.
{
  const id = 'AMY';
  const gov = w.government.byPolity.get(id);
  check('AMY holds Ban parties on "all"', (gov.decrees || []).some((d) => gm.nameOf(d) === 'Ban parties' && d.target === 'all'));
  check('"all" is never a support name', !sup.supportNames(w, id).includes('all'));
  const banned = provincesOf(id).flatMap((q) => w.government.ideologies.ideologies.flatMap((i) =>
    prov.actEffect(w, q, sup.supportKey(i.name)).filter(([label]) => /ban/i.test(label))));
  check('Ban parties on "all" moves no support', banned.length === 0, `${banned.length} lines`);
}

// Ban parties on one movement: -0.05 a day, spread by where it has its following, mean held.
{
  const id = 'KAN';
  const target = 'Communism';
  game.addDecree(id, 'Ban parties', target);
  const gov = w.government.byPolity.get(id);
  for (const d of gov.decrees) if (gm.nameOf(d) === 'Ban parties' && d.target === target) d.strength = 1;
  governmentChanged(new Set([id]));
  const qs = provincesOf(id);
  const key = sup.supportKey(target);
  const fig = (q) => prov.actEffect(w, q, key).filter(([label]) => /ban/i.test(label)).reduce((a, [, n]) => a + n, 0);
  const mean = meanOver(qs, fig);
  check('Ban parties takes 0.05 a day on the population mean', near(mean, -0.05, 1e-9), `mean ${mean.toFixed(5)}`);
  const ranked = [...qs].sort((a, b) => (w.stats[a.id].support[target] || 0) - (w.stats[b.id].support[target] || 0));
  check('it falls hardest where the movement has its following', fig(ranked[ranked.length - 1]) <= fig(ranked[0]),
    `${ranked[0].id} ${fig(ranked[0]).toFixed(4)}, ${ranked[ranked.length - 1].id} ${fig(ranked[ranked.length - 1]).toFixed(4)}`);
  const q = ranked[ranked.length - 1];
  const s = { ...w.stats[q.id].support };
  const before = s[target] || 0;
  sup.moveSupport(s, target, sup.dailyFigure(w, q, target), table.get(target), sup.supportTraits(w, q, w.stats[q.id]));
  check('the movement loses and the rest gain', s[target] < before && near(sum(s), 100), `${before.toFixed(3)} to ${s[target].toFixed(3)}`);
  game.removeDecree(id, 'Ban parties', target);
}

// A law moves 2 points and a policy 1 toward the ideology nearest the position it creates.
{
  const id = 'SAN';
  const q = provincesOf(id)[0];
  const st = w.stats[q.id];
  const before = { ...st.support };
  game.setLaw(id, 'personalTax', 'Punitive taxation');
  const pos = (await import('../src/ui/panel.js')).governmentPosition(w, id).position;
  let nearest = null, best = Infinity;
  for (const i of w.government.ideologies.ideologies) {
    const d = Math.hypot(pos[0] - i.economic, pos[1] - i.authority);
    if (d < best) { best = d; nearest = i; }
  }
  const traits = sup.supportTraits(w, q, st);
  const rate = gm.supportRate(traits.urbanisation, nearest, traits.mining, traits.factory, traits.harsh);
  const want = { ...before };
  sup.moveSupport(want, nearest.name, sup.LAW_SUPPORT, nearest, traits);
  check('an adopted law moves 2 points toward the ideology it creates', near(st.support[nearest.name], want[nearest.name], 1e-9),
    `${nearest.name}: ${(before[nearest.name] || 0).toFixed(3)} to ${st.support[nearest.name].toFixed(3)} (×${rate.gain.toFixed(3)})`);
  const mid = { ...st.support };
  game.addPolicy(id, 'Public works');
  const pos2 = (await import('../src/ui/panel.js')).governmentPosition(w, id).position;
  let near2 = null, best2 = Infinity;
  for (const i of w.government.ideologies.ideologies) {
    const d = Math.hypot(pos2[0] - i.economic, pos2[1] - i.authority);
    if (d < best2) { best2 = d; near2 = i; }
  }
  const want2 = { ...mid };
  sup.moveSupport(want2, near2.name, sup.POLICY_SUPPORT, near2, traits);
  check('a started policy moves 1 point toward the ideology it creates', near(st.support[near2.name], want2[near2.name], 1e-9),
    `${near2.name}: ${(mid[near2.name] || 0).toFixed(3)} to ${st.support[near2.name].toFixed(3)}`);
}

// One day: every province stays summed to 100; a province without an entry stays without one.
{
  const bare = w.table.provinces.find((q) => w.stats[q.id] && q.owner && q.owner !== 'NONE');
  const kept = w.stats[bare.id].support;
  delete w.stats[bare.id].support;
  const empty = w.table.provinces.find((q) => q !== bare && w.stats[q.id]?.support);
  const keptEmpty = w.stats[empty.id].support;
  w.stats[empty.id].support = {};
  const snapshot = Object.fromEntries(Object.entries(w.stats).filter(([, s]) => s.support).map(([k, s]) => [k, { ...s.support }]));
  finish(sup.supportSteps(w, 1));
  check('a province with no entry stays without one', w.stats[bare.id].support === undefined);
  check('a province with an empty entry stays empty', Object.keys(w.stats[empty.id].support).length === 0);
  let off = 0, moved = 0;
  for (const [k, s] of Object.entries(w.stats)) {
    if (!s.support || !Object.keys(s.support).length) continue;
    if (!near(sum(s.support), 100, 1e-6) || Object.values(s.support).some((v) => v < 0 || v > 100 || !Number.isFinite(v))) off++;
    if (JSON.stringify(s.support) !== JSON.stringify(snapshot[k])) moved++;
  }
  check('after a day every province sums to 100 within 0..100', off === 0, `${off} off`);
  check('a day moves support', moved > 0, `${moved} provinces moved`);
  w.stats[bare.id].support = kept;
  w.stats[empty.id].support = keptEmpty;
}

// Governing support reads the moved shares the next time it is asked.
{
  const id = 'KAN';
  const was = nation.governingSupportOf(w, id).support;
  for (const q of provincesOf(id)) sup.moveSupport(w.stats[q.id].support, prov.governingIdeologyOf(w, id).name, 5, null, null);
  sup.forgetSupport();
  const now = nation.governingSupportOf(w, id).support;
  check('governing support follows moved shares', now > was + 4, `${was.toFixed(2)} to ${now.toFixed(2)}`);
}

if (problems.length) {
  for (const [where, e] of problems) console.log(`FAIL ${where}: ${e?.message || e}`);
  process.exit(1);
}
console.log('\nno problems');
process.exit(0);
