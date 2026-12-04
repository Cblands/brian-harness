import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { StreamEvent } from '@shared/types';

const MIME: Record<string, string> = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
};

/** Saves a produced file into the attachments folder under a safe, unique name. */
export async function saveProducedFile(dir: string, name: string, data: Buffer, mimeType: string | null): Promise<Extract<StreamEvent, { type: 'file' }>> {
  await mkdir(dir, { recursive: true });
  let safe =
    basename(name)
      .replace(/[^\w.\- ()]+/g, '_')
      .replace(/^\.+/, '') || 'file';
  const ext = extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  const taken = new Set(await readdir(dir).catch(() => [] as string[]));
  for (let i = 2; taken.has(safe); i++) safe = `${stem} (${i})${ext}`;
  const path = join(dir, safe);
  await writeFile(path, data);
  return { type: 'file', name: safe, path, mimeType: mimeType ?? MIME[ext.toLowerCase()] ?? null, size: data.length };
}

/** Files written into `dir` since `since` (Claude Code skills write there directly). */
export async function filesSince(dir: string, since: number): Promise<Extract<StreamEvent, { type: 'file' }>[]> {
  const out: Extract<StreamEvent, { type: 'file' }>[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith('.')) continue;
    const path = join(dir, name);
    const st = await stat(path).catch(() => null);
    if (!st?.isFile() || st.mtimeMs < since - 1000) continue;
    out.push({ type: 'file', name, path, mimeType: MIME[extname(name).toLowerCase()] ?? null, size: st.size });
  }
  return out;
}
