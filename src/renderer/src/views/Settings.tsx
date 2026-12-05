import { useEffect } from 'react';
import type { SettingsTab } from '@shared/types';
import { useData } from '../stores/data';
import { AccountsPanel } from './Accounts';
import { AutonomyPanel } from './Autonomy';
import { McpServersPanel } from './McpServers';
import { SkillsPanel } from './Skills';
import { ReposPanel } from './Repos';
import { PipelinesPanel } from './Pipelines';
import { BrainSettingsPanel } from './BrainSettings';
import { OnCallPanel } from './OnCallSettings';
import { GeneralPanel } from './settings/GeneralPanel';
import { GitHubPanel } from './settings/GitHubPanel';
import { ModelsPanel } from './settings/ModelsPanel';
import { ProvidersPanel } from './settings/ProvidersPanel';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'providers', label: 'Providers' },
  { id: 'models', label: 'Models' },
  { id: 'brain', label: 'Brain' },
  { id: 'github', label: 'GitHub' },
  { id: 'oncall', label: 'On-call' },
  { id: 'repos', label: 'Repos' },
  { id: 'pipelines', label: 'Pipelines' },
  { id: 'tools', label: 'Tools & skills' },
  { id: 'autonomy', label: 'Autonomy' },
  { id: 'general', label: 'General' },
];

export function SettingsView({ tab: asked = 'accounts', accountId, modelsAddedSince }: { tab?: SettingsTab; accountId?: string; modelsAddedSince?: number }) {
  const { navigate } = useData('navigate');
  // MCP servers and Skills share one tab; older links (e.g. re-auth Inbox items) name a section.
  const tab: SettingsTab = asked === 'mcp' || asked === 'skills' ? 'tools' : asked;
  // The profile lives in the Brain view; links to a Settings profile tab land there.
  useEffect(() => {
    if (asked === 'profile') navigate({ view: 'brain', tab: 'profile' });
  }, [asked, navigate]);
  useEffect(() => {
    if (asked === 'mcp' || asked === 'skills') requestAnimationFrame(() => document.getElementById(`section-${asked}`)?.scrollIntoView({ block: 'start' }));
  }, [asked]);
  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Settings</h1>
        <span className="spacer" />
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === tab}
              className={t.id === tab ? 'active' : ''}
              onClick={() => navigate({ view: 'settings', tab: t.id })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'accounts' && <AccountsPanel focusId={accountId} />}
      {tab === 'providers' && <ProvidersPanel />}
      {tab === 'models' && <ModelsPanel addedSince={modelsAddedSince} />}
      {tab === 'brain' && <BrainSettingsPanel />}
      {tab === 'github' && <GitHubPanel />}
      {tab === 'oncall' && <OnCallPanel />}
      {tab === 'repos' && <ReposPanel />}
      {tab === 'pipelines' && <PipelinesPanel />}
      {tab === 'tools' && (
        <div className="stack" style={{ gap: 24 }}>
          <section id="section-mcp" className="stack">
            <h2 style={{ margin: 0 }}>MCP servers</h2>
            <McpServersPanel />
          </section>
          <section id="section-skills" className="stack">
            <h2 style={{ margin: 0 }}>Skills</h2>
            <SkillsPanel />
          </section>
        </div>
      )}
      {tab === 'autonomy' && <AutonomyPanel />}
      {tab === 'general' && <GeneralPanel />}
    </div>
  );
}
