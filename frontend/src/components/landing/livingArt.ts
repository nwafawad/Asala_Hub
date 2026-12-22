import { scenes, type Scene, type SceneName } from './scenes';

/*
 * Bends the illustration itself instead of moving cut-out copies over it, so there are no
 * ghost edges and nothing extra to download. The picture is drawn on a fine mesh. Each vertex
 * sums the parts it belongs to, and vertices outside every part never move.
 */
const CELL = 16;
const FRAME_MS = 1000 / 30;
const kinds = { sway: 0, grass: 1, boat: 2, water: 3 };

const vertex = (count: number) => `
attribute vec2 point;
uniform vec2 size;
uniform float time, strength;
uniform vec4 area[${count}], motion[${count}], still[2];
uniform float kind[${count}];
varying vec2 at;
varying float wet, mirror, ripple;

// 1 in the middle of a box, 0 at its edge.
float inside(vec4 box, float core) {
  vec2 d = abs(point - box.xy) / box.zw;
  d *= d; d *= d;
  return 1. - smoothstep(core, 1., sqrt(sqrt(d.x + d.y)));
}
// One breeze crosses the scene from the left, so neighbours lean together.
float wind(float x, float lag) {
  float t = time - x / size.x * 1.6 - lag;
  return .25 + .5 * sin(t * .8) + .22 * sin(t * 1.37 + 1.) + .1 * sin(t * 2.9);
}
void main() {
  at = point; wet = 0.; mirror = 0.; ripple = 0.;
  vec2 move = vec2(0.);
  float calm = 1.;
  for (int i = 0; i < 2; i++) calm *= 1. - inside(still[i], .75);
  for (int i = 0; i < ${count}; i++) {
    float w = inside(area[i], .45);
    if (w <= 0.) continue;
    vec4 m = motion[i];
    if (kind[i] < .5) {
      vec2 arm = point - m.xy;
      float far = min(length(arm) / m.z, 1.2);
      float flutter = .16 * sin(time * 3.3 + point.x * .06 + point.y * .045);
      move += vec2(-arm.y, arm.x) * radians(m.w) * (wind(m.x, far * .5) + flutter) * far * w * calm;
    } else if (kind[i] < 1.5) {
      float up = clamp((m.x - point.y) / area[i].w, 0., 1.4);
      move.x += m.y * up * up * (wind(point.x * 3., 0.) + .25 * sin(time * 2.6 + point.x * .09)) * w;
    } else if (kind[i] < 2.5) {
      float side = point.y < m.x ? 1. : -1.;
      vec2 arm = point - vec2(area[i].x, m.x);
      float tilt = radians(1.1) * sin(time * .9 + area[i].x);
      move += w * vec2(m.y * sin(time * .21) - arm.y * tilt * side, arm.x * tilt + .9 * side * sin(time * 1.25 + area[i].x));
      if (side < 0.) mirror = max(mirror, w);
    } else {
      wet = w; ripple = m.x * (.5 + smoothstep(area[i].y - area[i].w, area[i].y + area[i].w, point.y));
    }
  }
  vec2 p = (point + move * strength) / size;
  gl_Position = vec4(p.x * 2. - 1., 1. - p.y * 2., 0., 1.);
}`;

const fragment = `
precision highp float;
uniform sampler2D art;
uniform vec2 size;
uniform float time, strength;
varying vec2 at;
varying float wet, mirror, ripple;
void main() {
  vec4 color = texture2D(art, at / size);
  float blue = smoothstep(.02, .14, color.b - color.r);
  float water = wet * max(blue, mirror) * strength;
  if (water > .01) {
    float wave = sin(at.y * .85 - time * 1.7) + .6 * sin(at.y * .33 + at.x * .025 + time * 1.1);
    vec4 moved = texture2D(art, (at + vec2(wave * ripple * water, 0.)) / size);
    // Keep ripples from pulling the banks into the river.
    float same = max(mirror, smoothstep(.0, .1, moved.b - moved.r));
    color = mix(color, moved, same);
    float spark = sin(at.x * .13 + time * .8 + 1.6 * sin(at.y * .31)) * sin(at.y * .9 - time * .6);
    color.rgb += vec3(.13, .13, .1) * smoothstep(.72, 1., spark) * blue * wet * strength;
  }
  gl_FragColor = color;
}`;

