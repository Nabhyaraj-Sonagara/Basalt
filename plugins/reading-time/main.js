// Status bar: "4 min read · 812 words" for the open note. `basalt` is the plugin SDK (docs/plugins.md).
const WORDS_PER_MINUTE = 230;

async function refresh() {
  const note = await basalt.notes.active();
  if (!note) return basalt.ui.status('');
  // Leave out front matter and code blocks: nobody reads them as prose.
  const prose = note.text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/```[\s\S]*?```/g, '');
  const words = (prose.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
  const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  await basalt.ui.status(words ? `${minutes} min read · ${words.toLocaleString()} words` : '');
}

basalt.on('note-open', refresh);
setInterval(refresh, 4000);
refresh();
