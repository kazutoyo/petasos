// Shared secret redaction for session protocol results. Schema-known structural strings stay intact;
// application text, diagnostics and unknown nested fields are treated as potentially secret-bearing.
const QUOTED_DIFF_TOKEN = /"(?:\\.|[^"\\])*"/g;

const STRUCTURAL_STRING_KEYS = new Set([
  'ref', 'role', 'testId', 'labelSource', 'type', 'path',
  'command', 'format', 'direction', 'condition', 'level', 'method', 'statusText', 'evidence', 'name', 'kind', 'session',
]);
const APPLICATION_TEXT_KEYS = new Set(['label', 'value', 'text', 'placeholder']);

/** @param {string} text @returns {{start: number, end: number}[]} */
function referenceRanges(text) {
  const ranges = [];
  for (const match of text.matchAll(/@e\d+/g)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = start === 0 ? '' : text[start - 1];
    const after = end === text.length ? '' : text[end];
    if (before && /[\w@]/.test(before)) continue;
    if (after && /[\w@]/.test(after)) continue;
    if (after === '.' && end + 1 < text.length && /[\w-]/.test(text[end + 1])) continue;
    ranges.push({start, end});
  }
  return ranges;
}

/** @param {Iterable<string>} values @returns {string[]} */
function secretList(values) {
  return [...new Set([...values].filter(value => typeof value === 'string' && value.length > 0))]
    .sort((a, b) => b.length - a.length);
}

/**
 * Redact complete secret occurrences in one left-to-right pass, longest first. When preserveRefs is
 * true, a short secret that is wholly inside an @eN token is treated as part of that structural token;
 * a longer secret overlapping the token in either direction still wins and is redacted as a whole.
 *
 * @param {string} text
 * @param {Iterable<string>} values
 * @param {{preserveRefs?: boolean}} [options]
 */
export function redactSecretText(text, values, options = {}) {
  const secrets = secretList(values);
  if (!secrets.length || !text) return text;
  const preserveRefs = options.preserveRefs !== false;
  const refs = preserveRefs
    ? referenceRanges(text)
    : [];

  /** @param {number} start @param {number} end */
  function strictlyInsideRef(start, end) {
    for (const ref of refs) {
      if (ref.start > start) break;
      if (start >= ref.start && end <= ref.end) return start !== ref.start || end !== ref.end;
    }
    return false;
  }

  let output = '';
  let copied = 0;
  let index = 0;
  while (index < text.length) {
    const secret = secrets.find(candidate => text.startsWith(candidate, index));
    if (secret && (!preserveRefs || !strictlyInsideRef(index, index + secret.length))) {
      output += text.slice(copied, index) + '[redacted]';
      index += secret.length;
      copied = index;
    } else {
      index++;
    }
  }
  return output + text.slice(copied);
}

/**
 * Redact application text, where an @eN-looking substring is data rather than a session reference.
 * @param {string} text @param {Iterable<string>} values
 */
export function redactApplicationText(text, values) {
  return redactSecretText(text, values, {preserveRefs: false});
}

/**
 * Redact the quoted application label in a formatted diff line while leaving the line's ref, role,
 * testId and state tokens intact. A quote immediately introduced by # is a testId, not a label.
 *
 * @param {string} line @param {Iterable<string>} values
 */
export function redactDiffLine(line, values) {
  return line.replace(QUOTED_DIFF_TOKEN, (token, offset) => {
    if (line[offset - 1] === '#') return token;
    try {
      return JSON.stringify(redactApplicationText(JSON.parse(token), values));
    } catch {
      return token;
    }
  });
}

/**
 * Schema-aware JSON redaction shared by MCP and flow results. Known structural fields are preserved;
 * known application fields are redacted without reference protection; diagnostics, free text and
 * unknown nested fields are redacted while independent @eN references remain usable.
 *
 * @param {unknown} value @param {Iterable<string>} values @param {string | undefined} [key] @returns {unknown}
 */
export function redactSessionJson(value, values, key) {
  if (typeof value === 'string') {
    if (key === 'line') return redactDiffLine(value, values);
    if (key !== undefined && STRUCTURAL_STRING_KEYS.has(key)) return value;
    if (key !== undefined && APPLICATION_TEXT_KEYS.has(key)) return redactApplicationText(value, values);
    return redactSecretText(value, values);
  }
  if (Array.isArray(value)) return value.map(item => redactSessionJson(item, values, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, redactSessionJson(item, values, childKey)]));
  }
  return value;
}

/** @param {unknown} error @param {Iterable<string>} values */
export function redactedErrorMessage(error, values) {
  return redactSecretText(error instanceof Error ? error.message : String(error), values);
}
