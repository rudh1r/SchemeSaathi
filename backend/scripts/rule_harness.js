#!/usr/bin/env node
/**
 * Rule-harness probe.
 *
 * The manuscript reports that the rule engine was probed at boundaries, with
 * mismatching values and with missing attributes. This script produces those
 * totals from rules.json and the evaluator, so the number in the paper is
 * checkable:
 *
 *   node scripts/rule_harness.js
 *
 * `any_of` conditions are stored as a disjunction of groups, so the harness
 * expands them into atomic leaves. For every atomic leaf it builds:
 *   missing  - the attribute is absent        -> expect "unknown"
 *   boundary - a value that should satisfy    -> expect "satisfied"
 *   mismatch - a value that should violate    -> expect "violated"
 *   edge     - the inclusive numeric bound    -> expect "satisfied"
 *
 * Probes that cannot be constructed for an operator (for example `exists`
 * cannot be violated by a present value) are counted and skipped, not scored.
 */
const { evaluateCondition } = require('../src/eligibility/evaluate');
const rules = require('../src/eligibility/rules.json');

function leaves(condition) {
  if (condition.op !== 'any_of') return [condition];
  return (condition.value || []).flatMap((group) => group.flatMap(leaves));
}

function probeValues(c) {
  const { op, value } = c;
  switch (op) {
    case 'eq': return [value, '__harness_viol__'];
    case 'neq': return ['__harness_viol__', '__harness_sat__'];
    case 'in': return [Array.isArray(value) ? value[0] : value, '__harness_none__'];
    case 'not_in': return ['__harness_none__', Array.isArray(value) ? value[0] : value];
    case 'gte': return [Number(value), Number(value) - 1];
    case 'lte': return [Number(value), Number(value) + 1];
    case 'between': {
      const [lo, hi] = value;
      return [Number(lo), Number(hi) + 1];
    }
    case 'is_true': return [true, false];
    case 'is_false': return [false, true];
    case 'exists': return ['__harness_present__', null];
    case 'matches': return [Array.isArray(value) ? value[0] : value, '__harness_none__'];
    case 'not_matches': return ['__harness_none__', Array.isArray(value) ? value[0] : value];
    default: return null;
  }
}

function edgeValue(c) {
  if (c.op === 'between') return Number(c.value[1]);
  if (c.op === 'gte' || c.op === 'lte') return Number(c.value);
  return null;
}

function main() {
  const schemeNames = Object.keys(rules);
  const withConditions = schemeNames.filter((n) => (rules[n].conditions || []).length);
  const empty = schemeNames.filter((n) => !(rules[n].conditions || []).length);
  const reviewed = schemeNames.filter((n) => rules[n].reviewed);

  let topLevel = 0;
  let atomic = 0;
  let missing = 0;
  let boundary = 0;
  let mismatch = 0;
  let edge = 0;
  let skipped = 0;
  const failures = [];
  const attrsByScheme = {};

  for (const name of withConditions) {
    const attrs = new Set();
    for (const c of rules[name].conditions) {
      topLevel += 1;
      for (const leaf of leaves(c)) {
        atomic += 1;
        const attr = leaf.attr;
        attrs.add(attr);

        const r = evaluateCondition(leaf, {});
        if (r.state === 'unknown') missing += 1;
        else failures.push({ name, attr, kind: 'missing', got: r.state });

        const vals = probeValues(leaf);
        if (!vals) { skipped += 2; continue; }
        const [satVal, violVal] = vals;

        const rs = evaluateCondition(leaf, { [attr]: satVal });
        if (rs.state === 'satisfied') boundary += 1;
        else failures.push({ name, attr, kind: 'boundary', got: rs.state, value: satVal });

        if (leaf.op === 'exists') {
          skipped += 1;
        } else {
          const rv = evaluateCondition(leaf, { [attr]: violVal });
          if (rv.state === 'violated') mismatch += 1;
          else failures.push({ name, attr, kind: 'mismatch', got: rv.state, value: violVal });
        }

        const ev = edgeValue(leaf);
        if (ev !== null) {
          const re = evaluateCondition(leaf, { [attr]: ev });
          if (re.state === 'satisfied') edge += 1;
          else failures.push({ name, attr, kind: 'edge', got: re.state, value: ev });
        }
      }
    }
    attrsByScheme[name] = attrs;
  }

  const scored = missing + boundary + mismatch + edge;
  console.log(`scheme documents        : ${schemeNames.length}`);
  console.log(`hand-curated (reviewed) : ${reviewed.length}`);
  console.log(`with encoded conditions : ${withConditions.length}`);
  console.log(`empty rule sets         : ${empty.length}`);
  console.log(`top-level conditions    : ${topLevel}`);
  console.log(`atomic conditions       : ${atomic}`);
  console.log(`  missing-attribute     : ${missing}`);
  console.log(`  boundary (satisfying) : ${boundary}`);
  console.log(`  mismatch (violating)  : ${mismatch}`);
  console.log(`  inclusive edge        : ${edge}`);
  console.log(`  not constructible     : ${skipped}`);
  console.log(`total probes scored     : ${scored}`);
  console.log(`unexpected states       : ${failures.length}`);
  for (const f of failures.slice(0, 20)) console.log('  FAIL', JSON.stringify(f));

  const deletions = Object.values(attrsByScheme).reduce((n, set) => n + set.size, 0);
  console.log(`distinct attributes per scheme (deletion probes): ${deletions}`);
  process.exit(failures.length ? 1 : 0);
}

main();
