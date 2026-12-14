import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ArrowRight, CirclePlay, Pause, Play } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { useMotion } from './useMotion';
import styles from './landing.module.css';

const mobileQuery = '(max-width: 759px)';
type Variant = 'mobile' | 'desktop';

// Scene rectangles [x,y,width,height] and corresponding origins in the 512px
// transparent atlas. The second row holds clean scenery under moving objects.
const layouts = {
  desktop: { width: 1448, height: 756, regions: [
    [586,469,101,163], [821,537,52,82], [145,96,106,117],
    [1126,0,144,159], [474,636,192,71], [591,625,86,66],
  ] },
  mobile: { width: 887, height: 1210, regions: [
    [330,857,100,157], [500,929,48,73], [102,106,104,100],
    [567,0,135,151], [386,1042,150,71], [334,1006,85,98],
  ] },
};
const tiles = [
  [0,0], [115,0], [177,0], [302,0], [0,365], [210,365],
];
const effects = [styles.near, styles.far, styles.leaf, styles.palm, styles.water, styles.light];

function textureUrl(variant: Variant) {
  return '/landing/' + variant + '-motion.webp';
}

function SceneMotion({ variant, running }: { variant: Variant; running: boolean }) {
  const scene = layouts[variant];
  const url = textureUrl(variant);
  return <div aria-hidden="true" className={styles.motion} data-playing={running}>
    {scene.regions.map(([x,y,w,h], i) => {
      const [u,v] = tiles[i];
      const texture = (row: number) => ({
        backgroundImage: 'url(' + url + ')',
        backgroundSize: (51200 / w) + '% ' + (51200 / h) + '%',
        backgroundPosition: (100 * u / (512 - w)) + '% ' + (100 * (v + row) / (512 - h)) + '%',
      });
      return <span key={i} style={{
        left: 100 * x / scene.width + '%', top: 100 * y / scene.height + '%',
        width: 100 * w / scene.width + '%', height: 100 * h / scene.height + '%',
        ...(i < 4 ? texture(180) : {}),
      }}><span className={effects[i]} style={texture(0)} /></span>;
    })}
  </div>;
}

export function Hero({ onWatch }: { onWatch: () => void }) {
  const { t: { landing: copy } } = useI18n();
  const section = useRef<HTMLElement>(null);
  const { eligible, visible } = useMotion(section);
  const [paused, setPaused] = useState(() => {
    try { return localStorage.getItem('asala_pause_scenery') === '1'; } catch { return false; }
  });
  const [poster, setPoster] = useState<Variant>();
  const [enhanced, setEnhanced] = useState<Variant>();
  const [failed, setFailed] = useState(false);

  // Decode the entire atlas before covering a single pixel of the poster.
  useEffect(() => {
    if (failed || !poster || poster === enhanced || !eligible || !visible || paused || !navigator.onLine) return;
    let active = true;
    const image = new window.Image();
    if (!image.decode) return;
    image.fetchPriority = 'low';
    image.src = textureUrl(poster);
    image.decode().then(() => {
      if (active) setEnhanced(poster);
    }).catch(() => { /* No motion controls if the atlas failed. */ });
    return () => { active = false; };
  }, [failed, poster, enhanced, eligible, visible, paused]);

  function toggle() {
    setPaused(!paused);
    try { localStorage.setItem('asala_pause_scenery', paused ? '0' : '1'); } catch { /* session only */ }
  }

  return <section className={styles.hero} ref={section} data-plain={failed}>
    {!failed && <picture className={styles.art}>
      <source media={mobileQuery} type="image/avif" srcSet="/landing/mobile.avif" />
      <source media={mobileQuery} srcSet="/landing/mobile.webp" />
      <source type="image/avif" srcSet="/landing/desktop.avif" />
      <Image src="/landing/desktop.webp" alt="" width={1448} height={756}
        unoptimized loading="eager" fetchPriority="high"
        onLoad={event => setPoster(event.currentTarget.currentSrc.includes('/mobile.') ? 'mobile' : 'desktop')}
        onError={() => setFailed(true)} />
    </picture>}
    {eligible && enhanced && enhanced === poster && !failed &&
      <SceneMotion key={enhanced} variant={enhanced} running={visible && !paused} />}
    <div className={styles.copy}>
      <h1>{copy.title}<br />{copy.second}<em>{copy.emphasis}</em></h1>
      <p>{copy.intro}{' '}<br />{copy.reconnect}</p>
      <div className={styles.actions}>
        <a href="#sign-in" className={styles.primary}>{copy.signIn}<ArrowRight className="rtl:rotate-180" /></a>
        <a href="#how" className={styles.secondary} onClick={onWatch}><CirclePlay />{copy.see}</a>
      </div>
    </div>
    {eligible && poster && !failed && (paused || enhanced === poster) &&
      <button className={styles.pause} onClick={toggle}>
        {paused ? <Play size={17} /> : <Pause size={17} fill="currentColor" />}
        {paused ? copy.resume : copy.pause}
      </button>}
  </section>;
}
