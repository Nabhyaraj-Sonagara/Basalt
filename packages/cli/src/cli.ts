import { Command } from 'commander';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { exportApkg, exportCsv, formatInterval, Hive, importAnkiFile, type ReviewRating } from '@basalt/core';
import { buildSystemPrompt, claudeConsoleSignIn, createProvider, providersFromEnv } from '@basalt/ai';
import { runMcp } from './mcp';
import { cardSummary, cliDeviceId, newNotePath, openReview, plainCard, resolveNote, semanticIndex } from './notes';
import { version } from '../package.json';

const program = new Command();
program
  .name('basalt')
  .description('Work with a Basalt hive (a folder of linked Markdown notes) from the terminal or an agent.')
  .version(version)
  .option('-H, --hive <dir>', 'hive folder (default: $BASALT_HIVE or the current folder)')
  .option('--json', 'print JSON instead of text');

const opts = () => program.opts<{ hive?: string; json?: boolean }>();
let hivePromise: Promise<Hive> | null = null;
const getHive = () => (hivePromise ??= Hive.open(resolve(opts().hive ?? process.env.BASALT_HIVE ?? process.cwd())));

function out(data: unknown, text: () => string): void {
  if (opts().json) process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  else {
    const t = text();
    if (t) process.stdout.write(t.endsWith('\n') ? t : t + '\n');
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

program
  .command('list')
  .description('List notes')
  .option('-f, --folder <folder>')
  .action(async (o: { folder?: string }) => {
    const hive = await getHive();
    const notes = [...hive.notes.values()].filter((n) => !o.folder || n.path.startsWith(o.folder.replace(/\/+$/, '') + '/')).sort((a, b) => a.path.localeCompare(b.path));
    out(notes.map((n) => ({ path: n.path, title: n.title, tags: n.tags })), () => notes.map((n) => n.path).join('\n'));
  });

program
  .command('read <note>')
  .description('Print a note (path or link text); add #Heading or #^block to print part of it')
  .action(async (ref: string) => {
    const hive = await getHive();
    const hash = ref.indexOf('#');
    const path = resolveNote(hive, hash >= 0 ? ref.slice(0, hash) : ref);
    const content = hash >= 0 ? await hive.readSubpath(path, ref.slice(hash)) : await hive.read(path);
    const rec = hive.note(path);
    out({ path, title: rec?.title, properties: rec?.frontmatter, tags: rec?.tags, content }, () => content);
  });

program
  .command('create <note>')
  .description('Create a note; content from --text or stdin')
  .option('-t, --text <text>')
  .option('--template <template>')
  .action(async (ref: string, o: { text?: string; template?: string }) => {
    const hive = await getHive();
    const text = o.text ?? (await readStdin());
    const path = await hive.create(newNotePath(ref), text, o.template ? { template: resolveNote(hive, o.template) } : {});
    out({ path }, () => path);
  });

program
  .command('write <note>')
  .description('Replace a note with stdin (a snapshot of the old version is kept)')
  .action(async (ref: string) => {
    const hive = await getHive();
    let path: string;
    try {
      path = resolveNote(hive, ref);
    } catch {
      path = newNotePath(ref);
    }
    await hive.write(path, await readStdin());
    out({ path }, () => path);
  });

program
  .command('append <note> [text...]')
  .description('Append text (or stdin) to a note')
  .action(async (ref: string, words: string[]) => {
    const hive = await getHive();
    let path: string;
    try {
      path = resolveNote(hive, ref);
    } catch {
      path = newNotePath(ref);
    }
    await hive.append(path, words.length ? words.join(' ') : await readStdin());
    out({ path }, () => path);
  });

program
  .command('search <query...>')
  .description('Full-text search (supports file: path: tag: line:() section:() task-todo: [prop:value] /regex/)')
  .option('-l, --limit <n>', 'max results', '20')
  .action(async (q: string[], o: { limit: string }) => {
    const hive = await getHive();
    const res = hive.search(q.join(' '), { limit: Number(o.limit), matchesPerFile: 3 });
    out(res, () => res.map((r) => [r.path, ...r.matches.map((m) => `  ${m.line + 1}: ${m.text.trim()}`)].join('\n')).join('\n'));
  });

program
  .command('semantic <query...>')
  .description('Search by meaning')
  .option('-l, --limit <n>', 'max results', '10')
  .action(async (q: string[], o: { limit: string }) => {
    const idx = await semanticIndex(await getHive());
    const res = await idx.search(q.join(' '), Number(o.limit));
    out(res, () => res.map((r) => `${r.score.toFixed(3)}  ${r.path}${r.heading ? ' › ' + r.heading : ''}`).join('\n'));
  });

program
  .command('related <note>')
  .description('Notes similar to a note; --unlinked suggests links')
  .option('--unlinked')
  .action(async (ref: string, o: { unlinked?: boolean }) => {
    const hive = await getHive();
    const res = await (await semanticIndex(hive)).related(resolveNote(hive, ref), 10, !!o.unlinked);
    out(res, () => res.map((r) => `${r.score.toFixed(3)}  ${r.path}`).join('\n'));
  });

program
  .command('backlinks <note>')
  .action(async (ref: string) => {
    const hive = await getHive();
    const res = hive.backlinks(resolveNote(hive, ref));
    out(res.map((b) => ({ source: b.source, line: b.link.line + 1, context: b.context })), () => res.map((b) => `${b.source}:${b.link.line + 1}  ${b.context}`).join('\n'));
  });

program
  .command('links <note>')
  .description('Outgoing links and where they resolve')
  .action(async (ref: string) => {
    const hive = await getHive();
    const res = hive.outgoing(resolveNote(hive, ref));
    out(res, () => res.map((l) => `${l.link}  →  ${l.target ?? '(not written yet)'}`).join('\n'));
  });

program
  .command('tags')
  .action(async () => {
    const hive = await getHive();
    const res = hive.tags();
    out(res, () => res.map((t) => `#${t.tag}  ${t.count}`).join('\n'));
  });

program
  .command('query')
  .description('Notes and their properties as a table')
  .option('-w, --where <query>')
  .option('-s, --sort <property>')
  .option('--desc')
  .option('--select <props>', 'comma-separated')
  .option('-l, --limit <n>')
  .action(async (o: { where?: string; sort?: string; desc?: boolean; select?: string; limit?: string }) => {
    const hive = await getHive();
    const rows = hive.query({ where: o.where, sort: o.sort, desc: o.desc, select: o.select?.split(',').map((s) => s.trim()), limit: o.limit ? Number(o.limit) : undefined });
    out(rows, () => {
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)).filter((k) => k !== 'title'))];
      const fmt = (v: unknown) => (v == null ? '' : Array.isArray(v) ? v.join(', ') : String(v));
      return [cols.join('\t'), ...rows.map((r) => cols.map((c) => fmt(r[c])).join('\t'))].join('\n');
    });
  });

