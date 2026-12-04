#!/usr/bin/env node
// Bumps the minor version (x.Y.0) before every packaged build, so each installed Brian says which
// build it is (shown in the bar at the bottom of the window with its build time).
import { readFileSync, writeFileSync } from 'node:fs';

const bump = (v) => {
  const [major, minor] = v.split('.').map((n) => Number(n) || 0);
  return `${major}.${minor + 1}.0`;
};
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const next = bump(pkg.version);
pkg.version = next;
writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
try {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  lock.version = next;
  if (lock.packages?.['']) lock.packages[''].version = next;
  writeFileSync('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
} catch {
  /* no lockfile */
}
console.log(`Brian ${next}`);
