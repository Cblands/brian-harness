import type { MenuItemConstructorOptions } from 'electron';
import { isAppPage, type AppPage } from '../ipc/sender';

/** The one web permission the page uses: its Copy buttons write text to the clipboard. */
const ALLOWED_PERMISSION = 'clipboard-sanitized-write';

/**
 * Whether a page may have a web permission (camera, microphone, location, notifications, and so on).
 * Electron grants every one of them when nothing is set. Brian's page needs to copy text and nothing
 * else, and no other page gets anything.
 */
export function permissionAllowed(permission: string, requestingUrl: string | undefined, page: AppPage): boolean {
  return permission === ALLOWED_PERMISSION && !!requestingUrl && isAppPage(requestingUrl, page);
}

/**
 * The menu bar. Electron's default one has Reload and Toggle Developer Tools; a release has neither
 * (its windows are made with developer tools off as well), and keeps the zoom and full-screen items.
 */
export function menuTemplate(release: boolean): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions = release
    ? {
        label: 'View',
        submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
      }
    : { role: 'viewMenu' };
  return [{ role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, view, { role: 'windowMenu' }];
}
