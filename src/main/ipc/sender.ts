import { fileURLToPath } from 'node:url';

/** Where the app's own page is loaded from: the dev server while developing, the built file otherwise. */
export interface AppPage {
  rendererUrl: string | undefined;
  rendererFile: string;
}

/**
 * True when a frame shows the app's own page. Calls are answered only for such a frame: a page that
 * got into a window some other way (a navigation, an embedded frame) is not the app, even though it
 * would find the same bridge.
 */
export function isAppPage(frameUrl: string, page: AppPage): boolean {
  let u: URL;
  try {
    u = new URL(frameUrl);
  } catch {
    return false;
  }
  if (page.rendererUrl) return u.origin === new URL(page.rendererUrl).origin;
  if (u.protocol !== 'file:' || u.host !== '') return false;
  try {
    return fileURLToPath(new URL(u.pathname, 'file://')) === page.rendererFile;
  } catch {
    return false;
  }
}
