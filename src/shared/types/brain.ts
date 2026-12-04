/**
 * Kinds of brain note. Written by Brian: review, comment_review, conflict_resolution, validation,
 * apply_report, ci_failure, and investigation (on-call reports). Also writable by
 * models through brain_put: note, person, service, decision, investigation.
 */
export const BRAIN_PUT_KINDS = ['note', 'person', 'service', 'decision', 'investigation'] as const;
export interface BrainNote {
  id: string;
  kind: string;
  title: string;
  body: string;
  sourceRef: string | null;
  createdAt: number;
  updatedAt: number;
}
