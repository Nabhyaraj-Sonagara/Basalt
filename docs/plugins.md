# Writing Basalt plugins

A plugin is a folder in a hive's `.basalt/plugins/` with a `manifest.json` and a script. Install one from Settings → Plugins → **Choose folder…**, or put the folder there yourself (or ask your AI agent to) and press **Reload**. Plugins start off, and Basalt asks before turning one on.

See [`examples/plugins/word-goal`](../examples/plugins/word-goal) for a complete plugin.

## manifest.json

```json
{
  "id": "word-goal",
  "name": "Word goal",
  "version": "1.0.0",
  "description": "What it does, in a sentence.",
  "author": "You",
  "permissions": ["read", "write"],
  "main": "main.js",
  "panel": "panel.html"
}
```

| Field | |
| --- | --- |
| `id` | 2–41 lowercase letters, digits or dashes; must match the folder name. |
| `permissions` | `"read"` to read notes, `"write"` to create and change them. Leave it out if the plugin only adds commands and status text. |
| `main` | The background script (default `main.js`). |
| `panel` | Optional HTML page shown in the right sidebar's **Plugins** panel. |

If a new version asks for more permissions, Basalt pauses it until it's turned off and on again.

## The sandbox

Plugins run in sandboxed frames with **no internet access** and no access to Basalt, the disk or other frames. They can load their own files (scripts, styles, images, fonts) by relative path. Everything else goes through the `basalt` SDK, and Basalt checks each call against the plugin's approved permissions. Plugins can't read or write anything in `.basalt/` (including their own code and settings).

## The `basalt` SDK

`window.basalt` is ready when `main.js` runs, and is added to panel pages automatically. Every call returns a promise.

| Call | Needs | |
| --- | --- | --- |
| `commands.add({ id, name }, run)` | – | Adds "Plugin name: name" to the command palette (main script only). |
| `commands.remove(id)` | – | |
| `ui.toast(message, tone?)` | – | `tone`: `'success'` or `'danger'`. |
| `ui.status(text)` | – | Text in the status bar; `''` clears it. |
| `on('note-open', ({ path }) => …)` | read | Called when another note becomes active (`path` is `null` for non-notes). |
| `notes.active()` | read | `{ path, title, text, selection }` of the open note, or `null`. |
| `notes.list()` | read | `[{ path, title, tags, mtime, words }]` |
| `notes.read(path)` | read | Markdown text. |
| `notes.search(query)` | read | Same query language as the search box. |
| `notes.open(path)` | read | Opens the note. |
| `notes.create(path, text?)` | write | Picks a free name if taken; returns the path. |
| `notes.write(path, text)` | write | Replaces an existing note. |
| `notes.append(path, text)` | write | Adds to the end (creates the note if needed). |
| `editor.insert(text)` | write | Replaces the selection in the open note. |
| `cards.list(search?)` | read | Flashcards a card search finds (`deck:French is:due`…), up to 2000: `[{ id, path, line, deck, kind, front, back, state, due, interval, reps, lapses, flag, suspended, buried }]`. |
| `cards.due(deck?)` | read | `{ counts: { new, learn, due }, cards }` for today, for one deck (`A::B`) or all. |
| `cards.stats({ deck?, search?, range? })` | read | The numbers behind the Statistics tab. `range`: `'month'`, `'quarter'`, `'year'` or `'all'`. |
| `cards.add(path, lines)` | write | Adds card lines (`"Q :: A"`…) under a Flashcards heading in an existing note and tags it `#cards`; returns its card count. |
| `on('card-answered', ({ card, rating, ms }) => …)` | read | Called after each answer while studying: the card's id, 1 Again … 4 Easy, and the time taken. |
| `cards.onSchedule(fn)` | write | Lets the plugin decide when cards come back. After each answer `fn({ card, deck, rating, state, reps, lapses, due, next })` is called, where `due` is when Basalt would show the card again (epoch ms) and `next` gives that time for each answer; return a later time (a number or a `Date`) to use it instead, or nothing to keep Basalt's. Basalt waits at most 2 seconds; the first plugin to answer wins. |

