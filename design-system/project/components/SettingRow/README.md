# SettingRow

One setting: a label and a one-line description on the left, its control on the right. Rows live inside a `SettingsGroup` (also exported), which hangs its `heading` title and optional description in a left column (`label-column`, 200px) under a `line-strong` hairline, with its rows to the right. There is no card: rows are separated by a `line` rule and `space-5` of air. Below 640px of container width the title stacks above the rows.

- `SettingRow` props: `label`, `description` (text or nodes; wrap paths in `<code>`), `badge` (a stone Tag such as "beta"), `tone="danger"` (ember label, for destructive rows: put them last in their group), `disabled`, `children` (exactly one control: `Toggle`, `Select`, or a `Button` size `sm`).
- The row names its control: a single child without its own `aria-label` gets `aria-labelledby` pointing at the row label.
- `SettingsGroup` props: `title`, `description`, `children` (SettingRows).
- Labels say what the setting is, not what the switch does ("Spellcheck", not "Enable spellcheck"). Descriptions say what changes, in one sentence. A setting's effect is immediate: there is no Save button on settings pages.
