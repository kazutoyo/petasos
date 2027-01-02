// In-memory session fixture shared by the injected MCP harness and the stdio MCP child.
// It intentionally echoes fill values in the shapes a session can produce: structured text,
// diagnostic lists, diff lines, and a free-text failure.

export function fillArguments(args) {
  const valueIndex = args[2] === '--value' ? 3 : 2;
  if (args[0] !== '--id' || typeof args[1] !== 'string' || typeof args[valueIndex] !== 'string') {
    throw new Error('fixture only supports fill --id <testId> [--value] <value>');
  }
  return {target: args[1], text: args[valueIndex], diff: args.includes('--diff')};
}

export function fixtureSuccess(args) {
  const {target, text, diff} = fillArguments(args);
  if (diff) {
    return {
      changes: [{type: 'added', line: `@e1 textbox ${JSON.stringify(text)} #${JSON.stringify(target)} focused`}],
      unsupported: [],
      omissions: [],
      unanswered: [],
    };
  }
  return {
    viewport: {width: 390, height: 844},
    keyboardVisible: false,
    nodes: [{
      ref: '@e1',
      role: 'textbox',
      label: text,
      testId: target,
      states: {secure: true, disabled: false},
      children: [],
    }],
    value: text,
    unsupported: [`PAYLOAD<${target}:${text}>`],
    omissions: [`PAYLOAD<${text}/${text}>`],
    unanswered: [`PAYLOAD<${target}> at @e1`],
  };
}

export async function fixtureSend(name, args) {
  if (name !== 'fill') return {viewport: {width: 390, height: 844}, keyboardVisible: false, nodes: [], unsupported: [], omissions: [], unanswered: []};
  const {target, text} = fillArguments(args);
  if (target.startsWith('error-')) throw new Error(`FAIL<${text}>THEN<${text}>END`);
  return fixtureSuccess(args);
}
