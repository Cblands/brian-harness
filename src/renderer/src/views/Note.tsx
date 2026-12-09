import { useEffect, useState } from 'react';
import type { BrainNote } from '@shared/types';
import { api, formatTime } from '../api';
import { DiscussButton } from '../components/Discuss';
import { Markdown } from '../components/Markdown';
import { useData } from '../stores/data';

const KIND_LABEL: Record<string, string> = {
  review: 'Review',
  validation: 'Validation',
  apply_report: 'Fix report',
  ci_failure: 'CI failure',
  comment_review: 'Comment review',
  conflict_resolution: 'Conflict resolution',
  investigation: 'Investigation',
  fix_plan: 'Fix plan',
  fix_report: 'Fix report',
  issue_plan: 'Issue plan',
  issue_report: 'Issue work report',
};

/** Notes an agent wrote: they can be discussed with it (person/service/decision notes are yours). */
const DISCUSSABLE = new Set(Object.keys(KIND_LABEL));

/** One brain note (pipeline reviews, validations, fix reports…), read-only. */
export function NoteView({ id }: { id: string }) {
  const { showError, navigate } = useData('showError', 'navigate');
  const [note, setNote] = useState<BrainNote | null>(null);
  useEffect(() => {
    api.invoke('notes:get', { id }).then(setNote).catch(showError);
  }, [id, showError]);
  if (!note) return <div className="page" />;
  const pr = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(note.sourceRef ?? '');
  // Investigation reports point at their alert: opsgenie:<id>, or the OpsGenie link (…/alert/detail/<id>/…).
  const alertId =
    note.kind === 'investigation'
      ? (/^opsgenie:(.+)$/.exec(note.sourceRef ?? '')?.[1] ?? /\/alert\/detail\/([^/]+)/.exec(note.sourceRef ?? '')?.[1] ?? null)
      : null;
  return (
    <div className="page" data-testid="note-view">
      <div className="row">
        {pr && (
          <button className="link" onClick={() => navigate({ view: 'prs', prId: `${pr[1]}#${pr[2]}` })}>
            ← PRs
          </button>
        )}
        {alertId && (
          <button className="link" onClick={() => navigate({ view: 'oncall', alertId })}>
            ← On-call
          </button>
        )}
        {note.kind.startsWith('issue_') && (
          <button className="link" onClick={() => navigate({ view: 'issues' })}>
            ← Issues
          </button>
        )}
        <span className="spacer" />
        <span className="chip">{KIND_LABEL[note.kind] ?? note.kind}</span>
        <span className="muted small">{formatTime(note.createdAt)}</span>
        {DISCUSSABLE.has(note.kind) && <DiscussButton kind="note" refId={note.id} />}
      </div>
      <h1>{note.title}</h1>
      {note.sourceRef && /^https?:/.test(note.sourceRef) && (
        <a className="small" href={note.sourceRef} target="_blank" rel="noreferrer">
          {note.sourceRef}
        </a>
      )}
      <div className="card md" style={{ marginTop: 12 }}>
        <Markdown text={note.body} />
      </div>
    </div>
  );
}
