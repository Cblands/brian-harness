import { dialog } from 'electron';
import { testing as isTestRun } from '../platform/testMode';

/**
 * The file and folder dialogs. A path that Brian reads, writes or deletes under always comes from
 * one of these, chosen by the user in a macOS dialog; no call from the window can name one.
 *
 * Test runs (BRIAN_TEST=1) have nobody to choose: each dialog takes the next answer the smoke suite
 * queued through the test hooks, and counts as cancelled when none is queued.
 */
export function createDialogs() {
  const queued: string[][] = [];
  const testing = isTestRun();
  const next = () => queued.shift() ?? [];
  return {
    /** Test runs: the paths the next dialog answers with. */
    queue: (paths: string[]) => void queued.push(paths),
    pickFolder: async (): Promise<string | null> => {
      if (testing) return next()[0] ?? null;
      const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickSavePath: async (defaultName: string): Promise<string | null> => {
      if (testing) return next()[0] ?? null;
      const r = await dialog.showSaveDialog({ defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickOpenPath: async (): Promise<string | null> => {
      if (testing) return next()[0] ?? null;
      const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickFiles: async (filters: { name: string; extensions: string[] }[]): Promise<string[]> => {
      if (testing) return next();
      const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters });
      return r.canceled ? [] : r.filePaths;
    },
  };
}

export type Dialogs = ReturnType<typeof createDialogs>;
