const test = require('node:test');
const assert = require('node:assert/strict');
const schemes = require('../../data/schemes.json');
const cases = require('../eligibility_test_cases_v3.json');
const rules = require('../src/eligibility/rules').loadRules({ force: true });
const { evaluateScheme } = require('../src/eligibility/evaluate');
const { normaliseProfile } = require('../src/eligibility/profile');
const { buildMessages, generateRuleFallback, SYSTEM_PROMPT } = require('../src/llm');

const schemeByName = new Map(schemes.map((scheme) => [scheme.scheme_name, scheme]));

test('fallback and prompt preserve the deterministic assessment across all 133 eligibility cases', () => {
  assert.equal(cases.length, 133);
  const statusCounts = { Eligible: 0, Ineligible: 0, 'Insufficient Information': 0 };

  for (const testCase of cases) {
    const record = schemeByName.get(testCase.scheme);
    assert.ok(record, `${testCase.id}: scheme is absent from corpus`);
    const scheme = {
      ...record,
      _id: testCase.id,
      eligibility_rules: rules[testCase.scheme],
    };
    const { attributes } = normaliseProfile(testCase.profile_fields || {});
    const assessment = evaluateScheme(scheme, attributes);
    statusCounts[assessment.status] += 1;

    const fallback = generateRuleFallback({ schemes: [scheme], assessments: [assessment] });
    assert.match(fallback, new RegExp(assessment.status.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${testCase.id}: fallback changed assessment`);
    assert.match(fallback, /Confirm current rules with the official scheme source/i, `${testCase.id}: fallback lacks source verification instruction`);
    if (assessment.status === 'Insufficient Information' && assessment.unresolved[0]?.question) {
      assert.ok(fallback.includes(assessment.unresolved[0].question), `${testCase.id}: fallback omitted a clarification question`);
    }

    const messages = buildMessages({
      question: testCase.profile_narrative,
      profile: testCase.profile_fields || {},
      schemes: [scheme],
      assessments: [assessment],
      history: [],
    });
    assert.equal(messages[0].content, SYSTEM_PROMPT);
    assert.ok(messages[1].content.includes(`Rules-engine assessment: ${assessment.status}`), `${testCase.id}: prompt omitted or changed assessment`);
  }

  assert.ok(statusCounts.Eligible > 0);
  assert.ok(statusCounts.Ineligible > 0);
  assert.ok(statusCounts['Insufficient Information'] > 0);
});

test('prompt history is bounded and normalised to user/assistant roles', () => {
  const history = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'system',
    content: `${index}: ${'x'.repeat(2500)}`,
  }));
  const messages = buildMessages({ question: 'What should I do next?', schemes: [], history });
  assert.equal(messages.length, 8); // system + last six history turns + current question
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[2].role, 'assistant');
  assert.ok(messages.slice(1, -1).every((message) => message.content.length <= 2000));
});
