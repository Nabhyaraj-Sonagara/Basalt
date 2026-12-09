# Flashcards and spaced repetition: Anki feature inventory and Basalt plan (clean-room)

This inventory covers Anki's features and how each would work in Basalt. The goal is Anki-class spaced repetition built on Basalt's own model: plain Markdown files, hives, sync, agents and plugins.

## Method and sources

Anki is open source under **AGPL-3.0**, and Basalt does not ship under the AGPL. That rules out copying, translating or closely paraphrasing Anki's code. For the same reason, Anki's binaries were not reverse-engineered. The REA toolchain was not used on Anki: everything needed is publicly documented, and code-level evidence would only add copying risk.

Sources:
1. **The Anki Manual** (docs.ankiweb.net), read in December 2026. Pages:
   - getting-started, studying, deck-options, filtered-decks, leeches
   - editing, templates/{intro, fields, generation, styling}
   - searching, browsing, stats, syncing
   - importing/{intro, text-files}, exporting
   - media, math, sync-server, profiles, backups, addons

   These describe behaviour, not code.
2. **FSRS**, the open scheduling algorithm Anki uses. It is published by the open-spaced-repetition project. Basalt can depend on the **`ts-fsrs`** package (MIT).
   - Use the 5.x line (5.4.2), which supports Node ≥ 20.
   - 6.x needs Node ≥ 24, and the CLI supports Node ≥ 22.12.
3. **File formats, for interoperability only**: `.apkg`, `.colpkg` and Anki's CSV headers.
   - The manual documents the CSV headers and the revlog columns.
   - The `.apkg` internals need a public, non-code format description. This is **not verified yet**; see Unknowns.

Each row below is either a documented behaviour or Basalt's design. Items the manual didn't cover are listed under Unknowns, not guessed.

## How Anki works (the model in one page)

- **Notes, cards, decks**
  - A *note* is a set of named fields. Its *note type* has one or more *card types* (templates), so one note yields one card per template whose front renders non-empty.
  - Cloze note types instead yield one card per cloze number `c1`, `c2` and so on.
  - Cards live in *decks*, a tree built with `::`. Note types and notes are collection-wide; the deck is chosen per card.
- **Card states**
  - New, then Learning, then Review; a lapse sends a Review card to Relearning.
  - A Review card is Young below a 21-day interval and Mature from 21 days.
  - Cards can also be suspended or buried.
- **Answering**
  - Again, Hard, Good, Easy (keys 1 to 4; Space or Enter means Good).
  - Learning and relearning *steps* (for example `1m 10m`) handle intra-day repetition. After the last step a card graduates with the graduating interval, or the easy interval if answered Easy.
  - Review intervals come from **FSRS**, the default and recommended scheduler, or from legacy **SM-2**.
    - FSRS uses desired retention, 90% by default, and per-preset parameters that an optimizer fits to the review history.
    - SM-2 uses starting ease 2.50, easy bonus 1.30, interval modifier 1.00, hard interval 1.20, new interval 0.00, minimum interval 1 day, and maximum interval 100 years.
  - Fuzz spreads review due dates. The next day starts at a configurable hour.
- **Daily limits and order**
  - Daily limits: new cards per day and maximum reviews per day.
  - Limits apply per subdeck and are capped by the deck being studied. The scope can be "Preset", "This deck" or "Today only".
  - Gather and sort orders decide which cards appear. New, review and interday-learning cards can be mixed, shown before, or shown after reviews.
  - Siblings (cards from the same note) can be buried until tomorrow.
- **Presets**: groups of deck options shared by decks. Changes are not retroactive.
- **Filtered decks** pull cards matching a search into a temporary deck, with an optional second filter.
  - With rescheduling on, answers count.
  - With rescheduling off, it is a preview mode with fixed delays.
  - *Custom Study* is a set of preset filtered decks.
- **Leeches**: after 8 lapses (default) a card is tagged `leech` and optionally suspended. Warnings repeat every half threshold.
- **The review log (revlog)** is the source of truth for history:
  - one row per answer: time, card, rating 1 to 4, interval, last interval, ease, time taken, and type (learn, review, relearn, cram or manual);
  - sync merges reviews from both devices, and the card takes the state of the latest answer.

## Where it fits in Basalt

Three Basalt facts shape the design:

1. **Files are the source of truth.** A hive is plain Markdown, and `.basalt/` holds app state.
   - Block ids `^id` are already parsed (`packages/core/src/parse.ts`).
   - Frontmatter properties, tags, search and the query engine already exist.
