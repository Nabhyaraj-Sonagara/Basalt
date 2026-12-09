import { useEffect, useRef } from 'react';
import { renderOcclusion, renderTemplate, scopeCss, type StudyCard } from '@basalt/core/browser';
import { api, openLink } from '../lib/actions';
import { hydrate, renderNoteHtml } from '../lib/render';
import { getState } from '../lib/store';

/** Anki-style `[sound:x.mp3]` becomes an embed, so both ways of writing a sound work. */
const sounds = (md: string) => md.replace(/\[sound:([^\]\n]+)\]/g, (_m, f: string) => `![[${f.trim()}]]`);

/** A field's Markdown as HTML; a single paragraph loses its <p> so it sits inline in templates. */
function fieldHtml(md: string, notePath: string): string {
  const html = renderNoteHtml(sounds(md), notePath).trim();
  const one = /^<p\b[^>]*>([\s\S]*)<\/p>$/.exec(html);
  return one && !/<\/?p\b/.test(one[1]) ? one[1] : html;
}

const INPUT = /<input class="type-answer-input"[^>]*>/g;

/** The HTML for one side of a card a card type or an image occlusion makes, or null for line cards. */
function specialHtml(card: StudyCard, revealed: boolean, typed: string): string | null {
  const c = card.card;
  if (c.occlusion) {
    const s = getState();
    const target = c.occlusion.data.image;
    const path = s.resolver.resolve(target, c.notePath) ?? target;
    return renderOcclusion(c.occlusion.data, c.occlusion.group, revealed ? 'back' : 'front', window.basalt.hive.fileUrl(path));
  }
  if (!c.template || !card.face) return null;
  const fields = Object.fromEntries(Object.entries(c.template.fields).map(([k, v]) => [k, fieldHtml(v, c.notePath)]));
  const ctx = { fields, cloze: c.template.cloze, card: { template: c.template.name, type: c.template.type, deck: c.deck, tags: card.face.tags, flag: card.flag } };
  const front = renderTemplate(card.face.front, { ...ctx, side: 'front' });
  const body = revealed
    ? renderTemplate(card.face.back, { ...ctx, side: 'back', typed, frontSide: `<div class="front-side">${front.replace(INPUT, '')}</div>` })
    : front;
  const dark = document.documentElement.dataset.theme === 'basalt';
  const css = scopeCss(card.face.css);
  return `<div class="card-frame${dark ? ' nightMode night_mode' : ''}">${css ? `<style>${css}</style>` : ''}${body}</div>`;
}

// ---------- sound ----------

let playing: { stop: () => void } | null = null;

export function stopSounds(): void {
  playing?.stop();
  playing = null;
}

/**
 * Plays a side's sounds one after another: audio embeds and text marked for reading aloud.
 * Sounds inside the repeated question on the back play only when `withQuestion` is set.
 */
export function playSounds(root: HTMLElement, withQuestion: boolean): void {
  stopSounds();
  const items = [...root.querySelectorAll<HTMLElement>('audio, .tts[data-text]')].filter((el) => withQuestion || !el.closest('.front-side'));
  if (!items.length) return;
  let stopped = false;
  let current: HTMLAudioElement | null = null;
  const next = (i: number) => {
    if (stopped || i >= items.length) return;
    const el = items[i];
    if (el instanceof HTMLAudioElement) {
      current = el;
      el.currentTime = 0;
      el.onended = () => next(i + 1);
      void el.play().catch(() => next(i + 1));
      return;
    }
    const text = el.dataset.text ?? '';
    if (!text || !('speechSynthesis' in window)) return next(i + 1);
    const u = new SpeechSynthesisUtterance(text);
    if (el.dataset.lang) u.lang = el.dataset.lang;
    const wanted = (el.dataset.voices ?? '').split(',').map((v) => v.trim()).filter(Boolean);
    const voice = speechSynthesis.getVoices().find((v) => wanted.includes(v.name)) ?? speechSynthesis.getVoices().find((v) => u.lang && v.lang.replace('_', '-').toLowerCase().startsWith(u.lang.toLowerCase()));
    if (voice) u.voice = voice;
    const speed = Number(el.dataset.speed);
    if (speed > 0) u.rate = speed;
    u.onend = () => next(i + 1);
    u.onerror = () => next(i + 1);
    speechSynthesis.speak(u);
  };
  playing = {
    stop: () => {
      stopped = true;
      current?.pause();
      if ('speechSynthesis' in window) speechSynthesis.cancel();
    },
  };
  next(0);
}

