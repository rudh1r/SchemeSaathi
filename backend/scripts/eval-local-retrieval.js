#!/usr/bin/env node
/**
 * Offline BM25 regression report over the retained English and multilingual
 * retrieval fixtures. This is a development-set evaluation, not a held-out
 * estimate of real-world performance.
 *
 * Usage: node scripts/eval-local-retrieval.js [--out path/to/report.json]
 */
const fs = require('fs');
const path = require('path');
const schemes = require('../../data/schemes.json');
const { buildBM25, documentText } = require('../src/search/hybrid');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outPath = outIndex >= 0 ? path.resolve(process.cwd(), args[outIndex + 1]) : null;
const index = buildBM25(schemes.map((scheme) => ({
  id: scheme.scheme_name,
  name: scheme.scheme_name,
  text: documentText(scheme),
})));

function evaluate(file) {
  const cases = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const relevant = cases.filter((row) => row.expected_scheme);
  const outOfDomain = cases.filter((row) => !row.expected_scheme);
  let top1 = 0;
  let hit3 = 0;
  let hit5 = 0;
  let reciprocalRank = 0;
  const rows = cases.map((row) => {
    const ranked = index.score(row.query).map((hit) => hit.id);
    const targets = [row.expected_scheme, ...(row.also_relevant || [])].filter(Boolean);
    const rank = targets.length ? ranked.findIndex((name) => targets.includes(name)) : -1;
    if (rank === 0) top1 += 1;
    if (rank >= 0 && rank < 3) hit3 += 1;
    if (rank >= 0 && rank < 5) hit5 += 1;
    if (rank >= 0) reciprocalRank += 1 / (rank + 1);
    return {
      id: row.id,
      query: row.query,
      expected_scheme: row.expected_scheme || null,
      status: targets.length ? 'known_target' : 'out_of_domain_unscored',
      target_rank: rank >= 0 ? rank + 1 : null,
      top3: ranked.slice(0, 3),
    };
  });
  const pct = (n, d) => d ? Number((100 * n / d).toFixed(2)) : null;
  return {
    benchmark: file,
    cases: cases.length,
    known_target_cases: relevant.length,
    out_of_domain_cases: outOfDomain.length,
    metrics_known_target_only: {
      top1_pct: pct(top1, relevant.length),
      hit_at_3_pct: pct(hit3, relevant.length),
      hit_at_5_pct: pct(hit5, relevant.length),
      mrr: relevant.length ? Number((reciprocalRank / relevant.length).toFixed(4)) : null,
    },
    top5_misses: rows.filter((row) => row.expected_scheme && row.target_rank == null),
    rows,
  };
}

const report = {
  generated_at: new Date().toISOString(),
  retrieval: 'BM25 lexical with current query expansion; dense retrieval not exercised',
  caveat: 'Internal project-authored development fixtures were used while reviewing and tuning query expansions. These results are not independent, held-out, or a real-world accuracy estimate. The out-of-domain examples are not scored by this retrieval-only script.',
  schemes: schemes.length,
  benchmarks: [evaluate('retrieval_benchmark.json'), evaluate('multilingual_benchmark.json')],
};

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
}

console.log(JSON.stringify({
  caveat: report.caveat,
  schemes: report.schemes,
  benchmarks: report.benchmarks.map(({ benchmark, cases, known_target_cases, out_of_domain_cases, metrics_known_target_only, top5_misses }) => ({
    benchmark,
    cases,
    known_target_cases,
    out_of_domain_cases,
    metrics_known_target_only,
    top5_misses: top5_misses.map(({ id, expected_scheme, top3 }) => ({ id, expected_scheme, top3 })),
  })),
  ...(outPath ? { report: outPath } : {}),
}, null, 2));
