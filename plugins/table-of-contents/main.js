// Command: "Table of contents: Insert table of contents". Builds a nested list of links to the
// open note's headings (## and lower; the # title is left out) and inserts it at the cursor.
basalt.commands.add({ id: 'insert', name: 'Insert table of contents' }, async () => {
  const note = await basalt.notes.active();
  if (!note) return basalt.ui.toast('Open a note first.', 'danger');
  const body = note.text.replace(/^---\n[\s\S]*?\n---\n/, '');
  const headings = [];
  let inCode = false;
  for (const line of body.split('\n')) {
    if (/^```/.test(line)) inCode = !inCode;
    const m = !inCode && /^(#{2,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) headings.push({ depth: m[1].length, text: m[2] });
  }
  if (!headings.length) return basalt.ui.toast('This note has no headings below the title.', 'danger');
  const top = Math.min(...headings.map((h) => h.depth));
  const title = note.title.replace(/[[\]|#^]/g, '');
  const lines = headings.map((h) => `${'  '.repeat(h.depth - top)}- [[${title}#${h.text.replace(/[[\]|#^]/g, '')}|${h.text}]]`);
  await basalt.editor.insert(`${lines.join('\n')}\n`);
  await basalt.ui.toast(`Added ${headings.length} heading${headings.length === 1 ? '' : 's'}`, 'success');
});
