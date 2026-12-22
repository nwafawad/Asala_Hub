'use client';

import React, { useId, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowRight,
  Award,
  BarChart3,
  BookMarked,
  BookOpen,
  BookPlus,
  CheckCircle2,
  ChevronDown,
  Compass,
  FileText,
  GraduationCap,
  HelpCircle,
  LayoutDashboard,
  RefreshCw,
  Search,
  Settings,
  Shield,
  UserCog,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { fillText } from '@/lib/dictionary';
import {
  getHelpContent,
  getTabLabel,
  matchesSearchQuery,
  type AnyHelpTabId,
  type HelpIconName,
} from '@/lib/helpContent';

export type HelpRole = 'student' | 'educator' | 'admin';

export interface HelpViewProps {
  role: HelpRole;
  cohortsEnabled?: boolean;
  onNavigate: (tab: string) => void;
  onStartTour: () => void;
}

const SECTION_ICONS: Record<HelpIconName, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  wifi: Wifi,
  wifiOff: WifiOff,
  bookOpen: BookOpen,
  fileText: FileText,
  archive: Archive,
  activity: Activity,
  refresh: RefreshCw,
  shield: Shield,
  settings: Settings,
  bookPlus: BookPlus,
  award: Award,
  users: Users,
  barChart: BarChart3,
  dashboard: LayoutDashboard,
  userCog: UserCog,
  graduationCap: GraduationCap,
  helpCircle: HelpCircle,
  bookMarked: BookMarked,
  checkCircle: CheckCircle2,
};

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background';

