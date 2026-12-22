import React, { useCallback, useRef, useState } from 'react';
import Image from 'next/image';
import { ArrowRight, CirclePlay, Pause, Play } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { Scenery } from './Scenery';
import { useInView, type LandingMotion } from './useMotion';
import styles from './landing.module.css';

const mobileQuery = '(max-width: 759px)';
type Poster = { name: 'mobile' | 'desktop'; image: HTMLImageElement };

export function Hero({ onWatch, motion }: { onWatch: () => void; motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  const section = useRef<HTMLElement>(null);
  const { eligible, autoplay, active } = motion;
  const visible = useInView(section) && active;
  const [manualPause, setManualPause] = useState<boolean | null>(() => {
    try { return localStorage.getItem('asala_pause_scenery') === '1' ? true : null; } catch { return null; }
  });
  const [poster, setPoster] = useState<Poster>();
  const [failed, setFailed] = useState(false);
  const [scenery, setScenery] = useState<'waiting' | 'live' | 'unavailable'>('waiting');
  const started = useCallback(() => setScenery('live'), []);
  const ended = useCallback(() => setScenery('unavailable'), []);
  const paused = manualPause ?? !autoplay;
  const animated = eligible && poster && !failed && scenery !== 'unavailable';

  function toggle() {
    setManualPause(!paused);
    try { localStorage.setItem('asala_pause_scenery', paused ? '0' : '1'); } catch { /* session only */ }
  }

  function posterLoaded(event: React.SyntheticEvent<HTMLImageElement>) {
    const image = event.currentTarget;
    setPoster({ image, name: (image.currentSrc || image.src).includes('/mobile.') ? 'mobile' : 'desktop' });
  }

  return <section className={styles.hero} ref={section} data-plain={failed}>
    {!failed && <picture className={styles.art}>
      <source media={mobileQuery} type="image/avif" srcSet="/landing/mobile.avif" />
      <source media={mobileQuery} srcSet="/landing/mobile.webp" />
      <source type="image/avif" srcSet="/landing/desktop.avif" />
      {/* Lazy, so a signed-in reload, which hides this page, never requests it. Browsers
          without JavaScript load it at once.
          Next deduplicates onLoad by src. Capture native loads when only the picture source changes. */}
      <Image src="/landing/desktop.webp" alt="" width={1448} height={756}
        unoptimized loading="lazy" fetchPriority="high"
        onLoad={posterLoaded} onLoadCapture={posterLoaded}
        onError={() => setFailed(true)} />
    </picture>}
    {animated && <div className={styles.art}>
      <Scenery key={poster.name} {...poster} running={visible && !paused} onStart={started} onEnd={ended} />
    </div>}
    <div className={styles.copy} data-reveal="intro">
      <h1>{copy.title}<br />{copy.second}<em>{copy.emphasis}</em></h1>
      <p>{copy.intro}{' '}<br />{copy.reconnect}</p>
      <div className={styles.actions}>
        <a href="#sign-in" className={styles.primary}>{copy.signIn}<ArrowRight className="rtl:rotate-180" /></a>
        <a href="#how" className={styles.secondary} onClick={onWatch}><CirclePlay />{copy.see}</a>
      </div>
    </div>
    {animated && (paused || scenery === 'live') &&
      <button className={styles.pause} onClick={toggle}>
        {paused ? <Play size={17} /> : <Pause size={17} fill="currentColor" />}
        {paused ? (manualPause ? copy.resume : copy.play) : copy.pause}
      </button>}
  </section>;
}
