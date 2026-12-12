// The contract between the Electron main process and the renderer.
import type { DuplicateGroup, EmptyCard, FindReplaceRequest, FindReplaceResult, FsrsMetrics, MediaReport, OptimizeResult, SimResult } from '@basalt/core';
export type { DuplicateGroup, EmptyCard, FindReplaceRequest, FindReplaceResult, MediaReport };
import type { Backlink, FileEntry, Graph, HiveSettings, SearchResult, TreeNode, UnlinkedMention, QueryRow, NoteQuery, PropertyInfo, DeckNode, ReviewRating, StudyStep, CardInfo, CardRow, CustomStudy, FlagNumber, ReviewStats, StatsRange, StudySession } from '@basalt/core/browser';
import type { ProviderConfig, ChatMessage, SemanticHit, ProviderKind, ChatImage, IllustrationKind, FlashcardStyle } from '@basalt/ai/types-only';
export type { ChatImage, IllustrationKind, FlashcardStyle };

/** How an Anki package or CSV file is brought in. */
export interface CardsImportOptions {
  /** `lines`: simple cards as lines in one note per deck; `notes`: one note per Anki note. */
  layout: 'lines' | 'notes';
  /** Bring review history, suspensions, flags and the order of new cards. */
  scheduling: boolean;
  duplicates: 'skip' | 'keep';
  /** Folder for the imported notes. */
  folder: string;
  /** Deck for CSV rows that name none. */
  deck?: string;
}

export interface CardsImportSummary {
  notes: number;
  cards: number;
  lines: number;
  noteFiles: number;
  cardTypes: string[];
  media: number;
  reviews: number;
  skipped: number;
  warnings: string[];
  /** Decks the imported cards are in. */
  decks: string[];
}

export interface CardsExportRequest {
  format: 'apkg' | 'csv';
  /** A card search; empty for every card. */
  query: string;
  scheduling: boolean;
  /** Suggested file name, without extension. */
  name: string;
}

export interface CardsExportResult {
  path: string;
  notes: number;
  cards: number;
  media: number;
  /** Cards an Anki package can't hold (image occlusions). */
  skipped: number;
}

export interface NoteSummary {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  headings: { level: number; text: string; line: number }[];
  blocks: string[];
  mtime: number;
  wordCount: number;
  /** Frontmatter `view`, e.g. 'mindmap'. */
  view?: string;
}

export interface HiveInfo {
  root: string;
  name: string;
  settings: HiveSettings;
}

export interface HiveSnapshot {
  info: HiveInfo;
  tree: TreeNode;
  files: FileEntry[];
  notes: NoteSummary[];
}

export type HiveChange = { type: 'create' | 'modify' | 'delete'; path: string } | { type: 'rename'; path: string; oldPath: string };

export interface ProviderSettings extends Omit<ProviderConfig, 'apiKey'> {
  hasKey: boolean;
  /** Claude only: no key saved, but a Claude Console sign-in (`ant auth login`) was found. */
  signedIn?: boolean;
}

export interface ClaudeConsoleStatus {
  signedIn: boolean;
  profile: string | null;
  workspaceId: string | null;
  /** Whether the `ant` command-line tool is installed. */
  cli: boolean;
  /** The command the user runs once in a terminal to sign in. */
  loginCommand: string;
  docsUrl: string;
}

export interface AiSettings {
  providers: ProviderSettings[];
  chatProvider: string | null;
  /** Provider id used for embeddings, or 'builtin'. */
  embeddings: string;
  keychain: boolean;
  /** Why keys won't survive a restart, when there's no usable keychain. */
  keychainNote: string | null;
  claudeConsole: ClaudeConsoleStatus;
}

export interface ChatStart {
  id: string;
  providerId: string;
  messages: ChatMessage[];
  context: { notePath?: string; selection?: string; useHive: boolean };
}

export type PluginPermission = 'read' | 'write';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  permissions: PluginPermission[];
  main: string;
  panel?: string;
  /** Set for an Obsidian community plugin (run through Basalt's Obsidian API layer). */
  obsidian?: ObsidianInfo;
}

/** How likely an Obsidian plugin is to work in Basalt, from a look at its code. */
export type ObsidianSupport = 'likely' | 'partial' | 'unlikely';

