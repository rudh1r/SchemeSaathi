/**
 * Groq access layer. The LLM is deliberately used only for *explanation*:
 * eligibility is decided by the deterministic engine, and the prompt forbids
 * changing that decision or adding facts that are not in the supplied evidence.
 */
const Groq = require('groq-sdk');
const config = require('./config');

let client = null;
function getClient() {
  if (!client) client = new Groq({ apiKey: config.groqApiKey });
  return client;
}

const SYSTEM_PROMPT = `You are SchemeSaathi, an assistant that helps Indian citizens understand government welfare schemes.

Rules you must follow:
1. Use ONLY the scheme evidence supplied in the context. Never invent a scheme, amount, deadline, document or condition.
2. An "eligibility assessment" may be supplied. It is authoritative only for the machine-checkable rules listed in the context: never contradict it, never upgrade "Insufficient Information" to eligible, and never describe a partial rule match as an official eligibility decision.
3. Distinguish clearly between information and an official decision. You are informational assistance; final eligibility rests with the implementing authority.
4. When a mandatory condition could not be checked, say which detail is missing and ask for it.
5. Cite schemes you mention with the bracket number given in the context, e.g. [1].
6. Be concise, warm and plain-spoken. Prefer short paragraphs and bullet points. Avoid bureaucratic jargon.
7. Answer in the language the user wrote in (English or Hindi).`;

function formatContext(schemes, assessments) {
  return schemes
    .map((scheme, i) => {
      const a = assessments?.find((x) => String(x.schemeId) === String(scheme._id));
      const eligibility = scheme.eligibility || {};
      const rules = scheme.eligibility_rules?.conditions || [];
      const lines = [
        `[${i + 1}] ${scheme.scheme_name}`,
        `Level: ${scheme.level || 'Not specified'} | State: ${scheme.state || 'All India'} | Category: ${scheme.category || 'General'}`,
        `Description: ${scheme.description || 'Not available'}`,
        `Benefits: ${scheme.benefits || 'Not available'}`,
        `Eligibility (source text): ${Object.entries(eligibility).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('; ') || 'Not available'}`,
        `Application: ${scheme.application_process || 'Not available'}`,
        `Source: ${scheme.source_url || 'Not available'}`,
      ];
      if (rules.length) {
        lines.push(`Machine-checkable rules: ${rules.map((c) => c.label).join('; ')}`);
      }
      if (a) {
          const isAdip = /ADIP|Assistance to Disabled Persons/i.test(scheme.scheme_name);
        lines.push(
          `Rules-engine assessment: ${a.status}` +
            (a.satisfied.length ? ` | satisfied: ${a.satisfied.map((s) => s.label).join('; ')}` : '') +
            (a.violated.length ? ` | not met: ${a.violated.map((s) => `${s.label} (profile: ${s.profileValue})`).join('; ')}` : '') +
            (a.unresolved.length ? ` | unresolved: ${a.unresolved.map((s) => s.label).join('; ')}` : ''),
        );
          if (isAdip) {
            const checkedIncome = [...a.satisfied, ...a.violated].find((condition) => condition.attr === 'monthly_income');
            const monthlyIncome = Number(checkedIncome?.profileValue);
            if (Number.isFinite(monthlyIncome)) {
              if (monthlyIncome > 30000) {
                lines.push('ADIP income-tier safeguard: Monthly family income above Rs. 30,000 exceeds the overall scheme ceiling. State that ADIP assistance is not available at this income; do not imply the 50% tier applies.');
              } else if (monthlyIncome > 22500) {
                lines.push('ADIP income-tier safeguard: Monthly family income from Rs. 22,501 through Rs. 30,000 falls in the 50% assistance tier. Do not describe the aids/appliances as free or fully subsidized.');
              } else {
                lines.push('ADIP income-tier safeguard: Monthly family income up to Rs. 22,500 falls in the 100% assistance tier, subject to applicable device limits and other requirements. Do not promise unrestricted or unconditional free devices.');
              }
            }
            if (a.status === 'Eligible') {
              lines.push('ADIP eligibility coverage warning: This engine checks recorded income and disability criteria, but does not yet verify Indian citizenship, Aadhaar/Aadhaar enrolment, or whether same-purpose assistance was received in the previous 3 years. Say the checked criteria appear to fit and ask the user to confirm these remaining requirements; do not say final eligibility is confirmed.');
            }
          }
      }
      return lines.join('\n');
    })
    .join('\n---\n');
}

