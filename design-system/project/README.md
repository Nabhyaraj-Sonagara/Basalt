Basalt is a note-taking app for people who keep a hive of linked Markdown notes. Obsidian and basalt are the same lava: obsidian cools in an instant into black glass — sharp, glossy, brittle. Basalt cools slowly and splits into orderly hexagonal columns that hold up a coastline. Everything in this system leans on that difference: **matte, not glossy; structured, not shattered; warm, not violet.** The hexagon (the column, the honeycomb cell) is the system's primary shape, and honey on stone is its palette.

## Positioning and voice

- The jab lives in the name, the material and the details — never in the product UI. Never name a competitor in interface copy, docs or error messages.
- Speak plainly and warmly, like a well-organised friend. Short sentences. Sentence case everywhere: "New note", "Open comb view", "Sync conflict".
- Address the reader as "you"; Basalt never says "we" inside the app.
- Bee and stone puns are allowed once per screen at most, and only where nothing important is being said: empty states, onboarding, release notes. "Nothing in this cell yet." is fine; "Bee-gin writing!" is not.
- No emoji in UI chrome. No exclamation marks in errors. Errors say what happened and what to do: "Couldn't sync 2 notes. They're saved here; Basalt will retry when you're online."
- Product nouns: a **hive** (a folder of notes; Basalt never says "vault"), a **note**, a **link** (written `[[like this]]`), **backlinks**, **tags**, and the **comb** (Comb view, the honeycomb map that replaces a graph view). Write them lowercase in running text.

## Colour

Two themes, both first-class: **Comb** (beeswax light, the default) and **Basalt** (cooled-stone dark). Every token is defined in both; check both before shipping.

- Grounds: `surface` for the editor and page, `surface-sunken` for the sidebar, tab strip and code blocks, `surface-raised` for cards, menus and the palette, `surface-hover` for row and button hover.
- Text: `ink` for content, `ink-muted` for chrome, metadata and icons, `ink-faint` only for timestamps and counts on `surface` or `surface-raised`.
- Honey is the brand. `honey` is a **fill** — the primary button, a filled task cell, an active tag, a strong comb cell — and text on it is always `on-honey`, never white. Honey as text is `honey-text` (and its alias `link`). `honey-soft` tints selected rows, tags and tip callouts.
- `pollen` is for `==highlights==` and search hits only, with `on-honey` text.
- `stone` and `stone-light` paint columns and dark brand bands; text on `stone` is `stone-ink`.
- Status: `moss` (synced, success), `ember` (conflicts, destructive), `sky` (info, links that leave the hive), each with a `-soft` ground. Always pair a status colour with a word or an icon.
- There is no purple, violet or indigo anywhere in Basalt — not in charts, not in illustrations, not in plugin defaults.
- Every text token's usage note names the grounds it is checked on (4.5:1 in both themes); `line-strong` and `focus` hold 3:1 on every surface. `line` is decorative and never the only edge of a control.

## Type

Four families, each with one job.

