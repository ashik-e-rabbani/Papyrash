export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let toastTimer = 0;
/** With an action, a button is shown too, and the message stays longer. */
export function toast(message: string, action?: [label: string, run: () => void]) {
  const box = $('toast');
  box.textContent = message;
  if (action) {
    const b = el('button', { textContent: action[0] });
    b.addEventListener('click', () => {
      box.hidden = true;
      action[1]();
    });
    box.append(b);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (box.hidden = true), action ? 12000 : 5000);
}

const dialog = () => $<HTMLDialogElement>('dialog');

function show(content: Node[]): Promise<string> {
  const d = dialog();
  if (d.open) d.close('');
  d.returnValue = '';
  d.replaceChildren(...content);
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue), { once: true }));
}

export const dialogOpen = () => dialog().open;

/** Buttons are [value, label]. The last one is the main action. Escape returns ''. */
export function ask(title: string, text: string, buttons: [string, string][]): Promise<string> {
  const actions = el('div', { className: 'actions' });
  buttons.forEach(([value, label], i) => {
    const b = el('button', { textContent: label, className: i === buttons.length - 1 ? 'primary' : '' });
    b.addEventListener('click', () => dialog().close(value));
    actions.append(b);
  });
  return show([el('h2', { textContent: title }), el('p', { textContent: text }), actions]);
}

export const FILE_TYPES: [string, string][] = [
  ['txt', 'Plain text'], ['ash', 'Papyrash note'], ['md', 'Markdown'], ['html', 'HTML'], ['css', 'CSS'], ['json', 'JSON'], ['js', 'JavaScript'],
  ['ts', 'TypeScript'], ['py', 'Python'], ['xml', 'XML'], ['yaml', 'YAML'], ['csv', 'CSV'],
];

const extensionOf = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** With `types`, also offers a list of file types that sets the ending of the name. */
export async function askName(title: string, current: string, types = false): Promise<string> {
  const input = el('input', { type: 'text', className: 'wide', value: current });
  input.setAttribute('aria-label', 'File name');
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  cancel.addEventListener('click', () => dialog().close(''));
  const form = el('form', { method: 'dialog' },
    el('h2', { textContent: title }), input, ...(types ? [typeField(input)] : []),
    el('div', { className: 'actions' }, cancel, el('button', { className: 'primary', textContent: 'Save' })));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    dialog().close(input.value.trim());
  });
  const answer = show([form]);
  input.focus();
  const dot = current.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : current.length);
  return answer;
}

function typeField(input: HTMLInputElement): HTMLElement {
  const list = el('select');
  const ext = extensionOf(input.value);
  if (!FILE_TYPES.some(([e]) => e === ext)) list.append(new Option(ext ? `Same type (.${ext})` : 'No type', ext));
  FILE_TYPES.forEach(([e, label]) => list.append(new Option(`${label} (.${e})`, e, false, e === ext)));
  list.addEventListener('change', () => {
    const dot = input.value.lastIndexOf('.');
    const base = dot > 0 ? input.value.slice(0, dot) : input.value;
    input.value = list.value ? `${base}.${list.value}` : base;
  });
  input.addEventListener('input', () => {
    if ([...list.options].some((o) => o.value === extensionOf(input.value))) list.value = extensionOf(input.value);
  });
  return field('File type', 'Only Papyrash notes keep formatting and images.', list);
}

/** A small menu next to a button. Closes on Escape, on a click elsewhere, or after a choice. */
export function openMenu(anchor: HTMLElement, items: { label: string; danger?: boolean; run: () => void }[]) {
  const menu = $('menu');
  const buttons = items.map(({ label, danger, run }) => {
    const b = el('button', { textContent: label, className: danger ? 'danger' : '' });
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => {
      menu.hidePopover();
      run();
    });
    return b;
  });
  menu.replaceChildren(...buttons);
  menu.onkeydown = (e) => {
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    buttons[(to + buttons.length) % buttons.length].focus();
  };
  if (menu.matches(':popover-open')) menu.hidePopover();
  menu.showPopover();
  const at = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(at.left, innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${at.bottom + menu.offsetHeight + 4 > innerHeight ? Math.max(4, at.top - menu.offsetHeight) : at.bottom}px`;
  buttons[0].focus();
}

export function sheet(title: string, ...content: Node[]): Promise<string> {
  const done = el('button', { className: 'primary', textContent: 'Done' });
  done.addEventListener('click', () => dialog().close('done'));
  return show([el('h2', { textContent: title }), ...content, el('div', { className: 'actions' }, done)]);
}

export function field(label: string, hint: string, control: HTMLElement): HTMLElement {
  return el('label', { className: 'field' }, el('span', {}, label, ...(hint ? [el('small', { textContent: hint })] : [])), control);
}