2. **Sync is per-file with conflict copies** (`packages/sync/src/engine.ts`).
   - If two devices change the same file, one copy is kept beside it as "Name (conflict …)".
   - `.basalt/index`, `snapshots`, `trash`, `workspace.json` and `sync` are not synced (`packages/sync/src/fs.ts`).
3. **Agents and plugins are first-class.** Basalt has MCP tools (`packages/cli/src/mcp.ts`), a CLI, the AI layer (`packages/ai`) and the plugin SDK (`docs/plugins.md`).

### Design decisions

| Decision | Choice | Why |
|---|---|---|
| Where cards live | **Inside ordinary notes**, as Markdown | Cards stay next to the ideas they test, so links, search, agents and other Markdown apps keep working |
| Card identity | Basalt adds a block id `^c-xxxxxx` to a card's line when it is first scheduled. Cloze cards add `/c2` and reversed cards add `/r`. Until then, a content hash matches the card | Survives edits, moves and renames, using syntax Basalt already parses |
| Scheduling state | **Not written into notes.** It is derived by replaying a review log | No clutter in notes, and no sync conflicts on every review |
| Review log | Append-only JSON Lines **per device per month**: `.basalt/review/log/<deviceId>/<yyyy-mm>.jsonl`. Manual actions are logged too: suspend, bury, flag, set due, reset, reposition | Each device writes only its own files, so per-file sync never conflicts. Merging means reading every file, which matches Anki's documented "both reviews kept, latest answer wins" |
| Card state cache | `.basalt/index/review-state.json`, already excluded from sync and rebuilt on demand | Fast startup. FSRS replay is deterministic, because ts-fsrs seeds fuzz by card |
| Device id | Stored in the app's user data, not the hive | It must differ per device |
| Decks | Default: the note's folder path. Override with frontmatter `deck: Languages/French`. `/` plays the role of Anki's `::` | Works with no setup; Anki's tree maps 1:1 |
| Presets | `.basalt/review/presets.json`, with deck-to-preset assignments | Changes are rare, so a conflict copy is acceptable |
| Scheduler | `ts-fsrs@5` (MIT) as the default. SM-2 as a later option for imported decks | FSRS is Anki's recommended scheduler, and SM-2 is a published algorithm |
| Rendering | The existing `renderNoteHtml`: Markdown, KaTeX, Mermaid, images and wikilinks | Cards get everything notes have, plus a "see in context" link |

### Card syntax (Markdown, all optional)

| Syntax | Cards | Notes |
|---|---|---|
| `Question :: Answer` | 1 (basic) | Single line |
| `Question ::: Answer` | 2 (basic and reversed) | |
| `Question` + line `?` + multi-line answer | 1 | Multi-line basic; `??` makes it reversed |
| `Canberra is the capital of {{c1::Australia::country}}` | 1 per cloze number | **Anki's own cloze syntax**, including hints, `{{c1,2::…}}` and nesting, so `.apkg` round-trips are lossless |
| `==highlight==` in a note tagged `#cards/cloze` | 1 per highlight | Optional shortcut |
| A whole note with `cardtype: Vocab` and properties as fields | Per the card type's templates | Anki's note types; see Templates |
| `![[diagram.png]]` + an ```` ```occlusion ```` block with shapes | 1 per shape or group | Image Occlusion: "Hide All, Guess One" and "Hide One, Guess One" |

Cards are found in notes tagged `#cards`, in any note with `cards: true`, or everywhere, depending on a setting. The `::` syntax is not otherwise meaningful in Markdown, so false positives are rare.

## Feature inventory

Status: **R1** = first release · **R2** · **R3** · **R4** = later · **–** = not planned (with the reason). **done** = shipped.

