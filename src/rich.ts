// Formatting for .ash notes. The editor holds plain text, and the formatting is
// kept beside it as positions, so search, undo and word count see only the words.
import { invertedEffects } from '@codemirror/commands';
import {
  type ChangeDesc, type ChangeSet, EditorState, type Extension, MapMode, Prec, StateEffect, StateField, type Text,
} from '@codemirror/state';
import { type Command, Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view';
import { fromHtml, type Note, toClipboard } from './ash';
import { pictureUrl } from './pictures';

export const STYLES = ['b', 'i', 'u', 's'] as const;
export type Style = (typeof STYLES)[number];
export type Level = 1 | 2 | 3;
type Span = readonly [from: number, to: number];

/** `id` names the image data, see pictures.ts. The text holds one PICTURE character at `at`. */
export interface Picture { readonly at: number; readonly id: string; readonly w: number; readonly h: number }

export interface Rich {
  readonly spans: Readonly<Record<Style, readonly Span[]>>;
  /** Start of each heading line. */
  readonly heads: readonly (readonly [at: number, level: Level])[];
  readonly pictures: readonly Picture[];
}

export const PICTURE = '\uFFFC';
export const PLAIN: Rich = { spans: { b: [], i: [], u: [], s: [] }, heads: [], pictures: [] };
export const withoutPictures = (text: string) => text.replaceAll(PICTURE, '');

// ---------- Spans ----------

/** Sorted, without overlaps or empty spans. */
function tidy(list: readonly Span[]): Span[] {
  const out: [number, number][] = [];
  for (const [from, to] of [...list].filter(([f, t]) => t > f).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

const cut = (list: readonly Span[], from: number, to: number): Span[] =>
  list.flatMap(([f, t]): Span[] => (t <= from || f >= to ? [[f, t]] : [[f, Math.min(t, from)], [Math.max(f, to), t]])).filter(([f, t]) => t > f);

const eachStyle = <T>(run: (style: Style) => T): Record<Style, T> => ({ b: run('b'), i: run('i'), u: run('u'), s: run('s') });

/**
 * One fixed form for the same look: spans stop at line ends, and nothing points outside the text.
 * Files and comparisons use this.
 */
export function clean(rich: Rich, doc: Text): Rich {
  const byLine = (list: readonly Span[]) => tidy(list).flatMap(([from, to]) => {
    const out: Span[] = [];
    const end = Math.min(to, doc.length);
    for (let at = from; at < end;) {
      const line = doc.lineAt(at);
      if (Math.min(line.to, end) > at) out.push([at, Math.min(line.to, end)]);
      at = line.to + 1;
    }
    return out;
  });
  return {
    spans: eachStyle((style) => byLine(rich.spans[style])),
    heads: rich.heads.filter(([at]) => at <= doc.length && doc.lineAt(at).from === at),
    pictures: rich.pictures.filter(({ at }) => doc.sliceString(at, at + 1) === PICTURE),
  };
}

export const isPlain = (rich: Rich | undefined) =>
  !rich || (!rich.heads.length && !rich.pictures.length && STYLES.every((s) => !rich.spans[s].length));

export function sameLook(a: Rich | undefined, b: Rich | undefined, doc: Text): boolean {
  if (a === b || (isPlain(a) && isPlain(b))) return true;
  return JSON.stringify(clean(a ?? PLAIN, doc)) === JSON.stringify(clean(b ?? PLAIN, doc));
}

/** Text typed at the end of a span joins it. Text typed just before a span does not. */
function mapRich(rich: Rich, changes: ChangeDesc): Rich {
  if (isPlain(rich)) return rich;
  return {
    spans: eachStyle((style) => tidy(rich.spans[style].map(([f, t]) => [changes.mapPos(f, 1), changes.mapPos(t, 1)]))),
    heads: rich.heads.map(([at, level]) => [changes.mapPos(at, -1), level]),
    pictures: rich.pictures.flatMap((p) => {
      const at = changes.mapPos(p.at, 1, MapMode.TrackAfter);
      return at === null ? [] : [{ ...p, at }];
    }),
  };
}

/** Like mapRich, and keeps a heading on its own text when lines are added above or joined. */
function follow(rich: Rich, changes: ChangeSet, doc: Text): Rich {
  const moved = new Map<number, number>();
  changes.iterChanges((fromA, toA, _fromB, toB, inserted) => {
    if (fromA === toA && inserted.lines > 1) moved.set(fromA, toB - inserted.line(inserted.lines).length);
  }, true);
  const heads = new Map<number, Level>();
  for (const [at, level] of rich.heads) {
    const to = moved.get(at) ?? changes.mapPos(at, -1);
    if (doc.lineAt(to).from === to && !heads.has(to)) heads.set(to, level);
  }
  return { ...mapRich(rich, changes), heads: [...heads] };
}

// ---------- Editor state ----------

export const setRich = StateEffect.define<Rich>({ map: mapRich });
/** Styles for the next typed text, chosen with nothing selected. */
const setNext = StateEffect.define<readonly Style[]>();

const nextStyles = StateField.define<readonly Style[] | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setNext)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

const richField = StateField.define<Rich>({
  create: () => PLAIN,
  update(value, tr) {
    let rich = value;
    if (tr.docChanged) {
      rich = follow(value, tr.changes, tr.newDoc);
      const next = tr.startState.field(nextStyles);
      if (next) tr.changes.iterChangedRanges((_a, _b, from, to) => {
        const before = rich;
        rich = { ...before, spans: eachStyle((s) => (next.includes(s) ? tidy([...before.spans[s], [from, to]]) : cut(before.spans[s], from, to))) };
      });
    }
    for (const e of tr.effects) if (e.is(setRich)) rich = e.value;
    return rich;
  },
  provide: (field) => EditorView.decorations.from(field, (rich) => (view) => decorate(rich, view.state.doc)),
});

export const richOf = (state: EditorState): Rich | undefined => state.field(richField, false);

/** Undo puts back formatting that plain position mapping cannot, such as on deleted text. */
const undoFormatting = invertedEffects.of((tr) => {
  const before = tr.startState.field(richField);
  let deletes = false;
  tr.changes.iterChangedRanges((from, to) => (deletes ||= to > from));
  const set = tr.effects.some((e) => e.is(setRich)) || (tr.docChanged && tr.startState.field(nextStyles));
  return set || (deletes && !isPlain(before)) ? [setRich.of(before)] : [];
});

/** Commands that copy or move whole lines would leave formatting and images behind, so they are refused. */
const keepWhole = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.effects.some((e) => e.is(setRich))) return tr;
  if (tr.isUserEvent('move.line')) return [];
  let stray = false;
  tr.changes.iterChanges((_a, _b, _c, _d, text) => (stray ||= text.toString().includes(PICTURE)));
  return stray ? [] : tr;
});