program
  .command('props <note> [assignments...]')
  .description('Show properties, or set them: basalt props Plan status=done due=2026-12-01 old=')
  .action(async (ref: string, assigns: string[]) => {
    const hive = await getHive();
    const path = resolveNote(hive, ref);
    if (assigns.length) {
      const changes: Record<string, unknown> = {};
      for (const a of assigns) {
        const eq = a.indexOf('=');
        if (eq < 1) throw new Error(`Expected key=value, got "${a}"`);
        const v = a.slice(eq + 1);
        changes[a.slice(0, eq)] = v === '' ? undefined : v === 'true' ? true : v === 'false' ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v.includes(',') ? v.split(',').map((s) => s.trim()) : v;
      }
      await hive.setProperties(path, changes);
    }
    const fm = hive.note(path)?.frontmatter ?? {};
    out(fm, () => Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n'));
  });

program
  .command('rename <from> <to>')
  .description('Rename or move a note or folder and update links')
  .action(async (from: string, to: string) => {
    const hive = await getHive();
    const res = await hive.rename(hive.exists(from) ? from : resolveNote(hive, from), to);
    out(res, () => `${res.oldPath} → ${res.path}\nUpdated links in ${res.updated.length} note${res.updated.length === 1 ? '' : 's'}`);
  });

program
  .command('daily')
  .description("Open (create) today's daily note, or --date YYYY-MM-DD")
  .option('-d, --date <date>')
  .action(async (o: { date?: string }) => {
    const hive = await getHive();
    const res = await hive.dailyNote(o.date ? new Date(`${o.date}T12:00:00`) : new Date());
    out(res, () => res.path);
  });

program
  .command('graph')
  .description('The link graph as nodes and edges')
  .action(async () => {
    const g = (await getHive()).graph();
    out(g, () => g.edges.map((e) => `${e.from} -> ${e.to}`).join('\n'));
  });

program
  .command('index')
  .description('Update the semantic index')
  .action(async () => {
    const hive = await getHive();
    const idx = await semanticIndex(hive);
    out({ chunks: idx.size }, () => `Indexed ${idx.size} passages from ${hive.notes.size} notes`);
  });

program
  .command('ask <question...>')
  .description('Ask a model about your hive (uses ANTHROPIC_API_KEY or an `ant auth login` sign-in, OPENAI_API_KEY, … ; --provider to choose)')
  .option('-p, --provider <id>', 'claude, openai, gemini, openrouter, groq, mistral, custom')
  .option('-m, --model <model>')
  .action(async (q: string[], o: { provider?: string; model?: string }) => {
    const hive = await getHive();
    const providers = providersFromEnv(process.env, { claudeConsole: (await claudeConsoleSignIn()).signedIn });
    const cfg = o.provider ? providers.find((p) => p.id === o.provider) : providers.find((p) => p.model);
    if (!cfg) throw new Error('No model configured. Run `ant auth login` (Claude Console) or set ANTHROPIC_API_KEY (or OPENAI_API_KEY, GEMINI_API_KEY, BASALT_OPENAI_COMPAT_URL), then try again.');
    if (o.model) cfg.model = o.model;
    if (!cfg.model) throw new Error(`Pick a model for ${cfg.label} with --model or BASALT_${cfg.id.toUpperCase()}_MODEL.`);
    const question = q.join(' ');
    const idx = await semanticIndex(hive);
    const retrieved = await idx.topChunks(question, 8);
    const system = buildSystemPrompt({ hiveName: hive.name, agentsGuide: await hive.agentsGuide(), retrieved });
    let answer = '';
    for await (const t of createProvider(cfg).stream({ system, messages: [{ role: 'user', content: question }] })) {
      answer += t;
      if (!opts().json) process.stdout.write(t);
    }
    if (opts().json) out({ provider: cfg.id, model: cfg.model, answer, sources: retrieved.map((r) => r.path) }, () => '');
    else process.stdout.write('\n');
  });

const deckPath = (d?: string) => (d ?? '').trim().replace(/::/g, '/');
const deckQuery = (d?: string) => (deckPath(d) ? `deck:"${deckPath(d)}" ` : '');
const cardLine = (c: Record<string, unknown>) => `${String(c.front)}  →  ${String(c.back)}  [${String(c.deck)}, ${String(c.state)}]`;

const cards = program.command('cards').description('Flashcards written in notes: "Question :: Answer", "Term ::: Meaning" or {{c1::clozes}}');

cards
  .command('list [query...]')
  .description('List cards, optionally matching a search (deck:, is:due, flag:1, prop:lapses>3, words…)')
  .option('-d, --deck <deck>')
  .option('-n, --limit <n>', 'at most this many', '200')
  .action(async (q: string[], o: { deck?: string; limit: string }) => {
    const store = await openReview(await getHive());
    const rows = store.rows(`${deckQuery(o.deck)}${q.join(' ')}`.trim()).slice(0, Number(o.limit) || 200).map(cardSummary);
    out(rows, () => (rows.length ? rows.map(cardLine).join('\n') : 'No cards match.'));
  });

cards
  .command('due')
  .description('Cards to study today, with New / Learn / Due counts per deck')
  .option('-d, --deck <deck>')
  .action(async (o: { deck?: string }) => {
    const store = await openReview(await getHive());
    const counts = store.counts(deckPath(o.deck));
    const decks: { deck: string; new: number; learn: number; due: number }[] = [];
    const walk = (ns: ReturnType<typeof store.decks>, depth: number) => {
      for (const n of ns) {
        decks.push({ deck: `${'  '.repeat(depth)}${n.path.replace(/\//g, '::')}`, new: n.new, learn: n.learn, due: n.due });
        walk(n.children, depth + 1);
      }
    };
    walk(store.decks(), 0);
    const due = store.rows(`${deckQuery(o.deck)}is:due -is:suspended -is:buried`).map(cardSummary);
    out({ counts, decks: decks.map((d) => ({ ...d, deck: d.deck.trim() })), due }, () => {
      const w = Math.max(4, ...decks.map((d) => d.deck.length));
      const lines = [`${'Deck'.padEnd(w)}   New  Learn    Due`, ...decks.map((d) => `${d.deck.padEnd(w)} ${String(d.new).padStart(5)} ${String(d.learn).padStart(6)} ${String(d.due).padStart(6)}`)];
      lines.push('', `Today: ${counts.new} new, ${counts.learn} learning, ${counts.due} due. Study with \`basalt review\`.`);
      return lines.join('\n');
    });
  });

cards
  .command('stats')
  .description('Study statistics: today, retention, cards by state, upcoming reviews')
  .option('-d, --deck <deck>')
  .option('-r, --range <range>', 'month, quarter, year or all', 'month')
  .action(async (o: { deck?: string; range: string }) => {
    const store = await openReview(await getHive());
    const range = (['month', 'quarter', 'year', 'all'].includes(o.range) ? o.range : 'month') as 'month';
    const s = store.stats({ deck: deckPath(o.deck) || undefined, range });
    out(s, () => {
      const pct = (x: { pass: number; total: number }) => (x.total ? `${Math.round((x.pass / x.total) * 100)}%` : '—');
      const studied = s.days.reduce((a, d) => a + d.learn + d.young + d.mature + d.relearn, 0);
      return [
        `Today: ${s.today.reviews} cards${s.today.correct == null ? '' : `, ${Math.round(s.today.correct * 100)}% correct`}, ${Math.round(s.today.timeMs / 60000)} min`,
        `Last ${s.days.length} days: ${studied} reviews, streak ${s.streak} day${s.streak === 1 ? '' : 's'}`,
        `Cards: ${s.counts.new} new, ${s.counts.learning} learning, ${s.counts.relearning} relearning, ${s.counts.young} young, ${s.counts.mature} mature, ${s.counts.suspended} suspended`,
        `Retention: young ${pct(s.retention.young)}, mature ${pct(s.retention.mature)}`,
        `Due: ${s.futureDue[0] ?? 0} today, ${s.futureDue[1] ?? 0} tomorrow, ${s.futureDue.slice(0, 7).reduce((a, b) => a + b, 0)} this week`,
      ].join('\n');
    });
  });

cards
  .command('add <note> <cards...>')
  .description('Add cards to a note under "## Flashcards" (tags it #cards if needed). One argument per card.')
  .action(async (ref: string, lines: string[]) => {
    const hive = await getHive();
    const path = resolveNote(hive, ref);
    const total = await (await openReview(hive)).addCards(path, lines);
    out({ note: path, added: lines.length, cardsInNote: total }, () => `Added ${lines.length} card${lines.length === 1 ? '' : 's'} to ${path} (${total} in the note).`);
  });

cards
  .command('optimize')
  .description('Fit FSRS parameters to your reviews and save them when they predict better')
  .option('-p, --preset <name>', 'one preset by name or id (default: every preset)')
  .action(async (o: { preset?: string }) => {
    const store = await openReview(await getHive());
    let id = 'all';
    if (o.preset) {
      const want = o.preset.toLowerCase();
      const p = want === 'default' ? { id: 'default' } : store.settings.presets.find((x) => x.id === o.preset || x.name.toLowerCase() === want);
      if (!p) throw new Error(`No preset called ${o.preset}.`);
      id = p.id;
    }
    const res = await store.optimize(id);
    const m = (x: { logLoss: number; rmse: number; reviews: number }) => `log loss ${x.logLoss.toFixed(4)}, RMSE ${(x.rmse * 100).toFixed(1)}% (${x.reviews} reviews)`;
    out(res, () =>
      res
        .map((r) => (r.error ? `${r.name}: ${r.error}` : r.result!.changed ? `${r.name}: saved new parameters. ${m(r.result!.before)} → ${m(r.result!.after)}` : `${r.name}: current parameters already fit best (${m(r.result!.before)}).`))
        .join('\n'),
    );
  });

cards
  .command('simulate')
  .description('Simulate the coming days of study: reviews a day and how much you would remember')
  .option('-d, --deck <deck>')
  .option('--days <n>', 'days to simulate', '365')
  .option('--new <n>', 'new cards a day (default: the preset’s)')
  .option('--retention <pct>', 'desired retention in percent (default: the preset’s)')
  .action(async (o: { deck?: string; days: string; new?: string; retention?: string }) => {
    const store = await openReview(await getHive());
    const r = store.simulate(deckPath(o.deck), {
      days: Number(o.days) || 365,
      ...(o.new != null ? { newPerDay: Number(o.new) } : {}),
      ...(o.retention != null ? { retention: Number(o.retention) / 100 } : {}),
    });
    out(r, () => {
      const per = (n: number) => Math.round(n / Math.max(1, r.days.length));
      const reviews = r.days.reduce((a, d) => a + d.reviews, 0);
      return [
        `${r.days.length} days: ${r.totalReviews} cards studied (${reviews} reviews), about ${per(r.totalMinutes)} min a day.`,
        `Remembered at the end: ${r.memorized} cards.`,
        `Busiest day: ${Math.max(...r.days.map((d) => d.reviews + d.news))} cards.`,
      ].join('\n');
    });
  });

cards
  .command('import <file>')
  .description('Import an Anki deck (.apkg), Anki collection (.colpkg), Mnemosyne file (.cards or .xml) or CSV/text file (Anki’s # header lines are understood)')
  .option('-f, --folder <folder>', 'folder for the imported notes', 'Anki')
  .option('--notes', 'write every Anki note as a note of its own, not simple cards as lines')
  .option('--no-scheduling', 'leave out review history, suspensions and flags')
  .option('--keep-duplicates', 'import cards whose front is already in the deck')
  .option('-d, --deck <deck>', 'deck for CSV rows that name none')
  .action(async (file: string, o: { folder: string; notes?: boolean; scheduling: boolean; keepDuplicates?: boolean; deck?: string }) => {
    const store = await openReview(await getHive());
    const s = await importAnkiFile(store, resolve(file), {
      folder: o.folder,
      layout: o.notes ? 'notes' : 'lines',
      scheduling: o.scheduling,
      duplicates: o.keepDuplicates ? 'keep' : 'skip',
      deck: o.deck,
    });
    out(s, () =>
      [
        `Imported ${s.cards} card${s.cards === 1 ? '' : 's'} from ${s.notes} note${s.notes === 1 ? '' : 's'} (${s.lines} as card lines, ${s.noteFiles} as notes) into ${o.folder}/.`,
        s.reviews ? `${s.reviews} past reviews kept.` : '',
        s.media ? `${s.media} pictures and sounds in Attachments/.` : '',
        s.cardTypes.length ? `New card types: ${s.cardTypes.join(', ')}.` : '',
        s.skipped ? `${s.skipped} note${s.skipped === 1 ? ' was' : 's were'} already in the hive and left out.` : '',
        ...s.warnings,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  });

cards
  .command('export <file>')
  .description('Export cards to an Anki deck (.apkg) or tab-separated text (.txt, .tsv or .csv)')
  .option('-d, --deck <deck>')
  .option('-q, --query <search>', 'only cards a search finds')
  .option('--no-scheduling', 'export every card as new, without history')
  .action(async (file: string, o: { deck?: string; query?: string; scheduling: boolean }) => {
    const store = await openReview(await getHive());
    const q = `${deckQuery(o.deck)}${o.query ?? ''}`.trim();
    const chosen = q ? store.search(q) : store.cards();
    if (!chosen.length) throw new Error(q ? 'No cards match.' : 'This hive has no cards.');
    const target = resolve(file);
    if (/\.(txt|tsv|csv)$/i.test(target)) {
      const { text, count } = exportCsv(store, chosen);
      await writeFile(target, text);
      out({ file: target, cards: count }, () => `Wrote ${count} card${count === 1 ? '' : 's'} to ${target}.`);
      return;
    }
    const { data, summary } = await exportApkg(store, chosen, { scheduling: o.scheduling });
    const apkg = /\.apkg$/i.test(target) ? target : `${target}.apkg`;
    await writeFile(apkg, data);
    out({ file: apkg, ...summary }, () =>
      [`Wrote ${summary.cards} card${summary.cards === 1 ? '' : 's'} (${summary.notes} notes, ${summary.media} media files) to ${apkg}.`, summary.skipped ? `${summary.skipped} image occlusion cards were left out.` : '']
        .filter(Boolean)
        .join('\n'),
    );
  });

program
  .command('review')
  .description('Study due flashcards in the terminal: Enter shows the answer, then 1 Again, 2 Hard, 3 Good, 4 Easy (u undoes, q quits)')
  .option('-d, --deck <deck>')
  .option('-n, --limit <n>', 'stop after this many cards')
  .action(async (o: { deck?: string; limit?: string }) => {
    const hive = await getHive();
    const store = await openReview(hive, cliDeviceId());
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
    const lines = rl[Symbol.asyncIterator]();
    const ask = async (prompt: string): Promise<string | null> => {
      process.stdout.write(prompt);
      const r = await lines.next();
      return r.done ? null : String(r.value).trim().toLowerCase();
    };
    const tty = !!process.stdout.isTTY;
    const bold = (t: string) => (tty ? `\x1b[1m${t}\x1b[22m` : t);
    const show = (md: string) => plainCard(md.replace(/<span class="cloze">(.*?)<\/span>/g, (_m, t: string) => bold(t)));
    const limit = Number(o.limit) || Infinity;
    let done = 0;
    let quit = false;
    while (!quit && done < limit) {
      const step = store.next(deckPath(o.deck));
      if (!step.card) {
        const c = step.counts;
        process.stdout.write(done ? `\nDone: ${done} card${done === 1 ? '' : 's'}.${c.learn ? ` ${c.learn} still learning; they come back later today.` : ''}\n` : 'Nothing is due.\n');
        break;
      }
      const sc = step.card;
      process.stdout.write(`\n[${sc.card.deck.replace(/\//g, '::')}] ${step.counts.new} new · ${step.counts.learn} learning · ${step.counts.due} due\n\n${show(sc.card.front)}\n`);
      const t0 = Date.now();
      const first = await ask('\n(Enter to show the answer, q to quit) ');
      if (first === null || first === 'q') break;
      process.stdout.write(`\n${show(sc.card.back)}\n\n`);
      const now = Date.now();
      const ivl = (r: ReviewRating) => formatInterval(sc.next[r] - now);
      for (;;) {
        const a = await ask(`1 Again (${ivl(1)})  2 Hard (${ivl(2)})  3 Good (${ivl(3)})  4 Easy (${ivl(4)})  u undo  q quit: `);
        if (a === null || a === 'q') {
          quit = true;
          break;
        }
        if (a === 'u') {
          const undone = await store.undo();
          process.stdout.write(undone ? 'Undone.\n' : 'Nothing to undo.\n');
          if (undone) done = Math.max(0, done - 1);
          break;
        }
        const r = Number(a || '3');
        if ([1, 2, 3, 4].includes(r)) {
          await store.answer(sc.card.id, r as ReviewRating, Date.now() - t0);
          done++;
          break;
        }
      }
    }
    rl.close();
    store.close();
  });

program
  .command('mcp')
  .description('Run the MCP server on stdio for agents (Claude Code, Claude Desktop, …)')
  .action(async () => {
    await runMcp(await getHive());
  });

program.parseAsync(process.argv).catch((err: Error) => {
  process.stderr.write(`basalt: ${err.message}\n`);
  process.exit(1);
});
