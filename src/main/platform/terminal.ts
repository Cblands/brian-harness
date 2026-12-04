import { execFile } from 'node:child_process';
import { appleEscape } from '../providers/accounts';

/** Opens Terminal.app and runs a shell command there (the user sees and controls it). */
export function runInTerminal(script: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    execFile('osascript', ['-e', 'tell application "Terminal"', '-e', 'activate', '-e', `do script "${appleEscape(script)}"`, '-e', 'end tell'], (err) =>
      err ? reject(err) : resolve(),
    );
  });
}
