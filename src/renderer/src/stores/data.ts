import { create } from 'zustand';
import type { AccountView, BackendStatus, Conversation, ModelInfo, NavTarget, Persona, Provider } from '@shared/types';
import { api } from '../api';

interface DataState {
  accounts: AccountView[];
  models: ModelInfo[];
  personas: Persona[];
  conversations: Conversation[];
  backends: BackendStatus[];
  inboxCount: number;
  view: NavTarget;
  toast: { text: string; kind: 'error' | 'info' } | null;
  navigate(target: NavTarget): void;
  showError(err: unknown): void;
  notify(text: string): void;
  clearToast(): void;
  loadAccounts(): Promise<void>;
  loadModels(): Promise<void>;
  loadPersonas(): Promise<void>;
  loadConversations(): Promise<void>;
  loadBackends(): Promise<void>;
  loadInboxCount(): Promise<void>;
}

export const useData = create<DataState>((set, get) => ({
  accounts: [],
  models: [],
  personas: [],
  conversations: [],
  backends: [],
  inboxCount: 0,
  view: { view: 'inbox' }, // home is the attention inbox (and the first-run setup card)
  toast: null,
  navigate: (view) => set({ view }),
  showError: (err) => {
    set({ toast: { text: err instanceof Error ? err.message : String(err), kind: 'error' } });
    setTimeout(() => get().clearToast(), 6000);
  },
  notify: (text) => {
    set({ toast: { text, kind: 'info' } });
    setTimeout(() => get().clearToast(), 4000);
  },
  clearToast: () => set({ toast: null }),
  loadAccounts: async () => set({ accounts: await api.invoke('accounts:list') }),
  loadModels: async () => set({ models: await api.invoke('models:list') }),
  loadPersonas: async () => set({ personas: await api.invoke('personas:list') }),
  loadConversations: async () => set({ conversations: await api.invoke('conversations:list') }),
  loadBackends: async () => set({ backends: await api.invoke('backends:status') }),
  loadInboxCount: async () => set({ inboxCount: await api.invoke('inbox:count') }),
}));

/** Loads everything once and keeps it fresh from main-process pushes. */
export function initDataSync(): () => void {
  const s = useData.getState();
  const guard = (p: Promise<unknown>) => p.catch(s.showError);
  void guard(Promise.all([s.loadAccounts(), s.loadModels(), s.loadPersonas(), s.loadConversations(), s.loadBackends(), s.loadInboxCount()]));
  const offs = [
    api.on('accounts:changed', () => void guard(s.loadAccounts())),
    api.on('conversations:changed', () => void guard(s.loadConversations())),
    api.on('models:changed', () => void guard(s.loadModels())),
    api.on('inbox:changed', ({ count }) => useData.setState({ inboxCount: count })),
    api.on('app:navigate', (target) => s.navigate(target)),
  ];
  const onFocus = () => void guard(s.loadAccounts());
  window.addEventListener('focus', onFocus);
  return () => {
    offs.forEach((off) => off());
    window.removeEventListener('focus', onFocus);
  };
}

/** The two providers, in the order the Accounts page and the pickers list them. */
export const PROVIDERS: { id: Provider; label: string }[] = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
];
