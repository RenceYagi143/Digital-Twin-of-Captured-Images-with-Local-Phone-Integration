// Ribbons background: wide translucent strips that cross the viewport, twist
// edge-on and back, and shade from one color into the next. A single WebGL2
// full-screen triangle runs one fragment shader; there is no dependency.
//
// Defaults match the requested scene:
// https://www.shadcn.io/background/ribbons?angle=18&intensity=0.4&seed=2&sheen=0.49&speed=1.2&colors=3dc44d,4acc04,caf200,523d18

const SCENE = {
  colors: ["#3dc44d", "#4acc04", "#caf200", "#523d18"],
  angle: 18,
  intensity: 0.4,
  seed: 2,
  sheen: 0.49,
  count: 4,
  spread: 1,
  width: 1,
  twist: 1,
  amplitude: 1,
  scale: 1,
  softness: 0.25,
  detail: 0.5,
  quality: 1,
};
const SPEED = 0.3;

const VERT = `#version 300 es
in vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform vec2 uPointer;
uniform float uTime;
uniform float uAngle;
uniform float uIntensity;
uniform float uSeed;
uniform float uSheen;
uniform float uDetail;
uniform vec3 uColors[8];
uniform int uColorCount;
uniform int uCount;
uniform float uSpread;
uniform float uWidth;
uniform float uTwist;
uniform float uAmplitude;
uniform float uScale;
uniform float uSoftness;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  vec2 res = uRes;
  float m = min(res.x, res.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * res) / m;

  // The whole field bows gently toward the pointer.
  p.x += uPointer.x * 0.05 * cos(p.y * 2.6);
  p.y += uPointer.y * 0.09 * cos(p.x * 2.0);

  // Rotate the field so ribbons run along x at angle 0.
  float a = radians(uAngle);
  float ca = cos(a);
  float sa = sin(a);
  p = mat2(ca, -sa, sa, ca) * p;

  vec3 acc = vec3(0.0);
  float cov = 0.0;

  for (int i = 0; i < 6; i++) {
    if (i >= uCount) break;
    float fi = float(i);
    float seed = uSeed * 3.71 + fi * 2.399;
    float center = (fi - float(uCount - 1) * 0.5) * uSpread * 0.30;
    float x = p.x;

    float wave =
      sin(x * 1.6 * uScale + seed) * 0.10 +
      sin(x * 0.7 * uScale + seed * 0.6) * 0.13 +
      (vnoise(vec2(x * 1.1 + seed, fi * 4.0)) - 0.5) * 0.10;
    float yc = p.y - center - wave * uAmplitude;

    // Twist along the length: the strip narrows to a point edge-on and the
    // side facing away reads dimmer.
    float tw = x * 1.7 * uTwist + seed + uTime * 0.35;
    float c = cos(tw);

    float halfW = 0.085 * uWidth * max(abs(c), 0.06);
    float d = abs(yc);
    if (d > halfW) continue;

    float soft = mix(0.08, 0.85, uSoftness);
    float edge = 1.0 - smoothstep(halfW * (1.0 - soft), halfW, d);

    float front = smoothstep(-0.5, 0.7, c);
    float light = 0.5 + 0.5 * front;
    float sheen = pow(1.0 - clamp(d / halfW, 0.0, 1.0), 2.5) * uSheen;
    float threads =
      0.5 + 0.5 * sin((yc / halfW) * 26.0 + x * 9.0 + vnoise(vec2(x * 40.0, yc * 40.0)) * 5.0);
    light *= 1.0 - uDetail * 0.22 * threads;

    int ci = int(mod(fi, float(uColorCount)));
    int ni = int(mod(fi + 1.0, float(uColorCount)));
    vec3 base = uColors[ci];
    vec3 nxt = uColors[ni];
    float along = smoothstep(-0.9, 0.9, x);
    vec3 col = mix(base, nxt, along) * light;
    col += sheen * vec3(0.55, 0.58, 0.5);

    float alpha = edge * (0.08 + 0.72 * uIntensity);
    // Each ribbon casts a quiet shadow on the ones behind it.
    acc *= 1.0 - 0.30 * alpha;
    acc = col * alpha + acc * (1.0 - alpha);
    cov = alpha + cov * (1.0 - alpha);
  }

  fragColor = vec4(acc, cov);
}`;