- `display` — Bricolage Grotesque. Chunky and slightly irregular, like cut stone. Styles `display`, `title` (a note's H1), `heading` (H2, dialog titles). Never for body text or chrome.
- `sans` — Hanken Grotesk. All chrome: `ui`, `ui-strong`, `label` (uppercase in CSS), `caption`.
- `serif` — Literata. The words people write: `prose` (17/30) in the editor and reading view, `prose-small` in callouts, hover previews and search excerpts. Notes read like a book, not a terminal.
- `mono` — JetBrains Mono. `code` for code blocks, inline code, source mode and key caps.

Set note titles in `title`, never in bold `prose`. Keep line length in the editor to about 68 characters (max width 680px at `prose`).

## Shape: the hexagon

The hexagon is Basalt's round. Wherever another system reaches for a circle or a pill, use a hexagon.

Basalt's hexagons are worn, not cut. Obsidian breaks into razor edges; a basalt column top has been rounded by weather and feet. Every hexagon in the system — the shape tokens, comb cells, task cells, icon containers, the logo's silhouette, the app icon — rounds its corners with a radius of **a quarter of the side**. Faces, joints and creases inside a shape stay crisp; only the outside corners soften.

- Use `hex-pointy` (clip-path token, already rounded) for avatars, hive badges, icon wells and the task cell; `hex-flat` for comb cells and honeycomb patterns; `hex-chip` for tags and count badges (Basalt has no pills).
- A regular hexagon is 1.1547 × as wide as tall (flat) or as tall as wide (pointy). Don't squash hexagons to fit a box; change the box.
- Drawing a hexagon in SVG (charts, illustrations, plugin UI)? Use circular arcs at each corner with radius = side ÷ 4, as `Comb` does. Never round a hexagon until it reads as a circle, and never mix sharp and rounded hexagons on one screen.
- Rectangles stay crisp: `radius-xs` (2px) on inline code, keys and highlights; `radius-sm` (4px) on buttons, inputs, rows and tabs; `radius-md` (8px) on cards, callouts, menus and the palette. Nothing is fully rounded.
- Honeycomb patterns (tiles of `hex-flat` in `honey-soft` with a few `wax` accents on `surface`, thinning out by dropping cells, never by fading) are for empty states (`EmptyState`), onboarding and marketing. Never behind note text.
- Controls follow the same rule: the `Toggle` is a hex-ended track with a hexagonal thumb, progress is a row of hex cells filling with honey (`Toast`).
- Don't stack more than one hex motif in a single control, and don't use hexagons as bullets in prose.

## Space and layout

Basalt is roomy. A note-taking app is somewhere people sit for hours, so the chrome steps back and the page gets air.

- 4px base: `space-1` 4, `space-2` 8, `space-3` 12, `space-4` 16, `space-5` 20, `space-6` 24, `space-8` 32, `space-10` 40, `space-12` 48, `space-16` 64, `space-20` 80. Keep paddings on the scale, and when two steps both look right, take the bigger one.
- Space between groups is at least twice the space inside them. A settings group's rows are `space-5` apart; groups are `space-10` apart.
- **The breathing band.** Every page opens with empty space before its first word: `space-16` above a note's title and at the top of settings, `space-12` at the top of dialogs. Never fill it with toolbars or banners.
- **Hang from the top.** Content starts at the top of its pane and runs down; never centre it vertically (empty states excepted). Things side by side share one top line: a settings group's title and its first row, a toast's title and its actions, the columns of a dialog.
- **Labels hang in a left column.** Settings and long forms put the group title and description in a `label-column` (200px) under a `line-strong` hairline rule, with the rows to the right. Under 640px of width the title stacks above.
- **Rules, not boxes.** Separate groups with a 1px rule and space, not cards and borders. Reserve raised cards for things that float (palette, menus, previews, toasts).
- Flush left, ragged right — never justify prose or UI text, never centre-align running text outside empty states.
- Workspace grid (`layout` tokens): sidebar `sidebar-width` 272px on `surface-sunken`, editor centred on `surface` with text at `measure` (680px, about 68 characters), optional right panel `panel-width` 296px for comb and backlinks; panes divided by 1px `line`, not shadows. Controls are `control-height` 36px, tree rows `row-height` 32px, palette and menu rows `menu-row-height` 44px.

## Elevation and motion

- Basalt is matte. `shadow-sm` for raised cards and the active tab, `shadow-lg` for anything floating (palette, menus, `HoverPreview`, `Toast`). No glows, glass, blur or gradients.
- Focus: rectangles show `focus-ring` (a 2px surface gap then 2px solid `focus`). Hex-clipped controls take a 2px solid `focus` outline on their unclipped wrapper, because clip-path cuts shadows.
- Motion is unhurried and settles without bouncing: `duration-fast` for hover and press, `duration-base` for menus, palettes and a task cell filling, always `ease-settle`. Respect reduced-motion by removing transforms, not colour changes.

## Iconography

- Basalt's own set (asset group Icons): 24 grid, 1.75 stroke, round caps and joins, single ink in `currentColor`. Containers inside icons are hexagons with worn corners (radius = side ÷ 4): search's lens, task, settings' nut.
- Render 16px in tree rows and tabs, 20px in toolbars; `ink-muted` by default, `ink` on hover, `honey-text` when active, `on-honey` on honey.
- No emoji as icons. Don't mix in another icon library; draw missing icons on the same grid.

## Logo

- The mark is a plain hexagonal basalt column: three stone faces, one cross-joint and a lit top, its outer corners worn round (Logos group). It carries no honey — the stone is the brand's name, honey is its colour, and they meet only in the app icon. Use the `Logo` component for the lockup (mark + lowercase "basalt" in `display` 700).
- `basalt-app-icon.svg` is the dock, favicon and store tile: the stone column on a rounded `honey` hexagon. Never put the mark in a rounded square or a circle.
- `basalt-causeway.svg` (three columns) is illustration for splash, onboarding and empty hives; it is not the logo.
- Don't add honey, drips or colour to the column, add gloss or a glow, outline the mark, or rotate it.

## Components

`window.Basalt` (React 18): `Logo`, `Icon`, `Button`, `Kbd`, `Tag`, `Task`, `Wikilink`, `Callout`, `HexAvatar`, `SearchField`, `TreeItem`, `Tabs`, `CommandPalette`, `Comb`, `EmptyState`, `HoverPreview`, `SettingsGroup`, `SettingRow`, `Toggle`, `Select`, `Toast`, `ToastStack`. Load `tokens.css` and `components/bundle.css` first; set `data-theme="comb"` or `data-theme="basalt"` on `<html>`. The Workspace card shows them composed into the app shell.
