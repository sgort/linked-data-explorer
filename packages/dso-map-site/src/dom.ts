type Child = Node | string | null | false;
type Props = Record<string, string | number | boolean | null | ((event: Event) => void)>;

/**
 * An element with attributes, listeners (`onclick: fn`) and children. Text is
 * always set as text, so nothing from DSO can become markup. `style` is refused:
 * the Content-Security-Policy blocks it, use `el.style`.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === 'style') throw new Error('Set styles through el.style');
    if (typeof value === 'function') el.addEventListener(name.slice(2), value);
    else if (value === true) el.setAttribute(name, '');
    else if (value !== null && value !== false) el.setAttribute(name, String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return el;
}

/** Replaces the children, and keeps the focus on the element with the same id. */
export function fill(el: HTMLElement, ...children: Child[]): void {
  const focused = el.contains(document.activeElement) ? document.activeElement?.id : '';
  el.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== false));
  if (focused) document.getElementById(focused)?.focus();
}

export interface Segment {
  share: number;
  color: string;
}

/** A thin bar. Decoration: the same figures are always next to it as text. */
export function bar(segments: Segment[]): HTMLElement {
  return h(
    'div',
    { class: 'flex h-1.5 overflow-hidden rounded bg-slate-100', 'aria-hidden': 'true' },
    ...segments.map(({ share, color }) => {
      const part = h('div', { class: 'h-full' });
      part.style.width = `${share * 100}%`;
      part.style.backgroundColor = color;
      return part;
    })
  );
}

export const sectionTitle = (text: string) =>
  h(
    'h3',
    { class: 'mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500' },
    text
  );
