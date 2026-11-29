// Ideological support: how each province's following for the ideologies moves from day to day.

const VERSION = new URL(import.meta.url).search;
const { UNOWNED, realmOf } = await import(`../world/mapdata.js${VERSION}`);
const { UNALIGNED, harshShare, heldActs, nameOf, supportRate } = await import(`./government.js${VERSION}`);
const { CLOCK_EPOCH, DAY_MS, everyDay, invalidateBuffer, state } = await import(`../core/core.js${VERSION}`);

// Functions from other modules, filled in by main.js once every module has loaded.
let HAPPINESS_BASE, actEffect, forgetSupportReads, governingIdeologyOf, governingSupportBy, governmentPosition, happinessOf, ideologyHappiness, leaderParts, polityOf, provincesUnder, spiritById, spiritEffect, updateCard;
export function link(all) { ({ HAPPINESS_BASE, actEffect, forgetSupportReads, governingIdeologyOf, governingSupportBy, governmentPosition, happinessOf, ideologyHappiness, leaderParts, polityOf, provincesUnder, spiritById, spiritEffect, updateCard } = all); }

// Daily support modifier and the per-ideology key it is read by.
const SUPPORT_KEY = 'ideologySupportPerDay';
const supportKey = (name) => SUPPORT_KEY + '.' + name;
// Points a day the government gains or loses per point of happiness from 50, at the baseline share.
const HAPPINESS_RATE = 1 / 500;
// Points a law and a policy move toward the ideology they create.
const LAW_SUPPORT = 2;
const POLICY_SUPPORT = 1;
// Provinces worked out between pauses of the daily support.
const SUPPORT_SLICE = 25;

// A province's measures for how well a movement fits it.
function supportTraits(w, p, st) {
  const factories = (st.civilianFactories || 0) + (st.militaryFactories || 0);
  return {
    urbanisation: st.urbanisation ?? 0,
    factory: Math.min(1, factories / 6),
    mining: st.mining ?? null,
    harsh: harshShare(p.climate ?? w.byId?.get(p.id)?.climate),
  };
}

// Holds every share between 0 and 100 and the whole at 100.
function normaliseSupport(support) {
  let sum = 0;
  for (const [k, v] of Object.entries(support)) {
    const n = Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));
    support[k] = n;
    sum += n;
  }
  if (sum > 0) for (const k of Object.keys(support)) support[k] *= 100 / sum;
}

// Moves one ideology's share by n points, weighted by fit; the rest give or take in proportion to what they hold.
function moveSupport(support, name, n, ideology, traits) {
  if (!support || !n) return 0;
  const rate = ideology && traits
    ? supportRate(traits.urbanisation, ideology, traits.mining, traits.factory, traits.harsh)
    : { gain: 1, loss: 1 };
  const d = n > 0 ? n * rate.gain : n * rate.loss;
  const held = support[name] || 0;
  let rest = 0;
  for (const [k, v] of Object.entries(support)) if (k !== name && v > 0) rest += v;
  let moved = 0;
  if (d > 0) {
    moved = Math.min(d, rest);
    if (moved <= 0) return 0;
    for (const [k, v] of Object.entries(support)) if (k !== name && v > 0) support[k] = v - moved * v / rest;
    support[name] = held + moved;
  } else {
    moved = -Math.min(-d, held);
    if (moved >= 0) return 0;
    support[name] = held + moved;
    // With no other following, the loss goes to unaligned.
    if (rest > 0) for (const [k, v] of Object.entries(support)) { if (k !== name && v > 0) support[k] = v - moved * v / rest; }
    else support[UNALIGNED] = (support[UNALIGNED] || 0) - moved;
  }
  normaliseSupport(support);
  return moved;
}

// Points a day from happiness: a loss in proportion to the government's share, a gain to what it has yet to win, both against the supportHappiness baseline.
function happinessMove(happiness, share, baseline) {
  const d = (happiness - 50) * HAPPINESS_RATE;
  const held = share || 0;
  if (d < 0) return baseline > 0 ? d * held / baseline : 0;
  return baseline < 100 ? d * (100 - held) / (100 - baseline) : 0;
}

// The government's daily change in a province from its happiness, the government's own term left out.
function governmentDrift(w, p, st, today) {
  const governing = governingIdeologyOf(w, polityOf(w, p)?.id)?.name;
  if (!governing) return 0;
  const { parts } = happinessOf(w, p, st, today);
  const raw = HAPPINESS_BASE + parts.reduce((a, [, n]) => a + n, 0) - ideologyHappiness(w, p);
  const baseline = w.government?.ideologies?.supportHappiness?.baseline;
  return happinessMove(Math.max(0, Math.min(100, raw)), st.support?.[governing], baseline);
}

