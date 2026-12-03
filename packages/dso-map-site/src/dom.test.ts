import { expect, it } from 'vitest';

import { h } from './dom';

it('sets text as text, never as markup', () => {
  const el = h('p', {}, '<img src=x>');
  expect(el.children).toHaveLength(0);
  expect(el.textContent).toBe('<img src=x>');
});

it('refuses a style attribute, which the Content-Security-Policy would block', () => {
  expect(() => h('p', { style: 'color: red' })).toThrow('el.style');
});
