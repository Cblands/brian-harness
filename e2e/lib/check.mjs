// Reporting: one PASS or FAIL line per check, and the total at the end.
const results = [];

/**
 * Records a check and prints it. The name states the behaviour; the detail shows the observed
 * value, so a failure can be read from the output alone.
 */
export function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Prints the total and returns the exit code for the run: 1 if any check failed. */
export function summary(outDir) {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${outDir}`);
  return failed.length ? 1 : 0;
}
