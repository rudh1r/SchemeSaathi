#!/usr/bin/env node
/**
 * Rule-harness probe.
 *
 * The manuscript reports that the rule engine was probed at boundaries, with
 * mismatching values and with missing attributes. Those totals were previously
 * not reproducible from the repository. This script produces them from
 * rules.json and the evaluator, so the number in the paper is checkable:
 *
 *   node scripts/rule_harness.js
 *
 * For every encoded condition it builds three probes:
 *   missing  - the attribute is absent        -> expect "unknown"
 *   boundary - a value that should satisfy    -> expect "satisfied"
 *   mismatch - a value that should violate    -> expect "violated"
 *
 * Probes that cannot be constructed for an operator (for example `exists`
 * cannot be violated by a present value) are counted and skipped, not scored.
 */
const { evaluateCondition } = require('../src/eligibility/evaluate');
const rules = require('../src/eligibility/rules.json');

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
    case 'any_of': return null;
    default: return null;
  }
}

function main() {
  const schemeNames = Object.keys(rules);
  const withConditions = schemeNames.filter((n) => (rules[n].conditions || []).length);
  const empty = schemeNames.filter((n) => !(rules[n].conditions || []).length);
  const reviewed = schemeNames.filter((n) => rules[n].reviewed);

  let conditions = 0;
  let missing = 0;
  let boundary = 0;
  let mismatch = 0;
  let skipped = 0;
  const failures = [];

  for (const name of withConditions) {
    for (const c of rules[name].conditions) {
      conditions += 1;
      const attr = c.attr;

      const r = evaluateCondition(c, {});
      if (r.state === 'unknown') missing += 1;
      else failures.push({ name, attr, kind: 'missing', got: r.state });

      if (c.op === 'any_of') { skipped += 2; continue; }

      const vals = probeValues(c);
      if (!vals) { skipped += 2; continue; }
      const [satVal, violVal] = vals;

      const rs = evaluateCondition(c, { [attr]: satVal });
      if (rs.state === 'satisfied') boundary += 1;
      else failures.push({ name, attr, kind: 'boundary', got: rs.state, value: satVal });

      const rv = evaluateCondition(c, { [attr]: violVal });
      if (c.op === 'exists') { skipped += 1; }
      else if (rv.state === 'violated') mismatch += 1;
      else failures.push({ name, attr, kind: 'mismatch', got: rv.state, value: violVal });
    }
  }

  console.log(`scheme documents        : ${schemeNames.length}`);
  console.log(`hand-curated (reviewed) : ${reviewed.length}`);
  console.log(`with encoded conditions : ${withConditions.length}`);
  console.log(`empty rule sets         : ${empty.length}`);
  console.log(`conditions probed       : ${conditions}`);
  console.log(`  missing-attribute     : ${missing}`);
  console.log(`  boundary (satisfying) : ${boundary}`);
  console.log(`  mismatch (violating)  : ${mismatch}`);
  console.log(`  not constructible     : ${skipped}`);
  console.log(`total probes scored     : ${missing + boundary + mismatch}`);
  console.log(`unexpected states       : ${failures.length}`);
  for (const f of failures.slice(0, 20)) console.log('  FAIL', JSON.stringify(f));

  const deletions = withConditions.reduce((n, name) => {
    return n + new Set(rules[name].conditions.map((c) => c.attr)).size;
  }, 0);
  console.log(`distinct attributes per scheme (deletion probes): ${deletions}`);
  process.exit(failures.length ? 1 : 0);
}

main();
