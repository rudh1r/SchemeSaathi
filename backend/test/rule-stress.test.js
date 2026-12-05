const test = require('node:test');
const assert = require('node:assert/strict');

const rules = require('../src/eligibility/rules').loadRules({ force: true });
const { evaluateCondition } = require('../src/eligibility/evaluate');
const { normaliseProfile } = require('../src/eligibility/profile');

function valuesFor(condition) {
  const value = condition.value;
  switch (condition.op) {
    case 'eq': return [value, '__different_value__'];
    case 'neq': return ['__different_value__', value];
    case 'in': return [value[0], '__not_in_allowed_values__'];
    case 'not_in': return ['__not_in_allowed_values__', value[0]];
    case 'gte': return [value, Number(value) - 1];
    case 'lte': return [value, Number(value) + 1];
    case 'between': return [value[0], Number(value[0]) - 1];
    case 'is_true': return [true, false];
    case 'is_false': return [false, true];
    case 'matches': return [value[0] || value, '__no_matching_text__'];
    case 'not_matches': return ['__no_matching_text__', value[0] || value];
    case 'exists': return ['present', undefined];
    default: throw new Error(`No stress values defined for operator ${condition.op}`);
  }
}

function profileMatchingGroup(group) {
  const profile = {};
  for (const condition of group) {
    assert.notEqual(condition.op, 'any_of', 'nested any_of is not in the stored rule schema');
    profile[condition.attr] = valuesFor(condition)[0];
  }
  return profile;
}

function leaves(condition) {
  if (condition.op !== 'any_of') return [condition];
  return condition.value.flatMap((group) => group.flatMap(leaves));
}

const allConditions = Object.entries(rules).flatMap(([scheme, rule]) =>
  (rule.conditions || []).map((condition) => ({ scheme, condition })),
);
const allLeaves = allConditions.flatMap(({ scheme, condition }) =>
  leaves(condition).map((leaf) => ({ scheme, condition: leaf })),
);

test('the stored ruleset has complete condition/operator inventory for stress tests', () => {
  assert.equal(Object.keys(rules).length, 112);
  assert.equal(allConditions.length, 247);
  assert.equal(allLeaves.length, 256);

  const supported = new Set(['eq', 'neq', 'in', 'not_in', 'gte', 'lte', 'between', 'is_true', 'is_false', 'exists', 'matches', 'not_matches', 'any_of']);
  for (const { scheme, condition } of allConditions) {
    assert.ok(condition.attr, `${scheme} condition has no attribute`);
    assert.ok(supported.has(condition.op), `${scheme} has unsupported operator ${condition.op}`);
  }
});

test('all stored conditions abstain when their required profile evidence is absent', () => {
  for (const { scheme, condition } of allConditions) {
    const result = evaluateCondition(condition, {});
    assert.equal(result.state, 'unknown', `${scheme}: ${condition.label || condition.attr}`);
  }
});

test('all 256 stored atomic conditions pass, fail and handle missing facts as intended', () => {
  let probes = 0;
  for (const { scheme, condition } of allLeaves) {
    assert.equal(
      evaluateCondition(condition, {}).state,
      'unknown',
      `${scheme}: a missing atomic profile fact must remain unresolved`,
    );
    probes += 1;

    const [matching, contradicting] = valuesFor(condition);
    assert.equal(
      evaluateCondition(condition, { [condition.attr]: matching }).state,
      'satisfied',
      `${scheme}: expected matching ${condition.op} condition to pass`,
    );
    probes += 1;

    if (condition.op !== 'exists') {
      assert.equal(
        evaluateCondition(condition, { [condition.attr]: contradicting }).state,
        'violated',
        `${scheme}: expected contradicting ${condition.op} condition to fail`,
      );
      probes += 1;
    }

    if (['gte', 'lte', 'between'].includes(condition.op)) {
      const edge = condition.op === 'between' ? Number(condition.value[1]) : Number(condition.value);
      const exact = evaluateCondition(condition, { [condition.attr]: edge });
      assert.equal(exact.state, 'satisfied', `${scheme}: numeric boundary must be inclusive`);
      probes += 1;
    }
  }
  assert.ok(probes >= 850, `expected at least 850 generated rule probes, got ${probes}`);
});

test('every alternative in every any_of rule can satisfy that rule', () => {
  let alternatives = 0;
  for (const { scheme, condition } of allConditions.filter((row) => row.condition.op === 'any_of')) {
    for (const group of condition.value) {
      const result = evaluateCondition(condition, profileMatchingGroup(group));
      assert.equal(result.state, 'satisfied', `${scheme}: an encoded any_of alternative should satisfy`);
      alternatives += 1;
    }
  }
  assert.equal(alternatives, 15);
});

test('unsupported operators and malformed numeric conditions abstain instead of causing a denial', () => {
  assert.equal(evaluateCondition({ attr: 'age', op: 'future_operator', value: 1 }, { age: 20 }).state, 'unknown');
  assert.equal(evaluateCondition({ attr: 'income', op: 'lte', value: 'not-a-number' }, { income: 1000 }).state, 'unknown');
  assert.equal(evaluateCondition({ attr: 'income', op: 'gte', value: 1 }, { income: 'not-a-number' }).state, 'unknown');
  assert.equal(evaluateCondition({ attr: 'age', op: 'between', value: [20, 10] }, { age: 15 }).state, 'unknown');
});

test('impossible numeric profile values remain missing, so eligibility assessment abstains', () => {
  const invalidProfiles = [
    { age: -1 }, { age: 121 }, { income: -1 }, { monthly_income: -1 },
    { land_acres: -0.1 }, { land_hectares: -1 }, { disability_percent: 101 },
    { marks_percent: 101 }, { class12_percentile: -1 },
  ];
  for (const raw of invalidProfiles) {
    const { attributes } = normaliseProfile(raw);
    for (const key of Object.keys(raw)) {
      const canonical = key === 'monthly_income' ? 'income' : key;
      assert.equal(attributes[canonical], undefined, `${key}=${raw[key]} must not enter a decision`);
    }
  }
});
