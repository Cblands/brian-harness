import { CANCELLED } from '@shared/confirm';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { AccountView, BackendStatus, Conversation, JobInfo, ModelInfo, NavTarget, Persona, ProviderInfo } from '@shared/types';
import type { AutonomyLevel, TaskTypeInfo } from '@shared/autonomy';
import type { BrianToolInfo } from '@shared/tools';
import type { SkillOption } from '@shared/skills';
import { api } from '../api';

interface DataState {
  accounts: AccountView[];
  providers: ProviderInfo[];
  models: ModelInfo[];
  personas: Persona[];
  conversations: Conversation[];
  backends: BackendStatus[];
  inboxCount: number;
  /** On-call nav badge: alerts that need me and waiting alert proposals. */
  oncallCount: number;
  /** Autonomy dial per task kind (Settings › Autonomy). */
  taskTypes: TaskTypeInfo[];
  /** Brian's tool registry (built-ins and connected MCP servers). */
  tools: BrianToolInfo[];
  /** Skills and provider tools the Skills chip can offer. */
  skillOptions: SkillOption[];
  /** Background work in flight (reviews, comment actions, conflict resolutions). */
  jobs: JobInfo[];
  view: NavTarget;
  toast: { text: string; kind: 'error' | 'info' } | null;
  navigate(target: NavTarget): void;
  showError(err: unknown): void;
  notify(text: string): void;
  clearToast(): void;
  loadAccounts(): Promise<void>;
  loadProviders(): Promise<void>;
  loadModels(): Promise<void>;
  loadPersonas(): Promise<void>;
  loadConversations(): Promise<void>;
  loadBackends(): Promise<void>;
  loadInboxCount(): Promise<void>;
  loadOnCallCount(): Promise<void>;
  loadTaskTypes(): Promise<void>;
  loadTools(): Promise<void>;
  loadSkillOptions(): Promise<void>;
}

const store = create<DataState>((set, get) => ({
  accounts: [],
  providers: [],
  models: [],
  personas: [],
  conversations: [],
  backends: [],
  inboxCount: 0,
  oncallCount: 0,
  taskTypes: [],
  tools: [],
  skillOptions: [],
  jobs: [],
  view: { view: 'inbox' }, // home is the attention inbox (and the first-run setup card)
  toast: null,
  navigate: (view) => set({ view }),
  showError: (err) => {
    // The user said no in a dialog: not an error.
    if (err instanceof Error && err.message === CANCELLED) return;
    set({ toast: { text: err instanceof Error ? err.message : String(err), kind: 'error' } });
    setTimeout(() => get().clearToast(), 6000);
  },
  notify: (text) => {
    set({ toast: { text, kind: 'info' } });
    setTimeout(() => get().clearToast(), 4000);
  },
  clearToast: () => set({ toast: null }),
  loadAccounts: async () => set({ accounts: await api.invoke('accounts:list') }),
  loadProviders: async () => set({ providers: await api.invoke('providers:list') }),
  loadModels: async () => set({ models: await api.invoke('models:list') }),
  loadPersonas: async () => set({ personas: await api.invoke('personas:list') }),
  loadConversations: async () => set({ conversations: await api.invoke('conversations:list') }),
  loadBackends: async () => set({ backends: await api.invoke('backends:status') }),
  loadInboxCount: async () => set({ inboxCount: await api.invoke('inbox:count') }),
  loadOnCallCount: async () => set({ oncallCount: (await api.invoke('oncall:status')).attention }),
  loadTaskTypes: async () => set({ taskTypes: await api.invoke('autonomy:list') }),
  loadTools: async () => set({ tools: await api.invoke('tools:list') }),
  loadSkillOptions: async () => set({ skillOptions: await api.invoke('skills:options') }),
}));

/**
 * The named fields of the window's data, and nothing else: `const { accounts, showError } =
 * useData('accounts', 'showError')`. The component renders again when one of those fields changes.
 * A component that took the whole store rendered on every change to any field, so each push from
 * the main process (a job's progress, the inbox count, a poll) rendered most of the window.
 * At least one field must be named.
 */
function useFields<K extends keyof DataState>(...keys: [K, ...K[]]): Pick<DataState, K> {
  return store(
    useShallow((s) => {
      const picked = {} as Pick<DataState, K>;
      for (const k of keys) picked[k] = s[k];
      return picked;
    }),
  );
}

export const useData = Object.assign(useFields, {
  getState: store.getState,
  setState: store.setState,
});

/** A value computed from the data: the component renders again when the value changes. */
export const useDataSelector = <T>(selector: (s: DataState) => T): T => store(selector);

/** Loads everything once and keeps it fresh from main-process pushes. */
export function initDataSync(): () => void {
  const s = useData.getState();
  const guard = (p: Promise<unknown>) => p.catch(s.showError);
  void guard(
    Promise.all([
      s.loadAccounts(),
      s.loadProviders(),
      s.loadModels(),
      s.loadPersonas(),
      s.loadConversations(),
      s.loadBackends(),
      s.loadInboxCount(),
      s.loadOnCallCount(),
      s.loadTaskTypes(),
      s.loadTools(),
      s.loadSkillOptions(),
    ]),
  );
  void guard(api.invoke('jobs:list').then((jobs) => useData.setState({ jobs })));
  const offs = [
    api.on('accounts:changed', () => void guard(s.loadAccounts())),
    api.on('conversations:changed', () => void guard(s.loadConversations())),
    api.on('providers:changed', () => void guard(Promise.all([s.loadProviders(), s.loadAccounts()]))),
    api.on('models:changed', () => void guard(s.loadModels())),
    api.on('inbox:changed', ({ count }) => useData.setState({ inboxCount: count })),
    api.on('oncall:changed', () => void guard(s.loadOnCallCount())),
    api.on('app:navigate', (target) => s.navigate(target)),
    api.on('jobs:changed', (jobs) => useData.setState({ jobs })),
    api.on('autonomy:changed', () => void guard(s.loadTaskTypes())),
    api.on('mcp:changed', () => void guard(s.loadTools())),
    api.on('skills:changed', () => void guard(s.loadSkillOptions())),
    api.on('accounts:changed', () => void guard(s.loadSkillOptions())),
  ];
  const onFocus = () => void guard(s.loadAccounts());
  window.addEventListener('focus', onFocus);
  return () => {
    offs.forEach((off) => off());
    window.removeEventListener('focus', onFocus);
  };
}

/** Models a picker may offer: enabled, on an enabled provider, and not gone from the provider's list for 30+ days. */
export function selectableModels(models: ModelInfo[], providers: ProviderInfo[], now = Date.now()): ModelInfo[] {
  const on = new Set(providers.filter((p) => p.enabled).map((p) => p.id));
  return models.filter((m) => m.enabled && on.has(m.provider) && !(m.deprecatedAt && now - m.deprecatedAt > 30 * 86_400_000));
}

export const modelKey = (provider: string, id: string) => `${provider}::${id}`;
export function parseModelKey(key: string): { providerId: string; modelId: string } | null {
  const i = key.indexOf('::');
  return i < 0 ? null : { providerId: key.slice(0, i), modelId: key.slice(i + 2) };
}

/** A task kind's autonomy level; unknown kinds are observe (nothing unlisted writes). */
export function levelOf(taskTypes: TaskTypeInfo[], kind: string): AutonomyLevel {
  return taskTypes.find((t) => t.kind === kind)?.autonomy ?? 'observe';
}