/** An image covers the selection colour behind it, so a chosen one gets an outline. */
const showChosen = EditorView.updateListener.of(({ view }) => {
  const { ranges } = view.state.selection;
  view.contentDOM.querySelectorAll('.picture').forEach((img) => {
    const at = view.posAtDOM(img);
    img.classList.toggle('chosen', ranges.some((r) => r.from <= at && r.to > at));
  });
});

class PictureWidget extends WidgetType {
  constructor(readonly picture: Picture) { super(); }
  eq(other: PictureWidget) {
    return other.picture.id === this.picture.id && other.picture.w === this.picture.w;
  }
  toDOM(view: EditorView) {
    const url = pictureUrl(this.picture.id);
    if (!url) {
      const lost = document.createElement('span');
      lost.className = 'picture-lost';
      lost.textContent = 'Image not found';
      return lost;
    }
    const img = document.createElement('img');
    Object.assign(img, { className: 'picture', src: url, alt: 'Image', width: this.picture.w, height: this.picture.h, draggable: false });
    img.addEventListener('load', () => view.requestMeasure());
    return img;
  }
  ignoreEvent() { return false; }
}

const MARK = eachStyle((s) => Decoration.mark({ class: `rich-${s}` }));
const HEAD = { 1: Decoration.line({ class: 'rich-h1' }), 2: Decoration.line({ class: 'rich-h2' }), 3: Decoration.line({ class: 'rich-h3' }) };

function decorate(rich: Rich, doc: Text): DecorationSet {
  if (isPlain(rich)) return Decoration.none;
  const { spans, heads, pictures } = clean(rich, doc);
  return Decoration.set([
    ...STYLES.flatMap((s) => spans[s].map(([from, to]) => MARK[s].range(from, to))),
    ...heads.map(([at, level]) => HEAD[level].range(at)),
    ...pictures.map((p) => Decoration.replace({ widget: new PictureWidget(p) }).range(p.at, p.at + 1)),
  ], true);
}