### Studying
| Anki capability | Basalt | Status |
|---|---|---|
| Deck list with New, Learn and Due counts per deck and subdeck | **Flashcards** tab (`ViewKind 'review'`), with the deck tree from folders or `deck:` | R1 · done |
| Deck overview, then study, then congratulations | Same flow | R1 · done |
| Question, then Show answer, then Again, Hard, Good or Easy, with the next interval on each button | Same. Keys 1–4; Space means Good | R1 · done |
| Learning and relearning steps, graduating and easy interval | Per preset. FSRS sets the graduating and easy intervals | R1 · done; per preset R2 · done |
| FSRS: desired retention, parameters, fuzz | ts-fsrs, default parameters; fitted per preset by the optimizer since R4 | R1 · done |
| Day rollover hour; learn-ahead limit (20 min) | Settings | R1 · done |
| Undo the last answer | Writes a compensating log entry | R1 · done |
| Edit during review | Opens the source note at the card's line in a new tab | R1 · done |
| Bury card, bury note; suspend card, suspend note | Logged actions. While studying, `-` buries the card and `=` its whole note; `@` suspends the card and `!` its whole note | R1 · done; whole note R3 · done |
| Daily limits: new per day, max reviews per day, limit scopes, "limits start from top", "new cards ignore review limit" | Per preset, chosen per deck in **Deck options**; subdecks inherit their parent's preset | R2 · done |
| Display order: gather order, sort order, new/review mix, interday learning order, review sort order | Per preset | R2 · done |
| Bury siblings: new, review, interday learning | Per preset; undo brings the siblings back too | R2 · done |
| Flags 1–7, mark note | Flags 1–6 logged (Red, Orange, Green, Blue, Pink, Turquoise; Anki's purple is left out because the design forbids purple), `Ctrl/⌘+1–6`; `*` adds the `#marked` tag | R2 · done |
| Card info: position, interval, ease or stability, history | **Card info** panel in the right sidebar (`I` while studying) | R2 · done |
| Set due date (`60-90`, `!`), reset/forget (keep or reset position and counts), reposition | Logged actions, from the cards browser | R2 · done |
| Leech threshold and action (tag and suspend) | Adds the `#leech` tag to the note | R2 · done |
| Timers: max answer seconds, on-screen timer | Logged `ms`, capped per preset | R2 · done |
| Auto-advance: question and answer seconds | R4 · done (Shift+A; bury, Again, Hard or Good at the end) |
| Type-in answer (`{{type:Field}}`, with `nc` and `ci`) and the diff display | In card types: an input on the front, and a character diff (typeGood, typeBad, typeMissed) on the back. Enter shows the answer | R3 · done |
| Audio: autoplay, replay, skip question on replay | `![[file.mp3]]` embeds and `[sound:…]`. Per preset: play automatically, and replay the question with the answer; `R` replays | R3 · done |
| Text-to-speech (`{{tts lang:Field}}`) | Web Speech API in Chromium. Linux needs speech-dispatcher | R3 · done |
| SM-2 scheduler and its parameters | Per preset, written from the manual's description; memory state still follows FSRS so switching back is seamless | R4 · done |
| FSRS optimizer, health check, "ignore reviews before", historical retention | Our own TypeScript optimizer (see Unknowns 2). **Evaluate** reports log loss and RMSE in place of a separate health check. Historical retention isn't needed: cards whose first review is missing are left out of fitting | R4 · done |
| FSRS simulator | In deck options and `basalt cards simulate`, from the deck's current cards and habits learnt from the log | R4 · done |
| Easy days (per-weekday load), load balancer | Load is rebuilt during replay, so every device picks the same day | R4 · done |
| Custom scheduling via JavaScript | A plugin hook, `basalt.cards.onSchedule(fn)`; the chosen due date is logged with the review | R4 · done |

### Filtered decks and custom study
| Anki capability | Basalt | Status |
|---|---|---|
| Filtered deck: search, limit, order, second filter | **Study sessions**: a saved search with a limit, order and optional second search | R2 · done |
| Reschedule on or off (preview mode with Again, Hard and Good delays) | Same; preview answers are not logged | R2 · done |
| Rebuild, empty, delete; cards return to their home deck | Virtual: sessions never move cards, so emptying a session is a no-op | R2 · done |
| Custom study: extra new or review cards today, review forgotten, review ahead, preview new, by state or tag | **Custom study** dialog over the session builder | R2 · done |

### Notes, templates and the editor
| Anki capability | Basalt | Status |
|---|---|---|
| Basic, reversed, optional reversed, cloze | Markdown syntax above; the built-in card types Basic, Basic (and reversed card), Basic (optional reversed card), Basic (type in the answer) and Cloze | R1 · done; optional reversed R3 · done |
| Duplicate check on the first field | A wavy underline on the card line in the editor; hovering names the other card | R3 · done |
| Note types with fields, templates and CSS | **Card types**: `Card types/<Name>.md` with `## Front`, `## Back` and `## Styling` sections. Fields come from the note's properties or `## Field` headings | R3 · done |
| Template syntax: `{{Field}}`, `{{FrontSide}}`, `{{#F}}`/`{{^F}}`, `text:`, `hint:`, `type:`, `cloze:`, special fields (`Tags`, `Deck`, `Subdeck`, `Card`, `Type`, `CardFlag`) | A small Mustache-style renderer written from the manual's description, with `tts` too. Card CSS is scoped to the card with `@scope` | R3 · done |
| Card generation rule: front must be non-empty; "Empty Cards" tool | Same rule. The **Empty cards** tool lists studied cards a note no longer makes; their history is kept in case the field is filled again | R3 · done |
| Sticky fields; add-cards dialog | An **Add card** dialog that appends to a chosen note, with pinned fields | R4 · done |
| `.card`, `.nightMode` and platform classes | The `.card` wrapper; the theme maps to `nightMode` | R3 · done |
| Image Occlusion editor (rectangle, ellipse, polygon, groups) | An ` ```occlusion ` block in the note (YAML: image, mode, shapes) and an editor to draw rectangles, ellipses and polygons, with groups and labels. Hide all or hide one | R3 · done |
| Furigana, kana, kanji filters | | R4 · done |

### Browse and search
| Anki capability | Basalt | Status |
|---|---|---|
| Card browser: cards or notes mode, columns, sort, row colours | **Cards** tab: sortable columns, multi-select, flag and suspended row styles (cards mode only) | R2 · done |
| Search: `deck:`, `tag:`, `card:`, `note:`, `is:due/new/learn/review/suspended/buried`, `flag:N`, `prop:ivl/due/reps/lapses/ease/s/d/r`, `rated:N[:ease]`, `added:N`, `introduced:N`, `edited:N` | New operators added to Basalt's search language (`packages/core/src/search.ts`), which already has `tag:`, `path:`, regex, `and`/`or`/`-` and properties. Card searches add `deck:`, `card:`, `note:` (the card type), `is:`, `flag:`, `prop:` (ivl, due, reps, lapses, s, d, r, pos), `rated:`, `added:`, `introduced:` and `edited:` | R2 · done; `note:`, `edited:` R3 · done |
| Bulk actions: change deck, tags, suspend, flag, set due, reset, reposition, delete | Selection actions (deleting stays an edit in the note) | R2 · done |
| Find and replace (with regex), find duplicates | **Tools** in the cards browser: find and replace in card text (never ids or field names), with regex and match case, previewed first; find duplicates | R3 · done |
| Saved searches in the sidebar | Already exist | — |

### Statistics
| Anki capability | Basalt | Status |
|---|---|---|
| Today: reviews, Again count, correct %, learn/review/relearn/filtered counts | **Statistics** tab, computed from the log | R2 · done |
| Future due, calendar heatmap, reviews by day/week/month, card counts, review time | Hand-drawn SVG charts with tooltips and a table view; the heatmap is hex cells | R2 · done |
| Intervals; ease, or for FSRS: stability, difficulty, retrievability | | R2 · done |
| Hourly breakdown, answer buttons, true retention table | R4 · done |
| Deck, collection or search scope; 12 months, all, or deck life | Deck, collection or a card search; month, quarter, year or all | R2 · done; search scope in the tab R3 · done |
| Save PDF | Print to PDF (Electron) | R4 · done |

### Import, export and interop
| Anki capability | Basalt | Status |
|---|---|---|
| CSV/TSV import with `#separator`, `#html`, `#columns`, `#notetype`, `#deck`, `#tags` and the `… column` headers; duplicate handling | Simple cards become card lines; other note types become a note each with a card type. Rows already in the deck are left out unless kept | R3 · done |
| `.apkg` import, **keeping scheduling and media** | Legacy packages (`collection.anki2`/`anki21`, written when "Support older Anki versions" is ticked); the newer `anki21b` gets a clear message. Notes become Markdown; revlog rows become log entries in an `import-…` device folder, so FSRS state carries over. Media goes to `Attachments/Anki` | R3 · done |
| `.colpkg` import | Read like a deck, into the same folder | R3 · done |
| `.apkg` export (with or without scheduling and media) | Card lines as Basic, reversed and Cloze notes; card types as their own note types. With or without scheduling; media goes along. Image occlusion cards are left out | R3 · done |
| MathJax `\( \)` / `\[ \]`, LaTeX `[$]…[/$]` | MathJax becomes KaTeX `$…$` on import, and back on export. LaTeX `[$]…[/$]` stays as text | R3 · done (MathJax) |
| Check media (unused, missing) | Lists missing pictures and sounds in card notes, and files in `Attachments/Anki` no note uses (which can be moved to the trash) | R3 · done |
| Mnemosyne import | `.cards` (Mnemosyne 2) and XML (1.x); format facts only, from its LGPL source | R4 · done |
| Sync | **Basalt's own end-to-end encrypted sync.** The per-device logs make it conflict-free | R1 · done |
| AnkiWeb sync | – AnkiWeb is a private service. Use `.apkg` export instead | – |
| Self-hosted sync server | Basalt's sync server already exists (`apps/sync-server`) | — |
| Profiles | Hives are the equivalent | — |
| Automatic backups | Snapshots exist; the logs are append-only and synced, so every device holds a copy. A monthly zip of `.basalt/review/` in `.basalt/review-backups/` (kept 12 months, not synced) | R3 · done |
| Python add-ons | – Not compatible. The plugin SDK has `basalt.cards.list/due/stats/add` and a `card-answered` event | R3 (SDK) · done |

### Beyond Anki (what Basalt adds)
| Capability | Status |
|---|---|
| **Generate cards from a note or selection with AI**, previewed before insertion. Reuses the illustrate dialog flow and the providers in `packages/ai` | R2 · done |
| **MCP tools**: `cards_due`, `review_stats`, `create_cards`, `card_history`, so agents can author cards and coach. Reviews stay with the human | R2 · done |
| **CLI**: `basalt cards due`, `basalt cards stats`, `basalt review` (study in the terminal), `basalt cards import deck.apkg` | R2 · done; import and export R3 · done |
| "Why did I get this wrong?" Opens the card's source note and its backlinks | R1 · done for the note; the note's backlinks show in the right sidebar once it is open |
| Cards from mind maps (each branch is a card) and from tasks | R4 · done (branches with children; task lines that contain `::` were already cards) |

## Plan

**R1 · Study loop (core value)**
- `packages/core/src/cards.ts`:
  - parse `::`, `:::`, `?` and cloze into `CardRecord { id, notePath, line, kind, front, back, deck }`;
  - index cards alongside notes; assign block ids.
- `packages/core/src/review/`:
  - log types and the per-device JSONL reader and writer;
  - replay into card state with ts-fsrs;
  - a queue builder: learning first, then reviews, then new, with simple per-deck limits.
- Desktop:
  - a Review tab with the deck list, study screen, keys, undo, bury and suspend, and edit-in-context;
  - a `Study flashcards` command.
- Tests:
  - unit tests for the parser, replay determinism and queue order;
  - **two-device sync e2e**: review on A and B, sync, and expect both histories with no conflict copies.

**R2 · Anki-grade control**
- Presets: limits, steps, order, burying, leeches.
- Flags, card info, set due, reset and reposition.
- Search operators, the cards browser and study sessions (filtered decks and custom study).
- The stats tab.
- AI card generation, MCP tools and CLI `cards`.

**R3 · Interop and authoring** (done)
- Import and export: `.apkg`, `.colpkg` and CSV, in the app and `basalt cards import|export`.
- Card types and templates, type-in answer, audio and TTS.
- Image occlusion, find and replace, find duplicates, check media and empty cards.
- Plugin SDK for cards.
- Moved to R4: auto-advance, sticky fields, the hourly and answer-button charts, Save PDF.

**R4 · Scheduler depth**
- SM-2.
- FSRS optimizer and simulator.
- Easy days and the load balancer.
- Auto-advance and furigana.
- Sticky fields and an Add card dialog; hourly and answer-button charts; Save PDF.

## Unknowns (to resolve before the release that needs them)

1. **`.apkg` internals (R3) — resolved.**
   - The legacy layout is described by genanki (MIT) and the AnkiDroid wiki's "Database Structure" page; only format facts were used, no code. Basalt reads and writes it with `node:sqlite` (Node ≥ 22.13, and Electron 45) and `fflate`.
   - The newer `collection.anki21b` (zstd and protobuf) has no clean public description, so it isn't read; the importer asks for an export with "Support older Anki versions" ticked.
   - Still to do: check an import against a deck exported by a current Anki. The tests round-trip through Basalt's own exporter and hand-built collections.
2. **FSRS optimizer licence and packaging (R4) — resolved.**
   - `@open-spaced-repetition/binding` is MIT, but it ships a native or WASI build per platform, which would add a native module to every package and a WebAssembly runtime to the CLI.
   - Basalt has its own optimizer in TypeScript (`packages/core/src/fsrs-tools.ts`): it fits the 21 FSRS-6 parameters with Adam on log loss, using finite-difference gradients on batches of review sequences, and uses `ts-fsrs` (MIT) for the memory model itself. The first four parameters (initial stability per rating) are fitted first from first-review outcomes. New parameters are saved only when they predict better than the current ones.
3. **`ts-fsrs` 6.x.** It needs Node ≥ 24. Stay on 5.x until the CLI's engine floor moves.
4. **Defaults the pages didn't state.**
   - Default learning steps, graduating interval, easy interval and leech threshold option names.
   - Use FSRS-recommended values and document them as Basalt's own.
5. **Linux text-to-speech.** Chromium's `speechSynthesis` on Linux depends on speech-dispatcher; test it.
6. **Card id writes — decided.** Ids are written at the first review (`^c-…` at the end of the line, after an occlusion block, or `card-id:` in a card type note's properties).
