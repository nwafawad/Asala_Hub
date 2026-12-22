import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { ArrowRight, CirclePlay, Pause, Play } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { useInView, type LandingMotion } from './useMotion';
import styles from './landing.module.css';

const mobileQuery = '(max-width: 759px)';
type Variant = 'mobile' | 'desktop';
type Poster = { variant: Variant; src: string };

// Scene rectangles [x,y,width,height] and corresponding origins in the 512px
// transparent atlas. The second row holds clean scenery under moving objects.
const layouts = {
  desktop: { width: 1448, height: 756, regions: [
    [586,469,101,163], [821,537,52,82], [145,96,106,117],
    [1126,0,144,159], [474,636,192,71], [591,625,86,66],
  ], foliage: [
    [290,0,445,119], [229,45,132,151], [1216,24,163,150],
    [885,458,77,68], [966,429,101,74], [0,562,150,194], [1250,530,198,226],
  ] },
  mobile: { width: 887, height: 1210, regions: [
    [330,857,100,157], [500,929,48,73], [102,106,104,100],
    [567,0,135,151], [386,1042,150,71], [334,1006,85,98],
  ], foliage: [
    [245,0,296,119], [175,54,110,114], [666,29,179,186],
    [523,840,77,61], [586,815,89,69], [0,1050,143,160], [730,1053,157,157],
  ] },
};
const tiles = [
  [0,0], [115,0], [177,0], [302,0], [0,365], [210,365],
];
const effects = [styles.near, styles.far, styles.leaf, styles.palm, styles.water, styles.light];
const greenery = [styles.canopy, styles.sprig, styles.frond, styles.riverPalm,
  styles.bankPalm, styles.leftPlant, styles.rightPlant];

function textureUrl(variant: Variant) {
  return '/landing/' + variant + '-motion.webp';
}

function SceneMotion({ poster: { variant, src }, running }: { poster: Poster; running: boolean }) {
  const scene = layouts[variant];
  const url = textureUrl(variant);
  const place = ([x,y,w,h]: number[]) => ({
    left: 100 * x / scene.width + '%', top: 100 * y / scene.height + '%',
    width: 100 * w / scene.width + '%', height: 100 * h / scene.height + '%',
  });
  return <div aria-hidden="true" className={styles.motion} data-playing={running}>
    {scene.regions.map((region, i) => {
      const [, , w, h] = region;
      const [u,v] = tiles[i];
      const texture = (row: number) => ({
        backgroundImage: 'url(' + url + ')',
        backgroundSize: (51200 / w) + '% ' + (51200 / h) + '%',
        backgroundPosition: (100 * u / (512 - w)) + '% ' + (100 * (v + row) / (512 - h)) + '%',
      });
      return <span key={i} style={{
        ...place(region),
        ...(i < 4 ? texture(180) : {}),
      }}><span className={effects[i]} style={texture(0)} /></span>;
    })}
    {/* Sample small, feathered areas of the selected poster. The trunks stay anchored. */}
    {scene.foliage.map((region, i) => {
      const [x,y,w,h] = region;
      return <span key={i} className={styles.foliage + ' ' + greenery[i]} style={place(region)}>
        <span style={{
          backgroundImage: 'url("' + src + '")',
          backgroundSize: (100 * scene.width / w) + '% ' + (100 * scene.height / h) + '%',
          backgroundPosition: (100 * x / (scene.width - w)) + '% ' + (100 * y / (scene.height - h)) + '%',
        }} />
      </span>;
    })}
  </div>;
}

export function Hero({ onWatch, motion }: { onWatch: () => void; motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  const section = useRef<HTMLElement>(null);
  const { eligible, autoplay, active } = motion;
  const visible = useInView(section) && active;
  const [manualPause, setManualPause] = useState<boolean | null>(() => {
    try { return localStorage.getItem('asala_pause_scenery') === '1' ? true : null; } catch { return null; }
  });
  const [poster, setPoster] = useState<Poster>();
  const [enhanced, setEnhanced] = useState<Variant>();
  const [failed, setFailed] = useState(false);
  const variant = poster?.variant;
  const paused = manualPause ?? (!autoplay && enhanced !== variant);

  // Decode the entire atlas before covering a single pixel of the poster.
  useEffect(() => {
    if (failed || !variant || variant === enhanced || !eligible || !visible || paused) return;
    let cancelled = false;
    const image = new window.Image();
    const ready = () => { if (!cancelled) setEnhanced(variant); };
    image.fetchPriority = 'low';
    if (!image.decode) image.onload = ready;
    image.src = textureUrl(variant);
    image.decode?.().then(ready).catch(() => { /* Keep the complete poster. */ });
    return () => { cancelled = true; };
  }, [failed, variant, enhanced, eligible, visible, paused]);

  function toggle() {
    setManualPause(!paused);
    try { localStorage.setItem('asala_pause_scenery', paused ? '0' : '1'); } catch { /* session only */ }
  }

  function posterLoaded(event: React.SyntheticEvent<HTMLImageElement>) {
    const src = event.currentTarget.currentSrc || event.currentTarget.src;
    setPoster({ src, variant: src.includes('/mobile.') ? 'mobile' : 'desktop' });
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
    {eligible && poster && enhanced === variant && !failed &&
      <SceneMotion key={variant} poster={poster} running={visible && !paused} />}
    <div className={styles.copy} data-reveal="intro">
      <h1>{copy.title}<br />{copy.second}<em>{copy.emphasis}</em></h1>
      <p>{copy.intro}{' '}<br />{copy.reconnect}</p>
      <div className={styles.actions}>
        <a href="#sign-in" className={styles.primary}>{copy.signIn}<ArrowRight className="rtl:rotate-180" /></a>
        <a href="#how" className={styles.secondary} onClick={onWatch}><CirclePlay />{copy.see}</a>
      </div>
    </div>
    {eligible && poster && !failed && (paused || enhanced === variant) &&
      <button className={styles.pause} onClick={toggle}>
        {paused ? <Play size={17} /> : <Pause size={17} fill="currentColor" />}
        {paused ? (manualPause ? copy.resume : copy.play) : copy.pause}
      </button>}
  </section>;
}
