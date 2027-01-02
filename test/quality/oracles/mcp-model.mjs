// Independent reference redaction model for MCP fill responses. The policy is structural:
// JSON keys and machine-facing selector/state fields survive unchanged; application text fields
// and free-text failures have the fill value replaced by [redacted].

import {fixtureSuccess} from './fixture-send.mjs';

const TEXT_KEYS = new Set(['label', 'value', 'text', 'message', 'error', 'reason']);
const TEXT_LIST_KEYS = new Set(['unanswered', 'unsupported', 'omissions']);

export function redactPlain(text, secret) {
  return text.split(secret).join('[redacted]');
}

function redactOutsideRefs(text, secret) {
  return text.split(/(@e\d+)/g).map(part => /^@e\d+$/.test(part) ? part : redactPlain(part, secret)).join('');
}

function redactDiffLine(line, secret) {
  return line.replace(/"(?:\\.|[^"\\])*"/g, (token, offset) => {
    if (line[offset - 1] === '#') return token;
    try { return JSON.stringify(redactOutsideRefs(JSON.parse(token), secret)); }
    catch { return token; }
  });
}

function redactStructured(value, secret, key) {
  if (typeof value === 'string') {
    if (key === 'line') return redactDiffLine(value, secret);
    if (key !== undefined && (TEXT_KEYS.has(key) || TEXT_LIST_KEYS.has(key))) return redactOutsideRefs(value, secret);
    return value;
  }
  if (Array.isArray(value)) return value.map(item => redactStructured(item, secret, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, redactStructured(child, secret, childKey)]));
  }
  return value;
}

function toolSuccess(value) {
  return {content: [{type: 'text', text: JSON.stringify(value, null, 2)}], structuredContent: value};
}

export function expectedFillResult(action) {
  if (action.target.startsWith('error-')) {
    const text = `FAIL<${redactPlain(action.secret, action.secret)}>THEN<${redactPlain(action.secret, action.secret)}>END`;
    return {content: [{type: 'text', text}], isError: true};
  }
  const raw = fixtureSuccess(['--id', action.target, action.secret, ...(action.diff ? ['--diff'] : [])]);
  return toolSuccess(redactStructured(raw, action.secret));
}

export function expectedFillResults(plan) {
  return plan.actions.map(expectedFillResult);
}

function overlaps(a, b) {
  return a.includes(b) || b.includes(a);
}

export function mcpReach(plan) {
  const reached = new Set();
  if (plan.transport === 'stdio') reached.add('stdio');
  for (const action of plan.actions) {
    if (action.secret === 'e') reached.add('single-e');
    if (/^\d$/.test(action.secret)) reached.add('single-digit');
    if (action.secret === 'id' || action.target === 'id') reached.add('id-term');
    if (action.target.startsWith('error-')) reached.add('error');
    if (action.diff) reached.add('diff-redaction');
    if (overlaps(action.secret, action.target)) reached.add('overlapping-terms');
    for (const other of plan.actions) {
      if (other !== action && overlaps(action.secret, other.secret)) reached.add('overlapping-terms');
    }
  }
  return [...reached].sort();
}
