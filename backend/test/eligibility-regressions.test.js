const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const { normaliseProfile } = require('../src/eligibility/profile');
const { evaluateScheme } = require('../src/eligibility/evaluate');
const { attachRules } = require('../src/eligibility/service');
const { buildMessages } = require('../src/llm');
const { extractProfileFromText } = require('../src/eligibility/text-profile');
const { shouldAssessEligibility } = require('../src/eligibility/intent');
const { qualifyPartialAdipEligibility } = require('../src/eligibility/answer-safety');

const dataPath = path.join(__dirname, '..', '..', 'data', 'schemes.json');
const allSchemes = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const byName = new Map(allSchemes.map((scheme) => [scheme.scheme_name, scheme]));

function assess(name, profile) {
  const raw = byName.get(name);
  assert.ok(raw, `missing fixture scheme: ${name}`);
  const scheme = attachRules([raw])[0];
  const { attributes } = normaliseProfile(profile);
  return { attributes, result: evaluateScheme(scheme, attributes) };
}

test('AICTE Pragati accepts an AICTE-approved diploma profile', () => {
  const { attributes, result } = assess('AICTE Pragati Scholarship for Girls', {
    gender: 'female',
    income: 500000,
    girl_children: 1,
    programme: 'AICTE-approved diploma',
  });

  assert.equal(attributes.technical_programme, true);
  assert.equal(attributes.is_student, true);
  assert.equal(result.status, 'Eligible');
});

test('AICTE Pragati rejects a non-technical BA even when the applicant is a student', () => {
  const { attributes, result } = assess('AICTE Pragati Scholarship for Girls', {
    gender: 'female',
    income: 300000,
    programme: 'BA (non-technical, non-AICTE)',
  });

  assert.equal(attributes.technical_programme, false);
  assert.equal(result.status, 'Ineligible');
  assert.match(result.summary, /technical diploma|technical degree/i);
});

test('PMEGP recognises Class 10 as satisfying the Class 8 education gate', () => {
  const { result } = assess('Pradhan Mantri Employment Generation Programme (PMEGP)', {
    age: 30,
    education_level: 'Class 10',
    project_cost: 1200000,
  });

  assert.equal(result.status, 'Eligible');
});

test('ambiguous programme text stays unknown rather than being guessed', () => {
  const { attributes } = assess('AICTE Pragati Scholarship for Girls', {
    gender: 'female',
    income: 200000,
    programme: 'BSc',
  });

  assert.equal(attributes.technical_programme, undefined);
});

test('ADIP monthly income above Rs. 30,000 is ineligible and safety guidance excludes subsidy overclaim', () => {
  const { result } = assess('Assistance to Disabled Persons Scheme (ADIP)', {
    monthly_income: 40000,
    udid_disability_percent: 60,
  });
  assert.equal(result.status, 'Ineligible');

  const messages = buildMessages({
    question: 'Can I get ADIP help?',
    profile: { monthly_income: 40000, udid_disability_percent: 60 },
    schemes: [{
      ...attachRules([byName.get('Assistance to Disabled Persons Scheme (ADIP)')])[0],
      _id: 'adip-test',
    }],
    assessments: [{ ...result, schemeId: 'adip-test' }],
  });
  assert.match(messages[1].content, /exceeds the overall scheme ceiling/);
  assert.match(messages[1].content, /do not imply the 50% tier applies/);
});

test('ADIP monthly income at the ceiling is not compared as annual income', () => {
  const { attributes, result } = assess('Assistance to Disabled Persons Scheme (ADIP)', {
    monthly_income: 25000,
    udid_disability_percent: 60,
  });
  assert.equal(attributes.income, 300000);
  assert.equal(attributes.monthly_income, 25000);
  assert.equal(result.status, 'Eligible');
});

test('ADIP recognizes an amount stated as rupees per month in conversational text', () => {
  const profile = extractProfileFromText('My monthly income is Rs. 40,000, and my UDID card shows 60% disability.');
  const { attributes, result } = assess('Assistance to Disabled Persons Scheme (ADIP)', profile);
  assert.equal(attributes.monthly_income, 40000);
  assert.equal(result.status, 'Ineligible');
});

test('ADIP Rs. 22,501-Rs. 30,000 is described as 50% assistance, not free devices', () => {
  const { result } = assess('Assistance to Disabled Persons Scheme (ADIP)', {
    monthly_income: 25000,
    udid_disability_percent: 60,
  });
  const messages = buildMessages({
    question: 'Am I eligible for ADIP?',
    profile: { monthly_income: 25000, udid_disability_percent: 60 },
    schemes: [{ ...attachRules([byName.get('Assistance to Disabled Persons Scheme (ADIP)')])[0], _id: 'adip-tier-test' }],
    assessments: [{ ...result, schemeId: 'adip-tier-test' }],
  });
  assert.match(messages[1].content, /falls in the 50% assistance tier/);
  assert.match(messages[1].content, /Do not describe.*free or fully subsidized/);
  assert.match(messages[1].content, /does not yet verify Indian citizenship, Aadhaar/);
  assert.match(messages[1].content, /do not say final eligibility is confirmed/);
});

test('ADIP answer post-processing qualifies a partial rule match', () => {
  const schemes = [{ scheme_name: 'Assistance to Disabled Persons Scheme (ADIP)' }];
  const assessments = [{
    schemeName: schemes[0].scheme_name,
    status: 'Eligible',
    unresolved: [],
  }];
  const safe = qualifyPartialAdipEligibility('The rules match, so you are **eligible** for ADIP.', schemes, assessments);
  assert.doesNotMatch(safe, /you are \*\*eligible\*\* for ADIP/i);
  assert.match(safe, /not a final ADIP eligibility decision/i);
  assert.match(safe, /citizenship, Aadhaar\/enrolment, and prior same-purpose assistance/i);
});

test('personalized eligibility questions trigger assessment even when no profile fact was extracted', () => {
  assert.equal(shouldAssessEligibility('I was injured and the doctor says I need treatment. Does PM Rahat cover me?', {}), true);
  assert.equal(shouldAssessEligibility('I have a disability and want a concessional loan to start a shop.', {}), true);
  assert.equal(shouldAssessEligibility('Explain PM-KISAN.', {}), false);
});

test('PM YASASVI annual income limit is compared with annual, not monthly, income', () => {
  const { attributes, result } = assess('PM YASASVI Scholarship', {
    class_or_level: 'Class 12',
    category: 'EBC',
    family_income: 320000,
  });
  assert.equal(attributes.income, 320000);
  assert.equal(attributes.monthly_income, 26667);
  assert.equal(result.status, 'Ineligible');
  assert.match(result.violated[0].label, /Annual family income/);
});

test('DAY-NULM does not treat an urban address as proof of poverty status', () => {
  const { result } = assess('Deendayal Antyodaya Yojana - National Urban Livelihoods Mission (DAY-NULM)', {
    age: 27,
    urban: true,
  });
  assert.equal(result.status, 'Insufficient Information');
  assert.equal(result.unresolved.some((condition) => condition.attr === 'bpl'), true);
});
