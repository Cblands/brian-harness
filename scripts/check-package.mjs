// Run after electron-builder has packaged the app (`npm run package-check`, and the Package workflow on
// pull requests that change dependencies or packaging): fails if the packaged app is missing a built
// file, holds a package other than the production dependency tree, or keeps a native file inside
// app.asar. A dependency override can change how electron-builder picks files (it uses minimatch) or
// rebuilds native modules (node-gyp, tar) without any unit test noticing; this checks the result.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

/**
 * The files of an asar archive. The archive starts with two little-endian 32-bit pickles: the size of
 * the header, then the header itself, a JSON tree of `{ files: { name: entry } }`. A file's bytes are at
 * `offset` past the header, unless it is `unpacked`, when it sits in `<archive>.unpacked/`.
 */
export function readAsar(archive) {
  const fd = openSync(archive, 'r');
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const json = Buffer.alloc(head.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 16);
    const files = new Map();
    (function walk(node, prefix) {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (entry.files) walk(entry, path);
        else files.set(path, entry);
      }
    })(JSON.parse(json.toString('utf8')), '');
    const read = (path) => {
      const entry = files.get(path);
      if (!entry) return undefined;
      if (entry.unpacked) return readFileSync(join(`${archive}.unpacked`, ...path.split('/')));
      const out = Buffer.alloc(entry.size);
      const fd2 = openSync(archive, 'r');
      try {
        readSync(fd2, out, 0, entry.size, 8 + headerSize + Number(entry.offset));
      } finally {
        closeSync(fd2);
      }
      return out;
    };
    return { files, read };
  } finally {
    closeSync(fd);
  }
}

const PACKAGE_JSON = /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/;

/** `name@version` of every package in the archive: each `node_modules/<name>/package.json`. */
export function packagedPackages({ files, read }) {
  const out = new Set();
  for (const path of files.keys()) {
    if (!PACKAGE_JSON.test(path)) continue;
    const { name, version } = JSON.parse(read(path).toString('utf8'));
    out.add(`${name}@${version}`);
  }
  return out;
}

/**
 * `name@version` of every package the app needs at run time: the `dependencies` of package.json and,
 * through each installed package, its `dependencies`, its installed `optionalDependencies` and its
 * peers that are not optional. Packages are found the way Node finds them, nearest `node_modules` first.
 * An optional peer is left out: electron-builder ships it only when something depends on it.
 */
export function productionPackages(root) {
  const out = new Set();
  const seen = new Set();
  const resolve = (from, name) => {
    for (let dir = from; ; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return candidate;
      if (dir === root || dirname(dir) === dir) return undefined;
    }
  };
  const visit = (dir, manifest) => {
    const optionalPeers = new Set(Object.entries(manifest.peerDependenciesMeta ?? {}).flatMap(([n, m]) => (m.optional ? [n] : [])));
    const names = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.optionalDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}).filter((n) => !optionalPeers.has(n)),
    ];
    for (const name of names) {
      const found = resolve(dir, name);
      if (!found || seen.has(found)) continue;
      seen.add(found);
      const child = JSON.parse(readFileSync(join(found, 'package.json'), 'utf8'));
      out.add(`${child.name}@${child.version}`);
      visit(found, child);
    }
  };
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  visit(root, { dependencies: manifest.dependencies, optionalDependencies: manifest.optionalDependencies });
  return out;
}

/** Files electron-builder.yml's `asarUnpack` keeps outside the archive: native modules and sqlite-vec. */
const mustUnpack = (path) => path.endsWith('.node') || /(?:^|\/)node_modules\/sqlite-vec-[^/]+\//.test(path);

/**
 * What is wrong with a packaged app, as lines to print; empty when it is fit to ship.
 * `files` is the archive's file map, `unpacked` the paths found under app.asar.unpacked, `built` the
 * files of out/ (as `out/...`), and `expected` and `packaged` the `name@version` sets above.
 */
export function packageProblems({ files, unpacked, built, expected, packaged }) {
  const problems = [];
  if (!files.has('package.json')) problems.push('app.asar holds no package.json');
  if (!built.some((f) => f === 'out/main/index.js')) problems.push('out/ holds no build of the main process: build before packaging');
  for (const file of built) if (!files.has(file)) problems.push(`${file} is built but not in app.asar`);
  for (const pkg of expected) if (!packaged.has(pkg)) problems.push(`${pkg} is a production dependency but is not in the app`);
  for (const pkg of packaged) if (!expected.has(pkg)) problems.push(`${pkg} is in the app but is not a production dependency`);
  for (const [path, entry] of files) {
    if (mustUnpack(path) && !entry.unpacked) problems.push(`${path} is inside app.asar; asarUnpack should keep it outside`);
    if (entry.unpacked && !unpacked.has(path)) problems.push(`${path} is marked unpacked but is not in app.asar.unpacked`);
  }
  return problems;
}

function filesUnder(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path, base) : [relative(base, path).split(sep).join('/')];
  });
}

/** The packaged Brian.app under dist/, whichever architecture it was built for. */
function findApp(dist) {
  const dir = existsSync(dist) ? readdirSync(dist).find((name) => name.startsWith('mac') && existsSync(join(dist, name, 'Brian.app'))) : undefined;
  return dir && join(dist, dir, 'Brian.app');
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const root = process.cwd();
  const app = process.argv[2] ?? findApp(join(root, 'dist'));
  if (!app || !existsSync(app)) {
    console.error('No packaged app: run `npx electron-builder --mac --dir` first, or pass the path to Brian.app.');
    process.exit(1);
  }
  const archive = join(app, 'Contents', 'Resources', 'app.asar');
  const asar = readAsar(archive);
  const problems = packageProblems({
    files: asar.files,
    unpacked: new Set(filesUnder(`${archive}.unpacked`)),
    built: filesUnder(join(root, 'out')).map((f) => `out/${f}`),
    expected: productionPackages(root),
    packaged: packagedPackages(asar),
  });
  if (problems.length) {
    console.error(`The packaged app is not fit to ship:\n${problems.map((p) => `- ${p}`).join('\n')}\nSee docs/dependencies.md.`);
    process.exit(1);
  }
  console.log(`Packaged app: ${asar.files.size} files, the production dependency tree, native files unpacked.`);
}