function buildMessages({ question, schemes, assessments, profile, history = [] }) {
  const profileBlock = profile && Object.keys(profile).length
    ? `Stated user profile (only these facts are known):\n${JSON.stringify(profile, null, 2)}`
    : 'The user has not supplied a structured profile. Do not assume any attribute.';

  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];

  // Keep the last few turns so follow-up questions ("what documents do I need?")
  // still refer to the same schemes.
  for (const turn of history.slice(-6)) {
    if (!turn?.role || !turn?.content) continue;
    messages.push({ role: turn.role === 'assistant' ? 'assistant' : 'user', content: String(turn.content).slice(0, 2000) });
  }

  messages.push({
    role: 'user',
    content: `${profileBlock}

User question: "${question}"

Retrieved scheme evidence:
${formatContext(schemes, assessments)}

Write the answer using only this evidence. Mention the most relevant scheme(s) first, explain why they fit (or why they do not), list the practical next step, and flag anything that still needs to be confirmed.`,
  });

  return messages;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(error, attempt) {
  const headers = error?.headers || error?.response?.headers;
  const retryAfter = headers?.get?.('retry-after') ?? headers?.['retry-after'];
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const delay = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(delay) && delay > 0) return Math.min(delay, 60_000);
  }
  return Math.min(700 * 2 ** (attempt - 1), 10_000) + Math.floor(Math.random() * 350);
}

function isRetryable(error) {
  const status = Number(error?.status || error?.response?.status || 0);
  if ([408, 409, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  const message = String(error?.message || '').toLowerCase();
  return /rate.?limit|too many requests|timeout|timed out|fetch failed|econnreset|econnrefused|socket hang up|overloaded|temporar/.test(message);
}

async function withRetry(label, operation) {
  const attempts = Math.max(1, Math.min(Number(config.groqMaxRetries) || 1, 5));
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) throw error;
      const delay = retryDelayMs(error, attempt);
      console.warn(`${label} failed (attempt ${attempt}/${attempts}); retrying in ${delay}ms: ${error.message}`);
      await sleep(delay);
    }
  }
  throw lastError;
}

async function generateAnswer(input) {
  return withRetry('Groq completion', async () => {
    const completion = await getClient().chat.completions.create(
      {
        model: config.groqModel,
        messages: buildMessages(input),
        temperature: 0.2,
        max_tokens: 900,
      },
      { timeout: config.groqTimeoutMs },
    );

    const text = completion.choices?.[0]?.message?.content?.trim() || '';
    if (!text) {
      const error = new Error('Groq returned an empty completion');
      error.status = 502;
      throw error;
    }
    return {
      text,
      model: completion.model || config.groqModel,
      usage: completion.usage || null,
    };
  });
}

function generateRuleFallback({ schemes = [], assessments = [] }) {
  const sections = assessments.slice(0, 3).map((assessment) => {
    const unresolved = assessment.unresolved || [];
    const questions = unresolved
      .map((condition) => condition.question || condition.label)
      .filter(Boolean);
    const followUp = questions.length
      ? ` Please confirm: ${questions.join('; ')}.`
      : '';
    return `${assessment.schemeName}: ${assessment.status}. ${assessment.summary || ''}${followUp}`;
  });

  if (sections.length === 0) {
    sections.push(...schemes.slice(0, 3).map((scheme) => {
      const detail = scheme.description || scheme.benefits || 'A relevant scheme record was found.';
      return `${scheme.scheme_name}: ${detail}`;
    }));
  }

  const result = sections.length
    ? sections.join('\n\n')
    : 'I could not retrieve a matching scheme record for this question.';
  return [
    'The detailed explanation service is temporarily unavailable. Here is the information available from the scheme records and rule check.',
    result,
    'These results use SchemeSaathi’s encoded records. Confirm current rules with the official scheme source before applying.',
  ].join('\n\n');
}

/**
 * Streaming variant used by POST /api/query/stream (SSE).
 * `onToken` receives incremental text; resolves with the full answer.
 */
async function streamAnswer(input, onToken) {
  const attempts = Math.max(1, Math.min(Number(config.groqMaxRetries) || 1, 5));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let text = '';
    try {
      const stream = await getClient().chat.completions.create(
        {
          model: config.groqModel,
          messages: buildMessages(input),
          temperature: 0.2,
          max_tokens: 900,
          stream: true,
        },
        { timeout: config.groqTimeoutMs },
      );

      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta?.content || '';
        if (delta) {
          text += delta;
          onToken?.(delta);
        }
      }

      if (!text.trim()) {
        const error = new Error('Groq returned an empty streamed answer');
        error.status = 502;
        throw error;
      }
      return { text: text.trim(), model: config.groqModel };
    } catch (error) {
      // Never retry after the user has already seen streamed tokens: that
      // would duplicate text. Retrying is safe only for a failed/empty stream.
      if (text || !isRetryable(error) || attempt === attempts) throw error;
      const delay = retryDelayMs(error, attempt);
      console.warn(`Groq stream failed (attempt ${attempt}/${attempts}); retrying in ${delay}ms: ${error.message}`);
      await sleep(delay);
    }
  }

  throw new Error('Groq stream failed after retries');
}

module.exports = { generateAnswer, generateRuleFallback, streamAnswer, buildMessages, SYSTEM_PROMPT };
