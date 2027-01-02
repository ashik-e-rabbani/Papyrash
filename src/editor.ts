import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
  copyLineDown, defaultKeymap, history, historyKeymap, indentLess, insertTab, moveLineDown, moveLineUp, selectLine,
} from '@codemirror/commands';
import {
  bracketMatching, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, keymap, lineNumbers, rectangularSelection, scrollPastEnd,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { showMinimap } from '@replit/codemirror-minimap';
import { isAsh } from './ash';
import type { Eol } from './files';
import { type Rich, richText } from './rich';

export interface ViewSettings {
  wrap: boolean;
  lineNumbers: boolean;
  minimap: boolean;
}

/** 'page' is read only text set like a book page. 'code' is read only but keeps the monospace font. */
export type Reading = false | 'page' | 'code';

// On Android, the newer way of taking keyboard input keeps the text of the previous tab after a switch,
// and then loses what is typed. The older way does not.
(EditorView as unknown as { EDIT_CONTEXT: boolean }).EDIT_CONTEXT = false;

const language = new Compartment();
const wrap = new Compartment();
const gutter = new Compartment();
const minimap = new Compartment();
const reading = new Compartment();

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.meta], color: 'var(--c-comment)' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: 'var(--c-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: 'var(--c-string)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], color: 'var(--c-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--c-function)' },
  { tag: [t.typeName, t.className, t.tagName, t.namespace], color: 'var(--c-type)' },
  { tag: [t.propertyName, t.attributeName, t.definition(t.variableName)], color: 'var(--c-property)' },
  { tag: [t.punctuation, t.operator], color: 'var(--c-punct)' },
  { tag: t.heading, color: 'var(--c-keyword)', fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--c-function)', textDecoration: 'underline' },
  { tag: t.invalid, color: 'var(--c-bad)' },
]);

const sublimeKeys = keymap.of([
  { key: 'Mod-l', run: selectLine, preventDefault: true },
  { key: 'Ctrl-g', run: gotoLine, preventDefault: true },
  { key: 'Mod-Shift-d', run: copyLineDown, preventDefault: true },
  { mac: 'Ctrl-Cmd-ArrowUp', win: 'Ctrl-Shift-ArrowUp', linux: 'Ctrl-Shift-ArrowUp', run: moveLineUp, preventDefault: true },
  { mac: 'Ctrl-Cmd-ArrowDown', win: 'Ctrl-Shift-ArrowDown', linux: 'Ctrl-Shift-ArrowDown', run: moveLineDown, preventDefault: true },
  { key: 'Tab', run: insertTab, shift: indentLess },
]);

const wrapExt = (on: boolean): Extension => (on ? EditorView.lineWrapping : []);
const gutterExt = (on: boolean): Extension => (on ? [lineNumbers(), highlightActiveLineGutter()] : []);
const minimapExt = (on: boolean): Extension =>
  on
    ? showMinimap.of({ create: () => ({ dom: document.createElement('div') }), displayText: 'blocks', showOverlay: 'always' })
    : [];

const readingExt = (mode: Reading): Extension =>
  mode
    ? [
        EditorState.readOnly.of(true),
        EditorState.changeFilter.of(() => false),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-readonly': 'true' }), // Keeps scrolling and Find on the keyboard.
        EditorView.editorAttributes.of({ class: `reading reading-${mode}` }),
      ]
    : [];

export function createState(
  doc: string, eol: Eol, view: ViewSettings, onUpdate: Parameters<typeof EditorView.updateListener.of>[0], cursor = 0, rich?: Rich,
): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [
      // With mixed endings, only split on \n so that stray \r characters survive a save.
      eol === 'mixed' ? EditorState.lineSeparator.of('\n') : [],
      sublimeKeys,
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap]),
      history(),
      drawSelection(),
      dropCursor(),
      rich ? richText(rich) : highlightSpecialChars(), // That one would draw over the images.
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      search({ top: true }),
      scrollPastEnd(),
      syntaxHighlighting(highlight),
      EditorView.editorAttributes.compute(['selection'], (s) => ({
        class: s.selection.ranges.some((r) => !r.empty) ? 'has-selection' : '',
      })),
      EditorView.contentAttributes.of({ 'aria-label': 'Editor', spellcheck: 'false' }),
      language.of([]),
      wrap.of(wrapExt(view.wrap)),
      gutter.of(gutterExt(view.lineNumbers)),
      minimap.of(minimapExt(view.minimap)),
      reading.of([]),
      EditorView.updateListener.of(onUpdate),
    ],
  });
  const at = Math.min(cursor, state.doc.length);
  return at ? state.update({ selection: { anchor: at } }).state : state;
}

export const viewEffects = (v: ViewSettings, read: Reading) => [
  reading.reconfigure(readingExt(read)),
  wrap.reconfigure(wrapExt(v.wrap)),
  gutter.reconfigure(gutterExt(v.lineNumbers)),
  minimap.reconfigure(minimapExt(v.minimap)),
];

export function describe(name: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(languages, name);
}

/** Code gets bracket pairing. Plain text and Markdown do not, since it gets in the way of prose. */
export async function languageEffect(name: string) {
  const desc = isAsh(name) ? null : describe(name);
  if (!desc) return language.reconfigure([]);
  const support = await desc.load();
  return language.reconfigure(
    desc.name === 'Markdown' ? support : [support, closeBrackets(), bracketMatching(), indentOnInput()],
  );
}
