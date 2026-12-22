'use client';

import React, { useId, useMemo } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  GraduationCap,
  HelpCircle,
  Info,
  Layers,
  LayoutDashboard,
  RefreshCw,
  Shield,
  UserCog,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { fillText } from '@/lib/dictionary';
import {
  getOverviewNavLabel,
  getPlatformContent,
  type OverviewNavTabId,
  type OverviewRoleId,
} from '@/lib/platformContent';

export interface PlatformOverviewProps {
  cohortsEnabled: boolean;
  onNavigate: (tab: string) => void;
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background';

const ROLE_ICONS: Record<
  OverviewRoleId,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
> = {
  student: GraduationCap,
  educator: BookOpen,
  admin: UserCog,
};

const NAV_ICONS: Record<
  OverviewNavTabId,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
> = {
  adminDashboard: LayoutDashboard,
  userManagement: Users,
  cohorts: GraduationCap,
  help: HelpCircle,
};

export function PlatformOverview({ cohortsEnabled, onNavigate }: PlatformOverviewProps) {
  const { t, language } = useI18n();
  const baseId = useId();

  const content = useMemo(
    () => getPlatformContent(language, cohortsEnabled),
    [language, cohortsEnabled],
  );

  return (
    <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 pb-8 [overflow-wrap:anywhere]">
      {/* 1. What Asala Hub is and who it is for */}
      <header className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="flex items-center gap-2.5 font-heading text-2xl font-bold text-foreground">
            <Info aria-hidden="true" className="size-6 shrink-0 text-primary" />
            <span>{t.about.title}</span>
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">{content.subtitle}</p>
        </div>
        <p className="border-t border-border pt-3 text-sm text-foreground leading-relaxed">
          {content.intro}
        </p>
      </header>

      {/* 2. Who does what */}
      <section
        aria-labelledby={`${baseId}-roles`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <h2
          id={`${baseId}-roles`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <Users aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span>{content.rolesSection.title}</span>
        </h2>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {content.rolesSection.items.map(role => {
            const RoleIcon = ROLE_ICONS[role.id];
            return (
              <article
                key={role.id}
                className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-background p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 font-heading text-base font-bold text-foreground">
                    <RoleIcon aria-hidden={true} className="size-4 shrink-0 text-primary" />
                    <span>{role.title}</span>
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-sm font-medium ${
                      role.worksOffline
                        ? 'border-emerald-700/30 bg-emerald-500/10 text-emerald-900 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                        : 'border-amber-700/30 bg-amber-500/10 text-amber-950 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-200'
                    }`}
                  >
                    {role.worksOffline ? (
                      <WifiOff aria-hidden="true" className="size-3.5 shrink-0" />
                    ) : (
                      <Wifi aria-hidden="true" className="size-3.5 shrink-0" />
                    )}
                    <span>{role.worksOffline ? t.about.worksOffline : t.about.onlineOnly}</span>
                  </span>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed">{role.summary}</p>
              </article>
            );
          })}
        </div>
      </section>

      {/* 3. How work travels (6-step visual flow) */}
      <section
        aria-labelledby={`${baseId}-flow`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <div className="flex flex-col gap-1">
          <h2
            id={`${baseId}-flow`}
            className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
          >
            <RefreshCw aria-hidden="true" className="size-5 shrink-0 text-primary" />
            <span>{content.flowSection.title}</span>
          </h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {content.flowSection.intro}
          </p>
        </div>

        <ol role="list" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {content.flowSection.steps.map((step, index) => {
            const isLast = index === content.flowSection.steps.length - 1;
            return (
              <li
                key={step.id}
                className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-background p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="sr-only">{fillText(t.about.stepLabel, { n: step.number })}</span>
                    <span
                      aria-hidden="true"
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground dark:bg-emerald-800"
                    >
                      {step.number}
                    </span>
                    <span className="min-w-0 rounded-md bg-muted px-2 py-0.5 text-sm font-medium text-foreground">
                      {step.actor}
                    </span>
                  </div>

                  {isLast ? (
                    <CheckCircle2
                      aria-hidden="true"
                      className="size-4 shrink-0 text-emerald-700 dark:text-emerald-300"
                    />
                  ) : (
                    <>
                      <ArrowDown
                        aria-hidden="true"
                        className="size-4 shrink-0 text-primary sm:hidden"
                      />
                      <ArrowRight
                        aria-hidden="true"
                        className="hidden size-4 shrink-0 text-primary sm:inline-block rtl:rotate-180"
                      />
                    </>
                  )}
                </div>

                <h3 className="font-heading text-base font-bold text-foreground">{step.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{step.body}</p>
              </li>
            );
          })}
        </ol>
      </section>

      {/* 4. Online and offline */}
      <section
        aria-labelledby={`${baseId}-connectivity`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <h2
          id={`${baseId}-connectivity`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <WifiOff aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span>{content.connectivitySection.title}</span>
        </h2>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-emerald-700/30 bg-emerald-500/5 p-4 dark:border-emerald-400/30">
            <h3 className="flex items-center gap-2 font-heading text-base font-bold text-emerald-900 dark:text-emerald-200">
              <WifiOff aria-hidden="true" className="size-4 shrink-0" />
              <span>{content.connectivitySection.offlineTitle}</span>
            </h3>
            <ul className="list-disc space-y-2 ps-5 text-sm text-foreground leading-relaxed">
              {content.connectivitySection.offlineItems.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>

          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-amber-700/30 bg-amber-500/5 p-4 dark:border-amber-400/30">
            <h3 className="flex items-center gap-2 font-heading text-base font-bold text-amber-950 dark:text-amber-200">
              <Wifi aria-hidden="true" className="size-4 shrink-0" />
              <span>{content.connectivitySection.onlineTitle}</span>
            </h3>
            <ul className="list-disc space-y-2 ps-5 text-sm text-foreground leading-relaxed">
              {content.connectivitySection.onlineItems.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 5. What happens behind the scenes */}
      <section
        aria-labelledby={`${baseId}-behind-scenes`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <h2
          id={`${baseId}-behind-scenes`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <Layers aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span>{content.behindTheScenesSection.title}</span>
        </h2>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {content.behindTheScenesSection.items.map(item => (
            <div
              key={item.id}
              className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-background p-4"
            >
              <h3 className="font-heading text-base font-bold text-foreground">{item.title}</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 6. Accounts, courses (and cohorts when enabled) */}
      <section
        aria-labelledby={`${baseId}-access`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-3"
      >
        <h2
          id={`${baseId}-access`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <GraduationCap aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span>{content.accessSection.title}</span>
        </h2>

        <div className="flex flex-col gap-2.5 text-sm text-foreground leading-relaxed">
          {content.accessSection.paragraphs.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      </section>

      {/* 7. Keeping data safe */}
      <section
        aria-labelledby={`${baseId}-safety`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <h2
          id={`${baseId}-safety`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <Shield aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <span>{content.safetySection.title}</span>
        </h2>

        <div className="flex flex-col gap-3">
          {content.safetySection.items.map(item => (
            <div
              key={item.id}
              className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-background p-4"
            >
              <h3 className="font-heading text-base font-bold text-foreground">{item.title}</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 8. Good to know */}
      <section
        aria-labelledby={`${baseId}-limits`}
        className="rounded-2xl border border-amber-700/30 bg-amber-500/5 p-5 sm:p-6 shadow-xs flex flex-col gap-3 dark:border-amber-400/30"
      >
        <h2
          id={`${baseId}-limits`}
          className="flex items-center gap-2 font-heading text-lg font-bold text-foreground"
        >
          <AlertCircle
            aria-hidden="true"
            className="size-5 shrink-0 text-amber-800 dark:text-amber-300"
          />
          <span>{content.limitsSection.title}</span>
        </h2>

        <ul className="list-disc space-y-2 ps-5 text-sm text-foreground leading-relaxed">
          {content.limitsSection.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      </section>

      {/* 9. Navigation buttons */}
      <section
        aria-labelledby={`${baseId}-next`}
        className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-xs flex flex-col gap-4"
      >
        <div className="flex flex-col gap-1">
          <h2 id={`${baseId}-next`} className="font-heading text-lg font-bold text-foreground">
            {content.nextSection.title}
          </h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {content.nextSection.body}
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          {content.nextSection.links.map(tabId => {
            const Icon = NAV_ICONS[tabId];
            const label = getOverviewNavLabel(t, tabId);
            const isHelp = tabId === 'help';
            return (
              <button
                key={tabId}
                type="button"
                onClick={() => onNavigate(tabId)}
                className={`inline-flex min-h-11 items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors motion-reduce:transition-none cursor-pointer ${FOCUS_RING} ${
                  isHelp
                    ? 'bg-primary text-primary-foreground shadow-xs hover:opacity-90 dark:bg-emerald-800'
                    : 'border border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 dark:text-emerald-200'
                }`}
              >
                <Icon aria-hidden={true} className="size-4 shrink-0" />
                <span>{label}</span>
                <ArrowRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
