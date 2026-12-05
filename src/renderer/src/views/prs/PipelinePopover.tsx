import { useEffect, useRef, useState } from 'react';
import type { Pipeline } from '@shared/pipelines';
import { api } from '../../api';
import { useData } from '../../stores/data';

/** Choose which pipeline to start on a PR (the repo's own one is preselected by the server when none is chosen). */
export function PipelinePopover({ onStart, onClose }: { onStart(pipelineId: string | null): Promise<unknown>; onClose(): void }) {
  const { showError } = useData('showError');
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api.invoke('pipelines:list').then(setPipelines).catch(showError);
  }, [showError]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div className="card review-pop stack" ref={ref} role="dialog" aria-label="Start pipeline">
      <strong className="small">Start pipeline</strong>
      <select aria-label="Pipeline" value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">This repo&apos;s pipeline</option>
        {(pipelines ?? []).map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {x.isDefault ? ' (default)' : ''}
          </option>
        ))}
      </select>
      <span className="muted small">
        Each stage waits for your Continue unless the pipeline says otherwise. Pushes and replies are proposals; merge stays yours.
      </span>
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onStart(id || null)
              .then(onClose)
              .catch(showError)
              .finally(() => setBusy(false));
          }}
        >
          Start
        </button>
      </div>
    </div>
  );
}
