// End-to-end check of the built desktop app on a copy of the sample hive.
// Usage: xvfb-run -a node apps/desktop/e2e/run.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';

const { _electron: electron } = createRequire(import.meta.url)('playwright');
const root = resolve(import.meta.dirname, '../../..');
const base = mkdtempSync(join(tmpdir(), 'basalt-e2e-'));
const hive = join(base, 'Sample');
cpSync(join(root, 'fixtures/sample-hive'), hive, { recursive: true });
const out = process.argv[2] ?? join(root, 'apps/desktop/e2e/screenshots');
mkdirSync(out, { recursive: true });
const read = (p) => readFileSync(join(hive, p), 'utf8');
// A note can be written in more than one step; wait until the file says what we expect.
async function readWhen(p, re, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    let text = '';
    try { text = read(p); } catch {}
    if (re.test(text) || Date.now() > end) return text;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Basalt's Mod key is Cmd on macOS and Ctrl elsewhere.
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const userData = mkdtempSync(join(tmpdir(), 'basalt-ud-'));
// A fake home folder, so "Connect" writes AI app configs there and never to the real ones.
const fakeHome = mkdtempSync(join(tmpdir(), 'basalt-home-'));
// Claude Console sign-ins are looked up here, never in the real ~/.config/anthropic.
const fakeAnthropic = join(fakeHome, 'anthropic');
mkdirSync(join(fakeHome, '.codex'));
// A stand-in for a local Ollama server with a model that can see pictures.
const modelRequests = [];
const fakeModel = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url === '/api/tags') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'llava:13b' }] }));
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw);
      modelRequests.push(body);
      const system = body.messages[0].content;
      if (/take your time/i.test(body.messages.at(-1).content)) {
        // A reasoning model: it thinks inline for a while before answering.
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (content) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
        send('<think>\nWeighing the options');
        return void setTimeout(() => {
          send('</think>\n\nSlow and **steady**.');
          res.end('data: [DONE]\n\n');
        }, 2500);
      }
      const answer = /spaced-repetition flashcards/i.test(system)
        ? 'Here are your cards:\n1. What kind of rock is basalt? :: Volcanic\n- Lava ::: Molten rock above ground\n* {{c1::Iceland}} is mostly basalt.\nHope that helps!'
        : /mind map/i.test(system) ? '# Welcome\n\n- Try things\n  - Comb view\n- Install' : 'Here it is:\n```mermaid\nflowchart TD\n  A["Idea"] --> B["Ship"]\n```';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => fakeModel.listen(0, '127.0.0.1', r));
const fakeModelUrl = `http://127.0.0.1:${fakeModel.address().port}`;

const launch = (extra) =>
  electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [join(root, 'apps/desktop'), '--no-sandbox', `--user-data-dir=${userData}`, ...extra],
    env: { ...process.env, BASALT_NO_UPDATES: '1', BASALT_CONNECT_HOME: fakeHome, XDG_CONFIG_HOME: join(fakeHome, '.config'), CODEX_HOME: join(fakeHome, '.codex'), ANTHROPIC_CONFIG_DIR: fakeAnthropic, ANTHROPIC_PROFILE: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', BASALT_OLLAMA_URL: fakeModelUrl, BASALT_LMSTUDIO_URL: 'http://127.0.0.1:9' },
  });
let app = await launch([`--hive=${hive}`]);
let page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// Errors from HTML pages are the pages' own (the probe page triggers blocked requests on purpose).
page.on('console', (m) => m.type() === 'error' && !/^basalt-(page|plugin):/.test(m.location().url) && errors.push(`${m.text()} @ ${m.location().url}`));
await page.setViewportSize({ width: 1360, height: 860 });
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
// The right sidebar starts closed. Open it with its toggle in the top-right corner.
const showRight = async () => {
  if (!(await page.locator('.right-panel').count())) await page.locator('.sidebar-toggle[aria-label="Show right sidebar"]').click();
  await page.locator('.right-panel').waitFor();
};
const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(['ok', name]);
  } catch (e) {
    // First line, plus Playwright's reason when an action kept retrying (covered, moving, hidden…).
    const why = e.message.split('\n').filter((l) => /intercepts pointer|not stable|not visible|outside of the viewport|detached|waiting for/.test(l)).slice(-2).map((l) => l.trim());
    if (e.code === 'ERR_ASSERTION' && 'actual' in e) why.push(`got ${JSON.stringify(e.actual)?.slice(0, 200)}, wanted ${JSON.stringify(e.expected)?.slice(0, 200)}`);
    results.push(['FAIL', name, [e.message.split('\n')[0], ...why].join(' | ')]);
    await shot(`fail-${name.replace(/\W+/g, '-')}`).catch(() => {});
  }
}

await page.waitForSelector('.workspace', { timeout: 20000 });
await page.waitForSelector('.cm-content');
await sleep(800);

await step('opens the hive on Welcome in live preview', async () => {
  assert.equal(await page.inputValue('.note-title'), 'Welcome');
  assert.ok(await page.locator('.cm-properties').isVisible(), 'frontmatter collapses into a properties chip');
  assert.ok((await page.locator('.cm-wikilink').count()) >= 3);
  assert.ok((await page.locator('.cm-task').count()) >= 2);
  await shot('01-live-preview-comb-theme');
});

await step('reading view renders callouts, tasks, tags and highlights', async () => {
  await page.keyboard.press(`${mod}+E`);
  // The note's text arrives asynchronously after the reading pane mounts.
  await page.waitForSelector('.reading .bs-callout-tip');
  assert.equal(await page.locator('.reading li.task-item').count(), 3);
  assert.ok(await page.locator('.reading mark').count());
  assert.ok(!(await page.locator('.reading').innerText()).includes('comments stay hidden'));
  await shot('02-reading-view');
  await page.keyboard.press(`${mod}+E`);
  await page.waitForSelector('.cm-content');
});

await step('toggles a task from live preview and saves to disk', async () => {
  await page.locator('.cm-task button').first().click();
  await sleep(700);
  assert.match(read('Welcome.md'), /- \[x\] Open the comb view/);
});

await step('quick switcher opens a note by fuzzy name', async () => {
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('lnk nts');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Linking notes');
  await page.waitForSelector('.cm-embed .bs-embed-body p, .cm-embed .bs-embed-body ul', { timeout: 5000 });
  await shot('03-embed-and-backlinks');
});

await step('creates a note, links with autocomplete, and the backlink appears', async () => {
  await page.keyboard.press(`${mod}+N`);
  await page.waitForFunction(() => document.activeElement?.classList.contains('note-title'));
  await page.keyboard.type('Field notes');
  await page.keyboard.press('Enter');
  await sleep(500);
  await page.keyboard.type('Met the team. See [[Basa');
  await page.waitForSelector('.cm-tooltip-autocomplete');
  await shot('04-link-autocomplete');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' and #idea/new');
  await sleep(900);
  assert.ok(existsSync(join(hive, 'Field notes.md')), 'renamed from Untitled to Field notes');
  assert.match(read('Field notes.md'), /See \[\[Basalt launch\]\] and #idea\/new/);
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Basalt launch');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.right-panel').count(), 0, 'the right sidebar starts closed');
  await showRight();
  await page.waitForSelector('.back-card b:text("Field notes")', { timeout: 5000 });
});

await step('renaming a note rewrites links to it', async () => {
  await page.fill('.note-title', 'Launch plan');
  await page.keyboard.press('Enter');
  await sleep(1000);
  assert.ok(existsSync(join(hive, 'Projects/Launch plan.md')));
  assert.match(read('Field notes.md'), /\[\[Launch plan\]\]/);
  assert.match(read('Welcome.md'), /\[\[Launch plan\|launch plan\]\]/);
});

await step('search with operators', async () => {
  await page.keyboard.press(`${mod}+Shift+F`);
  await page.keyboard.type('task-todo:engine');
  await page.waitForSelector('.result-title:text("Launch plan")', { timeout: 5000 });
  await shot('05-search');
});

await step('semantic search finds by meaning', async () => {
  await page.locator(".search-options [role=switch]").first().click();
  await page.fill('.side-search input', 'transclusion of content from other notes');
  await page.waitForSelector('.search-results .result', { timeout: 8000 });
});

await step('command palette runs commands; comb view lays out the hive', async () => {
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('comb view');
  await shot('06-command-palette');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.global-comb .bs-comb-cell');
  assert.ok((await page.locator('.global-comb .bs-comb-cell').count()) >= 7);
  await shot('07-comb-view');
});

await step('canvas renders cards and edges', async () => {
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Canvas map');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.canvas-node');
  assert.equal(await page.locator('.canvas-node').count(), 3);
  assert.equal(await page.locator(".canvas-edges g > path").count(), 2);
  await sleep(500);
  await shot('08-canvas');
});

await step('daily note from the command palette', async () => {
  await page.keyboard.press(`${mod}+Shift+D`);
  await page.waitForFunction(() => /^\d{4}-\d{2}-\d{2}$/.test(document.querySelector('.note-title')?.value ?? ''));
});