export interface ObsidianInfo {
  minAppVersion?: string;
  isDesktopOnly: boolean;
  /** Has styles.css. */
  styles: boolean;
  support: ObsidianSupport;
  /** What the plugin uses that Basalt doesn't have, in words a person understands. */
  gaps: string[];
  /** Where it came from, when installed from Obsidian's plugin list. */
  source?: ObsidianSource;
}

export interface ObsidianSource {
  /** GitHub "owner/name". */
  repo: string;
  version: string;
  /** SHA-256 of each file as installed. */
  files: Record<string, string>;
  /** "github": every file matched the checksum GitHub publishes for the release. "none": GitHub published none. */
  verified: 'github' | 'none';
  installedAt: number;
}

/** A plugin in Obsidian's community plugin list. */
export interface ObsidianCatalogEntry {
  id: string;
  name: string;
  author: string;
  description: string;
  /** GitHub "owner/name". */
  repo: string;
  downloads: number;
  /** When its last release came out (ms), if known. */
  updated: number;
  /** False when its id can't be a Basalt plugin folder (capital letters, underscores, too long). */
  installable: boolean;
}

/** A plugin in the marketplace (plugins/registry.json in the Basalt repository). */
export interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  permissions: PluginPermission[];
  /** Has a right-sidebar panel. */
  panel: boolean;
  tags: string[];
  /** GitHub "owner/name" and folder that hold its source. */
  repo: string;
  path: string;
}

/** A folder in .basalt/plugins: its manifest, or why it can't load. */
export interface PluginInfo {
  folder: string;
  manifest?: PluginManifest;
  error?: string;
}

export interface FlashcardsRequest {
  /** Lets the renderer cancel the request (with cancelIllustrate). */
  id?: string;
  notePath: string;
  /** Only this part of the note. */
  selection?: string;
  count: number;
  style: FlashcardStyle;
  instructions?: string;
  providerId?: string;
}

export interface GeneratedCard {
  line: string;
  kind: 'basic' | 'reverse' | 'cloze';
  front: string;
  back: string;
}

export interface IllustrateRequest {
  /** Lets the renderer cancel the request. */
  id?: string;
  kind: IllustrationKind;
  /** Note to illustrate. */
  notePath?: string;
  /** A sketch or photo to illustrate. */
  image?: ChatImage;
  instructions?: string;
  /** Defaults to the assistant's chat model. */
  providerId?: string;
}

export type ChatEvent = { id: string; type: 'delta'; text: string } | { id: string; type: 'done'; sources: string[] } | { id: string; type: 'error'; message: string };

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported';
  /** The running version. */
  version: string;
  latest?: string;
  percent?: number;
  /** Set when the update has to be downloaded by hand (unsigned macOS builds). */
  downloadUrl?: string;
  error?: string;
}

/** A basalt:// link, with its hive resolved to a folder the user has opened before. */
export interface UriRequest {
  action: 'open' | 'new' | 'daily' | 'search';
  hivePath: string | null;
  file?: string;
  name?: string;
  content?: string;
  query?: string;
  error?: string;
}

export interface SyncStatus {
  /** Sync server address ('' until set). */
  server: string;
  email: string | null;
  signedIn: boolean;
  /** False when the OS keychain isn't available; then sign-in lasts until Basalt quits. */
  keychain: boolean;
  /** The remote hive the open hive syncs with. */
  linked: { hiveId: string; name: string; paused: boolean } | null;
  state: 'off' | 'idle' | 'syncing' | 'paused' | 'offline' | 'error';
  lastSync: number | null;
  error: string | null;
  /** Conflict copies made this session (hive paths). */
  conflicts: string[];
  /** Notes the last sync left out, usually for being over the server's size limit (hive paths). */
  skipped?: string[];
}

export type ConnectClientId = 'claude-desktop' | 'claude-code' | 'codex';

export interface ConnectStatus {
  id: ConnectClientId;
  label: string;
  /** The plan the app runs on, e.g. "Claude Pro or Max". */
  plan: string;
  installed: boolean;
  /** The open hive is set up in this app. */
  connected: boolean;
}

export interface LocalModels {
  id: 'ollama' | 'lmstudio';
  label: string;
  baseUrl: string;
  models: string[];
  embeddingModels: string[];
}

