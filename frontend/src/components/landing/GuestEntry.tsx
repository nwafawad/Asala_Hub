'use client';

import React, { useCallback, useEffect, useLayoutEffect, useState, useRef, useSyncExternalStore } from 'react';
import Image from 'next/image';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, CirclePause, CirclePlay, Globe,
  CloudCheck, Download, GraduationCap, Menu, Plus, School, WifiOff, X,
} from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { BrandMark } from '../BrandMark';
import { Hero } from './Hero';
import { Scenery } from './Scenery';
import { useInView, useLandingMotion, type LandingMotion } from './useMotion';
import s from './landing.module.css';

type ArtworkProps = { name: string; width: number; height: number; children?: (image: HTMLImageElement) => React.ReactNode };

function Artwork({ name, width, height, children }: ArtworkProps) {
  const frame = useRef<HTMLSpanElement>(null);
  const [load, setLoad] = useState(false);
  const [image, setImage] = useState<HTMLImageElement>();
  useEffect(() => {
    const element = frame.current;
    if (!element || !window.IntersectionObserver) { setLoad(true); return; }
    // Native lazy loading may fetch several screens ahead, especially on 3G.
    const observer = new window.IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setLoad(true);
        observer.disconnect();
      }
    }, { rootMargin: '100px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <span ref={frame} aria-hidden="true" className={s.artwork} style={{ aspectRatio: width + '/' + height }}>
    {load && <Image alt="" src={'/landing/' + name + '.webp'} unoptimized
      width={width} height={height} fetchPriority="low"
      onLoad={event => setImage(event.currentTarget)} onError={() => setLoad(false)} />}
    {load && image && children?.(image)}
  </span>;
}

function Brand() {
  const { t } = useI18n();
  return <a href="#home" className={s.brand}><BrandMark className="h-[1.38em]" />{t.appName}</a>;
}

function Header() {
  const { toggleLanguage, language, t: { landing: copy, actions } } = useI18n();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return <header className={s.header} onKeyDown={event => {
    if (event.key === 'Escape' && open) { setOpen(false); toggle.current?.focus(); }
  }}>
    <Brand />
    <button className={s.language} lang={language === 'en' ? 'ar' : 'en'} onClick={toggleLanguage}>
      <Globe size={21} />{actions.switchLanguage}
    </button>
    <button ref={toggle} className={s.menu} aria-expanded={open} aria-controls="navigation"
      aria-label={copy.menu} onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button>
    <nav id="navigation" data-open={open} onClick={() => setOpen(false)}>
      <a href="#how">{copy.how}</a>
      <a href="#mission">{copy.mission}</a>
      <a href="#faq">{copy.faq}</a>
      <a className={s.secondary} href="#sign-in">{copy.signIn}</a>
    </nav>
  </header>;
}

function Audiences({ motion: { eligible } }: { motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  const [role, setRole] = useState(0);
  const [changed, setChanged] = useState(false);
  const marker = useRef<HTMLSpanElement>(null);
  const from = useRef<DOMRect>(undefined);
  const Icon = [Bookmark, GraduationCap, School][role];
  // The underline belongs to the pressed button. Slide it over from where it was.
  useLayoutEffect(() => {
    const line = marker.current, before = from.current;
    from.current = undefined;
    if (!line || !before) return;
    const after = line.getBoundingClientRect();
    line.animate([
      { transform: `translateX(${before.left - after.left}px) scaleX(${before.width / after.width})` },
      { transform: 'none' },
    ], { duration: 240, easing: 'cubic-bezier(.645,.045,.355,1)' });
  }, [role]);

  function choose(next: number) {
    if (next === role) return;
    if (eligible) from.current = marker.current?.getBoundingClientRect?.();
    setChanged(eligible);
    setRole(next);
  }

  return <section className={s.audiences} aria-label={copy.audiences}>
    <div className={s.tabs} data-reveal="rise">
      {copy.roles.map(([name], index) =>
        <button key={index} aria-pressed={index === role} data-label={name} onClick={() => choose(index)}>
          {name}{index === role && <span ref={marker} />}
        </button>)}
    </div>
    <div className={s.detail} data-reveal="rise" data-changed={changed || undefined} aria-live="polite" aria-atomic="true">
      <Icon key={'icon-' + role} aria-hidden="true" strokeWidth={1.6} />
      <div key={role}><h2>{copy.roles[role][1]}</h2><p>{copy.roles[role][2]}</p></div>
    </div>
  </section>;
}

function Walkthrough({ playRequest, motion }: { playRequest: number; motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  const section = useRef<HTMLElement>(null);
  const { eligible, active } = motion;
  const visible = useInView(section, .35) && active;
  const [step, setStep] = useState(0);
  // Set after the first step change, so scrolling back to the section does not replay it.
  const [changed, setChanged] = useState(false);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  const ended = useCallback(() => setStill(true), []);
  const last = copy.steps.length - 1;
  const playing = eligible && !paused && step !== last;
  const StatusIcon = [Download, WifiOff, CloudCheck][step];
  // Mark only changes that remount the keyed step (or a replay), so the entrance starts fresh.
  const go = (next: number) => { setChanged(c => c || next !== step); setStep(next); };

  useEffect(() => {
    if (playRequest) { setChanged(true); setStep(0); setPaused(false); }
  }, [playRequest]);

  return <section id="how" ref={section} tabIndex={-1} className={s.walkthrough}
    data-motion={eligible} data-step={step} data-playing={playing && visible}>
    <div className={s.lesson}>
      <p className={s.eyebrow} data-reveal="rise">{copy.how}</p>
      <div aria-live={playing ? 'off' : 'polite'} aria-atomic="true" className={s.step} data-reveal="rise">
        <div key={step + '-' + playRequest} data-changed={changed || undefined}>
          <h2>{copy.steps[step][1]}</h2>
          <p>{copy.steps[step][2]}</p>
        </div>
      </div>
      <div className={s.track}>
        {copy.steps.map(([name], index) =>
          <button key={index} aria-current={step === index ? 'step' : undefined}
            data-complete={index < step || step === last}
            onClick={() => { setPaused(true); go(index); }}>
            {/* One CSS timeline drives both the fill and the step change, including pause/resume. */}
            {eligible && index === step && step !== last &&
              <span key={playRequest} aria-hidden="true" className={s.progress}
                onAnimationEnd={() => { if (playing) go(index + 1); }} />}
            {name}
          </button>)}
      </div>
      {eligible && <button className={s.secondary} onClick={() => {
        if (step === last) go(0);
        setPaused(playing);
      }}>
        {playing ? <CirclePause /> : <CirclePlay />}
        {playing ? copy.stop : step === last ? copy.replay : step === 0 ? copy.start : copy.continue}
      </button>}
    </div>
    <div className={s.scene} data-reveal="art">
      <Artwork name="writing" width={750} height={472}>
        {image => eligible && !still && <Scenery name="writing" image={image} running={playing && visible} onEnd={ended} />}
      </Artwork>
      <div key={step + '-' + playRequest} className={s.status} aria-hidden="true" data-step={step}
        data-changed={changed || undefined}>
        <StatusIcon size={21} />{copy.stepStatus[step]}
      </div>
    </div>
  </section>;
}

function Mission({ motion: { eligible, active } }: { motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  const scene = useRef<HTMLDivElement>(null);
  const visible = useInView(scene, .4) && active;
  const [still, setStill] = useState(false);
  const ended = useCallback(() => setStill(true), []);
  return <section className={s.mission} id="mission" tabIndex={-1}>
    <div ref={scene} className={s.scene} data-reveal="art">
      <Artwork name="mission" width={500} height={430}>
        {/* This scene has no pause button, so it must stop within five seconds (WCAG 2.2.2). */}
        {image => eligible && !still &&
          <Scenery name="mission" image={image} running={visible} seconds={4.4} onEnd={ended} />}
      </Artwork>
    </div>
    <div data-reveal="rise">
      <p className={s.eyebrow}>{copy.mission}</p>
      <h2>{copy.missionTitle}</h2>
      <p>{copy.story}</p>
    </div>
  </section>;
}

function Details({ motion }: { motion: LandingMotion }) {
  const { t: { landing: copy } } = useI18n();
  return <>
    <section className={s.features}>
      <h2 data-reveal="rise">{copy.featuresTitle}</h2>
      <div>{copy.features.map(([name, text], i) =>
        <article key={i} data-reveal="rise">
          <Artwork name={['courses','quiz','feedback'][i]} width={305} height={189} />
          <h3>{name}</h3><p>{text}</p>
        </article>)}
      </div>
    </section>
    <Mission motion={motion} />
    <section className={s.goals}>
      <h2 data-reveal="rise">{copy.pilot}</h2>
      <ul>{copy.goals.map(([figure, label], i) =>
        <li key={i} data-reveal="rise"><strong>{figure}</strong>{label}</li>)}</ul>
    </section>
    <section className={s.faq} id="faq" tabIndex={-1}>
      <div data-reveal="rise"><h2>{copy.questions}</h2><Artwork name="faq" width={285} height={185} /></div>
      <div>{copy.answers.map(([question, answer], i) =>
        <details key={i} open={i === 0} data-reveal="rise">
          <summary>{question}<Plus aria-hidden="true" /></summary>
          <p>{answer}</p>
        </details>)}</div>
    </section>
    <section className={s.cta}>
      <Artwork name="leaves-left" width={206} height={193} />
      <h2 data-reveal="rise">{copy.ready}</h2>
      <a className={s.primary} href="#sign-in" data-reveal="rise">{copy.signIn}<ArrowRight className="rtl:rotate-180" /></a>
      <Artwork name="leaves-right" width={206} height={193} />
    </section>
    <footer className={s.footer} data-reveal="fade">
      <Brand />
      <p>{copy.credit}</p>
      <a href="https://github.com/nwafawad/Asala_Hub">{copy.github}<ArrowUpRight size={18} /></a>
      <a href="https://github.com/nwafawad">{copy.contact}<ArrowUpRight size={18} /></a>
    </footer>
  </>;
}

function Landing() {
  const page = useRef<HTMLDivElement>(null);
  const motion = useLandingMotion(page);
  const [playRequest, setPlayRequest] = useState(0);
  return <div ref={page} className={s.page} id="home">
    <Header />
    <main>
      <Hero motion={motion} onWatch={() => setPlayRequest(n => n + 1)} />
      <Audiences motion={motion} />
      <Walkthrough motion={motion} playRequest={playRequest} />
      <Details motion={motion} />
    </main>
  </div>;
}

function onHashChange(change: () => void) {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
}

export function GuestEntry({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const login = useSyncExternalStore(onHashChange, () => window.location.hash === '#sign-in', () => false);
  // Server-rendered markup may already be scrolled, so hydrating it must not move the page.
  const hydrating = useSyncExternalStore(onHashChange, () => false, () => true);
  const keepScroll = useRef(hydrating);
  useEffect(() => {
    const keep = keepScroll.current;
    keepScroll.current = false;
    if (keep && !login) return;
    const fragment = window.location.hash.slice(1);
    if (login || !fragment || fragment === 'home') window.scrollTo(0, 0);
    else document.getElementById(fragment)?.scrollIntoView();
    if (login) document.getElementById('sign-in')?.focus({ preventScroll: true });
  }, [login]);

  if (login) return <main id="sign-in" tabIndex={-1}>
    <a href="#home" className="absolute start-4 sm:start-6 top-4 z-10 inline-flex h-11 items-center gap-1 p-2 text-sm font-medium">
      <ArrowLeft className="rtl:rotate-180" size={18} />{t.landing.back}
    </a>
    {children}
  </main>;
  return <Landing />;
}
