const test = require('node:test');
const assert = require('node:assert/strict');
const { generateRuleFallback } = require('../src/llm');

test('rule fallback reports the assessment and asks for unresolved facts', () => {
  const answer = generateRuleFallback({
    assessments: [{
      schemeName: 'PM-KISAN',
      status: 'Insufficient Information',
      summary: 'One condition could not be verified.',
      unresolved: [{ question: 'Are you a high-income income-tax payer?' }],
    }],
  });

  assert.match(answer, /PM-KISAN: Insufficient Information/);
  assert.match(answer, /Are you a high-income income-tax payer/);
  assert.match(answer, /Confirm current rules with the official scheme source/);
});

test('fallback names retrieved schemes when no eligibility assessment ran', () => {
  const answer = generateRuleFallback({
    schemes: [{ scheme_name: 'PM-KISAN', description: 'Income support for farmer families.' }],
  });

  assert.match(answer, /PM-KISAN: Income support for farmer families/);
  assert.match(answer, /temporarily unavailable/);
});
