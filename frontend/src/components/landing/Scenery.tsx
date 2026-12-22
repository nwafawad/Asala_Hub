import React, { useEffect, useRef } from 'react';
import type { LivingArt } from './livingArt';
import type { SceneName } from './scenes';
import styles from './landing.module.css';

type Props = {
  name: SceneName;
  /** The loaded picture underneath. The canvas starts out identical to it. */
  image: HTMLImageElement;
  running: boolean;
  seconds?: number;
  onStart?: () => void;
  /** Finished, unsupported or too slow. Remove this component to show the picture again. */
  onEnd: () => void;
};

export function Scenery({ name, image, running, seconds, onStart, onEnd }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const art = useRef<Promise<LivingArt | null>>(undefined);

  useEffect(() => {
    if (!running) return;
    const target = canvas.current!;
    let current = true;
    art.current ??= import('./livingArt').then(({ animateArt }) => animateArt(target, image, name, { seconds, onEnd }));
    const scene = art.current;
    scene.then(living => {
      if (!current) return;
      if (!living) { onEnd(); return; }
      living.play();
      onStart?.();
    }).catch(() => { if (current) onEnd(); });
    return () => {
      current = false;
      scene.then(living => living?.pause()).catch(() => { /* Handled above. */ });
    };
  }, [running, image, name, seconds, onStart, onEnd]);

  useEffect(() => () => {
    art.current?.then(living => living?.destroy()).catch(() => { /* Never started. */ });
    art.current = undefined;
  }, []);

  return <canvas ref={canvas} aria-hidden="true" className={styles.scenery} />;
}