export function HelpView({ role, cohortsEnabled = false, onNavigate, onStartTour }: HelpViewProps) {
  const { t, language } = useI18n();
  const baseId = useId();
  const [query, setQuery] = useState('');
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedInSearch, setCollapsedInSearch] = useState<ReadonlySet<string>>(() => new Set());
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());

  const content = useMemo(
    () => getHelpContent(role, language, cohortsEnabled),
    [role, language, cohortsEnabled],
  );

  const isSearching = query.trim().length > 0;

  const filteredSections = useMemo(() => {
    if (!isSearching) return content.sections;
    return content.sections
      .map(section => ({
        ...section,
        topics: section.topics.filter(topic => matchesSearchQuery(topic.searchText, query)),
      }))
      .filter(section => section.topics.length > 0);
  }, [content.sections, isSearching, query]);

  const filteredTroubleshooting = useMemo(() => {
    if (!isSearching) return content.troubleshooting;
    return content.troubleshooting.filter(item => matchesSearchQuery(item.searchText, query));
  }, [content.troubleshooting, isSearching, query]);

  const filteredGlossary = useMemo(() => {
    if (!isSearching) return content.glossary;
    return content.glossary.filter(entry => matchesSearchQuery(entry.searchText, query));
  }, [content.glossary, isSearching, query]);

  const allExpandableIds = useMemo(() => {
    const ids: string[] = [];
    for (const section of content.sections) {
      for (const topic of section.topics) ids.push(topic.id);
    }
    for (const item of content.troubleshooting) ids.push(item.id);
    return ids;
  }, [content.sections, content.troubleshooting]);

  const topicMatchCount = filteredSections.reduce((sum, section) => sum + section.topics.length, 0);
  const totalMatches = topicMatchCount + filteredTroubleshooting.length + filteredGlossary.length;

  const isItemOpen = (id: string) => (isSearching ? !collapsedInSearch.has(id) : openIds.has(id));

  const toggleItem = (id: string) => {
    if (isSearching) {
      setCollapsedInSearch(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else {
      setOpenIds(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
  };

  const allExpanded = allExpandableIds.length > 0 && allExpandableIds.every(id => openIds.has(id));

  const toggleAll = () => {
    if (allExpanded) {
      setOpenIds(new Set());
    } else {
      setOpenIds(new Set(allExpandableIds));
    }
  };

  const handleQueryChange = (nextValue: string) => {
    setQuery(nextValue);
    setCollapsedInSearch(new Set());
  };

  const toggleChecklist = (id: string) => {
    setCheckedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderTabButton = (tabId: AnyHelpTabId) => {
    const label = getTabLabel(t, tabId);
    return (
      <div className="pt-1">
        <button
          type="button"
          onClick={() => onNavigate(tabId)}
          className={`inline-flex min-h-11 items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/15 transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
        >
          <span>{fillText(t.help.openSection, { label })}</span>
          <ArrowRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" />
        </button>
      </div>
    );
  };

  const searchInputId = `${baseId}-search`;

  return (
    <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 pb-8 [overflow-wrap:anywhere]">
      {/* Page Header */}
      <header className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 className="flex items-center gap-2.5 font-heading text-2xl font-bold text-foreground">
              <HelpCircle aria-hidden="true" className="size-6 shrink-0 text-primary" />
              <span>{t.help.title}</span>
            </h1>
            <p className="text-sm text-muted-foreground leading-relaxed">{content.subtitle}</p>
            <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <WifiOff aria-hidden="true" className="size-4 shrink-0 text-primary" />
              <span>{t.help.offlineNote}</span>
            </p>
          </div>

          <button
            type="button"
            onClick={onStartTour}
            className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-xs hover:opacity-90 transition-opacity motion-reduce:transition-none cursor-pointer self-start ${FOCUS_RING}`}
          >
            <Compass aria-hidden="true" className="size-4 shrink-0" />
            <span>{t.tour.start}</span>
          </button>
        </div>

        {/* Search Field */}
        <div role="search" className="flex flex-col gap-2 pt-2 border-t border-border">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={searchInputId} className="text-sm font-semibold text-foreground">
              {t.help.searchLabel}
            </label>
            {!isSearching && allExpandableIds.length > 0 && (
              <button
                type="button"
                onClick={toggleAll}
                className={`inline-flex min-h-11 items-center rounded-xl px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/10 transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
              >
                {allExpanded ? t.help.collapseAll : t.help.expandAll}
              </button>
            )}
          </div>

          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute start-3.5 size-4 text-muted-foreground"
            />
            <input
              id={searchInputId}
              type="search"
              value={query}
              onChange={event => handleQueryChange(event.target.value)}
              placeholder={t.help.searchPlaceholder}
              autoComplete="off"
              className={`min-h-11 w-full min-w-0 rounded-xl border border-border bg-background ps-10 pe-12 py-2.5 text-sm text-foreground placeholder:text-muted-foreground ${FOCUS_RING}`}
            />
            {isSearching && (
              <button
                type="button"
                onClick={() => handleQueryChange('')}
                aria-label={t.help.clearSearch}
                className={`absolute end-1 inline-flex size-11 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>

          <p
            role="status"
            aria-live="polite"
            className="min-h-5 text-sm text-muted-foreground"
          >
            {isSearching ? fillText(t.help.resultsCount, { count: totalMatches }) : ''}
          </p>
        </div>
      </header>

      {/* Student Prominent "Before you go offline" Checklist Card */}
      {!isSearching && role === 'student' && content.offlineChecklist.length > 0 && (
        <section
          aria-labelledby={`${baseId}-offline-checklist`}
          className="rounded-2xl border border-primary/30 bg-primary/5 p-5 sm:p-6 shadow-xs flex flex-col gap-4"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 aria-hidden="true" className="size-5 shrink-0 text-primary" />
            <h2 id={`${baseId}-offline-checklist`} className="font-heading text-lg font-bold text-foreground">
              {t.help.beforeOffline}
            </h2>
          </div>

          <ul className="flex flex-col gap-2">
            {content.offlineChecklist.map(item => {
              const checked = checkedIds.has(item.id);
              return (
                <li key={item.id}>
                  <label
                    className={`flex min-h-11 items-start gap-3 rounded-xl border p-3 text-sm leading-relaxed cursor-pointer transition-colors motion-reduce:transition-none ${
                      checked
                        ? 'border-primary/40 bg-card/80 text-muted-foreground line-through'
                        : 'border-border bg-card text-foreground hover:border-primary/30'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleChecklist(item.id)}
                      className={`mt-1 size-4 shrink-0 accent-primary cursor-pointer ${FOCUS_RING}`}
                    />
                    <span className="min-w-0 flex-1">{item.text}</span>
                  </label>
                </li>
              );
            })}
          </ul>

          {renderTabButton('courses')}
        </section>
      )}

      {/* How Asala Hub Works (3-4 Steps) */}
      {!isSearching && content.steps.length > 0 && (
        <section
          aria-labelledby={`${baseId}-how-it-works`}
          className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
        >
          <h2 id={`${baseId}-how-it-works`} className="font-heading text-lg font-bold text-foreground">
            {t.help.howItWorks}
          </h2>
          <ol
            className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${
              content.steps.length >= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
            }`}
          >
            {content.steps.map(step => (
              <li
                key={step.id}
                className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-background p-4"
              >
                <h3 className="font-heading text-sm font-bold text-primary">{step.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Empty Search State */}
      {isSearching && totalMatches === 0 && (
        <section
          role="status"
          aria-labelledby={`${baseId}-empty-title`}
          className="rounded-2xl border border-dashed border-border bg-card p-6 sm:p-8 text-center flex flex-col items-center gap-3"
        >
          <Search aria-hidden="true" className="size-8 text-muted-foreground" />
          <h2 id={`${baseId}-empty-title`} className="font-heading text-lg font-bold text-foreground">
            {t.help.noResultsTitle}
          </h2>
          <p className="max-w-md text-sm text-muted-foreground leading-relaxed">{t.help.noResultsBody}</p>
          <button
            type="button"
            onClick={() => handleQueryChange('')}
            className={`mt-1 inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 transition-opacity motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
          >
            {t.help.clearSearch}
          </button>
        </section>
      )}

      {/* Themed Topic Sections */}
      {filteredSections.map(section => {
        const SectionIcon = SECTION_ICONS[section.icon];
        const headingId = `${baseId}-section-${section.id}`;
        return (
          <section key={section.id} aria-labelledby={headingId} className="flex flex-col gap-3">
            <h2 id={headingId} className="flex items-center gap-2 font-heading text-lg font-bold text-foreground">
              <SectionIcon aria-hidden={true} className="size-5 shrink-0 text-primary" />
              <span>{section.title}</span>
            </h2>

            <div className="flex flex-col gap-2.5">
              {section.topics.map(topic => {
                const open = isItemOpen(topic.id);
                const buttonId = `${baseId}-btn-${topic.id}`;
                const panelId = `${baseId}-panel-${topic.id}`;
                return (
                  <article
                    key={topic.id}
                    className="rounded-2xl border border-border bg-card shadow-xs overflow-hidden"
                  >
                    <h3 className="m-0">
                      <button
                        type="button"
                        id={buttonId}
                        aria-expanded={open}
                        aria-controls={panelId}
                        onClick={() => toggleItem(topic.id)}
                        className={`flex min-h-11 w-full items-start justify-between gap-3 p-4 text-start hover:bg-muted/40 transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="font-heading text-base font-bold text-foreground">
                            {topic.title}
                          </span>
                          <span className="text-sm font-normal text-muted-foreground leading-relaxed">
                            {topic.summary}
                          </span>
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`mt-1 size-5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${
                            open ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    </h3>

                    {open && (
                      <div
                        id={panelId}
                        role="region"
                        aria-labelledby={buttonId}
                        className="flex flex-col gap-3 border-t border-border px-4 pb-4 pt-3 text-sm text-foreground leading-relaxed"
                      >
                        {topic.paragraphs.map((paragraph, index) => (
                          <p key={index}>{paragraph}</p>
                        ))}

                        {topic.bullets.length > 0 && (
                          <ul className="list-disc space-y-2 ps-5">
                            {topic.bullets.map((bullet, index) => (
                              <li key={index}>{bullet}</li>
                            ))}
                          </ul>
                        )}

                        {topic.note && (
                          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-950 dark:text-amber-200">
                            {topic.note}
                          </p>
                        )}

                        {topic.tabId && renderTabButton(topic.tabId)}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}

      {/* Troubleshooting Section */}
      {filteredTroubleshooting.length > 0 && (
        <section aria-labelledby={`${baseId}-troubleshooting`} className="flex flex-col gap-3">
          <h2
            id={`${baseId}-troubleshooting`}
            className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
          >
            <HelpCircle aria-hidden="true" className="size-5 shrink-0 text-primary" />
            <span>{t.help.troubleshooting}</span>
          </h2>

          <div className="flex flex-col gap-2.5">
            {filteredTroubleshooting.map(item => {
              const open = isItemOpen(item.id);
              const buttonId = `${baseId}-btn-${item.id}`;
              const panelId = `${baseId}-panel-${item.id}`;
              return (
                <article
                  key={item.id}
                  className="rounded-2xl border border-border bg-card shadow-xs overflow-hidden"
                >
                  <h3 className="m-0">
                    <button
                      type="button"
                      id={buttonId}
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => toggleItem(item.id)}
                      className={`flex min-h-11 w-full items-center justify-between gap-3 p-4 text-start hover:bg-muted/40 transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING}`}
                    >
                      <span className="min-w-0 flex-1 font-heading text-base font-bold text-foreground">
                        {item.question}
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className={`size-5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none ${
                          open ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  </h3>

                  {open && (
                    <div
                      id={panelId}
                      role="region"
                      aria-labelledby={buttonId}
                      className="flex flex-col gap-3 border-t border-border px-4 pb-4 pt-3 text-sm text-foreground leading-relaxed"
                    >
                      {item.answer.map((paragraph, index) => (
                        <p key={index}>{paragraph}</p>
                      ))}
                      {item.tabId && renderTabButton(item.tabId)}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Glossary Section */}
      {filteredGlossary.length > 0 && (
        <section aria-labelledby={`${baseId}-glossary`} className="flex flex-col gap-3">
          <h2
            id={`${baseId}-glossary`}
            className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
          >
            <BookMarked aria-hidden="true" className="size-5 shrink-0 text-primary" />
            <span>{t.help.glossary}</span>
          </h2>

          <dl className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredGlossary.map(entry => (
              <div
                key={entry.id}
                className="rounded-2xl border border-border bg-card p-4 shadow-xs flex flex-col gap-1"
              >
                <dt className="font-heading text-sm font-bold text-foreground">{entry.term}</dt>
                <dd className="text-sm text-muted-foreground leading-relaxed">{entry.definition}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
