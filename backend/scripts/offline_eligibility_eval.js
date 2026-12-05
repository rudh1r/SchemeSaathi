#!/usr/bin/env node
/**
 * Offline eligibility evaluation.
 *
 * run_eligibility_eval.js needs MongoDB because it reads schemes from the
 * database. The rule engine itself is pure, so the same benchmark can be
 * evaluated from the committed fixtures and rules.json. This script exists so
 * the paper's Table IV can be reproduced without any running service:
 *
 *   node scripts/offline_eligibility_eval.js eligibility_test_cases_v2.json
 *   node scripts/offline_eligibility_eval.js eligibility_test_cases_v3.json
 *
 * It prints the confusion matrix, per-class precision/recall/F1, macro
 * averages, coverage and the Wilson interval, matching the paper's reporting.
 */
const fs = require('fs');
const path = require('path');
const { evaluateScheme } = require('../src/eligibility/evaluate');
const { normaliseProfile } = require('../src/eligibility/profile');

const CLASSES = ['Eligible', 'Ineligible', 'Insufficient Information'];
const SHORT = { Eligible: 'E', Ineligible: 'I', 'Insufficient Information': 'U' };

function wilson(k, n, z = 1.96) {
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, (c - h) * 100), Math.min(100, (c + h) * 100)];
}

function main() {
  const file = process.argv[2] || 'eligibility_test_cases_v2.json';
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
  const rules = require('../src/eligibility/rules.json');

  const m = {};
  for (const a of CLASSES) {
    m[a] = {};
    for (const b of CLASSES) m[a][b] = 0;
  }
  const misses = [];
  for (const c of cases) {
    const { attributes } = normaliseProfile(c.profile_fields || {});
    const result = evaluateScheme(
      { _id: c.id, scheme_name: c.scheme, eligibility_rules: rules[c.scheme] || { reviewed: false, conditions: [] } },
      attributes,
    );
    m[c.ground_truth][result.status] += 1;
    if (result.status !== c.ground_truth) misses.push({ id: c.id, scheme: c.scheme, expected: c.ground_truth, got: result.status });
  }

  const n = cases.length;
  const correct = CLASSES.reduce((s, a) => s + m[a][a], 0);
  const per = {};
  for (const a of CLASSES) {
    const tp = m[a][a];
    const predicted = CLASSES.reduce((s, b) => s + m[b][a], 0);
    const actual = CLASSES.reduce((s, b) => s + m[a][b], 0);
    const p = predicted ? (100 * tp) / predicted : 0;
    const r = actual ? (100 * tp) / actual : 0;
    per[a] = { precision: p, recall: r, f1: p + r ? (2 * p * r) / (p + r) : 0, support: actual, predicted };
  }
  const macro = (k) => CLASSES.reduce((s, a) => s + per[a][k], 0) / CLASSES.length;
  const [lo, hi] = wilson(correct, n);

  console.log(`\nfile      : ${file}`);
  console.log(`cases     : ${n}`);
  console.log(`correct   : ${correct} (${((100 * correct) / n).toFixed(2)}%, Wilson ${lo.toFixed(1)}-${hi.toFixed(1)}%)`);
  console.log(`coverage  : ${CLASSES.filter((a) => a !== 'Insufficient Information')
    .reduce((s, a) => s + per[a].predicted, 0)}/${n}`);
  console.log('\nlabel / predicted      E    I    U   prec   rec    f1');
  for (const a of CLASSES) {
    console.log(
      `${a.padEnd(22)} ${String(m[a].Eligible).padStart(2)}  ${String(m[a].Ineligible).padStart(2)}  ${String(m[a]['Insufficient Information']).padStart(2)}` +
      `  ${per[a].precision.toFixed(2).padStart(5)} ${per[a].recall.toFixed(2).padStart(5)} ${per[a].f1.toFixed(2).padStart(6)}`,
    );
  }
  console.log(`macro${' '.repeat(17)} ${''.padStart(14)}  ${macro('precision').toFixed(2).padStart(5)} ${macro('recall').toFixed(2).padStart(5)} ${macro('f1').toFixed(2).padStart(6)}`);
  console.log(`\nmismatches: ${misses.length} (all should be abstentions)`);
  for (const x of misses) console.log(`  ${x.id} ${x.expected} -> ${x.got} :: ${x.scheme.slice(0, 40)}`);
}

main();
