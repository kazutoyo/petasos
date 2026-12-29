#!/usr/bin/env node
// Validates compat.json against semver rules, host.json, and prebuilt/*/package.json sets.
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const root = join(import.meta.dirname, '..');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const errors = [];

const compat = readJson(join(root, 'compat.json'));
if (compat.version !== 1) errors.push(`compat.json: expected version 1, got ${JSON.stringify(compat.version)}`);
if (!Array.isArray(compat.reactNative) || !compat.reactNative.length) {
  errors.push('compat.json: reactNative must be a non-empty array of minor lines (e.g. ["0.88", "0.89"])');
} else {
  for (const line of compat.reactNative) {
    if (typeof line !== 'string' || !/^\d+\.\d+$/.test(line)) {
      errors.push(`compat.json: invalid reactNative minor line ${JSON.stringify(line)}`);
    }
  }
}
if (!compat.packages || typeof compat.packages !== 'object') errors.push('compat.json: packages must be an object');
for (const [pkg, map] of Object.entries(compat.packages ?? {})) {
  if (!map || typeof map !== 'object') { errors.push(`compat.json: packages["${pkg}"] must be an object`); continue; }
  for (const [hostVer, appVers] of Object.entries(map)) {
    if (!SEMVER.test(hostVer)) errors.push(`compat.json: invalid host version "${hostVer}" for ${pkg}`);
    if (!Array.isArray(appVers)) { errors.push(`compat.json: app versions for ${pkg}@${hostVer} must be an array`); continue; }
    for (const v of appVers) {
      if (typeof v !== 'string' || !SEMVER.test(v)) errors.push(`compat.json: invalid app version ${JSON.stringify(v)} for ${pkg}@${hostVer}`);
    }
  }
}
if (!Array.isArray(compat.combinations)) errors.push('compat.json: combinations must be an array');
for (const [i, combo] of (compat.combinations ?? []).entries()) {
  if (!combo || typeof combo !== 'object' || typeof combo.host !== 'object' || typeof combo.app !== 'object') {
    errors.push(`compat.json: combinations[${i}] must have host and app objects`);
  }
}

const hostJson = readJson(join(root, 'host.json'));
const prebuiltDir = join(root, 'prebuilt');
const prebuiltSets = existsSync(prebuiltDir) ? readdirSync(prebuiltDir).filter(d => existsSync(join(prebuiltDir, d, 'package.json'))) : [];
for (const set of prebuiltSets) {
  const pkg = readJson(join(prebuiltDir, set, 'package.json'));
  const deps = pkg.dependencies ?? {};
  if (!Object.keys(deps).length) errors.push(`prebuilt/${set}/package.json: dependencies is empty`);
  for (const [name, ver] of Object.entries(deps)) {
    if (typeof ver !== 'string' || !SEMVER.test(ver)) errors.push(`prebuilt/${set}/package.json: ${name} must be an exact semver version, got ${JSON.stringify(ver)}`);
  }
}
for (const set of Object.keys(hostJson.sets ?? {})) {
  if (!prebuiltSets.includes(set)) errors.push(`host.json: set "${set}" has no matching prebuilt/${set}/package.json`);
}

if (errors.length) {
  console.error('compat validation failed:\n' + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log(`ok  compat.json valid (${Object.keys(compat.packages).length} packages, ${compat.combinations.length} combinations, ${prebuiltSets.length} prebuilt sets: ${prebuiltSets.join(', ')})`);