await step('dark Basalt theme', async () => {
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('switch light and dark');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'basalt');
  await showRight();
  await page.locator('.right-panel [title="Backlinks"]').click();
  await sleep(600);
  await shot('09-basalt-dark-theme');
});

await step('settings: AI agent tab, add-provider dialog and Claude Console sign-in', async () => {
  await page.keyboard.press(`${mod}+,`);
  await page.waitForSelector('.settings');
  await page.locator('.settings-nav button:text("AI agent")').click();
  await page.waitForSelector('.settings-body .bs-settings');
  const providers = page.locator('section.bs-settings', { has: page.locator('h3.bs-settings-title', { hasText: /^Providers$/ }) });
  await providers.locator('.bs-setting', { hasText: 'Sign in with OpenRouter' }).waitFor();
  await providers.locator('.bs-setting', { hasText: 'Ollama on this computer' }).waitFor();
  await shot('10-settings-ai-agent');
  const cards = page.locator('.provider-card');
  const claudeCards = page.locator('.provider-card[id^="provider-claude"]');
  const dialog = page.locator('.dialog-provider');
  const openAdd = async () => {
    await providers.locator('button:has-text("Add provider…")').click();
    await dialog.waitFor();
    await dialog.locator('select[aria-label="Provider"]').selectOption('claude');
    await dialog.getByRole('button', { name: 'Next' }).click();
  };
  // First Claude: straight to the details. Nothing exists until Add.
  await openAdd();
  await dialog.getByRole('heading', { name: 'Add Claude' }).waitFor();
  assert.equal(await cards.count(), 0);
  assert.ok(await dialog.getByRole('button', { name: 'Add Claude' }).isDisabled(), 'a key (or a Console sign-in) is needed');
  await dialog.locator('input[aria-label="API key"]').fill('sk-ant-e2e-not-real');
  await shot('10c-add-provider');
  await dialog.getByRole('button', { name: 'Add Claude' }).click();
  await dialog.waitFor({ state: 'detached' });
  await claudeCards.first().waitFor();
  assert.equal(await claudeCards.count(), 1);
  const claude = claudeCards.first();
  await claude.locator('.bs-setting', { hasText: 'API key' }).getByText('Saved. Paste a new key to replace it.').waitFor();
  // Adding Claude again asks first; Edit existing and Escape create nothing.
  await openAdd();
  await dialog.getByText('Create a new instance for Claude?').waitFor();
  await shot('10d-add-provider-duplicate');
  await dialog.getByRole('button', { name: 'Edit existing' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await claudeCards.count(), 1);
  await openAdd();
  await dialog.getByRole('button', { name: 'Create new instance' }).click();
  assert.equal(await dialog.locator('input[aria-label="Name"]').inputValue(), 'Claude 2');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await page.locator('.settings').isVisible(), 'Escape closes only the dialog');
  assert.equal(await claudeCards.count(), 1);
  // Create new instance makes exactly one more.
  await openAdd();
  await dialog.getByRole('button', { name: 'Create new instance' }).click();
  await dialog.locator('input[aria-label="API key"]').fill('sk-ant-e2e-second');
  await dialog.getByRole('button', { name: 'Add Claude 2' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('.provider-card h3', { hasText: /^Claude 2$/ }).waitFor();
  assert.equal(await claudeCards.count(), 2);
  const removeCard = async (card) => {
    await card.locator('.bs-setting', { hasText: 'Remove this provider' }).locator('button').click();
    await page.locator('form.dialog').getByRole('button', { name: 'Remove' }).click();
  };
  await removeCard(claudeCards.nth(1));
  await page.waitForFunction(() => document.querySelectorAll('.provider-card[id^="provider-claude"]').length === 1);
  // Claude offers a Claude Console sign-in as well as a key; it never signs in for real here.
  await claude.locator('.bs-setting', { hasText: 'API key' }).locator('button:has-text("Forget")').click();
  const row = claude.locator('.bs-setting', { hasText: 'sign in with Claude Console' });
  await row.waitFor();
  assert.equal(await row.locator('.copy-block pre').textContent(), 'ant auth login');
  await page.waitForFunction(() => [...document.querySelectorAll('.provider-card[id^="provider-claude"] .bs-setting button:disabled')].some((b) => b.textContent?.includes('Load models')));
  await row.scrollIntoViewIfNeeded();
  await shot('10a-claude-console-sign-in');
  mkdirSync(join(fakeAnthropic, 'configs'), { recursive: true });
  mkdirSync(join(fakeAnthropic, 'credentials'), { recursive: true });
  writeFileSync(join(fakeAnthropic, 'configs', 'default.json'), JSON.stringify({ workspace_id: 'wrkspc_e2e', authentication: { type: 'user_oauth' } }));
  writeFileSync(join(fakeAnthropic, 'credentials', 'default.json'), JSON.stringify({ type: 'oauth_token', access_token: 'not-a-real-token' }));
  await row.locator('button:has-text("Check again")').click();
  const signed = claude.locator('.bs-setting', { hasText: 'Claude Console sign-in' });
  await signed.getByText('Signed in').waitFor({ timeout: 5000 });
  await signed.getByText(/workspace wrkspc_e2e/).waitFor();
  await shot('10b-claude-console-signed-in');
  assert.ok(await claude.locator('button:has-text("Load models")').isEnabled());
  await removeCard(claude);
  await claudeCards.first().waitFor({ state: 'detached' });
  assert.equal(await cards.count(), 0);
  // Connect with MCP: one-click apps only, the snippets live in the docs.
  await page.locator('.settings-nav button:text("Connect with MCP")').click();
  await page.locator('.bs-setting', { hasText: 'Claude Desktop' }).waitFor();
  await page.locator('button:has-text("Open the guide")').waitFor();
  assert.equal(await page.locator('.settings-body .copy-block').count(), 0);
  await shot('11-settings-connect-mcp');
  await page.keyboard.press('Escape');
});

const palette = async (command) => {
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type(command);
  await page.waitForSelector('.palette-wrap li[role="option"]');
  await page.keyboard.press('Enter');
};

await step('slash commands insert a heading', async () => {
  await page.keyboard.press(`${mod}+N`);
  await page.waitForFunction(() => document.activeElement?.classList.contains('note-title'));
  await page.keyboard.type('Slash test');
  await page.keyboard.press('Enter');
  await sleep(500);
  await page.keyboard.type('/heading 2');
  await page.waitForSelector('.cm-tooltip-autocomplete li:has-text("Heading 2")');
  await shot('12-slash-commands');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('This line moves out');
  await sleep(800);
  assert.match(read('Slash test.md'), /^## Plan\nThis line moves out/m);
});

await step('extract selection to a new note leaves a link', async () => {
  await page.keyboard.press('Shift+Home');
  await palette('extract selection');
  await page.waitForSelector('.dialog-field input');
  await page.fill('.dialog-field input', 'Moved idea');
  await page.keyboard.press('Enter');
  await sleep(900);
  assert.equal(read('Moved idea.md').trim(), 'This line moves out');
  assert.match(read('Slash test.md'), /^\[\[Moved idea\]\]$/m);
});

await step('copy a basalt:// link to the note', async () => {
  await palette('copy basalt link');
  await sleep(300);
  const text = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.equal(text, 'basalt://open?hive=Sample&file=Slash%20test.md');
});

await step('open a note in a pop-out window', async () => {
  const popupPromise = app.waitForEvent('window', { timeout: 15000 });
  popupPromise.catch(() => {});
  await palette('open this note in a new window');
  const popup = await popupPromise;
  await popup.waitForSelector('.workspace.no-left.no-right .cm-content', { timeout: 10000 });
  assert.equal(await popup.inputValue('.note-title'), 'Slash test');
  await popup.screenshot({ path: join(out, '13-pop-out-window.png') });
  await popup.close();
});

await step('merge a note into another and repoint links', async () => {
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Ada');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Ada');
  await palette('merge this note');
  await page.keyboard.type('Linking notes');
  await sleep(200);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Linking notes', null, { timeout: 5000 });
  await sleep(800);
  assert.ok(!existsSync(join(hive, 'People/Ada.md')), 'Ada moved to the trash');
  assert.match(read('Linking notes.md'), /^## Ada$/m);
  const daily = read('Daily/2026-11-15.md');
  assert.ok(!daily.includes('People/Ada'), daily);
  assert.match(daily, /\[\[Linking notes\]\]/);
});

await step('spellcheck setting turns on the spellchecker; about page shows the version', async () => {
  assert.equal(await app.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled()), false);
  await page.keyboard.press(`${mod}+,`);
  await page.waitForSelector('.settings');
  await page.locator('.bs-setting', { hasText: 'Spellcheck' }).locator('[role=switch]').click();
  await sleep(500);
  assert.equal(await app.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled()), true);
  await page.locator('.settings-nav button:text("About and updates")').click();
  const { version } = JSON.parse(readFileSync(join(root, 'apps/desktop/package.json'), 'utf8'));
  await page.waitForSelector(`.bs-setting-label:text("Version ${version}")`);
  await page.keyboard.press('Escape');
});

await step('customize: bigger icons, an accent colour, an extra panel and the hive crest', async () => {
  const iconWidth = () => page.locator('.sidebar .side-view svg').first().evaluate((el) => el.getBoundingClientRect().width);
  assert.equal(await page.locator('.side-actions').count(), 0, 'no toolbar row under the hive name');
  // An earlier step left the sidebar on Search. The file tree header shows only on Files.
  await page.locator('.sidebar .side-view[title="Files"]').click();
  assert.ok(await page.locator('.files-head button[aria-label="Collapse all folders"]').isVisible(), 'the file tree header shows');
  assert.equal(await page.locator('.right-panel [title="Related"]').count(), 0, 'extra panels are off by default');
  assert.equal(Math.round(await iconWidth()), 20);
  assert.ok(await page.locator('.sidebar .hive-crest').isVisible());
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Appearance")').click();
  await page.locator('button[aria-label="Sky accent"]').click();
  assert.equal((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--honey'))).trim(), '#3f7fb3');
  await page.locator('.bs-setting', { hasText: 'Icon size' }).locator('select').selectOption('24');
  await page.locator('.bs-setting', { hasText: 'Right sidebar: Related' }).locator('[role=switch]').click();
  await page.fill('input[aria-label="Hive emoji"]', '📚');
  await page.locator('form:has(input[aria-label="Hive emoji"]) button[type=submit]').click();
  await sleep(300);
  await page.screenshot({ path: join(out, '15-appearance-settings.png') });
  await page.keyboard.press('Escape');
  assert.equal(Math.round(await iconWidth()), 24);
  await showRight();
  assert.ok(await page.locator('.right-panel [title="Related"]').isVisible());
  assert.match(await page.locator('.sidebar .hive-crest').innerHTML(), /📚/);
  assert.match(read('.basalt/appearance.json'), /📚/);
  await page.screenshot({ path: join(out, '16-customized-sidebar.png') });
  // Back to the defaults for the remaining checks.
  await page.evaluate(() => localStorage.removeItem('basalt.appearance'));
});

await step('connect Codex to the hive with one click', async () => {
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Connect with MCP")').click();
  const row = page.locator('.bs-setting', { hasText: 'Codex (ChatGPT)' });
  await row.locator('button:has-text("Connect")').click();
  await row.locator('button:has-text("Disconnect")').waitFor({ timeout: 5000 });
  const toml = readFileSync(join(fakeHome, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /\[mcp_servers\.basalt-sample\]/);
  assert.match(toml, /--mcp/);
  await page.screenshot({ path: join(out, '17-connect-apps.png') });
  await page.keyboard.press('Escape');
});

// Toasts sit over the lower right of the window; close them before clicking around a canvas.
const clearToasts = async () => {
  for (const b of await page.locator('.bs-toast-close').all()) await b.click().catch(() => {});
};

await step('mind map: new map, branches by keyboard, saved as Markdown', async () => {
  await clearToasts();
  await palette('New mind map');
  await page.waitForSelector('.mm-node.depth-0');
  assert.equal(await page.inputValue('.note-title'), 'Mind map');
  await page.locator('.mm-node.depth-0').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Sketches');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[Welcome]]');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Read it');
  await page.keyboard.press('Enter');
  // Rename by typing over a selected branch.
  await page.locator('.mm-node', { hasText: 'Sketches' }).click();
  await page.keyboard.press('F2');
  await page.keyboard.press(`${mod}+A`);
  await page.keyboard.type('Drawings');
  await page.keyboard.press('Enter');
  await sleep(700);
  const md = read('Mind map.md');
  assert.match(md, /^view: mindmap$/m);
  assert.match(md, /^# Mind map$/m);
  assert.match(md, /^- First branch\n- Drawings\n- \[\[Welcome\]\]\n  - Read it$/m);
  assert.equal(await page.locator('.mm-link').count(), 1);
  await sleep(200);
  await shot('18-mind-map');
});

await step('mind map: folds, deletes and switches to the Markdown', async () => {
  await clearToasts();
  await page.locator('.mm-node', { hasText: 'Drawings' }).click();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('.mm-node.selected .mm-link').innerText(), 'Welcome');
  await page.keyboard.press(' ');
  assert.equal(await page.locator('.mm-node', { hasText: 'Read it' }).count(), 0);
  await page.locator('.mm-more').click({ timeout: 5001 });
  await page.locator('.mm-node', { hasText: 'First branch' }).click({ timeout: 5002 });
  await page.keyboard.press('Delete');
  await sleep(600);
  assert.doesNotMatch(read('Mind map.md'), /First branch/);
  await page.locator('.note-mode button:has-text("Text")').click({ timeout: 5003 });
  await page.waitForSelector('.cm-content');
  assert.match(await page.locator('.cm-content').innerText(), /Drawings/);
  await page.locator('.note-mode button:has-text("Map")').click();
  await page.waitForSelector('.mm-node.depth-0');
});

await step('create a mind map from a note', async () => {
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cm-content');
  await palette('Create a mind map from this note');
  await page.waitForSelector('.mm-node.depth-0');
  assert.equal(await page.inputValue('.note-title'), 'Welcome map');
  assert.ok(await page.locator('.mm-node', { hasText: 'What to try' }).isVisible());
  const md = read('Welcome map.md');
  assert.match(md, /^# Welcome to your hive\n\n- What to try\n  - Open the comb view/m);
  assert.match(md, /- Open the comb view/);
  await shot('19-mind-map-from-note');
});

await step('illustrate a sketch into a flowchart with a local model', async () => {
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("AI agent")').click();
  const local = page.locator('.bs-setting', { hasText: 'Ollama' }).first();
  await local.locator('button:has-text("Use")').click();
  await page.getByText('Using llava:13b in Ollama').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cm-content');
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+End`);
  await palette('Illustrate a sketch or photo');
  const pad = page.locator('canvas.sketch-canvas');
  const box = await pad.boundingBox();
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 60 + i * 25, box.y + 60 + i * 12);
  await page.mouse.up();
  await page.locator('.dialog-illustrate select').selectOption('flowchart');
  await shot('20-illustrate-sketch');
  await page.locator('.dialog-illustrate button:has-text("Illustrate")').last().click();
  await page.waitForSelector('.dialog-illustrate', { state: 'detached', timeout: 15000 });
  await sleep(800);
  const sent = modelRequests.at(-1);
  assert.equal(sent.model, 'llava:13b');
  assert.match(sent.messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
  const md = read('Welcome.md');
  assert.match(md, /```mermaid\nflowchart TD\n  A\["Idea"\] --> B\["Ship"\]\n```/);
  const pic = /!\[\[(Attachments\/Sketch [^\]]+\.png)\]\]/.exec(md);
  assert.ok(pic, 'the sketch is saved and embedded');
  assert.ok(existsSync(join(hive, pic[1])));
  await page.keyboard.press(`${mod}+E`);
  await page.waitForSelector('.reading .mermaid-block svg', { timeout: 15000 });
  await page.locator('.reading .mermaid-block').scrollIntoViewIfNeeded();
  await shot('21-illustrated-flowchart');
  await page.keyboard.press(`${mod}+E`);
});

await step('ask the assistant to map a note', async () => {
  await palette('Ask the assistant to illustrate this note');
  assert.equal(await page.locator('.dialog-illustrate select').inputValue(), 'mindmap');
  await page.locator('.dialog-illustrate button:has-text("Illustrate")').last().click();
  await page.waitForSelector('.mm-node.depth-0', { timeout: 15000 });
  assert.equal(await page.inputValue('.note-title'), 'Welcome map 1');
  const md = await readWhen('Welcome map 1.md', /^source: /m);
  assert.match(md, /^source: "\[\[Welcome\]\]"$/m);
  assert.match(md, /^- Try things\n  - Comb view\n- Install$/m);
  assert.match(modelRequests.at(-1).messages[1].content, /Welcome to your hive/);
});

await step('assistant panel: model first, rolling loader while thinking, controls clear of the toggles', async () => {
  await page.keyboard.press(`${mod}+J`);
  const panel = page.locator('.assistant');
  await panel.waitFor();
  const options = await panel.locator('.assistant-head select option').allInnerTexts();
  assert.ok(options.includes('llava:13b · Ollama'), `the model comes first: ${options.join(' | ')}`);
  await panel.locator('.assistant-head select').selectOption({ label: 'llava:13b · Ollama' });
  await page.locator('.assistant-input textarea').fill('Take your time with this one');
  await page.locator('.assistant-input button:has-text("Send")').click();
  await page.locator('.msg-assistant .hex-roller').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.msg-assistant .msg-body').last().isVisible(), false, 'raw <think> text stays hidden');
  const stop = await page.locator('.assistant-input button:has-text("Stop")').boundingBox();
  for (const t of await page.locator('.sidebar-toggle').all()) {
    const b = await t.boundingBox();
    const overlap = b.x < stop.x + stop.width && stop.x < b.x + b.width && b.y < stop.y + stop.height && stop.y < b.y + b.height;
    assert.ok(!overlap, 'Stop is not under the sidebar toggles');
  }
  await shot('22b-assistant-thinking');
  await page.locator('.msg-assistant strong', { hasText: 'steady' }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('.msg-assistant .hex-roller').count(), 0);
  assert.doesNotMatch(await page.locator('.msg-assistant .msg-body').last().innerText(), /think|Weighing/);
  await page.locator('.assistant-head button:has-text("Clear")').click();
});

await step('HTML page: create, run, and edit the source', async () => {
  await palette('New HTML page');
  await page.waitForSelector('.page-source .cm-content');
  assert.match(read('Untitled page.html'), /<h1>New page<\/h1>/);
  await page.locator('.page-source .cm-content').click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type('Edited in Basalt');
  await sleep(800);
  assert.match(read('Untitled page.html'), /<\/html>\nEdited in Basalt$/);
  await page.locator('.page-bar button:has-text("Preview")').click();
  const frame = page.frameLocator('iframe.page-frame');
  await frame.locator('h1').waitFor();
  // The heading can show before the page's script has run, and the preview reloads once the
  // watcher sees the edit above; either leaves the counter empty. Click again only while it is.
  for (let i = 0; i < 10 && !(await frame.locator('#out').innerText()); i++) {
    await frame.locator('#hello').click();
    await sleep(300);
  }
  assert.equal(await frame.locator('#out').innerText(), 'Clicked 1 time');
  await shot('22-html-page');
});

await step('HTML page: hive assets load, but no network and no access to Basalt', async () => {
  mkdirSync(join(hive, 'Pages'), { recursive: true });
  writeFileSync(join(hive, 'Pages/page.css'), 'body { background: rgb(1, 2, 3); }');
  writeFileSync(join(hive, 'Pages/app.js'), 'document.getElementById("asset").textContent = "asset script ran";');
  writeFileSync(
    join(hive, 'Pages/Probe.html'),
    `<!doctype html><link rel="stylesheet" href="page.css"><p id="asset"></p><p id="iso"></p><p id="net"></p><p id="note"></p>
<script src="app.js"></script>
<script>
  try { window.parent.document.title; document.getElementById('iso').textContent = 'reached Basalt'; } catch { document.getElementById('iso').textContent = 'isolated'; }
  fetch('https://example.com').then(() => (document.getElementById('net').textContent = 'network reached'), () => (document.getElementById('net').textContent = 'network blocked'));
  fetch('Welcome.md').then(() => (document.getElementById('note').textContent = 'note read'), () => (document.getElementById('note').textContent = 'notes blocked'));
</script>`,
  );
  writeFileSync(join(hive, 'Page embed.md'), '# Page embed\n\n![[Probe.html|180]]\n');
  await sleep(700);
  // Keys go to a page while it has focus (like any web content); click back into Basalt first.
  await page.locator('.page-bar .page-title').click();
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Page embed');
  await page.keyboard.press('Enter');
  await page.waitForSelector('iframe.bs-embed-page');
  const frame = page.frameLocator('iframe.bs-embed-page');
  await frame.locator('#asset:has-text("asset script ran")').waitFor({ timeout: 10000 });
  await frame.locator('#net:not(:empty)').waitFor({ timeout: 10000 });
  await frame.locator('#note:not(:empty)').waitFor({ timeout: 10000 });
  assert.equal(await frame.locator('#iso').innerText(), 'isolated');
  assert.equal(await frame.locator('#net').innerText(), 'network blocked');
  assert.equal(await frame.locator('#note').innerText(), 'notes blocked');
  assert.equal(await frame.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor), 'rgb(1, 2, 3)');
  assert.equal(Math.round((await page.locator('iframe.bs-embed-page').boundingBox()).height), 180);
  await page.keyboard.press(`${mod}+E`);
  await page.waitForSelector('.reading iframe.bs-embed-page');
  await page.keyboard.press(`${mod}+E`);
  await shot('23-html-page-embed');
});

await step('plugins: turn on with approval, run commands, permissions enforced', async () => {
  const dir = join(hive, '.basalt/plugins');
  cpSync(join(root, 'examples/plugins/word-goal'), join(dir, 'word-goal'), { recursive: true });
  mkdirSync(join(dir, 'e2e-probe'), { recursive: true });
  writeFileSync(join(dir, 'e2e-probe/manifest.json'), JSON.stringify({ id: 'e2e-probe', name: 'E2E probe', version: '0.1.0', permissions: ['read'] }));
  writeFileSync(
    join(dir, 'e2e-probe/main.js'),
    `basalt.commands.add({ id: 'title', name: 'Show title' }, async () => basalt.ui.toast('Open: ' + (await basalt.notes.active()).title));
basalt.commands.add({ id: 'write', name: 'Try to write' }, () => basalt.editor.insert('should not appear'));
let net = 'no network';
fetch('https://example.com').then(() => (net = 'network!'), () => {}).finally(() => basalt.ui.status('probe ready, ' + net + ', ' + (typeof require) + ', ' + (() => { try { return parent.document ? 'parent!' : ''; } catch { return 'isolated'; } })()));`,
  );
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cm-content');
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Plugins")').click();
  await page.locator('button:has-text("Reload")').click();
  for (const name of ['E2E probe', 'Word goal']) {
    const row = page.locator('.bs-setting', { hasText: name });
    await row.locator('[role=switch]').click();
    await page.locator('.dialog button:has-text("Turn on")').click();
    await page.locator('.dialog').waitFor({ state: 'detached' });
  }
  assert.match(await page.locator('.bs-setting', { hasText: 'Word goal' }).innerText(), /read your notes and create and change notes/i);
  await page.screenshot({ path: join(out, '24-plugin-settings.png') });
  await page.keyboard.press('Escape');
  const cfg = JSON.parse(read('.basalt/plugins.json'));
  assert.deepEqual(cfg.enabled['e2e-probe'].permissions, ['read']);
  await page.locator('.plugin-status[data-plugin="e2e-probe"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.plugin-status[data-plugin="e2e-probe"]').innerText(), 'probe ready, no network, undefined, isolated');
  await page.waitForFunction(() => /^Goal \d+% of 500$/.test(document.querySelector('.plugin-status[data-plugin="word-goal"]')?.textContent ?? ''), null, { timeout: 10000 });

  await palette('E2E probe: Show title');
  await page.getByText('Open: Welcome').waitFor({ timeout: 5000 });
  await palette('E2E probe: Try to write');
  await page.getByText(/wasn't allowed to create and change notes/).waitFor({ timeout: 5000 });
  assert.doesNotMatch(read('Welcome.md'), /should not appear/);

  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+End`);
  await palette('Word goal: Insert timestamp');
  await sleep(900);
  assert.match(read('Welcome.md'), new RegExp(String(new Date().getFullYear())));

  await showRight();
  await page.locator('.right-panel [title="Plugins"]').click();
  const panel = page.frameLocator('.plugin-panel iframe');
  await panel.locator('#list li').first().waitFor({ timeout: 10000 });
  assert.ok((await panel.locator('#list li').count()) >= 3);
  await shot('25-plugin-panel');
});

await step('plugins: turning one off removes its commands', async () => {
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Plugins")').click();
  await page.locator('.bs-setting', { hasText: 'E2E probe' }).locator('[role=switch]').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('E2E probe');
  await sleep(300);
  assert.equal(await page.locator('.palette-wrap li[role="option"]', { hasText: 'E2E probe' }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.plugin-status[data-plugin="e2e-probe"]').count(), 0);
  assert.equal(JSON.parse(read('.basalt/plugins.json')).enabled['e2e-probe'], undefined);
});

// Runs a command from the palette; if that fails, says what the window showed, and closes the palette
// so that the next steps can still use it.
const obsidianPalette = async (command) => {
  try {
    await palette(command);
  } catch (err) {
    const seen = await page.evaluate(() => ({
      focus: `${document.activeElement?.tagName}.${document.activeElement?.className}`,
      palette: document.querySelector('.palette-wrap input')?.value ?? null,
      settings: !!document.querySelector('.settings'),
      dialog: document.querySelector('.dialog')?.textContent?.slice(0, 120) ?? null,
      toasts: [...document.querySelectorAll('.bs-toast')].map((t) => t.textContent?.slice(0, 120)),
    }));
    await page.keyboard.press('Escape');
    throw new Error(`${String(err.message).split('\n')[0]} | seen: ${JSON.stringify(seen)}`);
  }
};

await step('Obsidian plugins: settings, commands, editor, dialog and view through the API layer', async () => {
  await clearToasts();
  const dir = join(hive, '.basalt/plugins');
  cpSync(join(root, 'examples/obsidian-plugins/basalt-obsidian-sample'), join(dir, 'basalt-obsidian-sample'), { recursive: true });
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cm-content');
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Plugins")').click();
  await page.locator('button:has-text("Reload")').click();
  const row = page.locator('.bs-setting', { hasText: 'Obsidian sample' });
  assert.match(await row.innerText(), /Obsidian/);
  assert.match(await row.innerText(), /Should work in Basalt/);
  await row.locator('[role=switch]').click();
  assert.match(await page.locator('.dialog').innerText(), /is an Obsidian plugin/);
  await page.locator('.dialog button:has-text("Turn on")').click();
  await page.locator('.dialog').waitFor({ state: 'detached' });
  const frame = 'iframe[data-plugin="basalt-obsidian-sample"]';

  // Its settings tab shows in place, under the plugin's row.
  await row.locator('button:has-text("Options")').click({ timeout: 10000 });
  await page.waitForSelector(`${frame}.obsidian-shown[data-layer="settings"]`);
  const options = page.frameLocator(frame);
  await options.locator('.setting-item-name', { hasText: 'Greeting' }).waitFor({ timeout: 10000 });
  await shot('25b-obsidian-settings');
  await page.keyboard.press('Escape');
  await page.locator('.settings').waitFor({ state: 'detached' });
  await page.waitForSelector(`${frame}:not(.obsidian-shown)`, { state: 'attached' });

  await page.waitForFunction(() => /^sample(: Welcome| ready)$/.test(document.querySelector('.plugin-status[data-plugin="basalt-obsidian-sample"]')?.textContent ?? ''), null, { timeout: 10000 });
  await obsidianPalette('Obsidian sample: Say hello');
  await page.getByText('Hello from the sample').waitFor({ timeout: 5000 });

  // An editor command changes the open note through Basalt's editor.
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+End`);
  await obsidianPalette('Obsidian sample: Insert date');
  await sleep(900);
  assert.match(read('Welcome.md'), /Saturday, 12 December 2026/);

  // A dialog covers the window; its button closes it.
  await obsidianPalette('Obsidian sample: Open dialog');
  await page.waitForSelector(`${frame}.obsidian-shown[data-layer="modal"]`);
  await options.locator('.sample-modal-text', { hasText: 'Hello from the sample' }).waitFor({ timeout: 5000 });
  await shot('25c-obsidian-dialog');
  await options.locator('button:has-text("Close")').click();
  await page.waitForSelector(`${frame}:not(.obsidian-shown)`, { state: 'attached' });

  // A view opens in the right sidebar.
  await obsidianPalette('Obsidian sample: Open view');
  await showRight();
  await page.waitForSelector(`${frame}.obsidian-shown[data-layer="view"]`, { timeout: 10000 });
  await options.locator('.sample-view-list li').first().waitFor({ timeout: 10000 });
  await shot('25d-obsidian-view');
});

await step('flashcards: study a deck, the card gets an id, the review is logged, undo works', async () => {
  await clearToasts();
  writeFileSync(join(hive, 'Spaced.md'), '---\ndeck: Geography\n---\n#cards\n\nThe capital of France :: Paris\nBonjour ::: Hello\n\n{{c1::Basalt}} is a volcanic rock.\n');
  await sleep(800);
  await palette('Study flashcards');
  const row = page.locator('.deck-row', { hasText: 'Geography' });
  await row.waitFor();
  assert.equal((await row.locator('.count-new').textContent()).trim(), '4');
  await row.click();
  await shot('26-flashcards-decks');
  await page.locator('.deck-overview button', { hasText: 'Study Geography' }).click();
  await page.waitForSelector('.study-card');
  assert.ok((await page.locator('.review-counts').textContent()).includes('4 new'));
  assert.equal(await page.locator('.answer-buttons').count(), 0, 'the answer stays hidden until asked');
  await page.keyboard.press('Space');
  await page.waitForSelector('.answer-buttons');
  await shot('27-flashcards-answer');
  const front = await page.locator('.card-front').textContent();
  await page.keyboard.press('3');
  await page.waitForFunction(() => document.querySelector('.review-counts')?.textContent?.includes('3 new'));
  assert.match(read('Spaced.md'), /\^c-[a-z0-9]{6}$/m, 'the first review writes a block id into the note');
  const logs = join(hive, '.basalt/review/log');
  const devices = readdirSync(logs);
  assert.equal(devices.length, 1);
  const files = readdirSync(join(logs, devices[0]));
  assert.match(files[0], /^\d{4}-\d{2}\.jsonl$/);
  assert.equal(readFileSync(join(logs, devices[0], files[0]), 'utf8').trim().split('\n').length, 1);
  await page.keyboard.press('u');
  await page.waitForFunction(() => document.querySelector('.review-counts')?.textContent?.includes('4 new'));
  assert.equal(await page.locator('.card-front').textContent(), front, 'undo brings the same card back');
  // Answer, then wait for the next card (the answer buttons go away) before revealing it.
  const answerWith = async (key) => {
    await page.keyboard.press('Space');
    await page.waitForSelector('.answer-buttons');
    await page.keyboard.press(key);
    await page.waitForFunction(() => !document.querySelector('.answer-buttons'));
  };
  // Again first (it comes back while learning), then Easy until the deck is done.
  await answerWith('1');
  for (let i = 0; i < 12; i++) {
    await page.waitForSelector('.study-card, .study-done');
    if (await page.locator('.study-done').count()) break;
    await answerWith('4');
  }
  await page.locator('.study-done').waitFor();
  await shot('28-flashcards-done');
  const lines = readFileSync(join(logs, devices[0], files[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.k === 'undo'));
  assert.ok(lines.filter((l) => l.k === 'review').length >= 6);
  // The earlier steps leave the dark theme on; show the deck list in the other theme too.
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('switch light and dark');
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => document.documentElement.dataset.theme !== t, theme);
  await page.locator('.study-head button', { hasText: 'Decks' }).click();
  await row.click();
  await sleep(300);
  await shot('29-flashcards-other-theme');
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('switch light and dark');
  await page.keyboard.press('Enter');
});

await step('flashcards: deck options, flags and card info', async () => {
  await clearToasts();
  const geo = page.locator('.deck-row', { hasText: 'Geography' }).first();
  await geo.click();
  await page.locator('.deck-overview button', { hasText: 'Options' }).click();
  await page.waitForSelector('.dialog-deck-options');
  await page.locator('.dialog-deck-options button', { hasText: 'New preset' }).click();
  await page.fill('.dialog-deck-options .preset-bar input', 'Geo slow');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.dialog-deck-options select')?.selectedOptions[0]?.textContent === 'Geo slow');
  const perDay = page.locator('.dialog-deck-options input[aria-label="New cards a day"]');
  await perDay.fill('1');
  await perDay.press('Enter');
  await sleep(500);
  const settings = JSON.parse(read('.basalt/settings.json'));
  const preset = settings.review.presets.find((p) => p.name === 'Geo slow');
  assert.equal(preset.newPerDay, 1);
  assert.equal(settings.review.deckPresets.Geography, preset.id);
  await shot('31-flashcards-deck-options');
  await page.locator('.dialog-deck-options button', { hasText: 'Done' }).click();
  assert.match(await page.locator('.deck-overview').textContent(), /Geo slow options/);

  // A subdeck uses its parent's preset: one new card a day out of three.
  writeFileSync(join(hive, 'Rivers.md'), '---\ndeck: Geography::Rivers\n---\n#cards\n\nLongest river in Peru :: Ucayali\nRiver through Paris :: Seine\nRiver through Lima :: Rímac\n');
  const rivers = page.locator('.deck-row', { hasText: 'Rivers' });
  await rivers.waitFor();
  assert.equal((await rivers.locator('.count-new').textContent()).trim(), '1');
  await rivers.click();
  await page.locator('.deck-overview button', { hasText: 'Study Rivers' }).click();
  await page.waitForSelector('.study-card');
  await page.keyboard.press(`${mod}+1`);
  await page.waitForSelector('.study-card .flag-chip.flag-1');
  assert.equal((await page.locator('.study-card .flag-chip').textContent()).trim(), 'Red flag');
  await page.keyboard.press('*');
  await page.waitForSelector('.study-card .state-chip.marked');
  await page.keyboard.press('i');
  await page.waitForSelector('.card-info');
  assert.match(await page.locator('.card-info').textContent(), /New/);
  await page.keyboard.press('Space');
  await page.waitForSelector('.answer-buttons');
  await shot('32-flashcards-flag-and-info');
  await page.keyboard.press('3');
  await page.waitForFunction(() => !document.querySelector('.answer-buttons'));
  assert.match(read('Rivers.md'), /tags:[\s\S]*marked/);
  const log = readdirSync(join(hive, '.basalt/review/log'));
  const events = readdirSync(join(hive, '.basalt/review/log', log[0])).flatMap((f) => read(`.basalt/review/log/${log[0]}/${f}`).trim().split('\n').map((l) => JSON.parse(l)));
  assert.ok(events.some((e) => e.k === 'flag' && e.f === 1));
  await page.locator('.study-head button', { hasText: 'Decks' }).click();
});

await step('flashcards: a study session across decks, without moving cards', async () => {
  await clearToasts();
  await page.locator('.sessions-head button', { hasText: 'New session' }).click();
  await page.waitForSelector('.dialog[aria-label="Study session"]');
  await page.fill('.dialog[aria-label="Study session"] .dialog-field:has-text("Name") input', 'Rivers ahead');
  await page.fill('.dialog[aria-label="Study session"] .dialog-field:has-text("Search") input', 'deck:Geography::Rivers is:new');
  await page.locator('.dialog[aria-label="Study session"] button', { hasText: 'Create and study' }).click();
  await page.waitForSelector('.study-card');
  assert.equal((await page.locator('.study-deck').textContent()).trim(), 'Rivers ahead');
  assert.ok((await page.locator('.review-counts').textContent()).includes('2 new'), 'the session ignores the daily limit');
  await page.keyboard.press('Space');
  await page.waitForSelector('.answer-buttons');
  await page.keyboard.press('3');
  await page.waitForFunction(() => document.querySelector('.review-counts')?.textContent?.includes('1 new'));
  await page.locator('.study-head button', { hasText: 'Decks' }).click();
  await page.locator('.session-row', { hasText: 'Rivers ahead' }).waitFor();
  await shot('33-flashcards-sessions');
  assert.doesNotMatch(read('Rivers.md'), /deck: (?!Geography::Rivers)/, 'cards stay in their deck');
});

await step('flashcards: browse, search and suspend cards', async () => {
  await clearToasts();
  await palette('Browse flashcards');
  await page.waitForSelector('.cards-table');
  const search = page.locator('.cards-view .view-toolbar input').first();
  await search.fill('deck:Geography::Rivers');
  await page.waitForFunction(() => document.querySelectorAll('.cards-table tbody tr').length === 3);
  // Each search shows a different set, so wait for the rows it should show (the list updates after a pause).
  const rowsAre = (texts) => page.waitForFunction((t) => {
    const rows = [...document.querySelectorAll('.cards-table tbody tr')].map((r) => r.textContent);
    return rows.length === t.length && t.every((x) => rows.some((r) => r.includes(x)));
  }, texts);
  await search.fill('flag:1');
  await rowsAre(['Longest river in Peru']);
  await search.fill('deck:Geography is:new');
  await rowsAre(['River through Lima']);
  await page.locator('.cards-table tbody tr .cards-check input').first().check();
  await page.waitForSelector('.cards-actions');
  await page.locator('.cards-actions button', { hasText: 'Suspend' }).click();
  await page.waitForSelector('.cards-table tbody tr.suspended');
  await search.fill('deck:Geography');
  await page.waitForFunction(() => document.querySelectorAll('.cards-table tbody tr').length >= 7);
  await shot('34-flashcards-browser');
});

await step('flashcards: statistics as charts and as tables', async () => {
  await palette('Flashcard statistics');
  await page.waitForSelector('.stat-tiles');
  assert.match(await page.locator('.stat-tile').first().textContent(), /Studied today\s*\d+/);
  await page.waitForSelector('.stats-panel svg');
  await sleep(300);
  await shot('35-flashcards-stats');
  await page.evaluate(() => document.querySelector('.review.stats')?.scrollTo(0, 1e6));
  await sleep(200);
  await shot('35b-flashcards-stats-charts');
  await page.evaluate(() => document.querySelector('.review.stats')?.scrollTo(0, 0));
  await page.locator('.stats-panel svg .chart-hit').first().hover();
  await page.waitForSelector('.chart-tip');
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await palette('switch light and dark');
  await page.waitForFunction((t) => document.documentElement.dataset.theme !== t, theme);
  await sleep(300);
  await shot('36-flashcards-stats-other-theme');
  await palette('switch light and dark');
  await page.locator('.stats-controls button[role="switch"]').click();
  await page.waitForSelector('.chart-table');
});

await step('flashcards: generate cards from a note with the assistant', async () => {
  await clearToasts();
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.cm-content');
  await palette('Generate flashcards from this note');
  await page.waitForSelector('.dialog-generate-cards');
  await page.locator('.dialog-generate-cards button', { hasText: 'Write cards' }).click();
  await page.waitForSelector('.generated-card');
  assert.equal(await page.locator('.generated-card').count(), 3);
  await page.locator('.generated-card', { hasText: 'Lava' }).locator('input').uncheck();
  await shot('37-flashcards-generate');
  await page.locator('.dialog-generate-cards button', { hasText: 'Add 2 cards' }).click();
  await page.waitForSelector('.dialog-generate-cards', { state: 'detached' });
  await sleep(500);
  const md = read('Welcome.md');
  assert.match(md, /tags:[\s\S]*cards/);
  assert.match(md, /## Flashcards\n\nWhat kind of rock is basalt\? :: Volcanic\n\{\{c1::Iceland\}\} is mostly basalt\.\n$/);
  assert.doesNotMatch(md, /Lava/);
});

// A small PNG (a soft diagonal gradient with three blocks) for image occlusion.
function makePng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const block = [[0.1, 0.15], [0.45, 0.5], [0.72, 0.2]].some(([bx, by]) => x / w > bx && x / w < bx + 0.18 && y / h > by && y / h < by + 0.28);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = block ? 70 : 200 - Math.round((x / w) * 60);
      raw[o + 1] = block ? 90 : 190 - Math.round((y / h) * 40);
      raw[o + 2] = block ? 110 : 170;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

await step('flashcards: card types and typed answers', async () => {
  await clearToasts();
  mkdirSync(join(hive, 'Card types'), { recursive: true });
  writeFileSync(
    join(hive, 'Card types', 'Vocab.md'),
    '---\nfields: [Word, Meaning, Example]\n---\n## Front\n\n```html\n<div class="word">{{Word}}</div>\n{{type:Meaning}}\n```\n\n## Back\n\n```html\n{{FrontSide}}\n<hr id="answer">\n{{type:Meaning}}\n{{#Example}}<p class="example">{{Example}}</p>{{/Example}}\n```\n\n## Styling\n\n```css\n.card .word { font-size: 2em; letter-spacing: 0.04em; }\n.card .example { font-style: italic; }\n```\n',
  );
  mkdirSync(join(hive, 'Words'), { recursive: true });
  writeFileSync(join(hive, 'Words', 'chat.md'), '---\ncardtype: Vocab\ndeck: Typing\nword: chat\nmeaning: cat\n---\n## Example\n\nLe **chat** dort.\n');
  await sleep(800);
  await palette('Study flashcards');
  const row = page.locator('.deck-row', { hasText: 'Typing' });
  await row.waitFor();
  assert.equal((await row.locator('.count-new').textContent()).trim(), '1');
  await row.click();
  await page.locator('.deck-overview button', { hasText: 'Study Typing' }).click();
  const input = page.locator('.card-frame input[data-type-answer]');
  await input.waitFor();
  assert.equal(await page.locator('.card-frame .word').textContent(), 'chat');
  // The card type's styling reaches its own card only.
  const size = await page.locator('.card-frame .word').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const base = await page.locator('.card-frame').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(size > base * 1.8, `the card type's CSS applies (${size} vs ${base})`);
  assert.equal(await page.locator('.word').count(), 1);
  await input.fill('cta');
  await shot('38-flashcards-type-in');
  await input.press('Enter');
  await page.waitForSelector('.answer-buttons');
  assert.equal(await page.locator('.type-answer .typeBad').count() > 0, true);
  assert.equal(await page.locator('.type-answer .typeMissed').count() > 0, true);
  assert.equal(await page.locator('.card-frame .example').textContent(), 'Le chat dort.');
  assert.equal(await page.locator('.card-frame .example strong').count(), 1, 'fields are Markdown');
  await shot('39-flashcards-type-in-answer');
  await page.keyboard.press('4');
  await page.locator('.study-done').waitFor();
  assert.match(read('Words/chat.md'), /^card-id: c-[a-z0-9]{6}$/m, 'the id goes in the note’s properties');
});

await step('flashcards: draw image occlusion cards and study them', async () => {
  await clearToasts();
  writeFileSync(join(hive, 'Attachments', 'Map.png'), makePng(480, 300));
  writeFileSync(join(hive, 'Anatomy.md'), '---\ndeck: Anatomy\n---\n# Anatomy\n\nLabel the blocks.\n');
  await sleep(800);
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Anatomy');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Anatomy');
  await palette('Add image occlusion cards');
  const dlg = page.locator('.dialog-occlusion');
  await dlg.waitFor();
  await dlg.locator('select[aria-label="Picture"]').selectOption('Attachments/Map.png');
  const svg = dlg.locator('svg.io-edit');
  await svg.waitFor();
  await page.waitForFunction(() => (document.querySelector('.dialog-occlusion .io-image')?.naturalWidth ?? 0) > 0);
  const box = await svg.boundingBox();
  const drawAt = async (x0, y0, x1, y1) => {
    await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * ((x0 + x1) / 2), box.y + box.height * ((y0 + y1) / 2), { steps: 3 });
    await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1, { steps: 3 });
    await page.mouse.up();
  };
  await drawAt(0.1, 0.15, 0.28, 0.43);
  await dlg.locator('input[placeholder="Shown on the answer"]').fill('North block');
  await dlg.locator('.io-tool', { hasText: 'Ellipse' }).click();
  await drawAt(0.45, 0.5, 0.63, 0.78);
  // Tools have keys too, once the label box isn't focused.
  await page.keyboard.press('p');
  assert.equal(await dlg.locator('.io-tool.on').textContent(), 'Polygon P');
  for (const [x, y] of [[0.72, 0.2], [0.9, 0.2], [0.81, 0.48]]) await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  await page.keyboard.press('Enter');
  assert.equal(await dlg.locator('svg.io-edit .io-mask').count(), 3);
  assert.equal((await dlg.locator('.io-count').textContent()).trim(), '3 cards');
  await shot('40-flashcards-occlusion-editor');
  await dlg.locator('button', { hasText: 'Add 3 cards' }).click();
  await dlg.waitFor({ state: 'detached' });
  await sleep(500);
  const md = read('Anatomy.md');
  assert.match(md, /tags: \[cards\]/);
  assert.match(md, /```occlusion\nimage: "Attachments\/Map.png"\nmode: hide-all\nshapes:\n  - \{shape: rect, [^}]*group: 1, label: "North block"\}\n  - \{shape: ellipse, [^}]*group: 2\}\n  - \{shape: polygon, points: \[\[[^}]*group: 3\}\n```/);
  await palette('Study flashcards');
  const row = page.locator('.deck-row', { hasText: 'Anatomy' });
  await row.waitFor();
  assert.equal((await row.locator('.count-new').textContent()).trim(), '3');
  await row.click();
  await page.locator('.deck-overview button', { hasText: 'Study Anatomy' }).click();
  await page.waitForSelector('.study-card .io-masks');
  assert.equal(await page.locator('.study-card .io-target').count(), 1);
  assert.equal(await page.locator('.study-card .io-mask').count(), 3, 'hide-all covers every shape');
  await shot('41-flashcards-occlusion');
  await page.keyboard.press('Space');
  await page.waitForSelector('.study-card .io-reveal');
  assert.equal(await page.locator('.study-card .io-mask').count(), 2);
  await page.keyboard.press('3');
  assert.match(await readWhen('Anatomy.md', /\n```\n\^c-/), /\n```\n\^c-[a-z0-9]{6}\n/, 'the id goes on the line after the block');
  // Edit masks opens the editor on the block; switching the mode rewrites it in place.
  await page.waitForSelector('.study-card .io-masks');
  await page.locator('.study-more button', { hasText: 'Edit masks' }).click();
  await dlg.waitFor();
  assert.equal(await dlg.locator('svg.io-edit .io-mask').count(), 3);
  await dlg.locator('select[aria-label="Cards"]').selectOption('hide-one');
  await dlg.locator('button', { hasText: /^Save$/ }).click();
  await dlg.waitFor({ state: 'detached' });
  await sleep(400);
  const after = read('Anatomy.md');
  assert.match(after, /mode: hide-one/);
  assert.equal(after.match(/```occlusion/g).length, 1);
  assert.match(after, /\n```\n\^c-[a-z0-9]{6}\n/, 'the id stays');
});

await step('flashcards: import a CSV deck and export an Anki package', async () => {
  await clearToasts();
  const csv = join(base, 'Spanish words.csv');
  writeFileSync(csv, '#separator:comma\n#deck:Spanish\n#tags:imported\nhola,hello\n"adiós, amigo",goodbye friend\n');
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, csv);
  await palette('Import flashcards from Anki');
  const dlg = page.locator('.dialog-cards-transfer');
  await dlg.waitFor();
  await dlg.locator('button', { hasText: 'Choose a file' }).click();
  await dlg.locator('.import-file-name', { hasText: 'Spanish words.csv' }).waitFor();
  await shot('42-flashcards-import');
  await dlg.locator('button', { hasText: /^Import$/ }).click();
  await dlg.locator('h2', { hasText: 'Imported 2 cards' }).waitFor();
  const text = await readWhen('Anki/Spanish (imported).md', /hola :: hello/);
  assert.match(text, /^---\ndeck: Spanish\ntags: \[cards, imported\]\n---/);
  assert.match(text, /\nhola :: hello \^c-[a-z0-9]+\nadiós, amigo :: goodbye friend \^c-[a-z0-9]+\n/);
  await dlg.locator('button', { hasText: /^Study$/ }).click();
  await dlg.waitFor({ state: 'detached' });
  // Study lands on the imported deck, even though the Review tab was mid-study.
  await page.locator('.deck-overview h2', { hasText: 'Spanish' }).waitFor();
  assert.match(await page.locator('.deck-overview').innerText(), /2 cards/);

  const target = join(base, 'Spanish.apkg');
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
  }, target);
  await page.locator('.review-links button', { hasText: 'Export' }).click();
  await dlg.waitFor();
  await dlg.locator('select[aria-label="Cards"]').selectOption('deck:Spanish');
  await dlg.locator('button', { hasText: 'Export…' }).click();
  // A routine result shows in the status bar, not in a toast.
  await page.locator('.status-flash', { hasText: 'Exported 2 cards to Spanish.apkg' }).waitFor();
  assert.equal(readFileSync(target).subarray(0, 2).toString(), 'PK', 'an Anki package is a zip file');
});

await step('plugins: read cards and hear about answers', async () => {
  await clearToasts();
  const dir = join(hive, '.basalt/plugins/e2e-cards');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'e2e-cards', name: 'E2E cards', version: '0.1.0', permissions: ['read'] }));
  writeFileSync(
    join(dir, 'main.js'),
    `basalt.commands.add({ id: 'count', name: 'Count Spanish cards' }, async () => {
  const all = await basalt.cards.list('deck:Spanish');
  const due = await basalt.cards.due('Spanish');
  basalt.ui.toast(all.length + ' Spanish cards, ' + due.counts.new + ' new, first: ' + all[0].front);
});
basalt.commands.add({ id: 'add', name: 'Try to add a card' }, () => basalt.cards.add('Welcome.md', ['a :: b']));
basalt.on('card-answered', (d) => basalt.ui.status('answered ' + d.rating + ' ' + d.card.slice(0, 2)));
basalt.ui.status('cards ready');`,
  );
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav button:text("Plugins")').click();
  await page.locator('button:has-text("Reload")').click();
  await page.locator('.bs-setting', { hasText: 'E2E cards' }).locator('[role=switch]').click();
  await page.locator('.dialog button:has-text("Turn on")').click();
  await page.locator('.dialog').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await page.locator('.plugin-status[data-plugin="e2e-cards"]', { hasText: 'cards ready' }).waitFor({ timeout: 10000 });
  await palette('E2E cards: Count Spanish cards');
  await page.getByText('2 Spanish cards, 2 new, first: hola').waitFor({ timeout: 5000 });
  await palette('E2E cards: Try to add a card');
  await page.getByText(/wasn't allowed to create and change notes/).waitFor({ timeout: 5000 });
  await page.locator('.deck-overview button', { hasText: 'Study Spanish' }).click();
  await page.waitForSelector('.study-card');
  await page.keyboard.press('Space');
  await page.waitForSelector('.answer-buttons');
  await page.keyboard.press('4');
  await page.locator('.plugin-status[data-plugin="e2e-cards"]', { hasText: 'answered 4 c-' }).waitFor({ timeout: 5000 });
});

