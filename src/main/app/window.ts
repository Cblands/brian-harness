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

function createMainWindow(deps: Pick<MainWindowDeps, 'paths' | 'rendererUrl' | 'isQuitting'>): BrowserWindow {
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
  // Closing hides: the app keeps running in the menu bar.
  win.on('close', (e) => {
    if (!deps.isQuitting()) {
      e.preventDefault();
      win.hide();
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
