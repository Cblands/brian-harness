import { app, BrowserWindow, type WebContents } from 'electron';
import { requestSchemas } from '@shared/ipc';
import { channelsArgument } from '@shared/ipc/allowlist';
import type { NavTarget } from '@shared/types';
import type { PushBus } from '../platform/push';
import { APP_PAGE } from '../lib/appPage';
import { openExternalSafe } from './openExternal';

export interface MainWindowDeps {
  paths: { preload: string };
  rendererUrl: string | undefined;
  push: PushBus;
  /** The tray is made right after the window helpers; this reaches it when a window is opened. */
  hidePopover(): void;
  /** True once the app is really quitting (closing the window otherwise only hides it). */
  isQuitting(): boolean;
}

/**
 * Stops a window's pushes while Brian has it hidden, and gives it what it missed when it is back
 * (`PushBus` keeps the last of each). Returns the function that hides the window.
 *
 * Only Brian's own hide pauses a window. macOS also reports a window as hidden when another covers
 * it or the display sleeps, and that is left alone: whether a window is covered must not decide
 * what a check that reads its page sees. Any way of coming back resumes it, the system's included.
 */
export function pauseWhileHidden(win: BrowserWindow, push: PushBus): () => void {
  const id = win.id;
  const resume = () => push.windowShown(id);
  win.on('show', resume);
  win.on('focus', resume);
  win.on('restore', resume);
  win.on('closed', () => push.windowClosed(id));
  return () => {
    // A window that was never on screen keeps its pushes (the smoke suite reads the popover that way).
    const onScreen = win.isVisible();
    win.hide();
    if (onScreen) push.windowHidden(id);
  };
}

function createMainWindow(deps: Pick<MainWindowDeps, 'paths' | 'rendererUrl' | 'isQuitting' | 'push'>): BrowserWindow {
  const { paths, rendererUrl } = deps;
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 820,
    minHeight: 520,
    show: false,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: paths.preload,
      sandbox: true,
      contextIsolation: true,
      devTools: !__BRIAN_RELEASE__,
      additionalArguments: [channelsArgument(Object.keys(requestSchemas))],
    },
  });
  win.on('ready-to-show', () => win.show());
  const hide = pauseWhileHidden(win, deps.push);
  // Closing hides: the app keeps running in the menu bar.
  win.on('close', (e) => {
    if (!deps.isQuitting()) {
      e.preventDefault();
      hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadURL(rendererUrl ?? APP_PAGE);
  return win;
}

/** The main window (one at a time, recreated when it was destroyed) and the helpers that open it. */
export function mainWindowController(deps: MainWindowDeps) {
  const { push } = deps;
  let mainWindow: BrowserWindow | null = null;

  const openMain = (target?: NavTarget) => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow(deps);
    deps.hidePopover();
    mainWindow.show();
    // Said here too: the 'show' event comes from macOS and does not come while the display sleeps.
    push.windowShown(mainWindow.id);
    mainWindow.focus();
    app.focus({ steal: true });
    if (target) {
      const w = mainWindow;
      if (w.webContents.isLoading()) w.webContents.once('did-finish-load', () => push.send('app:navigate', target));
      else push.send('app:navigate', target);
    }
  };

  return {
    openMain,
    /** Startup: the first window. */
    create: () => {
      mainWindow = createMainWindow(deps);
    },
    isMainWindow: (wc: WebContents) => !!mainWindow && !mainWindow.isDestroyed() && wc === mainWindow.webContents,
    /** The main window when it is the window in front, for dialogs that belong to it. */
    focusedMain: () => (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() ? mainWindow : null),
  };
}

export type MainWindowController = ReturnType<typeof mainWindowController>;