function hexToRgb(color: string): [number, number, number] {
  const match = color.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!match) return [1, 1, 1];
  const n = parseInt(match[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Mounts the ribbons as a fixed, decorative backdrop behind the page.
 * It only draws on the workspace pages (everything except Home) and holds a
 * single still frame when the visitor prefers reduced motion.
 */
export function mountRibbons() {
  const canvas = document.createElement("canvas");
  canvas.className = "ribbons";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);

  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: "low-power",
  });
  if (!gl) {
    canvas.remove();
    return;
  }

  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const program = gl.createProgram();
  if (!vs || !fs || !program) {
    canvas.remove();
    return;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    canvas.remove();
    return;
  }
  gl.useProgram(program);

  const uniform = (name: string) => gl.getUniformLocation(program, name);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const colors = SCENE.colors.slice(0, 8);
  const colorData = new Float32Array(24);
  colors.forEach((color, i) => colorData.set(hexToRgb(color), i * 3));

  gl.uniform1f(uniform("uAngle"), SCENE.angle);
  gl.uniform1f(uniform("uIntensity"), SCENE.intensity);
  gl.uniform1f(uniform("uSeed"), SCENE.seed);
  gl.uniform1f(uniform("uSheen"), SCENE.sheen);
  gl.uniform1f(uniform("uDetail"), SCENE.detail);
  gl.uniform3fv(uniform("uColors"), colorData);
  gl.uniform1i(uniform("uColorCount"), colors.length);
  gl.uniform1i(uniform("uCount"), Math.min(6, Math.max(2, Math.round(SCENE.count))));
  gl.uniform1f(uniform("uSpread"), SCENE.spread);
  gl.uniform1f(uniform("uWidth"), SCENE.width);
  gl.uniform1f(uniform("uTwist"), SCENE.twist);
  gl.uniform1f(uniform("uAmplitude"), SCENE.amplitude);
  gl.uniform1f(uniform("uScale"), SCENE.scale);
  gl.uniform1f(uniform("uSoftness"), SCENE.softness);

  const resUniform = uniform("uRes");
  const pointerUniform = uniform("uPointer");
  const timeUniform = uniform("uTime");

  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = matchMedia("(pointer: fine)");
  const pointer: [number, number] = [0, 0];
  const target: [number, number] = [0, 0];
  addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "mouse" || !finePointer.matches) return;
      target[0] = (event.clientX / innerWidth) * 2 - 1;
      target[1] = -((event.clientY / innerHeight) * 2 - 1);
    },
    { passive: true },
  );

  let width = 0;
  let height = 0;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * SCENE.quality;
    const w = Math.max(1, Math.round(innerWidth * dpr));
    const h = Math.max(1, Math.round(innerHeight * dpr));
    if (w === width && h === height) return false;
    width = canvas.width = w;
    height = canvas.height = h;
    gl!.viewport(0, 0, w, h);
    gl!.uniform2f(resUniform, w, h);
    return true;
  }

  let time = 0;
  let last = performance.now();
  let stillDrawn = false;

  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    const page = document.body.dataset.page;
    const active = page !== undefined && page !== "home";
    if (!active || document.hidden) {
      stillDrawn = false;
      return;
    }

    const resized = resize();
    const animate = !reduce.matches;
    if (!animate && stillDrawn && !resized) return;

    if (animate) {
      time += dt * SPEED;
      const follow = Math.min(1, dt * 4);
      pointer[0] += (target[0] - pointer[0]) * follow;
      pointer[1] += (target[1] - pointer[1]) * follow;
    }

    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform2f(pointerUniform, pointer[0], pointer[1]);
    gl!.uniform1f(timeUniform, time);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);

    stillDrawn = true;
  }

  requestAnimationFrame(frame);
}