// ---------- Commands ----------

const covers = (list: readonly Span[], from: number, to: number) => list.some(([f, t]) => f <= from && t >= to);

/** Styles at the cursor, or the ones that cover the whole selection. */
export function stylesAt(state: EditorState): readonly Style[] {
  const rich = state.field(richField);
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (ranges.length) {
    const { spans } = clean(rich, state.doc);
    return STYLES.filter((s) => ranges.every(({ from, to }) => {
      for (let at = from; at < to;) {
        const line = state.doc.lineAt(at);
        const end = Math.min(line.to, to);
        if (end > at && !covers(spans[s], at, end)) return false;
        at = line.to + 1;
      }
      return state.sliceDoc(from, to).trim() !== '';
    }));
  }
  const next = state.field(nextStyles);
  if (next) return next;
  const at = state.selection.main.head;
  return STYLES.filter((s) => rich.spans[s].some(([f, t]) => f < at && t >= at));
}

export const levelAt = (state: EditorState): Level | 0 => {
  const from = state.doc.lineAt(state.selection.main.head).from;
  return state.field(richField).heads.find(([at]) => at === from)?.[1] ?? 0;
};

export const toggleStyle = (style: Style): Command => (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  const on = stylesAt(state);
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (!ranges.length) {
    view.dispatch({ effects: setNext.of(on.includes(style) ? on.filter((s) => s !== style) : [...on, style]) });
    return true;
  }
  const rich = state.field(richField);
  let list = rich.spans[style];
  for (const r of ranges) list = on.includes(style) ? cut(list, r.from, r.to) : tidy([...list, [r.from, r.to]]);
  view.dispatch({ effects: setRich.of({ ...rich, spans: { ...rich.spans, [style]: list } }), userEvent: 'format' });
  return true;
};

/** Makes the chosen lines headings, or ordinary lines if they already are. */
export const toggleHeading = (level: Level | 0): Command => (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  const starts = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let line = state.doc.lineAt(r.from); ; line = state.doc.line(line.number + 1)) {
      starts.add(line.from);
      if (line.to >= r.to) break;
    }
  }
  const rich = state.field(richField);
  const heads = new Map(rich.heads);
  const off = !level || [...starts].every((at) => heads.get(at) === level);
  for (const at of starts) if (off) heads.delete(at); else heads.set(at, level as Level);
  view.dispatch({ effects: setRich.of({ ...rich, heads: [...heads].sort((a, b) => a[0] - b[0]) }), userEvent: 'format' });
  return true;
};

/** Backspace at the start of a heading first makes it an ordinary line. */
const leaveHeading: Command = (view) => {
  const { main } = view.state.selection;
  return main.empty && main.head === view.state.doc.lineAt(main.head).from && levelAt(view.state) ? toggleHeading(0)(view) : false;
};

const shortcuts = Prec.highest(keymap.of([
  { key: 'Mod-b', run: toggleStyle('b'), preventDefault: true },
  { key: 'Mod-i', run: toggleStyle('i'), preventDefault: true },
  { key: 'Mod-u', run: toggleStyle('u'), preventDefault: true },
  { key: 'Mod-Shift-x', run: toggleStyle('s'), preventDefault: true },
  ...([1, 2, 3, 0] as const).map((n) => ({ key: `Mod-Alt-${n}`, run: toggleHeading(n), preventDefault: true })),
  { key: 'Backspace', run: leaveHeading },
]));

// ---------- Copy and paste ----------

/** The chosen part of a note, with its formatting. */
export function sliceNote(state: EditorState, from: number, to: number): Note {
  const rich = clean(state.field(richField), state.doc);
  const inside = (at: number) => at >= from && at < to;
  return {
    text: state.sliceDoc(from, to),
    rich: {
      spans: eachStyle((s) => rich.spans[s].map(([f, t]): Span => [Math.max(f, from) - from, Math.min(t, to) - from]).filter(([f, t]) => t > f)),
      heads: rich.heads.filter(([at]) => inside(at)).map(([at, level]) => [at - from, level]),
      pictures: rich.pictures.filter((p) => inside(p.at)).map((p) => ({ ...p, at: p.at - from })),
    },
  };
}

