import React, { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpView, type HelpRole } from '@/components/help/HelpView';
import { dictionary, fillText, type Language } from '@/lib/dictionary';
import {
  getHelpContent,
  getTabLabel,
  HELP_BLUEPRINTS,
  normalizeSearchText,
  VALID_TABS_BY_ROLE,
} from '@/lib/helpContent';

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

const ROLES: readonly HelpRole[] = ['student', 'educator', 'admin'];
const LANGUAGES: readonly Language[] = ['en', 'ar'];

function collectText(node: ReactTestInstance | string | number | null | undefined): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node.children.map(child => collectText(child as ReactTestInstance | string)).join(' ');
}

function mountHelp(props: {
  role: HelpRole;
  cohortsEnabled?: boolean;
  onNavigate?: (tab: string) => void;
  onStartTour?: () => void;
}) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <HelpView
        role={props.role}
        cohortsEnabled={props.cohortsEnabled}
        onNavigate={props.onNavigate ?? (() => {})}
        onStartTour={props.onStartTour ?? (() => {})}
      />,
    );
  });
  return tree;
}

describe('HelpView and helpContent', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    language = 'en';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(
    ROLES.flatMap(role => LANGUAGES.map(lang => [role, lang] as const)),
  )('renders %s help page in %s with ordered headings and key sections', (role, lang) => {
    language = lang;
    const t = dictionary[lang];
    const tree = mountHelp({ role, cohortsEnabled: role === 'admin' });
    try {
      const text = collectText(tree.root);
      expect(text).toContain(t.help.title);
      expect(text).toContain(t.tour.start);
      expect(text).toContain(t.help.howItWorks);
      expect(text).toContain(t.help.troubleshooting);
      expect(text).toContain(t.help.glossary);

      if (role === 'student') {
        expect(text).toContain(t.help.beforeOffline);
      } else {
        expect(text).not.toContain(t.help.beforeOffline);
      }

      // Check WCAG heading hierarchy: exactly one h1, followed by h2 and h3 with no skipped levels.
      const h1s = tree.root.findAllByType('h1');
      const h2s = tree.root.findAllByType('h2');
      const h3s = tree.root.findAllByType('h3');
      const h4s = tree.root.findAllByType('h4');
      expect(h1s).toHaveLength(1);
      expect(h2s.length).toBeGreaterThan(0);
      expect(h3s.length).toBeGreaterThan(0);
      expect(h4s).toHaveLength(0);
    } finally {
      act(() => tree.unmount());
    }
  });

  it.each(ROLES)('has identical topics, troubleshooting, and glossary IDs in en and ar for %s', role => {
    for (const cohortsEnabled of [false, true]) {
      const en = getHelpContent(role, 'en', cohortsEnabled);
      const ar = getHelpContent(role, 'ar', cohortsEnabled);

      expect(ar.steps.map(s => s.id)).toEqual(en.steps.map(s => s.id));
      expect(ar.offlineChecklist.map(c => c.id)).toEqual(en.offlineChecklist.map(c => c.id));
      expect(ar.sections.map(s => s.id)).toEqual(en.sections.map(s => s.id));

      for (let i = 0; i < en.sections.length; i++) {
        expect(ar.sections[i].topics.map(t => t.id)).toEqual(en.sections[i].topics.map(t => t.id));
        expect(ar.sections[i].topics.map(t => t.tabId)).toEqual(en.sections[i].topics.map(t => t.tabId));
        for (const topic of [...en.sections[i].topics, ...ar.sections[i].topics]) {
          expect(topic.title.trim().length).toBeGreaterThan(0);
          expect(topic.summary.trim().length).toBeGreaterThan(0);
          expect(topic.paragraphs.length).toBeGreaterThan(0);
        }
      }

      expect(ar.troubleshooting.map(q => q.id)).toEqual(en.troubleshooting.map(q => q.id));
      expect(ar.glossary.map(g => g.id)).toEqual(en.glossary.map(g => g.id));
    }
  });

  it('links only valid tab IDs for every role', () => {
    const allowedByRole: Record<HelpRole, ReadonlySet<string>> = {
      student: new Set(['dashboard', 'courses', 'assignments', 'myWork', 'progress', 'syncQueue', 'settings']),
      educator: new Set(['curriculum', 'gradeBook', 'roster', 'analytics', 'syncQueue', 'settings']),
      admin: new Set(['adminDashboard', 'userManagement', 'cohorts']),
    };

    for (const role of ROLES) {
      expect(new Set(VALID_TABS_BY_ROLE[role])).toEqual(allowedByRole[role]);

      const blueprint = HELP_BLUEPRINTS[role];
      for (const section of blueprint.sections) {
        for (const topic of section.topics) {
          if (topic.tabId) {
            expect(allowedByRole[role].has(topic.tabId)).toBe(true);
            expect(getTabLabel(dictionary.en, topic.tabId).trim().length).toBeGreaterThan(0);
            expect(getTabLabel(dictionary.ar, topic.tabId).trim().length).toBeGreaterThan(0);
          }
        }
      }
      for (const item of blueprint.troubleshooting) {
        if (item.tabId) {
          expect(allowedByRole[role].has(item.tabId)).toBe(true);
        }
      }
    }

    // When cohortsEnabled is false for admin, no item may reference 'cohorts'.
    const adminNoCohorts = getHelpContent('admin', 'en', false);
    const linkedTabs = [
      ...adminNoCohorts.sections.flatMap(s => s.topics.map(t => t.tabId)),
      ...adminNoCohorts.troubleshooting.map(q => q.tabId),
    ].filter(Boolean);
    expect(linkedTabs).not.toContain('cohorts');
  });

  it('normalizes Arabic diacritics and alef/ya/ta-marbuta variants and finds Arabic topics without diacritics', () => {
    expect(normalizeSearchText('المُزَامَنَةُ')).toBe(normalizeSearchText('المزامنه'));
    expect(normalizeSearchText('إِعَادَةُ تَعْيِينِ كَلِمَةِ المُرُور')).toBe(
      normalizeSearchText('اعاده تعيين كلمه المرور'),
    );
    expect(normalizeSearchText('أَعْمَالِي')).toBe(normalizeSearchText('اعمالي'));
    expect(normalizeSearchText('مُدَرِّسَى')).toBe(normalizeSearchText('مدرسي'));

    language = 'ar';
    const tree = mountHelp({ role: 'student' });
    try {
      const searchInput = tree.root.findByProps({ type: 'search' });

      // Type Arabic without diacritics and with plain alef + ha instead of ta-marbuta (مزامنه instead of مزامنة)
      act(() => {
        searchInput.props.onChange({ target: { value: 'طابور المزامنه' } });
      });

      const statusText = tree.root
        .findAll(node => node.type === 'p' && node.props.role === 'status')
        .map(collectText)
        .join(' ');
      expect(statusText).toContain('المواضيع المطابقة:');
      expect(statusText).not.toContain(fillText(dictionary.ar.help.resultsCount, { count: 0 }));

      const fullText = collectText(tree.root);
      expect(fullText).toContain('استخدام طابور المزامنة');

      // Type Arabic with plain alef instead of hamza on alef (اعمالي instead of أعمالي)
      act(() => {
        searchInput.props.onChange({ target: { value: 'اعمالي' } });
      });
      expect(collectText(tree.root)).toContain('قسم «أعمالي»');

      // Non-matching search shows empty state and clear button resets it
      act(() => {
        searchInput.props.onChange({ target: { value: 'xyz-nonexistent-term-999' } });
      });
      expect(collectText(tree.root)).toContain(dictionary.ar.help.noResultsTitle);

      const clearBtn = tree.root
        .findAllByType('button')
        .find(btn => collectText(btn).trim() === dictionary.ar.help.clearSearch);
      expect(clearBtn).toBeDefined();
      act(() => {
        clearBtn!.props.onClick();
      });
      expect(collectText(tree.root)).toContain(dictionary.ar.help.howItWorks);
    } finally {
      act(() => tree.unmount());
    }
  });

  it('hides admin cohorts topics unless cohortsEnabled is true', () => {
    language = 'en';
    const hiddenTree = mountHelp({ role: 'admin', cohortsEnabled: false });
    try {
      const hiddenText = collectText(hiddenTree.root);
      expect(hiddenText).not.toContain('Cohorts and student placement');
      expect(hiddenText).not.toContain('Creating cohorts, adding students, and assigning courses');
    } finally {
      act(() => hiddenTree.unmount());
    }

    const shownTree = mountHelp({ role: 'admin', cohortsEnabled: true });
    try {
      const shownText = collectText(shownTree.root);
      expect(shownText).toContain('Cohorts and student placement');
      expect(shownText).toContain('Creating cohorts, adding students, and assigning courses');
    } finally {
      act(() => shownTree.unmount());
    }
  });

  it('calls onStartTour and onNavigate with valid tab IDs when buttons are clicked', () => {
    language = 'en';
    const onNavigate = vi.fn();
    const onStartTour = vi.fn();

    const tree = mountHelp({ role: 'educator', onNavigate, onStartTour });
    try {
      const tourButton = tree.root
        .findAllByType('button')
        .find(btn => collectText(btn).includes(dictionary.en.tour.start));
      expect(tourButton).toBeDefined();
      act(() => {
        tourButton!.props.onClick();
      });
      expect(onStartTour).toHaveBeenCalledTimes(1);

      // Expand the Grade Book topic and click its tab link button
      const gradeBookToggle = tree.root
        .findAllByType('button')
        .find(btn => collectText(btn).includes('Grade Book, scoring, feedback, and Needs Revision'));
      expect(gradeBookToggle).toBeDefined();
      expect(gradeBookToggle!.props['aria-expanded']).toBe(false);

      act(() => {
        gradeBookToggle!.props.onClick();
      });
      expect(gradeBookToggle!.props['aria-expanded']).toBe(true);

      const expectedLabel = fillText(dictionary.en.help.openSection, {
        label: dictionary.en.educator.nav.gradeBook,
      });
      const navButton = tree.root
        .findAllByType('button')
        .find(btn => collectText(btn).includes(expectedLabel));
      expect(navButton).toBeDefined();

      act(() => {
        navButton!.props.onClick();
      });
      expect(onNavigate).toHaveBeenCalledWith('gradeBook');
    } finally {
      act(() => tree.unmount());
    }
  });
});
