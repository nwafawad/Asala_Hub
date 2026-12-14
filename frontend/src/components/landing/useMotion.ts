import { useEffect, useState, type RefObject } from 'react';

type Connection = EventTarget & { saveData?: boolean; effectiveType?: string; downlink?: number };
type Device = { connection?: Connection; deviceMemory?: number; hardwareConcurrency?: number };

export function allowAnimation(device: Device, reduced: boolean) {
  const link = device.connection;
  return !reduced && !link?.saveData && !['slow-2g', '2g', '3g'].includes(link?.effectiveType ?? '')
    && (link?.downlink ?? Infinity) >= 1.5
    && (device.deviceMemory ?? Infinity) > 2 && (device.hardwareConcurrency ?? Infinity) > 2;
}

// Start static. Never infer permission from an unobserved or hidden page.
export function useMotion(target: RefObject<HTMLElement | null>) {
  const [eligible, setEligible] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!element || !window.matchMedia || !window.IntersectionObserver) return;
    const device: Device = navigator;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const save = window.matchMedia('(prefers-reduced-data: reduce)');
    let intersecting = false;
    function update() {
      setVisible(intersecting && document.visibilityState === 'visible');
      setEligible(navigator.onLine && allowAnimation(device, reduce.matches || save.matches));
    }
    const observer = new window.IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      update();
    });
    observer.observe(element);
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const sources = [reduce, save, device.connection];
    sources.forEach(source => source?.addEventListener?.('change', update));
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      sources.forEach(source => source?.removeEventListener?.('change', update));
    };
  }, [target]);
  return { eligible, visible };
}
