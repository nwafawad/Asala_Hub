import { useEffect, useState, type RefObject } from 'react';

type Connection = EventTarget & { saveData?: boolean; effectiveType?: string; downlink?: number };
type Device = { connection?: Connection; deviceMemory?: number; hardwareConcurrency?: number };

export function allowAutoplay(device: Device) {
  const link = device.connection;
  // The browser's 3G label can reflect latency even when throughput is good.
  // At 1 Mbps the larger of the two motion files takes ~0.31 s to transfer.
  const enoughBandwidth = link?.downlink != null ? link.downlink >= 1 : link?.effectiveType !== '3g';
  return enoughBandwidth && !['slow-2g', '2g'].includes(link?.effectiveType ?? '')
    && (device.deviceMemory ?? Infinity) > 2 && (device.hardwareConcurrency ?? Infinity) > 2;
}

// Share one set of browser preferences across the guest page.
export function useLandingMotion(page: RefObject<HTMLElement | null>) {
  const [eligible, setEligible] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!window.matchMedia || !window.IntersectionObserver) return;
    const device: Device = navigator;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const save = window.matchMedia('(prefers-reduced-data: reduce)');
    function update() {
      setActive(document.visibilityState === 'visible');
      setEligible(navigator.onLine && !reduce.matches && !save.matches && !device.connection?.saveData);
      setAutoplay(allowAutoplay(device));
    }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const sources = [reduce, save, device.connection];
    sources.forEach(source => source?.addEventListener?.('change', update));
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      sources.forEach(source => source?.removeEventListener?.('change', update));
    };
  }, []);

  // Content is visible by default. Only items still below the fold wait in their starting
  // pose, so nothing already on screen fades back before its entrance (the old flicker).
  useEffect(() => {
    const root = page.current;
    if (!eligible || !active || !root) return;
    const fold = window.innerHeight;
    const waiting = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal]:not([data-entered])'))
      .filter(node => node.getBoundingClientRect().top >= fold);
    const observer = new window.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.setAttribute('data-entered', '');
        entry.target.removeAttribute('data-waiting');
        observer.unobserve(entry.target);
      }
    });
    waiting.forEach(node => {
      node.setAttribute('data-waiting', '');
      observer.observe(node);
    });
    return () => {
      observer.disconnect();
      waiting.forEach(node => node.removeAttribute('data-waiting'));
    };
  }, [page, eligible, active]);

  return { eligible, autoplay, active };
}

export type LandingMotion = ReturnType<typeof useLandingMotion>;

// Unlike entrances, the scenery and walkthrough need continuous visibility updates.
export function useInView(target: RefObject<HTMLElement | null>, threshold = 0) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!target.current || !window.IntersectionObserver) return;
    const observer = new window.IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting && entry.intersectionRatio >= threshold);
    }, { threshold });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [target, threshold]);
  return inView;
}
