// Independent batch-step reference model. It describes the small supported press/wait subset
// without calling the production parser or step normalizer.

export function selectorObject(step) {
  if (step.selectorKind === 'testId') return {testId: step.term};
  if (step.selectorKind === 'roleLabel') return {role: step.role, label: step.term};
  return {label: step.term};
}

export function selectorArgv(step) {
  if (step.selectorKind === 'testId') return ['--id', step.term];
  if (step.selectorKind === 'roleLabel') return ['--role', step.role, '--name', step.term];
  return [step.term];
}

export function stepArgv(step) {
  const args = [...selectorArgv(step)];
  if (step.command === 'wait') {
    if (step.condition === 'hidden') args.push('--hidden');
    else if (step.condition === 'enabled') args.push('--enabled');
    else if (step.explicitVisible) args.push('--visible');
    if (step.useTimeout) args.push('--timeout', String(step.timeout));
  }
  return args;
}

export function batchRepresentations(steps) {
  const argv = steps.map(step => [step.command, ...stepArgv(step)]);
  return {
    argv,
    argvPetasos: steps.map(step => ['petasos', step.command, ...stepArgv(step)]),
    objectArgs: steps.map(step => ({command: step.command, args: stepArgv(step)})),
    objectArgv: steps.map(step => ({command: step.command, argv: [step.command, ...stepArgv(step)]})),
    objectArgvPetasos: steps.map(step => ({command: step.command, argv: ['petasos', step.command, ...stepArgv(step)]})),
  };
}

export function expectedRequests(steps) {
  return steps.map(step => {
    if (step.command === 'press') {
      return {name: 'press', target: selectorObject(step)};
    }
    return {
      name: 'wait',
      target: selectorObject(step),
      condition: step.condition,
      timeout: step.useTimeout ? step.timeout : 5000,
    };
  });
}

export function canonicalParsedRequest(request) {
  if (request.name === 'press') return {name: 'press', target: request.target ?? null};
  if (request.name === 'wait') {
    return {
      name: 'wait',
      target: request.target ?? null,
      condition: request.condition ? request.condition.replace(/^--/, '') : 'visible',
      timeout: request.timeout,
    };
  }
  return {name: request.name};
}

export function batchReach(steps) {
  const reached = new Set();
  for (const step of steps) {
    if (step.term === step.command) reached.add('term-command-collision');
    if (step.term === 'petasos') reached.add('petasos-term');
    if (step.command === 'wait') reached.add('wait-selector');
    if (step.command === 'wait' && step.useTimeout) reached.add('wait-timeout');
    if (step.selectorKind === 'roleLabel') reached.add('role-label');
  }
  return [...reached].sort();
}