await step('flashcards: tools for duplicates, find and replace, media and statistics by search', async () => {
  await clearToasts();
  writeFileSync(join(hive, 'Spanish more.md'), '---\ndeck: Spanish\n---\n#cards\n\nHola :: hi ![[gone.mp3]]\n');
  await sleep(800);
  // The editor underlines a card whose front another note in the deck has.
  await page.keyboard.press(`${mod}+O`);
  await page.keyboard.type('Spanish more');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Spanish more');
  const dup = page.locator('.cm-card-duplicate');
  await dup.waitFor({ timeout: 5000 });
  assert.match(await dup.getAttribute('title'), /same front: Anki\/Spanish \(imported\)/);
  await shot('43-flashcards-duplicate-in-editor');

  await palette('Browse flashcards');
  await page.locator('.cards-view').waitFor();
  const search = page.locator('.cards-view input[aria-label="Search cards"]');
  await search.fill('deck:Spanish');
  await page.locator('.cards-view select[aria-label="Card tools"]').selectOption('duplicates');
  const tools = page.locator('.dialog-card-tools');
  await tools.locator('.tool-list').waitFor();
  assert.match(await tools.locator('.tool-list').innerText(), /hola \(2\)/i);
  await tools.locator('button', { hasText: 'Done' }).click();

  await page.locator('.cards-view select[aria-label="Card tools"]').selectOption('media');
  await tools.locator('[aria-label="Missing media"]').waitFor();
  assert.match(await tools.locator('[aria-label="Missing media"]').innerText(), /gone\.mp3 in Spanish more, line 6/);
  await tools.locator('button', { hasText: 'Done' }).click();

  await page.locator('.cards-view select[aria-label="Card tools"]').selectOption('replace');
  await tools.locator('input').first().fill('hola');
  await tools.locator('label', { hasText: 'Replace with' }).locator('input').fill('buenas');
  await tools.locator('button', { hasText: 'Find matches' }).click();
  await tools.locator('.tool-result', { hasText: '2 matches in 2 notes.' }).waitFor();
  await shot('44-flashcards-find-replace');
  await tools.locator('button', { hasText: 'Replace 2 matches' }).click();
  await tools.waitFor({ state: 'detached' });
  assert.match(await readWhen('Spanish more.md', /buenas/), /^buenas :: hi !\[\[gone\.mp3\]\]$/m);
  assert.match(read('Anki/Spanish (imported).md'), /^buenas :: hello \^c-[a-z0-9]+$/m, 'the id stays');

  await palette('Flashcard statistics');
  await page.locator('.stats select[aria-label="Deck"]').selectOption({ label: 'Cards a search finds' });
  await page.locator('.stats input[aria-label="Card search"]').fill('deck:Spanish');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /\b3\b/.test(document.querySelector('.stat-tiles')?.textContent ?? ''));
});

