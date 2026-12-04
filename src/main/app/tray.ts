import { join } from 'node:path';

export const rendererPaths = (dirname: string) => ({
  preload: join(dirname, '../preload/index.js'),
  rendererFile: join(dirname, '../renderer/index.html'),
});
