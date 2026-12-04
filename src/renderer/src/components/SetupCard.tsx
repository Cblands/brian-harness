import type { ImportSummary } from '@shared/types';

/** What an import changed, in one line. */
export function importSummaryText(s: ImportSummary): string {
  const parts = [`${s.providers} providers`, `${s.models} models`, `${s.personas} personas`, `${s.accounts} accounts`];
  return `Imported ${parts.join(', ')}`;
}
