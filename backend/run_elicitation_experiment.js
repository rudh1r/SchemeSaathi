#!/usr/bin/env node
/**
 * Follow-up question policy experiment for the deterministic eligibility engine.
 *
 * Question: when the engine returns "Insufficient Information", which attribute
 * should the assistant ask for next, and how many questions are needed before the
 * engine reaches a decision?
 *
 * Protocol (no database, no LLM; fully deterministic given --seed):
 *   1. Take every labelled case where the engine already predicts the ground truth
 *      as Eligible or Ineligible from the full profile (the "source cases").
 *   2. Hide h attributes (h = 1, 2, 3) that appear in the scheme's mandatory
 *      conditions. Keep only sessions where the hidden profile is undecided
 *      ("Insufficient Information").
 *   3. A policy repeatedly picks one unresolved attribute to ask about. The
 *      simulated user reveals the hidden true value, or answers "don't know" with
 *      probability d (the attribute then stays unknown and is not asked again).
 *      Attributes that the benchmark profile never contained cannot be answered
 *      and are always treated as "don't know" (they still cost one question).
 *   4. The session ends when the engine is decisive or no askable attribute is left.
 *   5. Policies are compared with scheme-level k-fold cross-validation: priors used
 *      by the data-driven policy are estimated on training schemes only.
 *
 * Policies: rule_order (first unresolved condition), random, violation_prior
 * (attribute that most often disqualifies, estimated on training schemes).
 * An oracle lower bound is reported at d = 0.
 *
 * Noisy-answer extension: with probability epsilon the simulated user misreports an
 * attribute (a value drawn from other benchmark profiles). Because the engine never
 * guesses, a wrong answer can still yield a wrong decision; the script reports how
 * often (false Eligible, false Ineligible) at d = 0.
 *
 * Usage (from the backend folder):
 *   node run_elicitation_experiment.js [--dataset eligibility_test_cases_v2.json]
 *        [--reps 30] [--seed 7] [--folds 5] [--output elicitation]
 * Writes <output>_metrics.json and prints summary tables.
 */
const fs = require('fs');
const path = require('path');
const { evaluateScheme, evaluateCondition } = require('./src/eligibility/evaluate');
const { normaliseProfile } = require('./src/eligibility/profile');

// ---------------------------------------------------------------- arguments
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const DATASET = path.resolve(process.cwd(), arg('dataset', path.join(__dirname, 'eligibility_test_cases_v2.json')));
const REPS = Number(arg('reps', 30));
const SEED = Number(arg('seed', 7));
const FOLDS = Number(arg('folds', 5));
const OUTPUT = String(arg('output', 'elicitation')).replace(/[^a-z0-9_-]/gi, '');
const H_VALUES = [1, 2, 3];
const DK_VALUES = [0, 0.1, 0.2, 0.3];
const POLICIES = ['rule_order', 'random', 'violation_prior'];
const NOISE_VALUES = [0, 0.05, 0.1]; // probability that an answer is misreported (d = 0)
// Noise variants; '+confirm' re-asks the disqualifying answer(s) before concluding Ineligible.
const NOISE_VARIANTS = [
  { name: 'rule_order', policy: 'rule_order', confirm: false },
  { name: 'random', policy: 'random', confirm: false },
  { name: 'violation_prior', policy: 'violation_prior', confirm: false },
  { name: 'rule_order+confirm', policy: 'rule_order', confirm: true },
  { name: 'violation_prior+confirm', policy: 'violation_prior', confirm: true },
];
const BOOT = 1000;
const ISI = 'Insufficient Information';

