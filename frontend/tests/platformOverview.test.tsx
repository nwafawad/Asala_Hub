import React, { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformOverview } from '@/components/admin/PlatformOverview';
import { dictionary, fillText, type Language } from '@/lib/dictionary';
import {
  getOverviewNavLabel,
  getPlatformContent,
  type OverviewNavTabId,
} from '@/lib/platformContent';

let language: Language = 'en';

vi.mock('@/context/I18nContext', () => ({
  useI18n: () => ({
    t: dictionary[language],
    language,
    direction: language === 'ar' ? 'rtl' : 'ltr',
    setLanguage: (next: Language) => {
      language = next;
    },
    toggleLanguage: () => {
      language = language === 'en' ? 'ar' : 'en';
    },
  }),
}));

const LANGUAGES: readonly Language[] = ['en', 'ar'];

function collectText(node: ReactTestInstance | string | number | null | undefined): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node.children.map(child => collectText(child as ReactTestInstance | string)).join(' ');
}

function mountOverview(props: {
  cohortsEnabled: boolean;
  onNavigate?: (tab: string) => void;
}) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <PlatformOverview
        cohortsEnabled={props.cohortsEnabled}
        onNavigate={props.onNavigate ?? (() => {})}
      />,
    );
  });
  return tree;
}

describe('PlatformOverview and platformContent', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    language = 'en';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(
    LANGUAGES.flatMap(lang => [false, true].map(cohortsEnabled => [lang, cohortsEnabled] as const)),
  )('renders in %s (cohortsEnabled=%s) with one h1, ordered headings, and all sections visible', (lang, cohortsEnabled) => {
    language = lang;
    const t = dictionary[lang];
    const content = getPlatformContent(lang, cohortsEnabled);
    const tree = mountOverview({ cohortsEnabled });
    try {
      const text = collectText(tree.root);
      expect(text).toContain(t.about.title);
      expect(text).toContain(content.intro);
      expect(text).toContain(content.rolesSection.title);
      expect(text).toContain(content.flowSection.title);
      const steps = tree.root.findByType('ol').findAllByType('li');
      expect(steps).toHaveLength(6);
      content.flowSection.steps.forEach((step, index) => {
        const label = steps[index].findByProps({ className: 'sr-only' });
        expect(collectText(label)).toBe(fillText(t.about.stepLabel, { n: step.number }));
        expect(collectText(steps[index])).toContain(step.actor);
      });
      expect(text).toContain(content.connectivitySection.title);
      expect(text).toContain(content.behindTheScenesSection.title);
      expect(text).toContain(content.accessSection.title);
      expect(text).toContain(content.safetySection.title);
      expect(text).toContain(content.limitsSection.title);
      expect(text).toContain(content.nextSection.title);

      // Exactly one h1, followed by h2 and h3 with no skipped heading levels.
      const h1s = tree.root.findAllByType('h1');
      const h2s = tree.root.findAllByType('h2');
      const h3s = tree.root.findAllByType('h3');
      const h4s = tree.root.findAllByType('h4');
      expect(h1s).toHaveLength(1);
      expect(h2s).toHaveLength(8);
      expect(h3s.length).toBeGreaterThan(0);
      expect(h4s).toHaveLength(0);

      // Content is always readable without expanding accordions or details elements.
      expect(tree.root.findAllByType('details')).toHaveLength(0);
      expect(tree.root.findAll(node => 'aria-expanded' in node.props)).toHaveLength(0);
    } finally {
      act(() => tree.unmount());
    }
  });

  it('has identical structure in en and ar for both cohort modes', () => {
    for (const cohortsEnabled of [false, true]) {
      const en = getPlatformContent('en', cohortsEnabled);
      const ar = getPlatformContent('ar', cohortsEnabled);

      expect(ar.rolesSection.items.map(r => [r.id, r.worksOffline])).toEqual(
        en.rolesSection.items.map(r => [r.id, r.worksOffline]),
      );
      expect(ar.flowSection.steps.map(s => [s.id, s.number])).toEqual(
        en.flowSection.steps.map(s => [s.id, s.number]),
      );
      expect(ar.connectivitySection.offlineItems).toHaveLength(
        en.connectivitySection.offlineItems.length,
      );
      expect(ar.connectivitySection.onlineItems).toHaveLength(
        en.connectivitySection.onlineItems.length,
      );
      expect(ar.behindTheScenesSection.items.map(i => i.id)).toEqual(
        en.behindTheScenesSection.items.map(i => i.id),
      );
      expect(ar.accessSection.paragraphs).toHaveLength(en.accessSection.paragraphs.length);
      expect(ar.safetySection.items.map(i => i.id)).toEqual(
        en.safetySection.items.map(i => i.id),
      );
      expect(ar.limitsSection.items).toHaveLength(en.limitsSection.items.length);
      expect(ar.nextSection.links).toEqual(en.nextSection.links);

      // Verify every resolved string is non-empty in both languages.
      const allStrings = [
        en.subtitle, ar.subtitle, en.intro, ar.intro,
        ...en.rolesSection.items.flatMap(r => [r.title, r.summary]),
        ...ar.rolesSection.items.flatMap(r => [r.title, r.summary]),
        ...en.flowSection.steps.flatMap(s => [s.actor, s.title, s.body]),
        ...ar.flowSection.steps.flatMap(s => [s.actor, s.title, s.body]),
        ...en.connectivitySection.offlineItems, ...ar.connectivitySection.offlineItems,
        ...en.connectivitySection.onlineItems, ...ar.connectivitySection.onlineItems,
        ...en.behindTheScenesSection.items.flatMap(i => [i.title, i.body]),
        ...ar.behindTheScenesSection.items.flatMap(i => [i.title, i.body]),
        ...en.accessSection.paragraphs, ...ar.accessSection.paragraphs,
        ...en.safetySection.items.flatMap(i => [i.title, i.body]),
        ...ar.safetySection.items.flatMap(i => [i.title, i.body]),
        ...en.limitsSection.items, ...ar.limitsSection.items,
      ];
      for (const value of allStrings) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('hides cohort text and the Cohorts button when cohortsEnabled is false, and shows them when true', () => {
    // English
    language = 'en';
    const enDisabled = mountOverview({ cohortsEnabled: false });
    try {
      const text = collectText(enDisabled.root);
      expect(text).not.toMatch(/cohort/i);
      expect(text).toContain('When course restrictions are off, every active student can open every course.');
      expect(enDisabled.root.findAllByType('button')).toHaveLength(3);
    } finally {
      act(() => enDisabled.unmount());
    }

    const enEnabled = mountOverview({ cohortsEnabled: true });
    try {
      const text = collectText(enEnabled.root);
      expect(text).toContain('Accounts, courses, and cohorts');
      expect(text).toContain('In Preparation mode, active students still see every course');
      expect(text).toContain('Once restrictions are enforced, students see only the courses');
      expect(text).toContain(dictionary.en.placement.tab);
      expect(enEnabled.root.findAllByType('button')).toHaveLength(4);
    } finally {
      act(() => enEnabled.unmount());
    }

    // Arabic
    language = 'ar';
    const arDisabled = mountOverview({ cohortsEnabled: false });
    try {
      const text = collectText(arDisabled.root);
      expect(text).not.toContain('الدفعات');
      expect(text).not.toContain('دفعة');
      expect(text).toContain('وعند تعطيل قيود المقررات، يستطيع كل طالب نشط فتح جميع المقررات.');
      expect(arDisabled.root.findAllByType('button')).toHaveLength(3);
    } finally {
      act(() => arDisabled.unmount());
    }

    const arEnabled = mountOverview({ cohortsEnabled: true });
    try {
      const text = collectText(arEnabled.root);
      expect(text).toContain('الحسابات والمقررات والدفعات');
      expect(text).toContain('في وضع الإعداد، يظل كل طالب نشط يرى جميع المقررات');
      expect(text).toContain('وعند تطبيق القيود، لا يرى الطالب إلا المقررات');
      expect(text).toContain(dictionary.ar.placement.tab);
      expect(arEnabled.root.findAllByType('button')).toHaveLength(4);
    } finally {
      act(() => arEnabled.unmount());
    }
  });

  it.each(LANGUAGES)('calls onNavigate with valid tab IDs when buttons are clicked in %s', lang => {
    language = lang;
    const t = dictionary[lang];
    const onNavigate = vi.fn();
    const expectedTabs: readonly OverviewNavTabId[] = [
      'adminDashboard',
      'userManagement',
      'cohorts',
      'help',
    ];

    const tree = mountOverview({ cohortsEnabled: true, onNavigate });
    try {
      const buttons = tree.root.findAllByType('button');
      expect(buttons).toHaveLength(expectedTabs.length);

      for (const tabId of expectedTabs) {
        const label = getOverviewNavLabel(t, tabId);
        const button = buttons.find(btn => collectText(btn).includes(label));
        expect(button).toBeDefined();
        act(() => {
          button!.props.onClick();
        });
      }

      expect(onNavigate.mock.calls.map(call => call[0])).toEqual(expectedTabs);
    } finally {
      act(() => tree.unmount());
    }
  });
});
