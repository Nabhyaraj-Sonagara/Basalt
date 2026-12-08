import { describe, expect, it } from 'vitest';
import { parseNote } from '../src/parse';
import { search, parseQuery, isSafeRegex, MAX_REGEX_LENGTH } from '../src/search';
import { fuzzyFilter } from '../src/fuzzy';

const mk = (path: string, text: string) => ({ path, title: path.replace(/\.md$/, '').split('/').pop()!, text, meta: parseNote(text) });
const docs = [
  mk('Projects/Alpha.md', '---\nstatus: active\nrating: 4\ntags: [project]\n---\n# Plan\nship the engine\n- [ ] write tests\n- [x] design'),
  mk('Projects/Beta.md', '---\nstatus: done\nrating: 2\n---\n# Notes\nengine idea\n## Later\nmeeting notes #meeting/weekly'),
  mk('Journal.md', 'Nothing about engines here. Just a meeting.'),
];
const paths = (q: string) => search(docs, q).map((r) => r.path).sort();

describe('search query language', () => {
  it('matches terms, phrases, negation and OR', () => {
    expect(paths('engine')).toEqual(['Journal.md', 'Projects/Alpha.md', 'Projects/Beta.md']);
    expect(paths('"ship the engine"')).toEqual(['Projects/Alpha.md']);
    expect(paths('engine -meeting')).toEqual(['Projects/Alpha.md']);
    expect(paths('design OR idea')).toEqual(['Projects/Alpha.md', 'Projects/Beta.md']);
  });
  it('ignores an OR with an empty side while typing', () => {
    expect(paths('design OR')).toEqual(['Projects/Alpha.md']);
    expect(paths('OR design')).toEqual(['Projects/Alpha.md']);
    expect(paths('design OR OR idea')).toEqual(['Projects/Alpha.md', 'Projects/Beta.md']);
    expect(paths('(design OR) engine')).toEqual(['Projects/Alpha.md']);
    expect(paths('OR')).toEqual([]);
  });
  it('ignores a trailing or lone minus while typing', () => {
    expect(paths('meeting -')).toEqual(['Journal.md', 'Projects/Beta.md']);
    expect(paths('meeting - idea')).toEqual(['Projects/Beta.md']);
    expect(paths('engine (-)')).toEqual(['Journal.md', 'Projects/Alpha.md', 'Projects/Beta.md']);
    expect(paths('(meeting -)')).toEqual(['Journal.md', 'Projects/Beta.md']);
    expect(paths('engine -OR idea')).toEqual(['Journal.md', 'Projects/Alpha.md', 'Projects/Beta.md']);
    expect(paths('-')).toEqual([]);
    expect(paths('engine -meeting')).toEqual(['Projects/Alpha.md']);
  });
  it('supports file, path, tag and regex operators', () => {
    expect(paths('file:alpha')).toEqual(['Projects/Alpha.md']);
    expect(paths('path:Projects')).toEqual(['Projects/Alpha.md', 'Projects/Beta.md']);
    expect(paths('tag:#meeting')).toEqual(['Projects/Beta.md']);
    expect(paths('/engines?/')).toEqual(['Journal.md', 'Projects/Alpha.md', 'Projects/Beta.md']);
  });
  it('scopes to lines, sections and tasks', () => {
    expect(paths('line:(engine idea)')).toEqual(['Projects/Beta.md']);
    expect(paths('section:(Later meeting)')).toEqual(['Projects/Beta.md']);
    expect(paths('task-todo:tests')).toEqual(['Projects/Alpha.md']);
    expect(paths('task-done:tests')).toEqual([]);
  });
  it('filters by properties', () => {
    expect(paths('[status:active]')).toEqual(['Projects/Alpha.md']);
    expect(paths('[rating:>3]')).toEqual(['Projects/Alpha.md']);
    expect(paths('[status]')).toEqual(['Projects/Alpha.md', 'Projects/Beta.md']);
  });
  it('returns highlighted line matches', () => {
    const [r] = search(docs, 'ship');
    expect(r.matches[0]).toEqual({ line: 6, text: 'ship the engine', ranges: [[0, 4]] });
  });
  it('parses nested groups', () => {
    expect(parseQuery('(a OR b) -c').t).toBe('and');
  });
});

describe('fuzzy', () => {
  it('ranks prefix and word-start matches first', () => {
    const items = ['Basalt launch', 'Linking notes', 'Welcome', 'Ballast'];
    expect(fuzzyFilter('bl', items, (s) => s).map((h) => h.item)[0]).toBe('Basalt launch');
    expect(fuzzyFilter('ln', items, (s) => s).map((h) => h.item)).toContain('Linking notes');
    expect(fuzzyFilter('zzz', items, (s) => s)).toEqual([]);
  });
});

describe('regex safety guard', () => {
  it('accepts ordinary patterns', () => {
    for (const p of ['engines?', '^# \\w+', '\\d{4}-\\d{2}-\\d{2}', '[a-z]+ing', '(?:foo)?bar', 'a.*b', '(cat|dog)', '(?<y>\\d+)x', '[(+*]+'])
      expect(isSafeRegex(p), p).toBe(true);
  });
  it('rejects nested repeats, repeated alternation, backreferences and long patterns', () => {
    for (const p of ['(a+)+$', '(a*)*b', '(\\w+\\s?)*$', '((ab)*c)+', '(a|a)*b', '(?:x|xy)+z', '(a{1,5}){2,}', '(a)\\1', '(?<n>a)\\k<n>', 'a'.repeat(MAX_REGEX_LENGTH + 1)])
      expect(isSafeRegex(p), p).toBe(false);
  });
  it('searches an unsafe pattern as plain text instead of hanging', () => {
    const evil = [mk('Evil.md', 'a'.repeat(40) + '!')];
    const start = Date.now();
    expect(search(evil, '/(a+)+$/')).toEqual([]);
    expect(search(evil, 'content:/(a|aa)*$/ OR line:(/(a+)+$/)')).toEqual([]);
    expect(Date.now() - start).toBeLessThan(500);
    expect(parseQuery('/(a+)+$/')).toEqual({ t: 'term', v: '/(a+)+$/' });
    // Patterns inside property values go through the same guard.
    expect(paths('[status:/(a+)+$/]')).toEqual([]);
  });
  it('still runs safe regexes', () => {
    expect(paths('/ship\\s+the/')).toEqual(['Projects/Alpha.md']);
    expect(paths('/(engine|meeting) idea/')).toEqual(['Projects/Beta.md']);
  });
});
