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
