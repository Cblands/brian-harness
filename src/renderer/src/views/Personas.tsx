import { useEffect, useState } from 'react';
import { api } from '../api';
import { useData } from '../stores/data';

export function PersonasView() {
  const { personas, loadPersonas, showError } = useData('personas', 'loadPersonas', 'showError');
  const [selected, setSelected] = useState<string | null>(null);
  const current = personas.find((p) => p.id === selected) ?? null;
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');

  useEffect(() => {
    setName(current?.name ?? '');
    setPrompt(current?.systemPrompt ?? '');
  }, [current?.id, current?.name, current?.systemPrompt]);

  const save = async () => {
    try {
      if (current) await api.invoke('personas:update', { id: current.id, patch: { name, systemPrompt: prompt } });
      else {
        const p = await api.invoke('personas:create', { name, systemPrompt: prompt });
        setSelected(p.id);
      }
      await loadPersonas();
    } catch (e) {
      showError(e);
    }
  };

  const remove = async () => {
    if (!current || !confirm(`Delete persona "${current.name}"? Conversations using it fall back to no persona.`)) return;
    try {
      await api.invoke('personas:delete', { id: current.id });
      setSelected(null);
      await loadPersonas();
    } catch (e) {
      showError(e);
    }
  };

  return (
    <div className="page">
      <h1>Personas</h1>
      <p className="muted small">A persona is the system prompt for a conversation. It is sent on every turn to every backend, and agents use personas too.</p>
      <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
        <div className="stack" style={{ width: 220 }}>
          {personas.map((p) => (
            <button key={p.id} onClick={() => setSelected(p.id)} style={p.id === selected ? { borderColor: 'var(--accent)' } : undefined}>
              {p.name}
              {p.builtinKey && (
                <span className="chip" style={{ marginLeft: 6 }}>
                  built in
                </span>
              )}
            </button>
          ))}
          <button className="link" onClick={() => setSelected(null)}>
            + New persona
          </button>
        </div>
        <div className="card stack" style={{ flex: 1 }}>
          <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <textarea rows={14} placeholder="System prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <div className="row">
            <button className="primary" disabled={!name.trim()} onClick={() => void save()}>
              {current ? 'Save' : 'Create'}
            </button>
            {current && !current.builtinKey && (
              <button className="danger" onClick={() => void remove()}>
                Delete
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
