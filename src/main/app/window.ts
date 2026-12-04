import { app, BrowserWindow, shell } from 'electron';

export interface MainWindowDeps {
  paths: { preload: string; rendererFile: string };
  rendererUrl: string | undefined;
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
    webPreferences: { preload: paths.preload, sandbox: true, contextIsolation: true },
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
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (rendererUrl) void win.loadURL(rendererUrl);
  else void win.loadFile(paths.rendererFile);
  return win;
}

/** The main window (one at a time, recreated when it was destroyed) and the helpers that open it. */
export function mainWindowController(deps: MainWindowDeps) {
  let mainWindow: BrowserWindow | null = null;

  const openMain = () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow(deps);
    mainWindow.show();
    mainWindow.focus();
    app.focus({ steal: true });
  };

  return {
    openMain,
    /** Startup: the first window. */
    create: () => {
      mainWindow = createMainWindow(deps);
    },
  };
}
