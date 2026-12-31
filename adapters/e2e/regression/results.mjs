// A missing target, skipped test or matching pair of failures must never pass parity.
export function compare(run, platform) {
  const device = 'device-' + platform;
  const cases = new Map();
  for (const result of run.results) {
    if (!result.selected || result.kind !== 'test') continue;
    const name = result.titlePath.join(' › ');
    const row = cases.get(name) ?? {name, petasos: 'missing', device: 'missing'};
    const side = result.targetId === platform ? 'petasos' : result.targetId === device ? 'device' : null;
    if (!side || row[side] !== 'missing') throw Error('Unexpected or duplicate result: ' + result.targetId + ' / ' + name);
    row[side] = result.status;
    cases.set(name, row);
  }
  const rows = [...cases.values()];
  const passed = !run.errors.length && rows.length > 0 && rows.every(row => row.petasos === 'passed' && row.device === 'passed');
  return {platform, passed, rows, errors: run.errors};
}
