// The panel does the work; this background script only counts open tasks for the status bar.
async function count() {
  const notes = (await basalt.notes.list()).sort((a, b) => b.mtime - a.mtime).slice(0, 300);
  let open = 0;
  for (const n of notes) {
    const text = await basalt.notes.read(n.path);
    open += (text.match(/^\s*[-*+] \[ \] /gm) || []).length;
  }
  await basalt.ui.status(open ? `${open} open task${open === 1 ? '' : 's'}` : '');
}
count();
setInterval(count, 60000);