Paths are relative to the hive, like `Projects/Plan.md` (`.md` is added if there's no extension).

## The plugin marketplace

Settings → Plugins has three tabs:

- **Installed**: the plugins in this hive's `.basalt/plugins` folder. Turn each on or off, or remove it.
- **Browse**: plugins from the list in this repository, [`plugins/registry.json`](../plugins/registry.json). Install copies a plugin into `.basalt/plugins`. It starts off, and Basalt asks before it turns it on. When the list has a newer version of a plugin you have, the button says **Update to vX**. Switch Browse to **Obsidian** to find plugins from Obsidian's community list (see [Obsidian plugins](#obsidian-plugins)).
- **Built-in**: parts of Basalt that you can turn off for this hive, such as the AI assistant, flashcards, daily notes, Comb view, canvas and sync. A feature that is off hides its commands, panels and settings page. Your notes stay as they are. The hive keeps this choice in `.basalt/features.json`.

### How installs are checked

The list gives each plugin's GitHub repository, branch and folder, and the SHA-256 of every file. Basalt downloads the files only from `raw.githubusercontent.com` and refuses a plugin when any file doesn't match its hash, when the manifest's id or version doesn't match the list, or when a file type isn't one a plugin can use. A failed install leaves the installed version as it was.

### Adding a plugin to the list

1. Put the plugin folder under `plugins/<id>` (with `manifest.json` and `main.js`, and a panel if it has one).
2. Add its folder and tags to `SOURCES` in `scripts/build-plugin-registry.mjs`.
3. Run `npm run plugins:registry` and commit the folder and `plugins/registry.json` together. A test fails when the list and the folders don't agree.

The app reads the list from the `main` branch, so a plugin shows in Browse after the change is merged.

To try a list before it's pushed, start Basalt with `BASALT_PLUGIN_REGISTRY` set to the path of a local `registry.json`. Basalt then installs the files from the folders next to it.

## Obsidian plugins

Basalt can run many plugins written for Obsidian. Browse → **Obsidian** lists Obsidian's community plugins, most downloaded first. You can also copy an Obsidian plugin folder (`manifest.json`, `main.js` and maybe `styles.css`) into `.basalt/plugins` and click **Reload**.

### How they run

An Obsidian plugin runs in the same sandbox as other Basalt plugins: a frame with no internet, no Node.js and no access to the disk. Before the plugin, Basalt loads its own copy of Obsidian's plugin API ([`apps/desktop/src/main/obsidian/shim.js`](../apps/desktop/src/main/obsidian/shim.js)), written from Obsidian's public API documentation. The copy asks Basalt for everything by message. Obsidian lets every plugin read and change all notes, so Basalt asks you for both when you turn one on.

What works:

- The plugin lifecycle, `loadData` and `saveData` (kept in `.basalt/plugins/<id>/data.json`), and settings tabs (Installed → **Options**).
- Commands (in the command palette), including editor commands, and ribbon icons (as commands).
- Status bar items (in Basalt's status bar), notices, dialogs (`Modal`, `SuggestModal`, `FuzzySuggestModal`), and menus inside its settings and views.
- Views (`ItemView`) in the right sidebar.
- The vault (read, create, change, rename, trash), the metadata cache (frontmatter, headings, links, tags, backlinks), `FileManager.processFrontMatter`, and workspace events such as `file-open`.
- The editor: reading and changing the open note and its selection.
- Helpers such as `moment` (English), `parseYaml`, `normalizePath`, `setIcon` (Lucide icons) and `MarkdownRenderer`.

What doesn't work yet:

- Editor extensions (CodeMirror), Markdown post-processors and code block processors, and suggestions while typing.
- Items in file and editor menus, `obsidian://` links and other file types.
- Internet access (`requestUrl`, `fetch`) and Node.js or Electron (`fs`, `child_process`, …). Plugins see `Platform.isDesktopApp` as false.
- Changes to Obsidian's own window (its ribbon, title bar, tabs and CSS classes), Obsidian's own commands and other plugins' commands.

Before you turn a plugin on, Installed says how well it should work, from a quick look at its code. After it starts, Basalt adds what the plugin tried to use that Basalt doesn't have.

### Where they come from

Basalt never copies or stores Obsidian plugins anywhere else. When you install one, Basalt reads the plugin's version from `manifest.json` in the author's GitHub repository, then downloads `manifest.json`, `main.js` and `styles.css` from that GitHub release, the same way Obsidian does. Each plugin keeps its own license. Basalt checks:

- that every download comes from GitHub,
- that each file matches the SHA-256 checksum GitHub publishes for the release (newer releases have one), and refuses a file that doesn't,
- that the manifest names the same plugin and version.

When GitHub publishes no checksums for a release, Basalt still installs it, records the files' SHA-256 in `.basalt-source.json`, and says so under Installed. A Basalt plugin with the same id is never replaced. Obsidian plugin ids must be lowercase letters, digits and dashes to install in Basalt (a few in the list aren't).

For tests, set `BASALT_OBSIDIAN_LIST` to a local copy of `community-plugins.json`. [`examples/obsidian-plugins/basalt-obsidian-sample`](../examples/obsidian-plugins/basalt-obsidian-sample) is a small Obsidian-style plugin that the end-to-end tests run.