// ---------- faces ----------

/** Markdown rendered like a note, with links that open. */
export function CardFace({ markdown, notePath, className }: { markdown: string; notePath: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    ref.current.innerHTML = renderNoteHtml(sounds(markdown), notePath);
    void hydrate(ref.current, notePath);
  }, [markdown, notePath]);
  return <div ref={ref} className={`prose card-face ${className ?? ''}`} onClick={(e) => clickLink(e, notePath)} />;
}

function clickLink(e: React.MouseEvent, notePath: string) {
  const target = e.target as HTMLElement;
  const hint = target.closest<HTMLElement>('a[data-hint]');
  if (hint) {
    e.preventDefault();
    const body = hint.nextElementSibling as HTMLElement | null;
    if (body) body.hidden = false;
    hint.remove();
    return;
  }
  const link = target.closest<HTMLElement>('a[data-target], a[data-external]');
  if (!link) return;
  e.preventDefault();
  if (link.dataset.external) void api().app.openExternal(link.dataset.external);
  else void openLink(link.dataset.target ?? '', link.dataset.subpath || undefined, notePath, { newTab: true });
}

/**
 * The card being studied. Line cards show the question, then the answer under it; cards a card
 * type makes show their back template (which usually repeats the question); image occlusions
 * show the picture with its masks. Sounds play when a side appears if the deck's options say so.
 */
export function StudyFace({ card, revealed, onReveal, replay }: { card: StudyCard; revealed: boolean; onReveal: () => void; replay: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const typed = useRef('');
  const c = card.card;
  const special = Boolean(c.occlusion || (c.template && card.face));

  // A new card starts with an empty answer box.
  useEffect(() => {
    typed.current = '';
  }, [c.id]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !special) return;
    el.innerHTML = specialHtml(card, revealed, typed.current) ?? '';
    void hydrate(el, c.notePath);
    const input = el.querySelector<HTMLInputElement>('input[data-type-answer]');
    if (input) {
      input.value = typed.current;
      input.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, revealed, special]);

  // Sounds: on show, and again when asked (R).
  useEffect(() => {
    const root = ref.current?.closest<HTMLElement>('.study-card');
    if (!root) return;
    const auto = card.autoplay || replay > 0;
    if (!auto) return;
    // Let embeds hydrate first.
    const t = setTimeout(() => {
      const side = revealed ? root.querySelector<HTMLElement>('.card-back') ?? root : root.querySelector<HTMLElement>('.card-front') ?? root;
      playSounds(side, replay > 0 ? card.replayQuestion : false);
    }, 60);
    return () => clearTimeout(t);
  }, [card, revealed, replay]);
  useEffect(() => stopSounds, []);

  if (!special) {
    return (
      <>
        <CardFace markdown={c.front} notePath={c.notePath} className="card-front" />
        {revealed ? (
          <>
            <hr className="card-divider" />
            <CardFace markdown={c.back} notePath={c.notePath} className="card-back" />
          </>
        ) : null}
      </>
    );
  }
  return (
    <div
      ref={ref}
      className={`prose card-face ${revealed ? 'card-back' : 'card-front'}${c.occlusion ? ' card-occlusion' : ''}`}
      onClick={(e) => clickLink(e, c.notePath)}
      onInput={(e) => {
        const t = e.target as HTMLInputElement;
        if (t.matches('input[data-type-answer]')) typed.current = t.value;
      }}
      onKeyDown={(e) => {
        const t = e.target as HTMLInputElement;
        if (t.matches('input[data-type-answer]') && e.key === 'Enter') {
          e.preventDefault();
          typed.current = t.value;
          t.blur();
          onReveal();
        }
      }}
    />
  );
}