export interface AppInfo {
  version: string;
  platform: string;
  /** Set in a pop-out window: the note it shows. */
  popout: string | null;
}

export interface BasaltApi {
  app: {
    recent(): Promise<{ path: string; name: string; opened: number }[]>;
    pickFolder(): Promise<string | null>;
    openHive(path: string, opts?: { create?: boolean }): Promise<HiveSnapshot>;
    closeHive(): Promise<void>;
    sampleHivePath(): Promise<string | null>;
    openExternal(url: string): Promise<void>;
    showInFolder(path: string): Promise<void>;
    cliCommand(): Promise<string>;
    initialHive(): Promise<string | null>;
    info(): Promise<AppInfo>;
    /** Save dialog; writes `text` to the chosen file. Returns the path, or null if cancelled. */
    saveTextFile(defaultName: string, text: string): Promise<string | null>;
    /** Prints this window to a PDF (print styles decide what shows) and saves it. Null if cancelled. */
    savePdf(defaultName: string): Promise<string | null>;
    /** Open dialog for a text file (for example a theme). Returns its contents, or null if cancelled. */
    openTextFile(extensions: string[]): Promise<string | null>;
    popout(path: string): Promise<void>;
    setSpellcheck(on: boolean): Promise<void>;
    /** Shows or hides the AI actions in the right-click menu of selected text. */
    setAiMenu(on: boolean): Promise<void>;
    takePendingUri(): Promise<UriRequest | null>;
    onUri(cb: (u: UriRequest) => void): () => void;
    /** Menu bar and context-menu commands, by command id. */
    onCommand(cb: (id: string) => void): () => void;
    checkForUpdates(): Promise<UpdateStatus>;
    installUpdate(): Promise<void>;
    updateStatus(): Promise<UpdateStatus>;
    onUpdate(cb: (s: UpdateStatus) => void): () => void;
  };
  hive: {
    snapshot(): Promise<HiveSnapshot>;
    read(path: string): Promise<string>;
    readSubpath(path: string, subpath?: string): Promise<string>;
    write(path: string, text: string): Promise<void>;
    create(path: string, text?: string, template?: string): Promise<string>;
    createFolder(path: string): Promise<string>;
    rename(from: string, to: string): Promise<{ path: string; updated: string[] }>;
    merge(source: string, target: string): Promise<{ path: string; updated: string[] }>;
    trash(path: string): Promise<void>;
    toggleTask(path: string, line: number): Promise<boolean | null>;
    setProperties(path: string, changes: Record<string, unknown>): Promise<void>;
    backlinks(path: string): Promise<Backlink[]>;
    unlinked(path: string): Promise<UnlinkedMention[]>;
    search(query: string): Promise<SearchResult[]>;
    tags(): Promise<{ tag: string; count: number }[]>;
    graph(): Promise<Graph>;
    query(q: NoteQuery): Promise<QueryRow[]>;
    properties(): Promise<PropertyInfo[]>;
    dailyNote(dateIso?: string): Promise<string>;
    uniqueNote(): Promise<string>;
    templates(): Promise<string[]>;
    saveSettings(patch: Partial<HiveSettings>): Promise<HiveSettings>;
    readConfig<T>(name: string): Promise<T | null>;
    writeConfig(name: string, data: unknown): Promise<void>;
    readConfigText(name: string): Promise<string | null>;
    writeConfigText(name: string, text: string): Promise<void>;
    snippets(): Promise<{ name: string; css: string }[]>;
    snapshots(path: string): Promise<{ time: number; file: string }[]>;
    readSnapshot(path: string, file: string): Promise<string>;
    saveAttachment(name: string, data: Uint8Array): Promise<string>;
    fileUrl(path: string): string;
    onChange(cb: (changes: HiveChange[]) => void): () => void;
  };
  sync: {
    status(): Promise<SyncStatus>;
    setServer(url: string): Promise<SyncStatus>;
    signUp(email: string, password: string): Promise<SyncStatus>;
    signIn(email: string, password: string): Promise<SyncStatus>;
    signOut(): Promise<SyncStatus>;
    usage(): Promise<{ usageBytes: number; quotaBytes: number; maxFileBytes?: number } | null>;
    remoteHives(): Promise<{ id: string; name: string }[]>;
    /** Links the open hive to a remote hive, or to a new one when `remoteId` is null. */
    connect(remoteId: string | null): Promise<SyncStatus>;
    disconnect(): Promise<SyncStatus>;
    setPaused(paused: boolean): Promise<SyncStatus>;
    now(): Promise<SyncStatus>;
    onStatus(cb: (s: SyncStatus) => void): () => void;
  };
  plugins: {
    list(): Promise<PluginInfo[]>;
    /** Asks for a plugin folder and copies it into this hive; resolves with its id, or null if cancelled. */
    install(): Promise<string | null>;
    remove(id: string): Promise<void>;
    reveal(): Promise<void>;
    /** The marketplace's plugins (cached for 10 minutes unless `refresh`). */
    catalog(refresh?: boolean): Promise<CatalogEntry[]>;
    /** Downloads a marketplace plugin into this hive (checking every file's hash); resolves with its id. It starts off. */
    installFromCatalog(id: string): Promise<string>;
    /** One page of Obsidian's community plugin list, most downloaded first ("" searches all). */
    obsidianCatalog(query: string, offset: number, limit: number, refresh?: boolean): Promise<{ total: number; entries: ObsidianCatalogEntry[] }>;
    /** Downloads an Obsidian plugin from its author's GitHub release into this hive; resolves with its id. It starts off. */
    installObsidian(id: string): Promise<string>;
  };
  connect: {
    status(): Promise<ConnectStatus[]>;
    /** Sets the open hive up in an AI app; resolves with what to do next (e.g. restart the app). */
    add(id: ConnectClientId): Promise<string>;
    remove(id: ConnectClientId): Promise<void>;
    /** The command other MCP clients can use to start Basalt for the open hive. */
    launchCommand(): Promise<{ command: string; args: string[] }>;
  };
  review: {
    /** The deck tree with New / Learn / Due counts for today. */
    decks(): Promise<DeckNode[]>;
    /** The next card to study in a deck (`''` for every deck). `skip` leaves cards out for now. */
    next(deck: string, skip?: string[]): Promise<StudyStep>;
    /** Records an answer and resolves with the card's (now stable) id. `due` overrides the scheduled time. */
    answer(id: string, rating: ReviewRating, ms?: number, due?: number): Promise<string>;
    /** Undoes the last answer or action; resolves with the card it applied to. */
    undo(): Promise<string | null>;
    /** Every card made from the same note as this one. */
    noteCards(id: string): Promise<string[]>;
    /** Hides a card until tomorrow. */
    bury(id: string | string[]): Promise<void>;
    /** Hides a card until it is unsuspended. */
    suspend(id: string | string[]): Promise<void>;
    unsuspend(ids: string[]): Promise<void>;
    unbury(ids: string[]): Promise<void>;
    /** Sets a flag (1–6), or clears it with 0. */
    flag(ids: string[], flag: FlagNumber): Promise<void>;
    /** Days from today: `0`, `3`, `1-7`, with `!` to also set the interval. */
    setDue(ids: string[], spec: string): Promise<void>;
    /** Resets cards to new; `counts` also clears reviews and lapses. */
    forget(ids: string[], counts: boolean): Promise<void>;
    reposition(ids: string[], start: number, step: number): Promise<void>;
    /** Toggles the `marked` tag on the cards' notes; resolves with whether they are now marked. */
    mark(ids: string[]): Promise<boolean>;
    /** Sets `deck:` on the cards' notes; resolves with the number of notes changed. */
    changeDeck(ids: string[], deck: string): Promise<number>;
    cardInfo(id: string): Promise<CardInfo | null>;
    /** Cards matching a search, for the cards browser. */
    rows(query: string): Promise<CardRow[]>;
    stats(opts: { deck?: string; search?: string; range?: StatsRange }): Promise<ReviewStats>;
    sessions(): Promise<StudySession[]>;
    saveSession(session: StudySession): Promise<StudySession>;
    deleteSession(id: string): Promise<void>;
    /** Gathers a session's cards again; resolves with how many it has. */
    rebuildSession(id: string): Promise<number>;
    sessionNext(id: string, skip?: string[]): Promise<StudyStep>;
    sessionAnswer(id: string, card: string, rating: ReviewRating, ms?: number, due?: number): Promise<string>;
    /** The deck a note's cards go to, and how many it has. */
    noteDeck(path: string): Promise<{ deck: string; cards: number }>;
    /** Fits FSRS parameters for a preset (`'all'` for every preset) and saves those that predict better. */
    optimize(preset: string): Promise<OptimizeReport[]>;
    /** How well a preset's parameters predict its decks' reviews. */
    evaluate(preset: string): Promise<FsrsMetrics>;
    /** Simulates the coming days of study for a deck. */
    simulate(deck: string, overrides?: SimulateOverrides): Promise<SimResult>;
    /** Raises today's limits, or saves a session; resolves with the session, if one was made. */
    customStudy(choice: CustomStudy): Promise<StudySession | null>;
    /** Appends card lines under “## Flashcards” and tags the note #cards if needed; resolves with its card count. */
    addCards(notePath: string, lines: string[]): Promise<number>;
    /** Replaces text in the cards a search finds (or counts, with `dryRun`). */
    findReplace(req: FindReplaceRequest): Promise<FindReplaceResult>;
    /** Notes that share a front, among the cards a search finds. */
    duplicates(query: string): Promise<DuplicateGroup[]>;
    /** For each card being written, cards in other notes of its deck with the same front. */
    duplicatesOf(notePath: string, items: { front: string; deck: string; line: number }[]): Promise<{ line: number; others: { notePath: string; line: number }[] }[]>;
    /** Missing pictures and sounds, and imported ones nothing uses. */
    checkMedia(): Promise<MediaReport>;
    /** Cards with history that their note no longer makes. */
    emptyCards(): Promise<EmptyCard[]>;
    /** Asks for an Anki package (.apkg, .colpkg) or a CSV / text file to import. */
    pickImport(): Promise<{ token: string; name: string; kind: 'package' | 'text' } | null>;
    /** Imports the file `pickImport` chose. */
    importFile(token: string, opts: CardsImportOptions): Promise<CardsImportSummary>;
    /** Writes cards to an Anki package or CSV file the user chooses; null if they cancel. */
    exportCards(req: CardsExportRequest): Promise<CardsExportResult | null>;
    /** Cards, decks or history changed (an edit, an answer, or a sync from another device). */
    onChange(cb: () => void): () => void;
  };
  ai: {
    presets(): Promise<{ id: string; kind: ProviderKind; label: string; baseUrl?: string; model: string; embeddingModel?: string; needsKey: boolean; local?: boolean }[]>;
    settings(): Promise<AiSettings>;
    saveProvider(p: ProviderSettings, apiKey?: string | null): Promise<AiSettings>;
    removeProvider(id: string): Promise<AiSettings>;
    setChatProvider(id: string | null): Promise<AiSettings>;
    setEmbeddings(id: string): Promise<AiSettings>;
    listModels(id: string): Promise<string[]>;
    /** Opens OpenRouter in the browser to approve Basalt, then saves the key it returns. */
    signInOpenRouter(): Promise<AiSettings>;
    detectLocal(): Promise<LocalModels[]>;
    /** Adds a model server found on this computer, with the chosen models. */
    useLocal(id: 'ollama' | 'lmstudio', model: string, embeddingModel?: string): Promise<AiSettings>;
    chat(req: ChatStart): Promise<void>;
    cancel(id: string): Promise<void>;
    /** Asks the chat model for a mind-map outline or Mermaid diagram of a note or picture. */
    illustrate(req: IllustrateRequest): Promise<{ text: string }>;
    cancelIllustrate(id: string): Promise<void>;
    /** Asks the chat model for flashcards from a note; nothing is written until review.addCards. */
    flashcards(req: FlashcardsRequest): Promise<{ cards: GeneratedCard[] }>;
    onChat(cb: (e: ChatEvent) => void): () => void;
    semanticSearch(query: string): Promise<SemanticHit[]>;
    related(path: string, unlinkedOnly?: boolean): Promise<SemanticHit[]>;
    reindex(): Promise<{ chunks: number }>;
    onIndexProgress(cb: (p: { done: number; total: number }) => void): () => void;
  };
}

declare global {
  interface Window {
    basalt: BasaltApi;
  }
}

export interface OptimizeReport {
  preset: string;
  name: string;
  result?: OptimizeResult;
  error?: string;
}

export interface SimulateOverrides {
  days?: number;
  newPerDay?: number;
  reviewsPerDay?: number;
  retention?: number;
}
