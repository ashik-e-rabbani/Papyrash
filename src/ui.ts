export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let toastTimer = 0;
export function toast(message: string) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (box.hidden = true), 5000);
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

export async function askName(title: string, current: string): Promise<string> {
  const input = el('input', { type: 'text', className: 'wide', value: current });
  input.setAttribute('aria-label', 'File name');
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  cancel.addEventListener('click', () => dialog().close(''));
  const form = el('form', { method: 'dialog' },
    el('h2', { textContent: title }), input,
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

export function sheet(title: string, ...content: Node[]): Promise<string> {
  const done = el('button', { className: 'primary', textContent: 'Done' });
  done.addEventListener('click', () => dialog().close('done'));
  return show([el('h2', { textContent: title }), ...content, el('div', { className: 'actions' }, done)]);
}

export function field(label: string, hint: string, control: HTMLElement): HTMLElement {
  return el('label', { className: 'field' }, el('span', {}, label, ...(hint ? [el('small', { textContent: hint })] : [])), control);
}