/** Puts formatted text in place of the selection. */
export function insertNote(view: EditorView, { text, rich }: Note, at: { from: number; to: number } = view.state.selection.main, userEvent = 'input.paste') {
  const { state } = view;
  const from = at.from;
  const end = from + text.length;
  const changes = state.changes({ from, to: at.to, insert: state.toText(text) });
  const doc = changes.apply(state.doc);
  const base = follow(state.field(richField), changes, doc);
  const lineStart = doc.lineAt(from).from === from;
  const heads = new Map(base.heads.filter(([h]) => h < from || h >= end || (h === from && !rich.heads.length)));
  for (const [h, level] of rich.heads) if (h || lineStart) heads.set(from + h, level);
  view.dispatch({
    changes,
    effects: setRich.of({
      spans: eachStyle((s) => tidy([...cut(base.spans[s], from, end), ...rich.spans[s].map(([f, t]): Span => [f + from, t + from])])),
      heads: [...heads].sort((a, b) => a[0] - b[0]),
      pictures: [...base.pictures, ...rich.pictures.map((p) => ({ ...p, at: p.at + from }))].sort((a, b) => a.at - b.at),
    }),
    selection: { anchor: end },
    scrollIntoView: true,
    userEvent,
  });
}

/** The part being dragged within this note, so a drop can move it. */
let dragged: { view: EditorView; from: number; to: number } | null = null;

const clipboard = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!(event.target instanceof HTMLElement) || !event.target.matches('.picture') || event.button) return false;
    const at = view.posAtDOM(event.target);
    view.dispatch({ selection: { anchor: at, head: at + 1 } });
    view.focus();
    return true;
  },
  dragstart(event, view) {
    const { main, ranges } = view.state.selection;
    dragged = !main.empty && ranges.length === 1 ? { view, from: main.from, to: main.to } : null;
    if (dragged) event.dataTransfer?.setData('text/html', toClipboard(sliceNote(view.state, main.from, main.to)));
    return false;
  },
  dragend: () => void (dragged = null),
  drop(event, view) {
    const html = event.dataTransfer?.getData('text/html');
    const source = dragged?.view === view ? dragged : null;
    dragged = null;
    if ((!html && !source) || view.state.readOnly) return false;
    const note = source ? sliceNote(view.state, source.from, source.to) : fromHtml(html!, false);
    if (!note.text.trim()) return false;
    event.preventDefault();
    const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    if (source && at >= source.from && at <= source.to) return true;
    insertNote(view, note, { from: at, to: at }, 'input.drop');
    if (source && !event.altKey && !event.ctrlKey) {
      const by = at <= source.from ? note.text.length : 0;
      view.dispatch({ changes: { from: source.from + by, to: source.to + by }, userEvent: 'delete' });
    }
    return true;
  },
  copy: (event, view) => copyRich(event, view),
  cut: (event, view) => {
    if (view.state.readOnly || !copyRich(event, view)) return false;
    view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.cut', scrollIntoView: true });
    return true;
  },
  paste(event, view) {
    const html = event.clipboardData?.getData('text/html');
    if (!html || view.state.readOnly || view.state.selection.ranges.length > 1) return false;
    const note = fromHtml(html, false);
    if (!note.text.trim()) return false; // Such as a copied image, which comes as a file too.
    event.preventDefault();
    insertNote(view, note);
    return true;
  },
});

function copyRich(event: ClipboardEvent, { state }: EditorView): boolean {
  const { main, ranges } = state.selection;
  if (!event.clipboardData || main.empty || ranges.length > 1) return false;
  const note = sliceNote(state, main.from, main.to);
  event.preventDefault();
  event.clipboardData.setData('text/plain', withoutPictures(note.text));
  event.clipboardData.setData('text/html', toClipboard(note));
  return true;
}

export const insertPicture = (view: EditorView, picture: Omit<Picture, 'at'>) =>
  insertNote(view, { text: PICTURE, rich: { ...PLAIN, pictures: [{ ...picture, at: 0 }] } });

export const richText = (rich: Rich): Extension => [
  shortcuts, clipboard,
  richField.init(() => rich), nextStyles, undoFormatting, keepWhole, showChosen,
  EditorView.editorAttributes.of({ class: 'note' }),
  EditorView.clipboardOutputFilter.of(withoutPictures),
  EditorView.clipboardInputFilter.of(withoutPictures),
];
