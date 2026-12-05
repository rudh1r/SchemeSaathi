const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const schemes = require('../../data/schemes.json');
const { buildBM25, documentText, expandQuery } = require('../src/search/hybrid');

const root = path.join(__dirname, '..');
const index = buildBM25(schemes.map((scheme) => ({
  id: scheme.scheme_name,
  name: scheme.scheme_name,
  text: documentText(scheme),
})));

function evaluate(file) {
  const rows = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const relevant = rows.filter((row) => row.expected_scheme);
  const outOfDomain = rows.filter((row) => !row.expected_scheme);
  let top1 = 0;
  let hit3 = 0;
  let hit5 = 0;
  let reciprocalRank = 0;

  for (const row of relevant) {
    const ranked = index.score(row.query).map((item) => item.id);
    const targets = [row.expected_scheme, ...(row.also_relevant || [])];
    const rank = ranked.findIndex((name) => targets.includes(name));
    if (rank === 0) top1 += 1;
    if (rank >= 0 && rank < 3) hit3 += 1;
    if (rank >= 0 && rank < 5) hit5 += 1;
    if (rank >= 0) reciprocalRank += 1 / (rank + 1);
  }

  return {
    file,
    rows: rows.length,
    relevant: relevant.length,
    outOfDomain: outOfDomain.length,
    top1,
    hit3,
    hit5,
    mrr: reciprocalRank / relevant.length,
  };
}

test('retrieval handles the full English known-target and out-of-domain regression set', () => {
  const result = evaluate('retrieval_benchmark.json');
  assert.equal(result.rows, 270);
  assert.equal(result.relevant, 260);
  assert.equal(result.outOfDomain, 10);
  assert.ok(result.top1 / result.relevant >= 0.85, `Top-1 regression: ${result.top1}/${result.relevant}`);
  assert.ok(result.hit3 / result.relevant >= 0.95, `Hit@3 regression: ${result.hit3}/${result.relevant}`);
});

test('retrieval handles the full multilingual regression set without silently changing the query', () => {
  const result = evaluate('multilingual_benchmark.json');
  assert.equal(result.rows, 24);
  assert.equal(result.relevant, 24);
  assert.ok(result.top1 / result.relevant >= 0.70, `Top-1 regression: ${result.top1}/${result.relevant}`);
  assert.ok(result.hit3 / result.relevant >= 0.90, `Hit@3 regression: ${result.hit3}/${result.relevant}`);
  for (const query of ['kheti ke liye sasta loan', 'small farm and yearly cash support deposited in my bank account', '12 year old girl from a poor SC family, any free hostel school?']) {
    assert.ok(expandQuery(query).length >= query.length, `query expansion removed content: ${query}`);
  }
});

test('reviewed paraphrase misses now retrieve their labelled targets in the top three', () => {
  const cases = [
    ['I have a small farm and want yearly cash support deposited in my bank account', 'PM-KISAN (Pradhan Mantri Kisan Samman Nidhi)'],
    ['I am a 12 year old girl from a poor SC family, any free hostel school?', 'Kasturba Gandhi Balika Vidyalaya'],
    ['kheti ke liye sasta loan', 'Kisan Credit Card (KCC)'],
  ];
  for (const [query, expected] of cases) {
    const top3 = index.score(query).slice(0, 3).map((item) => item.id);
    assert.ok(top3.includes(expected), `${query}: expected ${expected}; got ${top3.join(' | ')}`);
  }
});
