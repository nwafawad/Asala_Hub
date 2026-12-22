import { scenes, type Fleet, type Scene, type SceneName } from './scenes';

/*
 * Bends the illustration itself instead of moving cut-out copies over it, so there are no
 * ghost edges. The picture is drawn on a fine mesh. Each vertex sums the parts it belongs to,
 * and vertices outside every part never move. The river flows, and in the hero two boats sail
 * across it from a small sheet that also holds the scenery behind them.
 */
const CELL = 16;
const FRAME_MS = 1000 / 30;
// Where the hull meets the water in the boat sheet, the size of that picture, and how far the
// current carries the surface before it starts again.
const HULL = [114, 219];
const SPRITE = [304, 352];
const CURRENT = 34;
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
uniform sampler2D art, sheet, boats;
uniform vec2 size;
uniform float time, strength, sailing;
uniform vec4 cover[2], front, boat[2];
uniform vec2 coverAt[2];
varying vec2 at;
varying float wet, mirror, ripple;

float within(vec2 p, vec4 box) {
  vec2 a = step(box.xy, p) * step(p, box.xy + box.zw);
  return a.x * a.y;
}
// The painting, with the scenery filled in where its boats were.
vec4 scenery(vec2 p) {
  vec4 color = texture2D(art, p / size);
  for (int i = 0; i < 2; i++) {
    if (within(p, cover[i]) > 0.) color = mix(color, texture2D(sheet, (coverAt[i] + p - cover[i].xy) / 512.), sailing);
  }
  return color;
}
float blue(vec4 color) { return smoothstep(.02, .14, color.b - color.r); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.99, 78.23))) * 43758.55); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f *= f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y);
}
// The sheet holds the boat at 1.5 times its painted size, with the waterline at HULL.
vec4 sprite(vec2 p) {
  vec2 q = p * 1.5 + vec2(${HULL.map(n => n.toFixed(1)).join()});
  return texture2D(boats, clamp(q, vec2(1.), vec2(${SPRITE.map(n => n.toFixed(1)).join()})) / 512.) * within(q, vec4(1., 1., ${SPRITE.map(n => n.toFixed(1)).join()}));
}
void main() {
  vec4 color = scenery(at);
  float surface = blue(color);
  float open = wet * surface;
  float water = wet * max(surface, mirror) * strength;
  if (water > .01) {
    float wave = sin(at.y * .85 - time * 1.7) + .6 * sin(at.y * .33 + at.x * .025 + time * 1.1);
    // The current: two copies of the surface slide downstream, and each fades out as it restarts.
    float phase = time * .3 + .35 * sin(at.y * .23);
    float reach = ${CURRENT.toFixed(1)} * ripple * (1. - mirror);
    vec4 moved[2];
    for (int i = 0; i < 2; i++) {
      float slide = fract(phase + float(i) * .5) - .5;
      vec4 found = scenery(at + vec2(slide * reach + wave * ripple, 0.) * water);
      // Keep the current from pulling the banks into the river.
      moved[i] = mix(color, found, max(mirror, blue(found)));
    }
    color = mix(moved[0], moved[1], abs(1. - 2. * fract(phase)));
    // Light on the wave crests, carried along with it.
    vec2 crest = vec2((at.x + time * ${(CURRENT * .3).toFixed(1)} * ripple) * .035 / ripple, at.y * .36 / ripple);
    float light = smoothstep(.72, .88, noise(crest) + .12 * sin(time * 1.3 + at.x * .05));
    color.rgb = mix(color.rgb, vec3(.86, .95, .94), .5 * light * open * strength);
  }
  for (int i = 0; i < 2; i++) {
    vec4 b = boat[i];
    vec2 p = (at - b.xy) / max(b.z, .01);
    if (within(p, vec4(-80., -152., 212., 246.)) * sailing <= 0.) continue;
    // Hull and sail lean together. Below the waterline the reflection wavers instead.
    float under = smoothstep(3., 5., p.y);
    float waver = sin(at.y * .8 - time * 2.1) + .7 * sin(at.y * .37 + time * 1.3);
    vec4 above = sprite(p + vec2(p.y, -p.x) * b.w);
    vec4 below = sprite(p + vec2(-p.y * b.w + waver * (.6 + p.y * .02), 0.));
    vec2 shape = (at - front.xy) * .5 + vec2(0., 512. - front.w * .5);
    float clear = within(at, front) > 0. ? smoothstep(.3, .7, texture2D(sheet, shape / 512.).a) : 1.;
    float shown = mix(above.a * clear, below.a * surface, under);
    color.rgb = mix(color.rgb, mix(above.rgb, below.rgb, under), shown * sailing);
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

function load(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

// Boats grow steadily in proportion, so they seem to speed up as they come closer.
function sail({ near, away, size, route: [from, to], start, seconds }: Fleet, clock: number) {
  const length = Math.log(to / from);
  return start.map((first, i) => {
    const way = (Math.log(first / from) / length + clock / seconds) % 1;
    const s = from * Math.exp(way * length);
    // Close to the viewer they hardly grow, or the sail would tower over the student.
    const scale = s < 1 ? s : 1 + .12 * (1 - Math.exp((1 - s) / .12));
    return [
      near[0] + (1 - s) * away[0], near[1] + (1 - scale) * away[1] + scale * .9 * Math.sin(clock * 1.25 + i * 2),
      size * scale, .022 * Math.sin(clock * .9 + i * 2),
    ];
  }).sort((a, b) => a[2] - b[2]).flat();
}

export async function animateArt(canvas: HTMLCanvasElement, image: HTMLImageElement, name: SceneName, { seconds, onEnd }: Options = {}): Promise<LivingArt | null> {
  const scene: Scene = scenes[name];
  const { width, height, parts, fleet } = scene;
  const sheet = fleet && await load(fleet.sheet);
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
  const boxes = parts.map(({ area: [cx, cy, w, h] }) => [cx - w, cy - h, cx + w, cy + h]);
  if (fleet) boxes.push([fleet.front[0], fleet.front[1], fleet.front[0] + fleet.front[2], height]);
  const near = (x: number, y: number) => boxes.some(([left, top, right, bottom]) =>
    x + CELL > left && x < right && y + CELL > top && y < bottom);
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

  if (fleet) {
    gl.uniform4fv(uniform('cover'), fleet.covers.flatMap(({ area }) => area));
    gl.uniform2fv(uniform('coverAt'), fleet.covers.flatMap(({ at }) => at));
    gl.uniform4fv(uniform('front'), fleet.front);
  }

  // The sheet twice: sharp for the scenery and shapes, reduced for boats in the distance.
  for (const [unit, picture] of [image, sheet, sheet].entries()) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    if (!picture) continue;
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    // The sheet stores shapes in its transparency, so its colours must stay as they are.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !unit);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture); }
    catch { return null; }
    if (unit === 2) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, unit === 2 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  }
  gl.uniform1i(uniform('boats'), 2);
  gl.uniform1i(uniform('sheet'), 1);

  const time = uniform('time'), strength = uniform('strength'), sailing = uniform('sailing'), boat = uniform('boat');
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
    if (fleet) {
      gl!.uniform1f(sailing, ease(clock / .8));
      gl!.uniform4fv(boat, sail(fleet, clock));
    }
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
