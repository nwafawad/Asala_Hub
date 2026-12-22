const shellPath = (url: string): string | null => {
  const { origin, pathname } = new URL(url, window.location.href);
  return origin === window.location.origin && pathname.startsWith('/_next/static/') ? pathname : null;
};

const scriptUrls = () => Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'), script => script.src);

/** Tells the service worker that every script this page needs offline has loaded. */
export function confirmShellReady(): void {
  try {
    if (typeof window === 'undefined' || !navigator.serviceWorker) return;
    // The webpack runtime's hash changes with any chunk, so it names the release.
    const runtime = scriptUrls().map(shellPath)
      .find(path => path && /\/chunks\/webpack-[^/]+\.js$/.test(path));
    if (!runtime) return;
    void navigator.serviceWorker.ready.then(registration => {
      const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[href]'), link => link.href);
      const loaded = performance.getEntriesByType('resource').map(entry => entry.name);
      const assets = [...new Set([...scriptUrls(), ...links, ...loaded].map(shellPath).filter(Boolean))];
      registration.active?.postMessage({ type: 'ASALA_SHELL_READY', runtime, assets });
    }).catch(() => {});
  } catch {
    // Offline readiness is best effort and must never break the page.
  }
}
