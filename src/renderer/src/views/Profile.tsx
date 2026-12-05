import { useEffect, useState } from 'react';
import { MAX_PROFILE_TOKENS, PROFILE_TEMPLATE, estimateTokens, profileForPrompt, type ProfileInfo } from '@shared/profile';
import { api, formatRelative } from '../api';
import { HowTo } from '../components/HowTo';
import { useData } from '../stores/data';

/** Settings › Profile: the brain's core profile, sent with every chat turn. */
export function ProfilePanel() {
  const { showError, notify } = useData('showError', 'notify');
  const [info, setInfo] = useState<ProfileInfo | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    api
      .invoke('profile:get')
      .then((p) => {
        setInfo(p);
        setText(p.markdown);
      })
      .catch(showError);
  }, [showError]);
  if (!info) return null;
  const tokens = estimateTokens(profileForPrompt(text) ?? '');
  const over = tokens > MAX_PROFILE_TOKENS;
  const dirty = text !== info.markdown;
  const save = () =>
    api
      .invoke('profile:set', { markdown: text })
      .then((p) => {
        setInfo(p);
        setText(p.markdown);
        notify('Profile saved');
      })
      .catch(showError);

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <HowTo id="profile">
        <p>
          Your profile tells every model who you are: your role, teams, the services you own, your environments and how replies should sound. It is added to the
          system prompt of every chat turn and agent run (including on-call investigations), on every account, before the persona, so keep it short: the limit
          is {MAX_PROFILE_TOKENS.toLocaleString()} tokens.
        </p>
        <p>
          Lines inside <code>{'<!-- -->'}</code> are hints for you and are never sent. Sections you leave empty are skipped. Nothing here leaves this Mac except
          as part of the prompts you send.
        </p>
      </HowTo>
      <div className="card stack" data-testid="profile-editor">
        <textarea aria-label="Profile" rows={22} spellCheck value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: 'var(--mono)' }} />
        <div className="row wrap small">
          <span className={over ? 'error-text' : 'muted'} data-testid="profile-tokens">
            ≈ {tokens.toLocaleString()} / {MAX_PROFILE_TOKENS.toLocaleString()} tokens sent
          </span>
          {info.updatedAt && <span className="muted">· saved {formatRelative(info.updatedAt)}</span>}
          <span className="spacer" />
          <button className="link" onClick={() => setText(PROFILE_TEMPLATE)} title="Replace the text with the empty template">
            Reset to template
          </button>
          <button className="primary" disabled={!dirty || over} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
