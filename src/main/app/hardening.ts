import { app, Menu, session } from 'electron';
import type { AppPage } from '../ipc/sender';
import { menuTemplate, permissionAllowed } from './browserPolicy';

/** Settings for the whole browser side: permissions, embedded pages, and the menu bar. */
export function hardenBrowser(page: AppPage): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, grant, details) =>
    grant(permissionAllowed(permission, details.requestingUrl || contents.getURL(), page)),
  );
  ses.setPermissionCheckHandler((contents, permission, origin, details) =>
    permissionAllowed(permission, details.requestingUrl || contents?.getURL() || origin, page),
  );
  ses.setDevicePermissionHandler(() => false);
  // No window embeds another page: a <webview> would be a second browser with its own settings.
  app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', (e) => e.preventDefault()));
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(__BRIAN_RELEASE__)));
}
