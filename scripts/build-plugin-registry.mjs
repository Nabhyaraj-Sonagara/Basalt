// Builds plugins/registry.json, the list the in-app plugin marketplace reads. Each plugin folder
// below is hashed file by file (SHA-256), so the app installs exactly the bytes committed here.
// Run it after changing any plugin, and commit both: `npm run plugins:registry`.
// `--check` only reports whether registry.json is up to date (exit 1 if not).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Nabhyaraj-Sonagara/Basalt';
const REF = 'main';
/** Folder (relative to the repo) and tags of each plugin in the marketplace. */
const SOURCES = [
  ['examples/plugins/word-goal', ['writing', 'panel']],
  ['plugins/reading-time', ['writing', 'status bar']],
  ['plugins/table-of-contents', ['writing', 'command']],
  ['plugins/open-tasks', ['tasks', 'panel']],
];

const walk = (dir) =>
  readdirSync(dir)
    .filter((n) => !n.startsWith('.'))
    .flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

export function buildRegistry() {
  const plugins = SOURCES.map(([path, tags]) => {
    const abs = join(root, path);
    const m = JSON.parse(readFileSync(join(abs, 'manifest.json'), 'utf8'));
    const files = {};
    for (const f of walk(abs).sort()) files[relative(abs, f).split(sep).join('/')] = createHash('sha256').update(readFileSync(f)).digest('hex');
    return {
      id: m.id,
      name: m.name,
      version: m.version,
      description: m.description ?? '',
      author: m.author ?? '',
      permissions: m.permissions ?? [],
      panel: !!m.panel,
      tags,
      repo: REPO,
      ref: REF,
      path,
      files,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return JSON.stringify({ basaltRegistry: 1, plugins }, null, 2) + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(root, 'plugins', 'registry.json');
  const next = buildRegistry();
  let now = '';
  try {
    now = readFileSync(out, 'utf8');
  } catch {}
  if (process.argv.includes('--check')) {
    if (now !== next) {
      console.error('plugins/registry.json is out of date. Run: npm run plugins:registry');
      process.exit(1);
    }
    console.log('plugins/registry.json is up to date.');
  } else {
    writeFileSync(out, next);
    console.log(`Wrote plugins/registry.json (${JSON.parse(next).plugins.length} plugins).`);
  }
}
