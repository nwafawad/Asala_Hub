'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Languages } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { useOverlay } from '@/context/OverlayContext';
import { useSync } from '@/context/SyncContext';
import { fillText } from '@/lib/dictionary';
import { tourLabels, tourSteps } from '@/lib/tourContent';
import { useTourPosition } from './useTourPosition';

const seenThisSession = new Set<string>();

interface TourProps {
  blocked: boolean;
  cohortsEnabled?: boolean;
  children: (startTour: () => void) => React.ReactNode;
}

// Also yield to dialogs outside the shell, including portalled sync sign-in and system messages.
function useOtherDialog(watching: boolean) {
  // Check before mounting the native modal, so an existing prompt never loses focus.
  const [busy, setBusy] = useState(true);
  useLayoutEffect(() => {
    if (!watching) {
      setBusy(true);
      return;
    }
    if (typeof MutationObserver === 'undefined') {
      setBusy(false);
      return;
    }
    const check = () => setBusy(!!document.querySelector(
      '[role="dialog"], [role="alertdialog"], dialog[open]:not([data-asala-tour])'
    ));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['open', 'role'] });
    return () => observer.disconnect();
  }, [watching]);
  return busy;
}

// The shell keys this component (or its workspace) by account.
export function GuidedTour({ blocked, cohortsEnabled, children }: TourProps) {
  const { user, isRestoring, isReAuthModalOpen } = useAuth();
  const { hasLockedWork, stale } = useSync();
  const { activeModal } = useOverlay();
  const key = user && `asala:tour:v1:${user.id}`;
  const [index, setIndex] = useState<number | null>(null);
  const waiting = blocked || isRestoring || isReAuthModalOpen || hasLockedWork || stale || !!activeModal;
  const otherDialog = useOtherDialog(index !== null && !waiting);

  useEffect(() => {
    if (!key || seenThisSession.has(key)) return;
    try {
      if (localStorage.getItem(key) === '1') return;
    } catch { /* Fall back to this session. */ }
    setIndex(0);
  }, [key]);

  function close() {
    if (key) {
      seenThisSession.add(key);
      try { localStorage.setItem(key, '1'); }
      catch { /* Private browsing may block storage. */ }
    }
    setIndex(null);
  }

  return <>
    {children(() => setIndex(0))}
    {user && index !== null && !waiting && !otherDialog && (
      <TourDialog steps={tourSteps(user.role, cohortsEnabled)} index={index} move={setIndex} close={close} />
    )}
  </>;
}

interface DialogProps {
  steps: ReturnType<typeof tourSteps>;
  index: number;
  move: (index: number) => void;
  close: () => void;
}

function TourDialog({ steps, index, move, close }: DialogProps) {
  const { t, language, direction, toggleLanguage } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const current = Math.min(index, steps.length - 1);
  const step = steps[current];
  const last = current === steps.length - 1;
  const count = fillText(t.tour.step, {
    current: (current + 1).toLocaleString(language), total: steps.length.toLocaleString(language),
  });

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const previous = document.activeElement;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    // Older mobile browsers can display the same panel without the native top layer.
    if (modal.showModal) modal.showModal();
    else modal.setAttribute('open', '');
    next.current?.focus({ preventScroll: true });
    return () => {
      modal.close?.();
      document.documentElement.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body) {
        previous.focus({ preventScroll: true });
      } else {
        document.querySelector('main')?.focus({ preventScroll: true });
      }
    };
  }, []);

  const position = useTourPosition(card, step.target, direction === 'rtl');

  useLayoutEffect(() => {
    // Back disappears on the first step. Keep keyboard focus inside the dialog.
    if (dialog.current && !dialog.current.contains(document.activeElement)) next.current?.focus();
  }, [current]);

  function onKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    // Keep the shell's Alt+number shortcuts from changing tabs behind the tour.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
      const first = buttons[0];
      const end = buttons[buttons.length - 1];
      if (event.target === (event.shiftKey ? first : end)) {
        event.preventDefault();
        (event.shiftKey ? end : first).focus();
      }
    }
  }

  return (
    <dialog ref={dialog} dir={direction} data-asala-tour="" aria-modal="true" aria-labelledby="tour-title"
      aria-describedby="tour-count tour-body" onKeyDown={onKeyDown}
      onCancel={event => { event.preventDefault(); close(); }}
      className="fixed inset-0 z-[60] m-0 flex size-full max-h-none max-w-none items-center justify-center overflow-hidden bg-transparent p-0 text-foreground backdrop:bg-transparent">
      {position ? (
        <div aria-hidden className="absolute rounded-xl outline-2 outline-white shadow-[0_0_0_150vmax_rgba(0,0,0,0.62)]"
          style={position.highlight} />
      ) : <div aria-hidden className="absolute inset-0 bg-black/60" />}

      <div ref={card} style={position?.card}
        className="absolute w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-border bg-card text-start shadow-2xl">
        {position && <span aria-hidden className="absolute size-3.5 rotate-45 bg-card" style={position.arrow} />}
        <div className="relative max-h-[calc(100vh-2.25rem)] supports-[height:100dvh]:max-h-[calc(100dvh-2.25rem)] overflow-y-auto overscroll-contain rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 text-sm font-medium">
            <span id="tour-count" className="text-muted-foreground">{count}</span>
            <button type="button" onClick={toggleLanguage} lang={language === 'ar' ? 'en' : 'ar'}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-muted">
              <Languages aria-hidden className="size-4" />{t.actions.switchLanguage}
            </button>
          </div>
          <div aria-hidden className="mb-5 mt-1 flex gap-1">
            {steps.map((_, i) => <span key={i}
              className={`h-1 flex-1 rounded-full ${i <= current ? 'bg-primary' : 'bg-border'}`} />)}
          </div>
          <div aria-live="polite" aria-atomic="true">
            <span className="sr-only">{count}</span>
            <h2 id="tour-title" className="font-heading text-xl font-bold">{tourLabels(t)[step.target]}</h2>
            <p id="tour-body" className="mt-2 text-base leading-relaxed">{step[language]}</p>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2 text-sm font-semibold">
            <button type="button" onClick={close}
              className="me-auto min-h-11 min-w-11 cursor-pointer rounded-lg px-1 text-muted-foreground hover:bg-muted">
              {t.tour.skip}
            </button>
            {current > 0 && <button type="button" onClick={() => move(current - 1)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-xl border border-border px-3 hover:bg-muted">
              <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />{t.tour.back}
            </button>}
            <button ref={next} type="button" onClick={last ? close : () => move(current + 1)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-xl bg-primary px-3 text-primary-foreground hover:opacity-90 dark:bg-emerald-800">
              {last ? t.tour.finish : t.tour.next}
              {last ? <Check aria-hidden className="size-4" /> : <ArrowRight aria-hidden className="size-4 rtl:rotate-180" />}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
