import type { SettingsTab } from '@shared/types';
import { useData } from '../stores/data';
import { AccountsPanel } from './Accounts';
import { AutonomyPanel } from './Autonomy';
import { GeneralPanel } from './settings/GeneralPanel';
import { GitHubPanel } from './settings/GitHubPanel';
import { ModelsPanel } from './settings/ModelsPanel';
import { ProvidersPanel } from './settings/ProvidersPanel';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'providers', label: 'Providers' },
  { id: 'models', label: 'Models' },
  { id: 'github', label: 'GitHub' },
  { id: 'autonomy', label: 'Autonomy' },
  { id: 'general', label: 'General' },
];

export function SettingsView({ tab = 'accounts', accountId }: { tab?: SettingsTab; accountId?: string }) {
  const { navigate } = useData();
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
      {tab === 'models' && <ModelsPanel />}
      {tab === 'github' && <GitHubPanel />}
      {tab === 'autonomy' && <AutonomyPanel />}
      {tab === 'general' && <GeneralPanel />}
    </div>
  );
}
