import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@/context/I18nContext';
import { preferredLanguage } from '@/lib/language';

const stored = new Map<string, string>();
let page: { cookie: string; documentElement: { lang: string; dir: string } };
let i18n: ReturnType<typeof useI18n>;
let tree: ReactTestRenderer;
const Probe = () => { i18n = useI18n(); return null; };
const mount = (initialLanguage?: 'en' | 'ar') => act(async () => {
  tree = create(<I18nProvider initialLanguage={initialLanguage}><Probe /></I18nProvider>);
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stored.clear();
  page = { cookie: '', documentElement: { lang: '', dir: '' } };
  vi.stubGlobal('document', page);
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  vi.unstubAllGlobals();
});

it.each([
  ['fr-FR,fr;q=0.9,ar;q=0.8,en;q=0.7', 'ar'],
  ['ar', 'ar'],
  ['AR-eg', 'ar'],
  ['ar-SD;q=0.5, en-US;q=0.9', 'en'],
  ['en;q=0, ar;q=0.1', 'ar'],
  ['*, ar;q=0.5', 'ar'],
  ['fr-FR, *', 'en'],
  ['arn, ;;, ar;q=abc, ar;q=7', 'en'],
  ['', 'en'],
  [null, 'en'],
])('picks a language for Accept-Language %s', (header, expected) => {
  expect(preferredLanguage(undefined, header)).toBe(expected);
});

it('lets a valid cookie win over the header', () => {
  expect(preferredLanguage('en', 'ar')).toBe('en');
  expect(preferredLanguage('ar', 'en')).toBe('ar');
  expect(preferredLanguage('fr', 'ar')).toBe('ar');
});

it('starts in the detected language without saving it', async () => {
  await mount('ar');
  expect(i18n.language).toBe('ar');
  expect(page.documentElement).toEqual({ lang: 'ar', dir: 'rtl' });
  expect(stored.size).toBe(0);
  expect(page.cookie).toBe('');
  await act(async () => i18n.toggleLanguage());
  expect(stored.get('asala_lang')).toBe('en');
  expect(page.cookie).toContain('asala_lang=en;');
});

it('prefers a saved choice and restores its cookie', async () => {
  stored.set('asala_lang', 'en');
  await mount('ar');
  expect(i18n.language).toBe('en');
  expect(page.cookie).toContain('asala_lang=en;');
});

it('defaults to English', async () => {
  await mount();
  expect(i18n.language).toBe('en');
});