// ---------------------------------------------------------------- utilities
function mulberry32(a) {
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function shuffled(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const r2 = (x) => (x == null ? null : Number(x.toFixed(2)));
const r4 = (x) => (x == null ? null : Number(x.toFixed(4)));
const toArr = (v) => (Array.isArray(v) ? v : [v]);

// Normalised attributes that are derived together and must be hidden / revealed together.
const UNITS = { income: ['income', 'monthly_income'], land_acres: ['land_acres', 'land_hectares'] };
const UNIT_OF = { income: 'income', monthly_income: 'income', land_acres: 'land_acres', land_hectares: 'land_acres' };
const unitKey = (attr) => UNIT_OF[attr] || attr;
const unitAttrs = (unit) => UNITS[unit] || [unit];

// ---------------------------------------------------------------- rules
function loadSchemes(names) {
  const unique = [...new Set(names)];
  const stubs = unique.map((n) => ({ _id: n, scheme_name: n }));
  try {
    const { attachRules } = require('./src/eligibility/service');
    const out = attachRules(stubs);
    const ok = out.filter((s) => s.eligibility_rules && Array.isArray(s.eligibility_rules.conditions));
    if (ok.length >= stubs.length * 0.9) return { schemes: out, source: 'attachRules (service.js)' };
  } catch (err) {
    console.warn(`attachRules unavailable (${err.message}); falling back to rule files.`);
  }
  const dir = path.join(__dirname, 'src', 'eligibility');
  const rules = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  let curated = {};
  try { curated = JSON.parse(fs.readFileSync(path.join(dir, 'curated-rules.json'), 'utf8')); } catch { /* optional */ }
  const merged = { ...rules, ...curated };
  const lower = new Map(Object.entries(merged).map(([k, v]) => [k.toLowerCase(), v]));
  const schemes = stubs.map((s) => ({ ...s, eligibility_rules: lower.get(s.scheme_name.toLowerCase()) }));
  return { schemes, source: 'rules.json + curated-rules.json' };
}

const conditionsOf = (scheme) => scheme.eligibility_rules?.conditions || [];

/** Attributes referenced by mandatory conditions (including any_of alternatives). */
function mandatoryAttrs(scheme) {
  const out = new Set();
  const walk = (c) => {
    if (c.op === 'any_of') toArr(c.value).forEach((g) => toArr(g).forEach(walk));
    else out.add(c.attr);
  };
  conditionsOf(scheme).filter((c) => !c.optional).forEach(walk);
  return out;
}

/** Unresolved mandatory attributes (as units), in rule order. */
function unknownUnits(scheme, attrs) {
  const units = [];
  const add = (attr) => { const u = unitKey(attr); if (!units.includes(u)) units.push(u); };
  for (const c of conditionsOf(scheme)) {
    if (c.optional) continue;
    const r = evaluateCondition(c, attrs);
    if (r.state !== 'unknown') continue;
    if (c.op === 'any_of') {
      for (const g of toArr(c.value)) {
        for (const inner of toArr(g)) {
          if (evaluateCondition({ ...inner, optional: true }, attrs).state === 'unknown') add(inner.attr);
        }
      }
    } else add(c.attr);
  }
  return units;
}

/** Units referenced by violated mandatory conditions. */
function violatedUnits(scheme, attrs) {
  const units = [];
  const add = (attr) => { const u = unitKey(attr); if (!units.includes(u)) units.push(u); };
  for (const c of conditionsOf(scheme)) {
    if (c.optional) continue;
    if (evaluateCondition(c, attrs).state !== 'violated') continue;
    if (c.op === 'any_of') toArr(c.value).forEach((g) => toArr(g).forEach((inner) => add(inner.attr)));
    else add(c.attr);
  }
  return units;
}

const status = (scheme, attrs) => evaluateScheme(scheme, attrs).status;

function withoutUnits(attrs, units) {
  const copy = { ...attrs };
  for (const u of units) for (const a of unitAttrs(u)) delete copy[a];
  return copy;
}

// ---------------------------------------------------------------- priors
function computePriors(trainCases) {
  const stat = new Map();
  for (const c of trainCases) {
    for (const cond of conditionsOf(c.scheme)) {
      if (cond.optional || cond.op === 'any_of') continue; // alternatives are not disqualifying
      const r = evaluateCondition(cond, c.truth);
      if (r.state === 'unknown') continue;
      const u = unitKey(cond.attr);
      const s = stat.get(u) || [0, 0];
      if (r.state === 'violated') s[0] += 1; else s[1] += 1;
      stat.set(u, s);
    }
  }
  const priors = new Map();
  for (const [u, [v, s]] of stat) priors.set(u, (v + 1) / (v + s + 2));
  return priors;
}

// ---------------------------------------------------------------- noisy answers
function buildValuePool(prepared) {
  const pool = new Map();
  for (const p of prepared) {
    for (const [a, v] of Object.entries(p.truth)) {
      if (!pool.has(a)) pool.set(a, new Map());
      pool.get(a).set(JSON.stringify(v), v);
    }
  }
  return new Map([...pool].map(([a, m]) => [a, [...m.values()]]));
}

/** Misreport one unit: returns attribute overrides, or null if no alternative value exists. */
function wrongAnswer(unit, truth, pool, rng) {
  const main = unit === 'income' ? 'income' : unit === 'land_acres' ? 'land_acres' : unit;
  const alternatives = (pool.get(main) || []).filter((v) => JSON.stringify(v) !== JSON.stringify(truth[main]));
  if (!alternatives.length) return null;
  const value = alternatives[Math.floor(rng() * alternatives.length)];
  const out = { [main]: value };
  if (unit === 'income') out.monthly_income = Math.round(Number(value) / 12);
  if (unit === 'land_acres') out.land_hectares = Number((Number(value) / 2.47105).toFixed(3));
  return out;
}

// ---------------------------------------------------------------- policies
const PICK = {
  rule_order: (cands) => cands[0],
  random: (cands, ctx) => cands[Math.floor(ctx.rng() * cands.length)],
  violation_prior: (cands, ctx) => {
    let best = cands[0];
    let bestP = ctx.priors.get(best) ?? 0.5;
    for (const c of cands.slice(1)) {
      const p = ctx.priors.get(c) ?? 0.5;
      if (p > bestP) { best = c; bestP = p; }
    }
    return best;
  },
};

function runSession(scheme, truth, hidden, policy, dk, ctx, noise = 0, pool = null, confirm = false) {
  let attrs = withoutUnits(truth, hidden);
  const dontKnow = new Set();
  const answered = new Map(); // unit -> attribute overrides the user gave
  const confirmed = new Set();
  let asked = 0;
  const dkRng = mulberry32(hashSeed(SEED, 'dk', ctx.key));
  const noiseRng = mulberry32(hashSeed(SEED, 'noise', ctx.key));
  const askUnit = (unit) => {
    const wrong = noise > 0 && noiseRng() < noise ? wrongAnswer(unit, truth, pool, noiseRng) : null;
    if (wrong) return wrong;
    const out = {};
    for (const a of unitAttrs(unit)) if (a in truth) out[a] = truth[a];
    return out;
  };
  for (;;) {
    const st = status(scheme, attrs);
    if (confirm && st === 'Ineligible') {
      const todo = violatedUnits(scheme, attrs).filter((u) => answered.has(u) && !confirmed.has(u));
      if (todo.length) {
        for (const u of todo) {
          confirmed.add(u);
          const first = answered.get(u);
          const second = askUnit(u); asked += 1;
          let chosen = first;
          if (JSON.stringify(second) !== JSON.stringify(first)) {
            const third = askUnit(u); asked += 1;
            chosen = JSON.stringify(third) === JSON.stringify(first) ? first : third;
          }
          answered.set(u, chosen);
          attrs = { ...attrs, ...chosen };
        }
        continue;
      }
    }
    if (st !== ISI) return { status: st, asked };
    const cands = unknownUnits(scheme, attrs).filter((u) => !dontKnow.has(u));
    if (!cands.length) return { status: st, asked };
    const pick = PICK[policy](cands, ctx);
    asked += 1;
    const answerable = unitAttrs(pick).some((a) => a in truth);
    if (!answerable || dkRng() < dk) { dontKnow.add(pick); continue; }
    const ans = askUnit(pick);
    answered.set(pick, ans);
    attrs = { ...attrs, ...ans };
  }
}

/** Fewest questions that could possibly decide the session (d = 0). */
function oracleQuestions(scheme, truth, hidden) {
  const base = withoutUnits(truth, hidden);
  const cands = unknownUnits(scheme, base).filter((u) => unitAttrs(u).some((a) => a in truth));
  for (const u of cands) {
    const attrs = { ...base };
    for (const a of unitAttrs(u)) if (a in truth) attrs[a] = truth[a];
    if (status(scheme, attrs) === 'Ineligible') return 1;
  }
  return cands.length;
}

// ---------------------------------------------------------------- statistics
function clusterBootstrap(rows, valueFn, rng) {
  const byScheme = new Map();
  for (const r of rows) {
    if (!byScheme.has(r.scheme)) byScheme.set(r.scheme, []);
    byScheme.get(r.scheme).push(r);
  }
  const groups = [...byScheme.values()];
  if (groups.length < 2) return [null, null];
  const stats = [];
  for (let b = 0; b < BOOT; b += 1) {
    let sum = 0; let n = 0;
    for (let i = 0; i < groups.length; i += 1) {
      const g = groups[Math.floor(rng() * groups.length)];
      for (const r of g) { const v = valueFn(r); if (v != null) { sum += v; n += 1; } }
    }
    if (n) stats.push(sum / n);
  }
  stats.sort((a, b) => a - b);
  return [stats[Math.floor(0.025 * stats.length)], stats[Math.floor(0.975 * stats.length)]];
}

// ---------------------------------------------------------------- main
function main() {
  const cases = JSON.parse(fs.readFileSync(DATASET, 'utf8'));
  const { schemes, source } = loadSchemes(cases.map((c) => c.scheme));
  const byName = new Map(schemes.map((s) => [s.scheme_name.toLowerCase(), s]));

  const prepared = [];
  const skipped = [];
  for (const c of cases) {
    const scheme = byName.get(String(c.scheme).toLowerCase());
    if (!scheme || !scheme.eligibility_rules) { skipped.push(c.id); continue; }
    const truth = normaliseProfile(c.profile_fields || {}).attributes;
    prepared.push({ id: c.id, scheme, schemeName: scheme.scheme_name, truth, label: c.ground_truth, predicted: status(scheme, truth) });
  }

  // Sanity check: the full-information engine must reproduce the benchmark result.
  const correct = prepared.filter((p) => p.predicted === p.label).length;
  const baseline = {
    rules_source: source,
    cases: cases.length,
    evaluated: prepared.length,
    skipped: skipped.length,
    correct,
    accuracy_pct: r2((100 * correct) / (prepared.length || 1)),
    abstentions: prepared.filter((p) => p.predicted === ISI && p.label !== ISI).length,
    false_eligible: prepared.filter((p) => p.predicted === 'Eligible' && p.label !== 'Eligible').length,
    false_ineligible: prepared.filter((p) => p.predicted === 'Ineligible' && p.label !== 'Ineligible').length,
  };
  console.log('Baseline (full profile):', baseline);
  console.log('CHECK: expected 120/133 correct (90.23%) with 13 abstentions and 0 false Eligible/Ineligible.\n');

  const sources = prepared.filter((p) => p.predicted === p.label && p.predicted !== ISI);

  // Scheme-level folds.
  const schemeNames = shuffled([...new Set(prepared.map((p) => p.schemeName))], mulberry32(hashSeed(SEED, 'folds')));
  const foldOf = new Map(schemeNames.map((n, i) => [n, i % FOLDS]));
  const priorsByFold = [];
  for (let f = 0; f < FOLDS; f += 1) {
    priorsByFold.push(computePriors(prepared.filter((p) => foldOf.get(p.schemeName) !== f)));
  }

  // Sessions.
  const sessions = []; // {policy,h,dk,key,scheme,label,asked,status,oracle}
  const noisy = []; // same fields plus noise
  const pool = buildValuePool(prepared);
  let excluded = 0;
  for (const p of sources) {
    const fold = foldOf.get(p.schemeName);
    const priors = priorsByFold[fold];
    const hideable = [];
    for (const a of mandatoryAttrs(p.scheme)) {
      if (a in p.truth && !hideable.includes(unitKey(a))) hideable.push(unitKey(a));
    }
    for (const h of H_VALUES) {
      if (hideable.length < h) continue;
      for (let rep = 0; rep < REPS; rep += 1) {
        const rng = mulberry32(hashSeed(SEED, 'hide', p.id, h, rep));
        const hidden = shuffled(hideable, rng).slice(0, h);
        if (status(p.scheme, withoutUnits(p.truth, hidden)) !== ISI) { excluded += 1; continue; }
        const oracle = oracleQuestions(p.scheme, p.truth, hidden);
        for (const dk of DK_VALUES) {
          const key = `${p.id}|${h}|${rep}|${dk}`;
          for (const policy of POLICIES) {
            const ctx = { priors, key, rng: mulberry32(hashSeed(SEED, 'pol', policy, key)) };
            const res = runSession(p.scheme, p.truth, hidden, policy, dk, ctx);
            sessions.push({
              policy, h, dk, key, scheme: p.schemeName, label: p.label,
              asked: res.asked, status: res.status, oracle: dk === 0 ? oracle : null,
            });
          }
        }
        for (const noise of NOISE_VALUES) {
          const key = `${p.id}|${h}|${rep}|noise${noise}`;
          for (const v of NOISE_VARIANTS) {
            const ctx = { priors, key, rng: mulberry32(hashSeed(SEED, 'pol', v.policy, key)) };
            const res = runSession(p.scheme, p.truth, hidden, v.policy, 0, ctx, noise, pool, v.confirm);
            noisy.push({ policy: v.name, h, noise, scheme: p.schemeName, label: p.label, asked: res.asked, status: res.status });
          }
        }
      }
    }
  }

  // Aggregate.
  const bootRng = mulberry32(hashSeed(SEED, 'boot'));
  const results = [];
  for (const h of H_VALUES) {
    for (const dk of DK_VALUES) {
      const ref = new Map(sessions.filter((s) => s.h === h && s.dk === dk && s.policy === 'rule_order').map((s) => [s.key, s]));
      for (const policy of POLICIES) {
        const rows = sessions.filter((s) => s.h === h && s.dk === dk && s.policy === policy);
        if (!rows.length) continue;
        const resolved = rows.filter((s) => s.status !== ISI);
        const inel = rows.filter((s) => s.label === 'Ineligible');
        const elig = rows.filter((s) => s.label === 'Eligible');
        const [qLo, qHi] = clusterBootstrap(rows, (s) => s.asked, bootRng);
        const [rLo, rHi] = clusterBootstrap(rows, (s) => (s.status !== ISI ? 1 : 0), bootRng);
        const entry = {
          hidden_attributes: h,
          dont_know_rate: dk,
          policy,
          sessions: rows.length,
          resolution_rate_pct: r2(100 * (resolved.length / rows.length)),
          resolution_rate_ci95: [r2(100 * rLo), r2(100 * rHi)],
          mean_questions: r2(mean(rows.map((s) => s.asked))),
          mean_questions_ci95: [r2(qLo), r2(qHi)],
          mean_questions_ineligible: r2(mean(inel.map((s) => s.asked))),
          mean_questions_eligible: r2(mean(elig.map((s) => s.asked))),
          mismatches_vs_ground_truth: resolved.filter((s) => s.status !== s.label).length,
          false_eligible: resolved.filter((s) => s.status === 'Eligible' && s.label !== 'Eligible').length,
          false_ineligible: resolved.filter((s) => s.status === 'Ineligible' && s.label !== 'Ineligible').length,
        };
        if (dk === 0) entry.oracle_mean_questions = r2(mean(rows.map((s) => s.oracle)));
        if (policy !== 'rule_order') {
          const diffRows = rows
            .filter((s) => ref.has(s.key))
            .map((s) => ({ scheme: s.scheme, d: s.asked - ref.get(s.key).asked, label: s.label }));
          const [dLo, dHi] = clusterBootstrap(diffRows, (r) => r.d, bootRng);
          const [iLo, iHi] = clusterBootstrap(diffRows.filter((r) => r.label === 'Ineligible'), (r) => r.d, bootRng);
          entry.paired_diff_vs_rule_order_all = { mean: r2(mean(diffRows.map((r) => r.d))), ci95: [r2(dLo), r2(dHi)] };
          const inelDiff = diffRows.filter((r) => r.label === 'Ineligible');
          entry.paired_diff_vs_rule_order_ineligible = { mean: r2(mean(inelDiff.map((r) => r.d))), ci95: [r2(iLo), r2(iHi)] };
        }
        results.push(entry);
      }
    }
  }

  const noiseResults = [];
  for (const h of H_VALUES) {
    for (const noise of NOISE_VALUES) {
      for (const policy of NOISE_VARIANTS.map((v) => v.name)) {
        const rows = noisy.filter((s) => s.h === h && s.noise === noise && s.policy === policy);
        if (!rows.length) continue;
        const bad = (s) => (s.status !== ISI && s.status !== s.label ? 1 : 0);
        const fe = (s) => (s.status === 'Eligible' && s.label !== 'Eligible' ? 1 : 0);
        const fi = (s) => (s.status === 'Ineligible' && s.label !== 'Ineligible' ? 1 : 0);
        const [bLo, bHi] = clusterBootstrap(rows, bad, bootRng);
        noiseResults.push({
          hidden_attributes: h,
          misreport_probability: noise,
          policy,
          sessions: rows.length,
          mean_questions: r2(mean(rows.map((s) => s.asked))),
          wrong_decision_rate_pct: r2(100 * mean(rows.map(bad))),
          wrong_decision_ci95: [r2(100 * bLo), r2(100 * bHi)],
          false_eligible_sessions: rows.filter((s) => fe(s)).length,
          false_ineligible_sessions: rows.filter((s) => fi(s)).length,
          false_eligible_rate_among_ineligible_pct: r2(100 * mean(rows.filter((s) => s.label === 'Ineligible').map(fe))),
          false_ineligible_rate_among_eligible_pct: r2(100 * mean(rows.filter((s) => s.label === 'Eligible').map(fi))),
          abstained_pct: r2(100 * mean(rows.map((s) => (s.status === ISI ? 1 : 0)))),
        });
      }
    }
  }

  const meta = {
    generated_at: new Date().toISOString(),
    dataset: path.basename(DATASET),
    seed: SEED, reps: REPS, folds: FOLDS,
    source_cases: sources.length,
    excluded_undecided_sessions_skipped: excluded,
    note: 'Hidden values are the benchmark profile values; attributes absent from the benchmark profile are treated as unanswerable.',
  };
  fs.writeFileSync(path.join(__dirname, `${OUTPUT}_metrics.json`), JSON.stringify({ meta, baseline, results, noisy_answers: noiseResults }, null, 2));

  // Console summary.
  console.log(`Source cases: ${sources.length}; sessions skipped because hiding left the label decisive: ${excluded}\n`);
  for (const h of H_VALUES) {
    for (const dk of [0, 0.2]) {
      const rows = results.filter((r) => r.hidden_attributes === h && r.dont_know_rate === dk);
      if (!rows.length) continue;
      console.log(`--- hidden attributes = ${h}, don't-know rate = ${dk} ---`);
      console.log('policy'.padEnd(17) + 'n'.padStart(7) + 'resolved%'.padStart(11) + 'meanQ'.padStart(8) + 'meanQ(Inel)'.padStart(13) + 'meanQ(Elig)'.padStart(13) + '  FE/FI/mismatch');
      for (const r of rows) {
        console.log(
          r.policy.padEnd(17) + String(r.sessions).padStart(7) + String(r.resolution_rate_pct).padStart(11)
          + String(r.mean_questions).padStart(8) + String(r.mean_questions_ineligible).padStart(13)
          + String(r.mean_questions_eligible).padStart(13)
          + `  ${r.false_eligible}/${r.false_ineligible}/${r.mismatches_vs_ground_truth}`
          + (r.oracle_mean_questions != null ? `  oracle=${r.oracle_mean_questions}` : ''),
        );
      }
      console.log('');
    }
  }
  console.log('--- noisy answers (don\'t-know rate = 0): wrong decisions among resolved sessions ---');
  console.log('h'.padEnd(3) + 'eps'.padStart(6) + '  policy'.padEnd(26) + 'meanQ'.padStart(7) + 'wrong%'.padStart(8) + 'FE-sess'.padStart(9) + 'FI-sess'.padStart(9) + 'FE|Inel%'.padStart(10) + 'FI|Elig%'.padStart(10));
  for (const r of noiseResults.filter((x) => x.policy === 'violation_prior' || x.policy === 'violation_prior+confirm')) {
    console.log(
      String(r.hidden_attributes).padEnd(3) + String(r.misreport_probability).padStart(6) + `  ${r.policy}`.padEnd(26)
      + String(r.mean_questions).padStart(7) + String(r.wrong_decision_rate_pct).padStart(8) + String(r.false_eligible_sessions).padStart(9)
      + String(r.false_ineligible_sessions).padStart(9) + String(r.false_eligible_rate_among_ineligible_pct).padStart(10)
      + String(r.false_ineligible_rate_among_eligible_pct).padStart(10),
    );
  }
  console.log(`Wrote ${OUTPUT}_metrics.json`);
}

main();
