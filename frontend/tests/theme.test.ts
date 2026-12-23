import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync('src/app/globals.css', 'utf8');
const tokens = Object.fromEntries(
  [...css.split('.dark {')[1].split('}')[0].matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]]));

function color(name: string): string {
  const alias = tokens[name].match(/^var\(--([\w-]+)\)$/);
  return alias ? color(alias[1]) : tokens[name];
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first: string, second: string) {
  const [dark, light] = [luminance(color(first)), luminance(color(second))].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

const surfaces = ['background', 'card', 'muted'];
const text = ['foreground', 'muted-foreground', 'primary', 'destructive'];

it.each([
  ...surfaces.flatMap(surface => text.map(name => [name, surface])),
  ['primary-foreground', 'action'],
  ['primary-foreground', 'action-hover'],
  ['destructive-foreground', 'destructive'],
])('dark %s on %s meets WCAG AA for text', (foreground, background) => {
  expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
});

it.each(['background', 'card'])('dark input borders stand out on %s', surface => {
  expect(contrast('input', surface)).toBeGreaterThanOrEqual(3);
});