await step('flashcards: scheduler options, optimizer, simulator and adding a card', async () => {
  await clearToasts();
  await palette('Study flashcards');
  const geo = page.locator('.deck-row', { hasText: 'Geography' }).first();
  await geo.click();
  await page.locator('.deck-overview button', { hasText: 'Options' }).click();
  const opts = page.locator('.dialog-deck-options');
  await opts.waitFor();
  await opts.locator('select[aria-label="Scheduler"]').selectOption('sm2');
  await opts.locator('input[aria-label="Starting ease"]').waitFor();
  await opts.locator('select[aria-label="Load on Sat"]').selectOption('0.5');
  await opts.locator('.easy-days').scrollIntoViewIfNeeded();
  await sleep(400);
  await shot('44b-flashcards-sm2-easy-days');
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('switch light and dark');
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => document.documentElement.dataset.theme !== t, theme);
  await sleep(300);
  await shot('44c-flashcards-sm2-easy-days-other-theme');
  await page.keyboard.press(`${mod}+P`);
  await page.keyboard.type('switch light and dark');
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
  let preset = JSON.parse(read('.basalt/settings.json')).review.presets.find((p) => p.name === 'Geo slow');
  assert.equal(preset.algorithm, 'sm2');
  assert.deepEqual(preset.easyDays, [1, 1, 1, 1, 1, 1, 0.5]);
  await opts.locator('select[aria-label="Scheduler"]').selectOption('fsrs');
  await opts.locator('.fsrs-actions button', { hasText: /^Optimize$/ }).click();
  await opts.locator('.fsrs-report', { hasText: 'needs at least 50 reviews' }).waitFor();
  await opts.locator('button', { hasText: /^Simulate$/ }).click();
  await opts.locator('.sim-result .stat-tile', { hasText: 'Cards studied' }).waitFor();
  await opts.locator('.sim-result svg').first().waitFor();
  await opts.locator('.sim-result').scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await sleep(300);
  await shot('45-flashcards-simulator');
  const wide = await opts.locator('.dialog-scroll').evaluate((box) => {
    if (box.scrollWidth <= box.clientWidth + 1) return [];
    const right = box.getBoundingClientRect().right;
    return [...box.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > right + 1).slice(0, 8).map((e) => `${e.tagName}.${e.className?.baseVal ?? e.className} [${e.getAttribute("aria-label")}] in ${e.parentElement?.className} ${Math.round(e.getBoundingClientRect().width)}px`);
  });
  assert.deepEqual(wide, [], 'the options fit without scrolling sideways');
  await opts.locator('button', { hasText: 'Done' }).click();
  await opts.waitFor({ state: 'detached' });
  preset = JSON.parse(read('.basalt/settings.json')).review.presets.find((p) => p.name === 'Geo slow');
  assert.equal(preset.algorithm, 'fsrs');

  // Add a card from the review view into a new note; the pinned back stays for the next card.
  await page.locator('.study-head button, .deck-overview button', { hasText: 'Decks' }).first().click().catch(() => {});
  await page.locator('.review-links button', { hasText: 'Add card' }).click();
  const add = page.locator('.dialog.add-card');
  await add.waitFor();
  await add.locator('input[list="add-card-notes"]').fill('Capitals/Added cards');
  await add.locator('#add-card-front').fill('Capital of Chile');
  await add.locator('#add-card-back').fill('Santiago');
  await add.locator('.add-card-field', { hasText: 'Back' }).locator('.pin-btn').click();
  await shot('46-flashcards-add-card');
  await page.keyboard.press(`${mod}+Enter`);
  await add.locator('.dialog-actions', { hasText: '1 added' }).waitFor();
  assert.equal(await add.locator('#add-card-front').inputValue(), '');
  assert.equal(await add.locator('#add-card-back').inputValue(), 'Santiago');
  const added = await readWhen('Capitals/Added cards.md', /Capital of Chile/);
  assert.match(added, /tags: \[cards\]/);
  assert.match(added, /^Capital of Chile :: Santiago$/m);
  await add.locator('#add-card-front').fill('Capital of Chile');
  await add.locator('.add-card-dupe').waitFor();
  await page.keyboard.press('Escape');
  await add.waitFor({ state: 'detached' });

  // Auto advance needs times in the deck options first.
  await page.locator('.deck-row', { hasText: 'Capitals' }).first().click();
  await page.locator('.deck-overview button', { hasText: /^Study/ }).click();
  await page.waitForSelector('.study-card');
  await page.keyboard.press('Shift+A');
  await page.locator('.bs-toast', { hasText: 'Auto advance has no times set' }).waitFor();
  await page.locator('.study-head button', { hasText: 'Decks' }).click();

  await clearToasts();
  await palette('Flashcard statistics');
  await page.locator('.stats-panel', { hasText: 'Answer buttons' }).waitFor();
  await page.locator('.stats-panel', { hasText: 'By hour' }).waitFor();
  assert.match(await page.locator('.stats-panel', { hasText: 'True retention' }).innerText(), /Last 30 days/);
  await page.locator('.stats-panel', { hasText: 'Answer buttons' }).scrollIntoViewIfNeeded();
  await sleep(300);
  await shot('47-flashcards-stats-buttons-hours');
});

