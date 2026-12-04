function shouldAssessEligibility(question, attributes = {}) {
  if (Object.keys(attributes || {}).length > 0) return true;
  return /\b(?:am i|do i|can i|could i|would i|will i|i(?:'m| am| have| was| need| live| own| work)|my\s+(?:age|income|family|disability|state|situation|profile)|we(?:'re| are| have| live))\b/i.test(String(question || ''));
}

module.exports = { shouldAssessEligibility };
