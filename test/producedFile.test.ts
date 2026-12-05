import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { producedFileAction } from '../src/main/lib/producedFile';

function world() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brian-files-')));
  const root = join(base, 'attachments');
  mkdirSync(join(root, 'c1'), { recursive: true });
  const file = (name: string, dir = join(root, 'c1')) => {
    writeFileSync(join(dir, name), 'x');
    return join(dir, name);
  };
  return { base, root, file };
}

describe('opening a file a model produced', () => {
  it('opens documents and pictures', async () => {
    const { root, file } = world();
    for (const name of ['report.pdf', 'Data.XLSX', 'notes.md', 'chart.png', 'rows.csv']) {
      const path = file(name);
      expect(await producedFileAction(root, path), name).toEqual({ action: 'open', path });
    }
  });

  it('only shows in Finder what macOS would run or follow on open, whatever the name pretends', async () => {
    const { root, file } = world();
    const names = [
      'report.terminal',
      'report.inetloc',
      'run.command',
      'page.webloc',
      'report.pdf.terminal',
      'report.html',
      'logo.svg',
      'macro.xlsm',
      'script.sh',
      'noextension',
      'report.pdf ',
    ];
    for (const name of names) expect((await producedFileAction(root, file(name))).action, name).toBe('reveal');
    // A bundle is a folder with a document's name.
    const bundle = join(root, 'c1', 'Report.pdf');
    mkdirSync(bundle);
    expect((await producedFileAction(root, bundle)).action).toBe('reveal');
  });

  it('resolves links first: a link out of the attachments folder is refused, and a link to a script is not a document', async () => {
    const { base, root, file } = world();
    const secret = join(base, 'id_ed25519.pdf');
    writeFileSync(secret, 'x');
    symlinkSync(secret, join(root, 'c1', 'key.pdf'));
    await expect(producedFileAction(root, join(root, 'c1', 'key.pdf'))).rejects.toThrow(/Only files in the attachments folder/);
    // A linked folder that leads out is refused the same way.
    symlinkSync(base, join(root, 'out'));
    await expect(producedFileAction(root, join(root, 'out', 'id_ed25519.pdf'))).rejects.toThrow(/Only files in the attachments folder/);

    const script = file('run.command');
    symlinkSync(script, join(root, 'c1', 'summary.pdf'));
    expect(await producedFileAction(root, join(root, 'c1', 'summary.pdf'))).toEqual({ action: 'reveal', path: script });
  });

  it('refuses anything outside the folder, the folder itself and a file that is not there', async () => {
    const { base, root } = world();
    writeFileSync(join(base, 'other.pdf'), 'x');
    for (const path of [join(base, 'other.pdf'), join(root, '..', 'other.pdf'), root, join(root, 'c1', 'gone.pdf'), '/etc/hosts'])
      await expect(producedFileAction(root, path), path).rejects.toThrow(/Only files in the attachments folder/);
  });
});
