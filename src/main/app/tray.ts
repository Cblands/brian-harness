import { join } from 'node:path';
import { BrowserWindow, Menu, nativeImage, screen, Tray, type NativeImage, type WebContents } from 'electron';
import { channelsArgument } from '@shared/ipc/allowlist';
import { POPOVER_CHANNELS } from '../ipc/policy';
import { APP_PAGE } from '../lib/appPage';
import type { PushBus } from '../platform/push';
import { openExternalSafe } from './openExternal';
import { pauseWhileHidden } from './window';

const POPOVER = { width: 380, height: 520 };
const APP_NAME = 'Brian';

/**
 * Template icon drawn at runtime (no binary assets): a speech-bubble ring with a dot.
 * Black + alpha so macOS tints it for light/dark menu bars.
 */
function trayIcon(): NativeImage {
  const img = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const size = 16 * scale;
    const buf = Buffer.alloc(size * size * 4);
    const cx = (size - 1) / 2;
    const cy = cx - 0.5 * scale;
    const rMid = 5.5 * scale;
    const halfStroke = 0.9 * scale;
    const rDot = 1.8 * scale;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x - cx, y - cy);
        const ring = clamp(halfStroke + 0.5 - Math.abs(d - rMid));
        const dot = clamp(rDot + 0.5 - d);
        // Small tail below-left of the bubble: a right triangle hanging off the ring.
        const tx = x - (cx - 4 * scale);
        const ty = y - (cy + 3.5 * scale);
        const tail = tx >= 0 && ty >= 0 && ty <= 3 * scale && tx <= 3 * scale - ty ? 1 : 0;
        const alpha = Math.max(ring, dot, tail);
        buf[(y * size + x) * 4 + 3] = Math.round(alpha * 255); // BGRA; colour stays black
      }
    }
    img.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: buf });
  }
  img.setTemplateImage(true);
  return img;
}

export interface TrayDeps {
  preload: string;
  push: PushBus;
  rendererUrl: string | undefined;
  openMain(): void;
  quit(): void;
}

/** Menu-bar icon with the attention count; click toggles a compact inbox popover. */
export class HarnessTray {
  private readonly tray: Tray;
  private popover: BrowserWindow | null = null;
  /** Hides the popover and stops its pushes until it is shown again. */
  private hide: () => void = () => {};

  constructor(private readonly deps: TrayDeps) {
    this.tray = new Tray(trayIcon());
    this.tray.setToolTip(APP_NAME);
    this.tray.on('click', () => this.toggle());
    this.tray.on('right-click', () => {
      this.tray.popUpContextMenu(
        Menu.buildFromTemplate([
          { label: `Open ${APP_NAME}`, click: () => deps.openMain() },
          { type: 'separator' },
          { label: 'Quit', click: () => deps.quit() },
        ]),
      );
    });
  }

  setCount(count: number): void {
    this.tray.setTitle(count > 0 ? ` ${count}` : '', { fontType: 'monospacedDigit' });
    this.tray.setToolTip(count > 0 ? `${APP_NAME} — ${count} need attention` : APP_NAME);
  }

  title(): string {
    return this.tray.getTitle();
  }

  hidePopover(): void {
    if (this.popover && !this.popover.isDestroyed()) this.hide();
  }

  /** Makes the popover's window without showing it (the smoke suite looks at it this way). */
  preparePopover(): void {
    this.ensurePopover();
  }

  isPopover(wc: WebContents): boolean {
    return !!this.popover && !this.popover.isDestroyed() && wc === this.popover.webContents;
  }

  private toggle(): void {
    const win = this.ensurePopover();
    if (win.isVisible()) {
      this.hide();
      return;
    }
    const b = this.tray.getBounds();
    const display = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
    const x = Math.round(
      Math.min(Math.max(b.x + b.width / 2 - POPOVER.width / 2, display.workArea.x + 4), display.workArea.x + display.workArea.width - POPOVER.width - 4),
    );
    const y = Math.round(b.y + b.height + 4);
    win.setPosition(x, y, false);
    win.show();
    this.deps.push.windowShown(win.id);
    win.focus();
  }

  private ensurePopover(): BrowserWindow {
    if (this.popover && !this.popover.isDestroyed()) return this.popover;
    const win = new BrowserWindow({
      ...POPOVER,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      vibrancy: 'popover',
      visualEffectState: 'active',
      webPreferences: {
        preload: this.deps.preload,
        sandbox: true,
        contextIsolation: true,
        devTools: !__BRIAN_RELEASE__,
        additionalArguments: [channelsArgument(POPOVER_CHANNELS)],
      },
    });
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Links (e.g. "GitHub ↗" on PR items) open in the browser, never in an app window.
    win.webContents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    this.hide = pauseWhileHidden(win, this.deps.push);
    win.on('blur', () => {
      if (!win.webContents.isDevToolsOpened()) this.hide();
    });
    void win.loadURL(`${this.deps.rendererUrl ?? APP_PAGE}#popover`);
    this.popover = win;
    return win;
  }
}

export const rendererPaths = (dirname: string) => ({
  preload: join(dirname, '../preload/index.js'),
  rendererDir: join(dirname, '../renderer'),
});
