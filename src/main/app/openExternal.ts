import { shell } from 'electron';
import { externalUrl } from '../lib/externalUrl';

/**
 * Opens a web address in the browser. The one place the app calls `shell.openExternal`: anything that
 * is not `https`, or `http` on this Mac, is dropped. Returns whether it was opened.
 */
export function openExternalSafe(url: string): boolean {
  const safe = externalUrl(url);
  if (!safe) return false;
  void shell.openExternal(safe);
  return true;
}
