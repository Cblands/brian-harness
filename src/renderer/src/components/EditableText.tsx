import { useEffect, useState } from 'react';

/**
 * Text that becomes an input on click. Enter or blur saves (if changed and non-empty),
 * Escape cancels.
 */
export function EditableText({
  value,
  onSave,
  label,
  className,
}: {
  value: string;
  onSave(next: string): void;
  /** Accessible name for the input, e.g. "Account name". */
  label: string;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next && next !== value) onSave(next);
    else setDraft(value);
  };

  if (!editing) {
    return (
      <button type="button" className={`editable ${className ?? ''}`} title={`Rename (${label.toLowerCase()})`} onClick={() => setEditing(true)}>
        {value}
        <span className="editable-hint" aria-hidden>
          ✎
        </span>
      </button>
    );
  }
  return (
    <input
      autoFocus
      aria-label={label}
      className={`editable-input ${className ?? ''}`}
      value={draft}
      maxLength={80}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          setDraft(value);
          setEditing(false);
        }
      }}
    />
  );
}
