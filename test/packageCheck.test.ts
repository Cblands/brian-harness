import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script
import { packagedPackages, packageProblems, productionPackages, readAsar } from '../scripts/check-package.mjs';

type Entry = { size?: number; offset?: string; unpacked?: boolean };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brian-package-check-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** An asar archive in the format electron-builder writes: two pickles (header size, header), then the file bytes. */
function writeAsar(archive: string, packed: Record<string, string>, unpacked: Record<string, string> = {}) {
  const root: { files: Record<string, unknown> } = { files: {} };
  const place = (path: string, entry: Entry) => {
    const parts = path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) node = (node.files[part] ??= { files: {} }) as typeof root;
    node.files[parts.at(-1)!] = entry;
  };
  const bodies: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(packed)) {
    const body = Buffer.from(text);
    place(path, { size: body.length, offset: String(offset) });
    bodies.push(body);
    offset += body.length;
  }
  for (const [path, text] of Object.entries(unpacked)) {
    place(path, { size: text.length, unpacked: true });
    write(join(`${archive}.unpacked`, ...path.split('/')), text);
  }
  const json = Buffer.from(JSON.stringify(root));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(8 + padded);
  header.writeUInt32LE(4 + padded, 0);
  header.writeUInt32LE(json.length, 4);
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  write(archive, '');
  writeFileSync(archive, Buffer.concat([size, header, ...bodies]));
}

// The tests run under Electron, whose fs reads any path ending in .asar as a folder: the fixture archive has another name.
const archiveIn = (d: string) => join(d, 'app-archive');

const pkg = (name: string, version: string, more: object = {}) => JSON.stringify({ name, version, ...more });

describe('the packaged-app check', () => {
  it('reads the files of an asar archive, packed and unpacked', () => {
    const archive = archiveIn(dir);
    writeAsar(archive, { 'package.json': pkg('app', '1.0.0'), 'out/main/index.js': 'main()' }, { 'node_modules/native/lib.node': 'ELF' });
    const asar = readAsar(archive);
    expect([...asar.files.keys()].sort()).toEqual(['node_modules/native/lib.node', 'out/main/index.js', 'package.json']);
    expect(asar.read('out/main/index.js').toString()).toBe('main()');
    expect(asar.read('node_modules/native/lib.node').toString()).toBe('ELF');
    expect(asar.files.get('node_modules/native/lib.node').unpacked).toBe(true);
  });

  it('lists the packages in the archive by name and version, not by where they sit', () => {
    const archive = archiveIn(dir);
    writeAsar(archive, {
      'package.json': pkg('app', '1.0.0'),
      'node_modules/a/package.json': pkg('a', '1.0.0'),
      'node_modules/a/dist/esm/package.json': JSON.stringify({ type: 'module' }),
      'node_modules/@scope/b/package.json': pkg('@scope/b', '2.0.0'),
      'node_modules/a/node_modules/c/package.json': pkg('c', '3.0.0'),
    });
    expect(packagedPackages(readAsar(archive))).toEqual(new Set(['a@1.0.0', '@scope/b@2.0.0', 'c@3.0.0']));
  });

  it('expects the production tree: dependencies, installed optional ones and required peers, never dev or optional peers', () => {
    write(join(dir, 'package.json'), pkg('app', '1.0.0', { dependencies: { a: '^1' }, devDependencies: { tool: '^1' } }));
    write(
      join(dir, 'node_modules/a/package.json'),
      pkg('a', '1.0.0', {
        dependencies: { b: '^2' },
        optionalDependencies: { 'native-mac': '^1', 'native-linux': '^1' },
        peerDependencies: { peer: '^1', 'optional-peer': '^1' },
        peerDependenciesMeta: { 'optional-peer': { optional: true } },
      }),
    );
    // a takes its own b; the hoisted b belongs to the build tool.
    write(join(dir, 'node_modules/a/node_modules/b/package.json'), pkg('b', '2.0.0'));
    write(join(dir, 'node_modules/b/package.json'), pkg('b', '1.0.0'));
    write(join(dir, 'node_modules/native-mac/package.json'), pkg('native-mac', '1.0.0'));
    write(join(dir, 'node_modules/peer/package.json'), pkg('peer', '1.0.0'));
    write(join(dir, 'node_modules/optional-peer/package.json'), pkg('optional-peer', '1.0.0'));
    write(join(dir, 'node_modules/tool/package.json'), pkg('tool', '1.0.0', { dependencies: { b: '^1' } }));
    expect(productionPackages(dir)).toEqual(new Set(['a@1.0.0', 'b@2.0.0', 'native-mac@1.0.0', 'peer@1.0.0']));
  });

  it('passes a complete app and names each thing that is wrong with a broken one', () => {
    const good = {
      files: new Map<string, Entry>([
        ['package.json', {}],
        ['out/main/index.js', {}],
        ['out/renderer/index.html', {}],
        ['node_modules/a/package.json', {}],
        ['node_modules/native/build/lib.node', { unpacked: true }],
        ['node_modules/sqlite-vec-darwin-arm64/vec0.dylib', { unpacked: true }],
      ]),
      unpacked: new Set(['node_modules/native/build/lib.node', 'node_modules/sqlite-vec-darwin-arm64/vec0.dylib']),
      built: ['out/main/index.js', 'out/renderer/index.html'],
      expected: new Set(['a@1.0.0']),
      packaged: new Set(['a@1.0.0']),
    };
    expect(packageProblems(good)).toEqual([]);

    const broken = {
      files: new Map<string, Entry>([
        ['out/main/index.js', {}],
        ['node_modules/native/build/lib.node', {}],
        ['node_modules/sqlite-vec-darwin-arm64/vec0.dylib', { unpacked: true }],
      ]),
      unpacked: new Set<string>(),
      built: ['out/main/index.js', 'out/renderer/index.html'],
      expected: new Set(['a@1.0.0']),
      packaged: new Set(['a@0.9.0', 'tool@1.0.0']),
    };
    expect(packageProblems(broken)).toEqual([
      'app.asar holds no package.json',
      'out/renderer/index.html is built but not in app.asar',
      'a@1.0.0 is a production dependency but is not in the app',
      'a@0.9.0 is in the app but is not a production dependency',
      'tool@1.0.0 is in the app but is not a production dependency',
      'node_modules/native/build/lib.node is inside app.asar; asarUnpack should keep it outside',
      'node_modules/sqlite-vec-darwin-arm64/vec0.dylib is marked unpacked but is not in app.asar.unpacked',
    ]);
    expect(packageProblems({ ...good, built: [] })).toContain('out/ holds no build of the main process: build before packaging');
  });
});
