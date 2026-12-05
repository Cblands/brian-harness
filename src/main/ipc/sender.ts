import { isBuiltPage } from '../lib/appPage';

/** Where the app's own page is loaded from: the dev server while developing, `app://brian/` otherwise. */
export interface AppPage {
  rendererUrl: string | undefined;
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
  return isBuiltPage(u);
}
