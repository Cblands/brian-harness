import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative } from 'node:path';

/**
 * The kinds of file Brian hands to macOS to open: documents and pictures that open in a viewer or an
 * editor. Everything else is shown in Finder, where opening it is the user's own double-click.
 *
 * A list of what is allowed, not of what is dangerous: macOS runs or follows many kinds on open
 * (`.terminal`, `.command`, `.inetloc`, `.webloc`, `.app`, `.workflow`, scripts), and the list of
 * those is not ours to keep complete. Left out on purpose: `.html` and `.svg` (they run script in the
 * browser, from a file on this Mac) and the macro-carrying Office formats.
 */
const DOCUMENTS = new Set(['.pdf', '.txt', '.md', '.csv', '.tsv', '.json', '.xlsx', '.docx', '.pptx', '.png', '.jpg', '.jpeg', '.gif', '.webp']);

/**
 * What to do with a file a model produced when its chip is clicked. The file's name came from the
 * model, so its extension is not trusted, and neither is the path: it is resolved first, so a link
 * inside the attachments folder cannot stand for a file outside it.
 *
 * Returns the real path, and whether to open it or only show it in Finder. Throws when the path is
 * not a file inside `root`.
 */
export async function producedFileAction(root: string, path: string): Promise<{ action: 'open' | 'reveal'; path: string }> {
  const outside = new Error('Only files in the attachments folder can be opened from here');
  const [realRoot, real] = await Promise.all([realpath(root), realpath(path)]).catch(() => {
    throw outside;
  });
  const rel = relative(realRoot, real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw outside;
  // A folder is never opened: an app bundle is a folder, whatever it is called.
  const isFile = (await stat(real)).isFile();
  return { action: isFile && DOCUMENTS.has(extname(real).toLowerCase()) ? 'open' : 'reveal', path: real };
}
