import { useEffect } from 'react';
import type { NavTarget } from '@shared/types';
import { InboxList } from './components/InboxList';
import { TitleCrane } from './components/CraneMark';
import { SetupBanner } from './components/SetupCard';
import { ThemeSwitch } from './components/ThemeSwitch';
import { Popover } from './popover/Popover';
import { initChatSync } from './stores/chat';
import { initDataSync, useData } from './stores/data';
import { ChatView } from './views/Chat';
import { PersonasView } from './views/Personas';
import { AgentsView } from './views/Agents';
import { SearchView } from './views/Search';
import { SettingsView } from './views/Settings';
import { MetricsView } from './views/Metrics';
import { PrCommentReviewView } from './views/PrCommentReview';
import { PrThreadsView } from './views/PrThreads';
import { ConflictResolutionView } from './views/ConflictResolution';
import { NoteView } from './views/Note';
import { ProcessesView } from './views/Processes';
import { PrReviewView } from './views/PrReview';
import { PrsView } from './views/Prs';
import { UsageView } from './views/Usage';
import { OnCallView } from './views/OnCall';
import { IssuesView } from './views/Issues';
import { BrainView } from './views/Brain';
import { OnboardingView } from './views/Onboarding';
import { api } from './api';

const NAV: { view: NavTarget['view']; label: string }[] = [
  { view: 'inbox', label: 'Inbox' },
  { view: 'chat', label: 'Chat' },
  { view: 'agents', label: 'Agents' },
  { view: 'prs', label: 'PRs' },
  { view: 'issues', label: 'Issues' },
  { view: 'oncall', label: 'On-call' },
  { view: 'processes', label: 'Processes' },
  { view: 'brain', label: 'Brain' },
  { view: 'search', label: 'Search' },
  { view: 'usage', label: 'Usage' },
  { view: 'metrics', label: 'Metrics' },
  { view: 'personas', label: 'Personas' },
  { view: 'settings', label: 'Settings' },
];

const isPopover = window.location.hash === '#popover';

export function App() {
  useEffect(() => {
    const offData = initDataSync();
    const offChat = isPopover ? () => {} : initChatSync();
    return () => {
      offData();
      offChat();
    };
  }, []);
  return isPopover ? <Popover /> : <Shell />;
}

function Shell() {
  const { view, navigate, inboxCount, oncallCount, toast, clearToast, jobs } = useData(
    'view',
    'navigate',
    'inboxCount',
    'oncallCount',
    'toast',
    'clearToast',
    'jobs',
  );

  // A first run (or a setup left half-way) opens the onboarding wizard.
  useEffect(() => {
    api
      .invoke('onboarding:get')
      .then((v) => v.autoOpen && navigate({ view: 'onboarding' }))
      .catch(() => {});
  }, [navigate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === 'k') {
        e.preventDefault();
        navigate({ view: 'search' });
      }
      if (e.metaKey && e.key === 'n') {
        e.preventDefault();
        navigate({ view: 'chat' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const statusbar = (
    <footer className="statusbar" data-testid="build-info">
      <span>
        Brian v{__APP_VERSION__} · built {new Date(__BUILD_TIME__).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      </span>
    </footer>
  );
  const toastEl = toast && (
    <div className={`toast ${toast.kind}`} onClick={clearToast}>
      {toast.text}
    </div>
  );

  if (view.view === 'onboarding') {
    return (
      <div className="app onboarding-app">
        <div className="titlebar">
          <TitleCrane />
        </div>
        <main className="main">
          <OnboardingView />
        </main>
        {statusbar}
        {toastEl}
      </div>
    );
  }

  return (
    <div className="app">
      {/* Full-width drag strip: the window uses a hidden-inset title bar, so without this
          only the sidebar could be grabbed. Content starts below it on every page. */}
      <div className="titlebar">
        <TitleCrane />
      </div>
      <nav className="nav">
        {NAV.map((n) => (
          <button
            key={n.view}
            className={
              view.view === n.view ||
              (n.view === 'prs' &&
                (view.view === 'prReview' ||
                  view.view === 'prCommentReview' ||
                  view.view === 'prThreads' ||
                  view.view === 'conflictResolution' ||
                  view.view === 'note'))
                ? 'active'
                : ''
            }
            onClick={() => navigate({ view: n.view } as NavTarget)}
          >
            {n.label}
            {n.view === 'inbox' && inboxCount > 0 && <span className="badge">{inboxCount}</span>}
            {n.view === 'oncall' && oncallCount > 0 && <span className="badge">{oncallCount}</span>}
            {n.view === 'processes' && jobs.length > 0 && (
              <span
                className="badge busy"
                title={`${jobs.filter((j) => j.status === 'running').length} running, ${jobs.filter((j) => j.status === 'pending').length} pending`}
              >
                {jobs.length}
              </span>
            )}
          </button>
        ))}
        <span className="spacer" />
        <ThemeSwitch />
      </nav>
      <main className="main">
        {view.view === 'inbox' && (
          <div className="page">
            <h1>Inbox</h1>
            <SetupBanner />
            <div className="card" style={{ padding: 0 }}>
              <InboxList onOpen={navigate} />
            </div>
          </div>
        )}
        {view.view === 'chat' && <ChatView conversationId={view.conversationId} messageId={view.messageId} />}
        {view.view === 'search' && <SearchView initial={view.q} />}
        {view.view === 'brain' && <BrainView tab={view.tab} noteId={view.noteId} q={view.q} />}
        {view.view === 'usage' && <UsageView focusId={view.accountId} />}
        {view.view === 'metrics' && <MetricsView />}
        {view.view === 'prs' && <PrsView focusId={view.prId} />}
        {view.view === 'prReview' && <PrReviewView reviewId={view.reviewId} />}
        {view.view === 'prCommentReview' && <PrCommentReviewView id={view.id} />}
        {view.view === 'prThreads' && <PrThreadsView prId={view.prId} />}
        {view.view === 'conflictResolution' && <ConflictResolutionView id={view.id} />}
        {view.view === 'note' && <NoteView id={view.id} />}
        {view.view === 'processes' && <ProcessesView focusId={view.focusId} />}
        {view.view === 'settings' && <SettingsView tab={view.tab} accountId={view.accountId} modelsAddedSince={view.modelsAddedSince} />}
        {view.view === 'personas' && <PersonasView />}
        {view.view === 'agents' && <AgentsView focusId={view.agentId} />}
        {view.view === 'oncall' && <OnCallView focusId={view.alertId} />}
        {view.view === 'issues' && <IssuesView focusId={view.workId} />}
      </main>
      {statusbar}
      {toastEl}
    </div>
  );
}
