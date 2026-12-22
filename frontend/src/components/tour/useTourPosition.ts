'use client';

import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

interface Position {
  highlight: CSSProperties;
  card: CSSProperties;
  arrow: CSSProperties;
}

const margin = 16;
const gap = 20;
const clamp = (n: number, max: number) => Math.max(margin, Math.min(n, max - margin));

function measure(target: HTMLElement, card: HTMLElement, rtl: boolean): Position | null {
  const rect = target.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const { offsetWidth: w, offsetHeight: h } = card;
  // A closed drawer is translated out of view but its buttons still have dimensions.
  if (!rect.width || !rect.height || rect.left < 0 || rect.right > width ||
      rect.top < 0 || rect.bottom > height || getComputedStyle(target).visibility === 'hidden') return null;

  const start = rtl ? width - rect.right : rect.left;
  const highlight = {
    insetInlineStart: start - 3, top: rect.top - 3,
    width: rect.width + 6, height: rect.height + 6,
  };
  if (target.closest('header')) {
    const top = rect.bottom + gap;
    if (top + h > height - margin) return null;
    const center = start + rect.width / 2;
    const x = clamp(center - w / 2, width - w);
    return { highlight, card: { top, insetInlineStart: x },
      arrow: { top: -7, insetInlineStart: clamp(center - x - 7, w - 14) } };
  }

  const x = start + rect.width + gap;
  if (x + w > width - margin) return null;
  const center = rect.top + rect.height / 2;
  const top = clamp(center - h / 2, height - h);
  return { highlight, card: { top, insetInlineStart: x },
    arrow: { top: clamp(center - top - 7, h - 14), insetInlineStart: -7 } };
}

export function useTourPosition(card: RefObject<HTMLDivElement | null>, target: string, rtl: boolean) {
  const [position, setPosition] = useState<Position | null>(null);
  useLayoutEffect(() => {
    const panel = card.current;
    if (!panel) return;
    const anchor = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
    if (!anchor) {
      setPosition(null);
      return;
    }
    const update = () => setPosition(measure(anchor, panel, rtl));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    observer.observe(anchor);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [card, target, rtl]);
  return position;
}
