// A small plugin written the way Obsidian community plugins are (CommonJS, require("obsidian")),
// so Basalt's tests can check that the Obsidian plugin API works. MIT license, like Basalt.
'use strict';
const obsidian = require('obsidian');
const { Plugin, PluginSettingTab, Setting, Notice, Modal, SuggestModal, ItemView, MarkdownView, moment } = obsidian;

const VIEW = 'basalt-sample-view';
const DEFAULTS = { greeting: 'Hello', count: 0, loud: false, style: 'plain' };

class NotePicker extends SuggestModal {
  constructor(app, onPick) {
    super(app);
    this.onPick = onPick;
    this.setPlaceholder('Pick a note');
  }
  getSuggestions(query) {
    return this.app.vault.getMarkdownFiles().filter((f) => f.path.toLowerCase().includes(query.toLowerCase()));
  }
  renderSuggestion(file, el) {
    el.createEl('div', { text: file.basename });
    el.createEl('small', { text: file.path });
  }
  onChooseSuggestion(file) {
    this.onPick(file);
  }
}

class HelloModal extends Modal {
  constructor(app, text) {
    super(app);
    this.text = text;
  }
  onOpen() {
    this.setTitle('Sample dialog');
    this.contentEl.createEl('p', { text: this.text, cls: 'sample-modal-text' });
    new Setting(this.contentEl).addButton((b) => b.setButtonText('Close').setCta().onClick(() => this.close()));
  }
  onClose() {
    this.contentEl.empty();
  }
}

class SampleView extends ItemView {
  getViewType() {
    return VIEW;
  }
  getDisplayText() {
    return 'Sample view';
  }
  getIcon() {
    return 'star';
  }
  async onOpen() {
    this.render();
    this.registerEvent(this.app.vault.on('modify', () => this.render()));
  }
  render() {
    this.contentEl.empty();
    const files = this.app.vault.getMarkdownFiles();
    this.contentEl.createEl('h4', { text: `${files.length} notes` });
    const list = this.contentEl.createEl('ul', { cls: 'sample-view-list' });
    for (const f of files) list.createEl('li', { text: f.basename });
  }
}

class SampleSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName('Greeting').setDesc('The word the plugin says.').addText((t) =>
      t.setValue(this.plugin.settings.greeting).onChange(async (v) => {
        this.plugin.settings.greeting = v;
        await this.plugin.saveSettings();
      }),
    );
    new Setting(containerEl).setName('Loud').addToggle((t) =>
      t.setValue(this.plugin.settings.loud).onChange(async (v) => {
        this.plugin.settings.loud = v;
        await this.plugin.saveSettings();
      }),
    );
    new Setting(containerEl).setName('Style').addDropdown((d) =>
      d.addOptions({ plain: 'Plain', bold: 'Bold' }).setValue(this.plugin.settings.style).onChange(async (v) => {
        this.plugin.settings.style = v;
        await this.plugin.saveSettings();
      }),
    );
  }
}

module.exports = class SamplePlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.addSettingTab(new SampleSettings(this.app, this));
    this.registerView(VIEW, (leaf) => new SampleView(leaf));
    this.status = this.addStatusBarItem();
    this.status.setText('sample ready');
    this.addRibbonIcon('star', 'Open sample view', () => this.openView());

    this.addCommand({ id: 'say-hello', name: 'Say hello', callback: () => new Notice(this.word()) });
    this.addCommand({
      id: 'insert-date',
      name: 'Insert date',
      editorCallback: (editor) => editor.replaceSelection(moment('2026-12-12').format('dddd, D MMMM YYYY')),
    });
    this.addCommand({
      id: 'upper-line',
      name: 'Make line upper case',
      editorCheckCallback: (checking, editor) => {
        const line = editor.getLine(editor.getCursor().line);
        if (!line.trim()) return false;
        if (!checking) editor.setLine(editor.getCursor().line, line.toUpperCase());
        return true;
      },
    });
    this.addCommand({ id: 'open-dialog', name: 'Open dialog', callback: () => new HelloModal(this.app, this.word()).open() });
    this.addCommand({ id: 'open-view', name: 'Open view', callback: () => this.openView() });
    this.addCommand({
      id: 'pick-note',
      name: 'Pick a note',
      callback: () => new NotePicker(this.app, (f) => this.app.workspace.getLeaf(false).openFile(f)).open(),
    });
    this.addCommand({
      id: 'note-info',
      name: 'Describe this note',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) {
          const cache = this.app.metadataCache.getFileCache(file);
          const tags = obsidian.getAllTags(cache) || [];
          const links = (cache && cache.links ? cache.links.length : 0);
          new Notice(`${file.basename}: ${links} links, tags ${tags.join(' ')}`);
        }
        return true;
      },
    });
    this.addCommand({
      id: 'make-summary',
      name: 'Write a summary note',
      callback: async () => {
        const lines = [];
        for (const f of this.app.vault.getMarkdownFiles()) {
          const c = this.app.metadataCache.getFileCache(f);
          lines.push(`- [[${f.basename}]]: ${(c && c.headings ? c.headings.length : 0)} headings`);
        }
        const path = 'Sample summary.md';
        const existing = this.app.vault.getAbstractFileByPath(path);
        if (existing) await this.app.vault.modify(existing, lines.join('\n'));
        else await this.app.vault.create(path, lines.join('\n'));
        this.settings.count += 1;
        await this.saveSettings();
        new Notice('Summary written');
      },
    });
    this.addCommand({
      id: 'stamp',
      name: 'Stamp frontmatter',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) this.app.fileManager.processFrontMatter(file, (fm) => (fm.stamped = true));
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on('file-open', (file) => this.status.setText(file ? `sample: ${file.basename}` : 'sample ready')));
  }
  onunload() {}
  word() {
    const w = `${this.settings.greeting} from the sample`;
    return this.settings.loud ? w.toUpperCase() : w;
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
  async openView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
};