await step('no renderer errors', async () => {
  assert.deepEqual(errors, []);
});

await app.close();

// A basalt:// link at launch opens the note in the last hive (packaged builds get links this way on Windows and Linux).
await step('a basalt:// link opens a note', async () => {
  app = await launch(['basalt://open?hive=Sample&file=Linking%20notes']);
  page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector('.note-title')?.value === 'Linking notes', null, { timeout: 20000 });
  await app.close();
});

// Every plain launch starts on the start screen, even after a hive was open; the last hive is one click away.
await step('a plain launch shows the start screen with recent hives', async () => {
  app = await launch([]);
  page = await app.firstWindow();
  await page.getByText('Open a hive').waitFor({ timeout: 20000 });
  await page.locator('.start-recent').getByText('Sample', { exact: true }).waitFor();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
  await app.close();
});

// First launch: a fresh profile with no hive shows the start screen, and the sample hive opens.
await step('first launch shows the start screen and opens the sample hive', async () => {
  const fresh = mkdtempSync(join(tmpdir(), 'basalt-ud-fresh-'));
  app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [join(root, 'apps/desktop'), '--no-sandbox', `--user-data-dir=${fresh}`],
    env: { ...process.env, BASALT_NO_UPDATES: '1', BASALT_DOCUMENTS_DIR: mkdtempSync(join(tmpdir(), 'basalt-docs-')) },
  });
  page = await app.firstWindow();
  const firstErrors = [];
  page.on('pageerror', (e) => firstErrors.push(String(e)));
  await page.getByText('Open a hive').waitFor({ timeout: 20000 });
  await page.screenshot({ path: join(out, '00-start-screen.png') });
  await page.getByRole('button', { name: 'Try the sample hive' }).click();
  await page.waitForSelector('.workspace .cm-content', { timeout: 20000 });
  assert.deepEqual(firstErrors, []);
  await app.close();
});

for (const r of results) console.log(r.join('  '));
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${out}`);
process.exit(failed ? 1 : 0);