export type LivingArt = { play(): void; pause(): void; destroy(): void };
type Options = {
  /** Ease to a stop after this long. Without it the scene runs until paused. */
  seconds?: number;
  /** The time is up, the device can't keep up, or it lost its graphics context. */
  onEnd?: () => void;
};

export function animateArt(canvas: HTMLCanvasElement, image: HTMLImageElement, name: SceneName, { seconds, onEnd }: Options = {}): LivingArt | null {
  const scene: Scene = scenes[name];
  const { width, height, parts } = scene;
  // The picture's own resolution. The browser then scales it exactly like the picture below.
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;

  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex(parts.length)], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  // Leave out cells that never move. The picture underneath shows through there.
  const points: number[] = [];
  const near = (x: number, y: number) => parts.some(({ area: [cx, cy, w, h] }) =>
    x + CELL > cx - w && x < cx + w && y + CELL > cy - h && y < cy + h);
  for (let y = 0; y < height; y += CELL) for (let x = 0; x < width; x += CELL) {
    if (!near(x, y)) continue;
    const r = Math.min(x + CELL, width), b = Math.min(y + CELL, height);
    points.push(x,y, r,y, x,b, x,b, r,y, r,b);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.enableVertexAttribArray(point);
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  gl.uniform2f(uniform('size'), width, height);
  gl.uniform4fv(uniform('area'), parts.flatMap(part => part.area));
  gl.uniform1fv(uniform('kind'), parts.map(part => kinds[part.kind]));
  gl.uniform4fv(uniform('motion'), parts.flatMap(part =>
    part.kind === 'sway' ? [...part.from, part.reach, part.bend]
      : part.kind === 'grass' ? [part.ground, part.lean, 0, 0]
        : part.kind === 'boat' ? [part.waterline, part.drift, 0, 0] : [part.ripple, 0, 0, 0]));
  gl.uniform4fv(uniform('still'), [0, 1].flatMap(i => scene.still[i] ?? [-999, -999, 1, 1]));

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image); }
  catch { return null; }

  const time = uniform('time'), strength = uniform('strength');
  let frame = 0, last = 0, clock = 0, slow = 0, speed = 0, playing = false;
  const ease = (x: number) => { const n = Math.min(Math.max(x, 0), 1); return n * n * (3 - 2 * n); };
  function draw(now: number) {
    frame = requestAnimationFrame(draw);
    const passed = now - last;
    if (passed < FRAME_MS - 4) return;
    last = now;
    // Ignore the gap left by a hidden tab. Give up below about 12 frames a second.
    slow = passed > 80 && passed < 1000 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 25) { end(); return; }
    const step = Math.min(passed, 100) / 1000;
    // The breeze picks up and dies down, so nothing stops dead when paused.
    speed = Math.min(Math.max(speed + (playing ? step : -step) / .5, 0), 1);
    if (!speed) { stop(); return; }
    clock += step * speed;
    if (seconds && clock >= seconds) { end(); return; }
    gl!.uniform1f(time, clock);
    // Ease in from the still picture, and back to it.
    gl!.uniform1f(strength, ease(clock / 1.6) * (seconds ? ease((seconds - clock) / 1.6) : 1));
    gl!.drawArrays(gl!.TRIANGLES, 0, points.length / 2);
  }
  function stop() { cancelAnimationFrame(frame); frame = 0; }
  function end() { stop(); onEnd?.(); }
  canvas.addEventListener('webglcontextlost', end);
  return {
    play() {
      playing = true;
      if (!frame) { last = performance.now(); frame = requestAnimationFrame(draw); }
    },
    pause() { playing = false; },
    destroy() {
      stop();
      canvas.removeEventListener('webglcontextlost', end);
    },
  };
}