// Ideologies a polity's spirits, acts and leaders name in a daily support figure, cached for the day.
const namesBy = new Map();
function supportNames(w, id) {
  if (!id) return [];
  if (namesBy.has(id)) return namesBy.get(id);
  const g = w.government;
  const gov = g?.byPolity?.get(id);
  const names = new Set();
  if (gov) {
    const realm = realmOf(w.table, id);
    const above = realm && realm !== id ? g.byPolity.get(realm) || null : null;
    const governing = governingIdeologyOf(w, id)?.name || null;
    const add = (map, target = null) => {
      for (const k of Object.keys(map || {})) {
        const name = k === 'target' ? target : k === 'governing' ? governing : k;
        if (name && name !== 'all') names.add(name);
      }
    };
    for (const holder of [above, gov]) {
      for (const sid of holder?.spirits || []) add(spiritById(w, sid)?.effects?.[SUPPORT_KEY]);
      const leader = holder?.leader && (g.leaders?.leaders || []).find((l) => l.id === holder.leader);
      if (leader) add(leader.effects?.[SUPPORT_KEY]);
    }
    const held = heldActs(gov, above, g.defaults);
    for (const [cat, chosen] of Object.entries(held.laws)) {
      add(g.laws?.categories?.[cat]?.options?.find((o) => o.name === chosen)?.effects?.[SUPPORT_KEY]);
    }
    for (const x of held.policies) add(g.policies?.policies?.find((o) => o.name === nameOf(x))?.effects?.[SUPPORT_KEY], x?.target);
    for (const x of held.decrees) add(g.decrees?.decrees?.find((o) => o.name === nameOf(x))?.effects?.[SUPPORT_KEY], x?.target);
    for (const f of held.fading) {
      const table = f.policy ? g.policies?.policies : g.decrees?.decrees;
      add(table?.find((o) => o.name === nameOf(f))?.effects?.[SUPPORT_KEY], f.target);
    }
  }
  const out = [...names];
  namesBy.set(id, out);
  return out;
}

// A province's daily support figure for one ideology from spirits, acts and leaders.
function dailyFigure(w, p, name) {
  const key = supportKey(name);
  let n = 0;
  for (const [, v] of spiritEffect(w, p, key)) n += v;
  for (const [, v] of actEffect(w, p, key)) n += v;
  for (const [, v] of leaderParts(w, p, key)) n += v;
  return n;
}

// Every daily movement of a province's support, worked out from the day's state: [ideology, points].
function dailyMoves(w, p, st, today) {
  const holder = polityOf(w, p)?.id;
  const out = [];
  const governing = governingIdeologyOf(w, holder)?.name;
  if (governing) out.push([governing, governmentDrift(w, p, st, today)]);
  for (const name of supportNames(w, holder)) {
    const n = dailyFigure(w, p, name);
    if (n) out.push([name, n]);
  }
  return out;
}

// Forgets what was worked out from support.
function forgetSupport() {
  forgetSupportReads();
  governingSupportBy.clear();
}

// One day of support: every movement is worked out first, then applied.
function* supportSteps(w, day) {
  const today = new Date(CLOCK_EPOCH + day * DAY_MS);
  const table = new Map((w.government?.ideologies?.ideologies || []).map((i) => [i.name, i]));
  namesBy.clear();
  const moves = [];
  let worked = 0;
  for (const p of w.table?.provinces || []) {
    if (++worked % SUPPORT_SLICE === 0) yield;
    const st = w.stats?.[p.id];
    if (!st?.support || !Object.keys(st.support).length || !p.owner || p.owner === UNOWNED) continue;
    const list = dailyMoves(w, p, st, today);
    if (list.length) moves.push([p, st, list]);
  }
  for (const [p, st, list] of moves) {
    const traits = supportTraits(w, p, st);
    for (const [name, n] of list) moveSupport(st.support, name, n, table.get(name) || null, traits);
  }
  forgetSupport();
  if (state.mode === 'ideology') invalidateBuffer();
  if (state.selected) updateCard();
}
everyDay(supportSteps);

// Adopting a law or a policy moves every province of the country toward the ideology nearest the position it creates.
function adoptionSupport(w, id, points) {
  const position = governmentPosition(w, id)?.position;
  const table = w.government?.ideologies?.ideologies || [];
  if (!position || !table.length) return null;
  let nearest = null, best = Infinity;
  for (const i of table) {
    const d = Math.hypot(position[0] - i.economic, position[1] - i.authority);
    if (d < best) { best = d; nearest = i; }
  }
  for (const q of provincesUnder(w, id)) {
    const st = w.stats?.[q.id];
    if (!st?.support || !Object.keys(st.support).length) continue;
    moveSupport(st.support, nearest.name, points, nearest, supportTraits(w, q, st));
  }
  forgetSupport();
  if (state.mode === 'ideology') invalidateBuffer();
  return nearest.name;
}

export { SUPPORT_KEY, supportKey, HAPPINESS_RATE, LAW_SUPPORT, POLICY_SUPPORT, SUPPORT_SLICE, supportTraits, normaliseSupport, moveSupport, happinessMove, governmentDrift, supportNames, dailyFigure, dailyMoves, forgetSupport, supportSteps, adoptionSupport };
