function qualifyPartialAdipEligibility(answer, schemes, assessments) {
  const hasPartialAdipMatch = (assessments || []).some((assessment) =>
    assessment.status === 'Eligible' &&
    /ADIP|Assistance to Disabled Persons/i.test(assessment.schemeName || '') &&
    (assessment.unresolved || []).length === 0,
  ) && (schemes || []).some((scheme) =>
    /ADIP|Assistance to Disabled Persons/i.test(scheme.scheme_name || ''),
  );
  if (!hasPartialAdipMatch) return answer;

  let safe = String(answer || '').replace(
    /\b(?:you are|you're|you seem to be)\s+(?:\*\*)?eligible(?:\*\*)?\s+(?:for\s+)?ADIP\b/gi,
    'you appear to meet the income and disability checks encoded here; this is not a final ADIP eligibility decision',
  );
  if (!/not a final (?:official )?eligibility decision/i.test(safe)) {
    safe += '\n\n*Eligibility scope: this checks only the recorded income and disability conditions. The implementing agency must confirm citizenship, Aadhaar/enrolment, and prior same-purpose assistance.*';
  }
  return safe;
}

module.exports = { qualifyPartialAdipEligibility };
