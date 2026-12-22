import type { Language } from './dictionary';

/** The saved cookie wins, then the best supported tag in Accept-Language, then English. */
export function preferredLanguage(cookie?: string, acceptLanguage?: string | null): Language {
  if (cookie === 'ar' || cookie === 'en') return cookie;
  let best: Language = 'en';
  let bestQuality = 0;
  for (const entry of (acceptLanguage ?? '').toLowerCase().split(',')) {
    const [tag, ...params] = entry.replace(/\s/g, '').split(';');
    const language = tag.split('-')[0];
    if (language !== 'ar' && language !== 'en') continue;
    const q = params.find(param => param.startsWith('q='));
    const quality = q ? Number(q.slice(2)) : 1;
    // Comparisons with NaN are false, so a malformed q drops the entry.
    if (quality > bestQuality && quality <= 1) {
      best = language;
      bestQuality = quality;
    }
  }
  return best;
}
