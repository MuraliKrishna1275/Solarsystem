"use strict";

/* ============================================================================
 * CONFIGURATION — Portrait landmarks (1024x1024 top-down UV), Saturn geometry,
 * camera presets, and natural blink timing. All tunable from one place.
 * ========================================================================== */
const SATURN_CONFIG = {
  portrait: {
    src: "saturn_portrait.jpg",
    fallbackScript: "saturn_portrait_fallback.js",
    circleCx: 0.502,
    circleCy: 0.493,
    circleR: 0.478,
    projectionSpan: 0.545,
    verticalShift: 0.015,
    eyeL: { x: 0.4297, y: 0.3555, rx: 0.0205, ry: 0.0086, tilt: -0.314 },
    eyeR: { x: 0.5098, y: 0.3291, rx: 0.0175, ry: 0.0080, tilt: -0.314 },
    mouth: { x: 0.4893, y: 0.4219, rx: 0.032, ry: 0.011, tilt: -0.305 },
    neckPivot: { x: 0.525, y: 0.575 }
  },
  saturn: {
    oblateness: 0.902,
    ringInner: 1.24,
    ringOuter: 2.42,
    tiltXDeg: 21.5,
    tiltZDeg: -10.5,
    spinSpeed: 0.038,
    ringSpinSpeed: 0.026,
    sunDir: [0.72, 0.36, 0.59]
  },
  views: {
    hero: { dist: 3.95, yaw: 0.04, pitch: 0.14, targetY: 0.04 },
    closeup: { dist: 2.38, yaw: 0.02, pitch: 0.08, targetY: 0.14 },
    wide: { dist: 5.95, yaw: -0.06, pitch: 0.22, targetY: 0.0 }
  },
  blink: {
    minIntervalSec: 2.8,
    maxIntervalSec: 5.6,
    closeSec: 0.078,
    holdSec: 0.026,
    openSec: 0.132,
    doubleBlinkChance: 0.24
  },
  recordDurationSec: 10
};

/* ============================================================================
 * MATH & WEBGL2 HELPERS
 * ========================================================================== */
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function buildBasis(tiltXDeg, tiltZDeg) {
  const ax = (tiltXDeg * Math.PI) / 180;
  const az = (tiltZDeg * Math.PI) / 180;
  const cx = Math.cos(ax), sx = Math.sin(ax);
  const cz = Math.cos(az), sz = Math.sin(az);
  // Apply Z roll then X pitch so Saturn's equator tips gracefully toward the camera
  const right = norm3([cz, sz * cx, sz * sx]);
  const up = norm3([-sz, cz * cx, cz * sx]);
  const fwd = norm3(cross3(right, up));
  return { right, up, fwd };
}

function makeLookAtProj(eye, target, fovY, aspect, near, far) {
  const f = norm3(sub3(target, eye));
  const r = norm3(cross3(f, [0, 1, 0]));
  const u = cross3(r, f);
  const t = 1 / Math.tan(fovY * 0.5);
  const nf = 1 / (near - far);

  // View matrix (column-major)
  const v00 = r[0], v01 = u[0], v02 = -f[0];
  const v10 = r[1], v11 = u[1], v12 = -f[1];
  const v20 = r[2], v21 = u[2], v22 = -f[2];
  const tx = -dot3(r, eye);
  const ty = -dot3(u, eye);
  const tz = dot3(f, eye);

  // Projection scales
  const p00 = t / aspect;
  const p11 = t;
  const p22 = (far + near) * nf;
  const p32 = 2 * far * near * nf;

  const vp = new Float32Array([
    p00 * v00, p11 * v01, p22 * v02, -v02,
    p00 * v10, p11 * v11, p22 * v12, -v12,
    p00 * v20, p11 * v21, p22 * v22, -v22,
    p00 * tx,  p11 * ty,  p22 * tz + p32, -tz
  ]);
  return { vp, r, u, f };
}

function compileShader(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "Unknown shader error";
    gl.deleteShader(sh);
    throw new Error(`[${label}] ${log}`);
  }
  return sh;
}

function createProgram(gl, label, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc, `${label}:vs`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc, `${label}:fs`);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "Unknown link error";
    gl.deleteProgram(prog);
    throw new Error(`[${label}:link] ${log}`);
  }
  const cache = Object.create(null);
  return {
    prog,
    u(name) {
      if (!(name in cache)) cache[name] = gl.getUniformLocation(prog, name);
      return cache[name];
    }
  };
}

function buildSphereMesh(gl, latBands, lonBands) {
  const verts = [];
  const inds = [];
  for (let i = 0; i <= latBands; i++) {
    const theta = (i / latBands) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let j = 0; j <= lonBands; j++) {
      const phi = (j / lonBands) * Math.PI * 2;
      const x = sinT * Math.cos(phi);
      const y = cosT;
      const z = sinT * Math.sin(phi);
      verts.push(x, y, z, j / lonBands, i / latBands);
    }
  }
  const stride = lonBands + 1;
  for (let i = 0; i < latBands; i++) {
    for (let j = 0; j < lonBands; j++) {
      const a = i * stride + j;
      const b = a + stride;
      inds.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);

  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(inds), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: inds.length };
}

function buildQuadMesh(gl) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { vao };
}

/* ============================================================================
 * GLSL SHADERS — Deep Space, Corona, 3D Saturn Rings, & Living Cosmic Portrait
 * ========================================================================== */
const NOISE_GLSL = `
float hash12(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise2D(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float noise3D(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}
float fbm3D(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * noise3D(p);
    p = p * 2.07 + vec3(13.1, 7.7, 19.3);
    a *= 0.5;
  }
  return s;
}
`;

// Shared optical Saturn ring density + color (used both in ringProg and ring-shadow on Saturn)
const RING_DENSITY_GLSL = `
vec4 sampleRingOptical(float rNorm, float angle) {
  // rNorm: 0 at uRIn (inner C-ring), 1 at uROut (outer A/F-ring)
  if (rNorm <= 0.0 || rNorm >= 1.0) return vec4(0.0);

  // Authentic Saturn ring radial profile
  float cRing = smoothstep(0.01, 0.07, rNorm) * (1.0 - smoothstep(0.24, 0.29, rNorm)) * 0.24;
  float bRing = smoothstep(0.27, 0.32, rNorm) * (1.0 - smoothstep(0.62, 0.645, rNorm)) * 0.94;
  float cassini = 1.0 - 0.95 * smoothstep(0.625, 0.642, rNorm) * (1.0 - smoothstep(0.682, 0.698, rNorm));
  float aRing = smoothstep(0.688, 0.715, rNorm) * (1.0 - smoothstep(0.935, 0.96, rNorm)) * 0.74;
  float enckeGap = 1.0 - 0.88 * exp(-pow((rNorm - 0.886) / 0.0085, 2.0));
  float fRing = exp(-pow((rNorm - 0.982) / 0.0045, 2.0)) * 0.55;

  float baseDens = (cRing + bRing + aRing * enckeGap + fRing) * cassini;

  // Fine concentric ringlets + slow differential azimuthal waves
  float fine = 0.80
    + 0.14 * sin(rNorm * 310.0 + sin(rNorm * 42.0) * 1.4)
    + 0.08 * cos(rNorm * 790.0 + angle * 2.0);
  float shimmer = 0.92 + 0.08 * sin(angle * 7.0 + rNorm * 58.0);
  float alpha = clamp(baseDens * fine * shimmer, 0.0, 0.96);

  // Subtle radial color grading: dusky taupe C -> creamy ivory/gold B -> cool pearl-gold A
  vec3 cCol = vec3(0.42, 0.36, 0.32);
  vec3 bCol = mix(vec3(0.93, 0.82, 0.60), vec3(1.0, 0.92, 0.76), 0.5 + 0.5 * sin(rNorm * 95.0));
  vec3 aCol = mix(vec3(0.84, 0.76, 0.64), vec3(0.95, 0.88, 0.78), fine);
  vec3 ringCol = mix(cCol, bCol, smoothstep(0.24, 0.34, rNorm));
  ringCol = mix(ringCol, aCol, smoothstep(0.64, 0.73, rNorm));
  return vec4(ringCol, alpha);
}
`;

const QUAD_VS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vNDC;
void main() {
  vNDC = aPos;
  gl_Position = vec4(aPos, 0.9999, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNDC;
uniform float uTime;
uniform vec2 uScale;
uniform vec3 uCamRight, uCamUp, uCamFwd;
out vec4 o;
${NOISE_GLSL}

float starLayer(vec2 uv, float density, float thresh, float twinkleSpeed, float seed) {
  vec2 cell = floor(uv * density);
  vec2 q = fract(uv * density) - 0.5;
  float h = hash12(cell + seed);
  if (h < thresh) return 0.0;
  vec2 jitter = (vec2(hash12(cell + seed + 3.1), hash12(cell + seed + 7.7)) - 0.5) * 0.68;
  float d = length(q - jitter);
  float size = 0.045 + 0.085 * pow(fract(h * 19.3), 2.0);
  float core = exp(-(d * d) / (size * size * 0.25));
  float halo = exp(-d * 9.0) * 0.25;
  float tw = 0.76 + 0.24 * sin(uTime * twinkleSpeed + h * 90.0);
  return (core + halo) * tw * (0.45 + 0.85 * fract(h * 37.7));
}

void main() {
  vec3 rd = normalize(uCamFwd + vNDC.x * uScale.x * uCamRight + vNDC.y * uScale.y * uCamUp);
  float lon = atan(rd.z, rd.x);
  float lat = asin(clamp(rd.y, -1.0, 1.0));
  vec2 skyUV = vec2(lon * 0.6366, lat * 0.6366);

  // Subtle cosmic Milky Way nebula veil across deep obsidian space
  vec3 col = vec3(0.008, 0.011, 0.024);
  float band = exp(-pow((rd.y * 0.82 - rd.x * 0.36 + 0.06) * 2.6, 2.0));
  float cloud = fbm3D(rd * 3.1 + vec3(0.0, uTime * 0.004, 0.0));
  float warmDust = fbm3D(rd * 5.5 + vec3(2.4, -1.3, 0.7));
  col += vec3(0.045, 0.055, 0.115) * band * cloud;
  col += vec3(0.085, 0.052, 0.025) * band * pow(warmDust, 1.8) * 0.65;

  // Sunward warm atmospheric glow far upper-right
  vec3 sunDir = normalize(vec3(0.72, 0.36, 0.59));
  float sunAlign = max(0.0, dot(rd, sunDir));
  col += vec3(0.32, 0.20, 0.09) * pow(sunAlign, 18.0) * 0.45;
  col += vec3(1.0, 0.88, 0.66) * pow(sunAlign, 220.0) * 0.55;

  // Multi-magnitude spherical star layers
  float s1 = starLayer(skyUV, 135.0, 0.965, 1.2, 11.0);
  float s2 = starLayer(skyUV, 260.0, 0.955, 1.7, 37.0) * 0.7;
  float s3 = starLayer(skyUV, 460.0, 0.942, 2.1, 71.0) * 0.38;
  float starHue = hash12(floor(skyUV * 135.0));
  vec3 tint = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.90, 0.72), starHue);
  col += tint * s1 + vec3(0.86, 0.91, 1.0) * (s2 + s3);

  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  o = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

const HALO_VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform mat4 uVP;
uniform vec3 uCamRight, uCamUp;
uniform float uSize;
out vec2 vUV;
void main() {
  vUV = aPos;
  vec3 worldPos = (aPos.x * uCamRight + aPos.y * uCamUp) * uSize;
  gl_Position = uVP * vec4(worldPos, 1.0);
}`;

const HALO_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform float uTime, uPortraitBlend;
out vec4 o;
${NOISE_GLSL}
void main() {
  float d = length(vUV);
  if (d > 1.0) discard;
  float ang = atan(vUV.y, vUV.x);
  float wisp = fbm3D(vec3(vUV * 2.8, uTime * 0.025));
  float outer = exp(-d * d * 4.8) * 0.32 + pow(max(0.0, 1.0 - d), 3.0) * (0.14 + 0.07 * wisp);
  float subtleRay = 0.92 + 0.08 * sin(ang * 5.0 - uTime * 0.12);
  vec3 col = mix(vec3(0.95, 0.74, 0.38), vec3(0.54, 0.68, 0.96), smoothstep(0.35, 0.95, d) * 0.42);
  float alpha = clamp(outer * subtleRay * (0.72 + 0.28 * uPortraitBlend), 0.0, 0.75);
  o = vec4(col * alpha, alpha);
}`;

const RING_VS = `#version 300 es
layout(location=0) in vec2 aPos;
uniform mat4 uVP;
uniform vec3 uRight, uFwd;
uniform float uROut;
out vec3 vLocalPos;
void main() {
  vLocalPos = vec3(aPos.x * uROut, 0.0, aPos.y * uROut);
  vec3 worldPos = vLocalPos.x * uRight + vLocalPos.z * uFwd;
  gl_Position = uVP * vec4(worldPos, 1.0);
}`;

const RING_FS = `#version 300 es
precision highp float;
in vec3 vLocalPos;
uniform float uRIn, uROut, uRingSpin, uHalf, uOblate;
uniform vec3 uEyeLocal, uSunLocal;
out vec4 o;
${RING_DENSITY_GLSL}

void main() {
  float r = length(vLocalPos.xz);
  float rNorm = (r - uRIn) / max(1e-4, uROut - uRIn);
  if (rNorm <= 0.0 || rNorm >= 1.0) discard;

  // Split accurately behind (< 0) or in front (>= 0) of Saturn relative to camera
  vec3 camFromCenter = normalize(uEyeLocal);
  float depthSign = dot(vLocalPos, camFromCenter);
  if (uHalf < 0.0 && depthSign >= 0.0) discard;
  if (uHalf > 0.0 && depthSign < 0.0) discard;

  float angle = atan(vLocalPos.z, vLocalPos.x) - uRingSpin;
  vec4 opt = sampleRingOptical(rNorm, angle);
  if (opt.a < 0.008) discard;

  // Ray-sphere intersection from ring point toward Sun against Saturn's oblate globe
  vec3 pS = vec3(vLocalPos.x, vLocalPos.y / uOblate, vLocalPos.z);
  vec3 lS = normalize(vec3(uSunLocal.x, uSunLocal.y / uOblate, uSunLocal.z));
  float b = dot(pS, lS);
  float c = dot(pS, pS) - 1.0;
  float disc = b * b - c;
  float sunLit = 1.0;
  if (b < 0.0 && disc > 0.0) {
    sunLit = 0.06 + 0.94 * (1.0 - smoothstep(-0.02, 0.06, sqrt(disc)));
  }

  // Forward / back icy particle phase scattering
  vec3 V = normalize(uEyeLocal - vLocalPos);
  float phase = 0.78 + 0.36 * pow(max(0.0, dot(-V, uSunLocal)), 2.2) + 0.16 * abs(V.y);
  vec3 litCol = opt.rgb * sunLit * phase + vec3(0.09, 0.12, 0.22) * 0.22;

  // ACES subtle highlight compression + premultiplied alpha output
  litCol = (litCol * (2.51 * litCol + 0.03)) / (litCol * (2.43 * litCol + 0.59) + 0.14);
  litCol = pow(clamp(litCol, 0.0, 1.0), vec3(1.0 / 2.2));
  o = vec4(litCol * opt.a, opt.a);
}`;

const SATURN_VS = `#version 300 es
layout(location=0) in vec3 aUnit;
uniform mat4 uVP;
uniform vec3 uRight, uUp, uFwd;
uniform float uOblate;
out vec3 vUnit;
out vec3 vLocalPos;
void main() {
  vUnit = aUnit;
  vLocalPos = vec3(aUnit.x, aUnit.y * uOblate, aUnit.z);
  vec3 worldPos = vLocalPos.x * uRight + vLocalPos.y * uUp + vLocalPos.z * uFwd;
  gl_Position = uVP * vec4(worldPos, 1.0);
}`;

const SATURN_FS = `#version 300 es
precision highp float;
in vec3 vUnit;
in vec3 vLocalPos;

uniform sampler2D uPortrait;
uniform vec3 uEyeLocal, uSunLocal;
uniform vec3 uCamRightL, uCamUpL, uCamFwdL;
uniform float uTime, uSpin, uOblate, uRIn, uROut;

// Portrait animation uniforms
uniform float uPortraitBlend;
uniform float uBlinkL, uBlinkR;
uniform float uHeadTilt, uBreath, uSmile;
uniform vec2 uHeadShift, uGaze;
uniform vec4 uCircleBounds; // (cx, cy, r, projSpan)
uniform float uVertShift;
uniform vec4 uEyeL, uEyeR;  // (x, y, rx, ry)
uniform vec2 uEyeTilt;      // (tiltL, tiltR)
uniform vec4 uMouth;        // (x, y, rx, ry)
uniform vec2 uNeckPivot;    // (x, y)

out vec4 o;
${NOISE_GLSL}
${RING_DENSITY_GLSL}

// Rotate a 2D vector by radians
vec2 rot2(vec2 p, float a) {
  float c = cos(a), s = sin(a);
  return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
}

// Compute procedural slowly rotating Saturn atmosphere bands & cast ring shadows
vec3 sampleSaturnClouds(vec3 unitPos, vec3 N, vec3 V, float sunDiff, float ringShadow) {
  float lon = atan(unitPos.z, unitPos.x) + uSpin;
  float lat = unitPos.y;
  vec3 rotP = vec3(cos(lon) * sqrt(max(1e-5, 1.0 - lat * lat)), lat, sin(lon) * sqrt(max(1e-5, 1.0 - lat * lat)));

  float eddy = fbm3D(vec3(rotP.x * 3.8, lat * 12.0, rotP.z * 3.8));
  float jetShear = sin(lat * 26.0 + eddy * 1.9 + sin(lat * 52.0) * 0.45);
  float fineBand = cos(lat * 64.0 + fbm3D(rotP * 8.5) * 1.4) * 0.5 + 0.5;
  float latCurve = abs(lat);

  // Authentic Cassini palette: equatorial cream-gold -> warm butterscotch -> polar olive-slate hexagon
  vec3 creamEq = vec3(0.96, 0.88, 0.70);
  vec3 butterBand = vec3(0.84, 0.69, 0.44);
  vec3 amberBelt = vec3(0.68, 0.51, 0.32);
  vec3 polarTint = vec3(0.46, 0.50, 0.46);

  vec3 cloud = mix(creamEq, butterBand, smoothstep(-0.3, 0.65, jetShear));
  cloud = mix(cloud, amberBelt, smoothstep(0.35, 0.85, fineBand) * smoothstep(0.12, 0.55, latCurve) * 0.65);

  // Subtle North/South polar hexagonal vortex darkening
  float hexAng = atan(rotP.z, rotP.x);
  float hexWave = 1.0 + 0.045 * cos(hexAng * 6.0 - uSpin * 0.5);
  float polarMask = smoothstep(0.74, 0.94, latCurve * hexWave);
  cloud = mix(cloud, polarTint, polarMask * 0.75);

  float rimFres = pow(1.0 - max(0.0, dot(N, V)), 2.8);
  vec3 ambient = vec3(0.045, 0.055, 0.095) * (0.4 + 0.6 * max(0.0, dot(N, V)));
  vec3 lit = cloud * (0.09 + 1.08 * sunDiff * ringShadow) + ambient;
  lit += vec3(0.96, 0.80, 0.48) * rimFres * (0.28 + 0.48 * max(0.0, dot(N, uSunLocal)));
  return lit;
}

// Compute lifelike eye blinking & micro-saccade over a single eye using real lid skin sampling
vec3 animateEye(
  vec3 baseCol,
  vec2 uvBase,
  vec4 eyeParams,
  float tilt,
  float blinkAmt,
  vec2 gazeShift
) {
  vec2 dp = rot2(uvBase - eyeParams.xy, -tilt);
  float ex = dp.x / eyeParams.z;
  float ey = dp.y / eyeParams.w;

  if (abs(ex) > 1.38 || ey < -2.1 || ey > 1.55) return baseCol;

  float curve = sqrt(max(0.0, 1.0 - min(1.0, ex * ex * 0.94)));
  float upperEdge = -0.92 * curve;
  float lowerEdge = 0.86 * curve;
  float seamY = 0.44 * curve;

  float curUpper = mix(upperEdge, seamY, blinkAmt);
  float curLower = mix(lowerEdge, seamY, blinkAmt * 0.25);

  vec3 outCol = baseCol;

  // 1) Upper eyelid descending skin pull + lash edge when blinking
  if (ey > upperEdge - 0.14 && ey <= curUpper && blinkAmt > 0.008) {
    float span = max(0.02, curUpper - upperEdge);
    float progress = clamp((ey - upperEdge) / span, 0.0, 1.0);
    // Pull real upper eyelid skin right below the brow arch smoothly downward
    float skinSampleEy = mix(upperEdge - 0.52, upperEdge - 0.20, progress);
    vec2 skinDp = vec2(ex * eyeParams.z, skinSampleEy * eyeParams.w);
    vec2 skinUV = uvBase + rot2(skinDp - dp, tilt);
    vec3 lidSkin = texture(uPortrait, clamp(skinUV, 0.01, 0.99)).rgb;

    // Gentle anatomical lid dome shading toward the brow fold
    float lidCurveShade = 0.86 + 0.16 * sin(progress * 3.14159);
    lidSkin *= lidCurveShade;

    // Descending curved eyelash fringe along the closing upper lid edge
    float lashDist = abs(ey - curUpper);
    float lashMask = (1.0 - smoothstep(0.03, 0.26, lashDist)) * curve;
    vec3 lashCol = vec3(0.035, 0.028, 0.025);

    float upperFeather = smoothstep(upperEdge - 0.18, upperEdge + 0.06, ey) * curve;
    float edgeSoft = 1.0 - smoothstep(0.95, 1.15, abs(ex));
    float alpha = clamp(upperFeather * edgeSoft, 0.0, 1.0);
    vec3 blendedLid = mix(lidSkin, lashCol, lashMask * 0.76);
    outCol = mix(outCol, blendedLid, alpha);
  }

  // 2) Lower eyelid slight upward rise to meet descending lid cleanly
  if (ey >= curLower && ey < lowerEdge + 0.12 && blinkAmt > 0.04) {
    float spanL = max(0.02, lowerEdge - curLower);
    float progL = clamp((lowerEdge - ey) / spanL, 0.0, 1.0);
    vec2 lowSkinDp = vec2(ex * eyeParams.z, (lowerEdge + 0.52 + progL * 0.35) * eyeParams.w);
    vec2 lowUV = uvBase + rot2(lowSkinDp - dp, tilt);
    vec3 lowSkin = texture(uPortrait, clamp(lowUV, 0.01, 0.99)).rgb * 0.92;
    float alphaL = (1.0 - smoothstep(0.88, 1.12, abs(ex))) * curve * smoothstep(0.04, 0.3, blinkAmt);
    outCol = mix(outCol, lowSkin, clamp(alphaL * 0.88, 0.0, 1.0));
  }

  // 3) Subtle living iris gaze micro-motion + cosmic eye sparkle inside open eye
  if (ey > curUpper && ey < curLower && curve > 0.05) {
    float irisMask = exp(-(ex * ex * 1.9 + ey * ey * 2.2));
    if (irisMask > 0.05) {
      vec2 gazeUV = uvBase - gazeShift * irisMask;
      vec3 irisSample = texture(uPortrait, clamp(gazeUV, 0.01, 0.99)).rgb;
      outCol = mix(outCol, irisSample, irisMask * 0.85 * (1.0 - blinkAmt));
    }
    // Cast darkening lid shadow onto eyeball right beneath closing upper lid
    float lidShadow = exp(-max(0.0, ey - curUpper) * 4.5) * (0.18 + 0.42 * blinkAmt);
    outCol *= (1.0 - lidShadow);

    // Soft cosmic golden star-glint catching inside upper-right iris crescent
    float catchDist = length(vec2(ex - 0.12 - gazeShift.x * 35.0, ey + 0.16 - gazeShift.y * 55.0));
    float catchGlint = exp(-catchDist * catchDist * 14.0) * (1.0 - blinkAmt);
    outCol += vec3(1.0, 0.88, 0.62) * catchGlint * 0.14;
  }

  return outCol;
}

void main() {
  vec3 nLocal = normalize(vec3(vUnit.x, vUnit.y / uOblate, vUnit.z));
  vec3 V = normalize(uEyeLocal - vLocalPos);
  float ndv = max(0.0, dot(nLocal, V));

  // Sun diffuse + smooth planetary limb darkening
  float rawSun = dot(nLocal, uSunLocal);
  float sunDiff = smoothstep(-0.08, 0.92, rawSun);

  // Cast Saturn ring shadow onto globe along ray to Sun
  float ringShadow = 1.0;
  if (abs(uSunLocal.y) > 1e-4) {
    float tHit = -vLocalPos.y / uSunLocal.y;
    if (tHit > 0.0) {
      vec3 pHit = vLocalPos + uSunLocal * tHit;
      float rHit = length(pHit.xz);
      float rN = (rHit - uRIn) / max(1e-4, uROut - uRIn);
      if (rN > 0.0 && rN < 1.0) {
        vec4 ringHit = sampleRingOptical(rN, atan(pHit.z, pHit.x) - uRingSpin);
        ringShadow = 1.0 - ringHit.a * 0.72;
      }
    }
  }

  vec3 saturnCol = sampleSaturnClouds(vUnit, nLocal, V, sunDiff, ringShadow);

  // --- Map front hemisphere smoothly into top-down portrait image UV space ---
  float faceFacing = dot(vUnit, uCamFwdL);
  vec3 finalCol = saturnCol;

  if (faceFacing > 0.02 && uPortraitBlend > 0.01) {
    // Camera-aligned spherical tangent projection so the portrait sits gently inside Saturn's volume
    float px = dot(vUnit, uCamRightL);
    float py = dot(vUnit, uCamUpL);
    float barrel = 1.0 - 0.045 * (1.0 - clamp(faceFacing, 0.0, 1.0));
    vec2 rawUV = vec2(
      uCircleBounds.x + (px * barrel) * uCircleBounds.w,
      uCircleBounds.y - (py * barrel + uVertShift) * uCircleBounds.w
    );

    // Subtle organic 3D-like micro-movements: neck-pivoted sway, chest breathing, face parallax, gentle brow/smile life
    float lowerBreathMask = smoothstep(0.50, 0.72, rawUV.y) * smoothstep(0.32, 0.10, abs(rawUV.x - 0.52));
    float hairLMask = exp(-pow((rawUV.x - 0.38) * 16.0, 2.0)) * smoothstep(0.24, 0.40, rawUV.y) * (1.0 - smoothstep(0.46, 0.58, rawUV.y));
    float hairRMask = exp(-pow((rawUV.x - 0.64) * 16.0, 2.0)) * smoothstep(0.32, 0.44, rawUV.y) * (1.0 - smoothstep(0.48, 0.56, rawUV.y));

    vec2 uvWarp = rawUV;
    // Neck-anchored serene head poise tilt
    vec2 relNeck = uvWarp - uNeckPivot;
    uvWarp = uNeckPivot + rot2(relNeck, uHeadTilt * smoothstep(0.66, 0.40, rawUV.y));
    // Gentle center-face depth parallax
    uvWarp -= uHeadShift * smoothstep(0.18, 0.03, length(rawUV - vec2(0.48, 0.38)));
    // Calm breathing lift on collar & shoulders
    uvWarp.y += uBreath * lowerBreathMask;
    // Delicate breeze micro-flutter on loose hanging hair wisps
    uvWarp.x += sin(uTime * 1.45 + rawUV.y * 18.0) * 0.0012 * (hairLMask + hairRMask);

    // Subtle warm smile corner lift & relaxed brow micro-expression
    vec2 mDp = rot2(uvWarp - uMouth.xy, 0.305);
    float mCorner = smoothstep(0.4, 1.15, abs(mDp.x / uMouth.z)) * exp(-pow(mDp.y / uMouth.w, 2.0) * 0.7);
    uvWarp.y += uSmile * mCorner * 0.0011;

    // Sample portrait + animate both eyes accurately
    vec2 clampedUV = clamp(uvWarp, 0.004, 0.996);
    vec3 portraitRgb = texture(uPortrait, clampedUV).rgb;
    portraitRgb = animateEye(portraitRgb, uvWarp, uEyeL, uEyeTilt.x, uBlinkL, uGaze);
    portraitRgb = animateEye(portraitRgb, uvWarp, uEyeR, uEyeTilt.y, uBlinkR, uGaze);

    // --- Seamless Cosmic Blending Matte (keep face/hair/kurti crisp, dissolve green foliage & sky) ---
    float cDist = length(rawUV - uCircleBounds.xy);
    float cloudJitter = fbm3D(vec3(vUnit * 3.8 + vec3(uSpin * 0.45, 0.0, 0.0)));
    float circleEdge = 1.0 - smoothstep(uCircleBounds.z * 0.66, uCircleBounds.z * 0.97, cDist + (cloudJitter - 0.5) * 0.055);
    float sphereHorizon = smoothstep(0.18, 0.62, faceFacing);

    // Protective silhouette masks around her face/hair, ponytail, neck, and patterned kurti
    vec2 pFace = rot2(rawUV - vec2(0.490, 0.355), 0.30);
    float faceCore = 1.0 - smoothstep(0.78, 1.20, length(vec2(pFace.x / 0.135, pFace.y / 0.175)));
    vec2 pHairTop = rawUV - vec2(0.495, 0.315);
    float hairCore = 1.0 - smoothstep(0.80, 1.22, length(vec2(pHairTop.x / 0.148, pHairTop.y / 0.165)));
    float torsoW = mix(0.140, 0.365, smoothstep(0.46, 0.90, rawUV.y));
    float torsoCore = smoothstep(0.44, 0.55, rawUV.y) * (1.0 - smoothstep(torsoW * 0.84, torsoW * 1.15, abs(rawUV.x - 0.542)));
    float subjectCore = clamp(max(max(faceCore, hairCore), torsoCore), 0.0, 1.0);

    // Green leaf & upper white pillar/sky detection (never touches warm skin, navy/cream kurti, or black hair)
    float maxRB = max(portraitRgb.r, portraitRgb.b);
    float greenExcess = portraitRgb.g - maxRB;
    float leafMask = smoothstep(0.015, 0.075, greenExcess) * smoothstep(0.08, 0.22, portraitRgb.g);
    float luma = dot(portraitRgb, vec3(0.299, 0.587, 0.114));
    float neutralBright = smoothstep(0.68, 0.84, luma) * (1.0 - smoothstep(0.10, 0.20, abs(portraitRgb.r - portraitRgb.b)))
      * (1.0 - smoothstep(0.32, 0.46, rawUV.y));
    float rightPinkFlower = smoothstep(0.62, 0.68, rawUV.x) * (1.0 - smoothstep(0.40, 0.49, rawUV.y))
      * smoothstep(0.08, 0.22, portraitRgb.r - portraitRgb.g);

    float bgMask = clamp(max(max(leafMask, neutralBright), rightPinkFlower), 0.0, 1.0);
    // Preserve skin/hair strictly inside tight face/eye core; melt surrounding foliage/sky smoothly into Saturn clouds
    float strictFaceProtect = smoothstep(0.75, 0.98, max(faceCore, hairCore * 0.85));
    float subjectPresence = mix(1.0 - bgMask * 0.95, 1.0, strictFaceProtect);
    subjectPresence *= mix(0.06, 1.0, subjectCore);

    float portraitAlpha = clamp(circleEdge * sphereHorizon * subjectPresence * uPortraitBlend, 0.0, 0.98);

    // Convert portrait gamma -> linear color before blending physically with Saturn linear radiance
    vec3 portraitLin = pow(clamp(portraitRgb, 0.0, 1.0), vec3(2.2));

    // Soft cosmic lighting illuminating her face, cheeks, and shoulders inside Saturn
    vec3 sunScreenLight = mix(0.76, 1.08, smoothstep(-0.35, 0.85, dot(nLocal, uSunLocal))) * vec3(1.02, 0.96, 0.90);
    vec3 rimHalo = vec3(1.0, 0.78, 0.42) * pow(1.0 - clamp(faceFacing, 0.0, 1.0), 1.65) * 0.42;
    vec3 coolCosmicFill = vec3(0.18, 0.28, 0.52) * (1.0 - strictFaceProtect) * 0.08;
    float edgeWisp = fbm3D(vec3(vUnit * 6.5 + vec3(uSpin * 0.9, 0.2, 0.0)));
    vec3 cosmicVeil = saturnCol * (0.35 + 0.65 * edgeWisp);

    // Subtle sunlit ring-gold warmth gently grazing upper-right cheek/hair
    float goldGraze = smoothstep(0.44, 0.64, rawUV.x) * (1.0 - strictFaceProtect * 0.45);
    vec3 portraitCosmic = portraitLin * sunScreenLight + rimHalo * (0.28 + 0.72 * goldGraze) + coolCosmicFill;

    // Gentle planetary cloud wisps floating softly around outer edges (face center stays crystal clear)
    float wispOverlay = (1.0 - subjectCore * 0.85) * smoothstep(0.42, 0.85, cloudJitter) * 0.38;
    finalCol = mix(saturnCol, portraitCosmic, portraitAlpha);
    finalCol = mix(finalCol, cosmicVeil, wispOverlay * portraitAlpha * 0.75);
  }

  // Soft outer golden-atmosphere mist along planet edge
  float limbGlow = pow(1.0 - ndv, 3.6);
  finalCol += vec3(0.95, 0.74, 0.40) * limbGlow * (0.16 + 0.30 * max(0.0, dot(nLocal, uSunLocal)));

  // ACES Filmic Tone Map + Gamma 2.2
  finalCol = (finalCol * (2.51 * finalCol + 0.03)) / (finalCol * (2.43 * finalCol + 0.59) + 0.14);
  o = vec4(pow(clamp(finalCol, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

/* ============================================================================
 * CONTROLLERS — Portrait Loader, Blink Engine, Camera Orbit, Video Recorder
 * ========================================================================== */
function loadPortraitImage(src, fallbackScript, onLoad) {
  let retriedFallback = false;
  const img = new Image();

  const tryFallbackScript = () => {
    if (retriedFallback) return;
    retriedFallback = true;
    if (window.__SATURN_PORTRAIT_DATA_URL) {
      const fb = new Image();
      fb.onload = () => onLoad(fb);
      fb.src = window.__SATURN_PORTRAIT_DATA_URL;
      return;
    }
    const sc = document.createElement("script");
    sc.src = fallbackScript;
    sc.onload = () => {
      if (window.__SATURN_PORTRAIT_DATA_URL) {
        const fb = new Image();
        fb.onload = () => onLoad(fb);
        fb.src = window.__SATURN_PORTRAIT_DATA_URL;
      }
    };
    document.head.appendChild(sc);
  };

  img.onload = () => onLoad(img, tryFallbackScript);
  img.onerror = tryFallbackScript;
  if (typeof window !== "undefined" && window.location && window.location.protocol === "file:") {
    tryFallbackScript();
    return;
  }
  img.src = src;
}

function createBlinkController(cfg) {
  let state = "idle"; // idle | closing | hold | opening
  let timer = 0;
  let nextBlinkIn = 1.6;
  let pendingDouble = false;
  let blinkL = 0;
  let blinkR = 0;

  function scheduleNext() {
    if (pendingDouble) {
      pendingDouble = false;
      nextBlinkIn = 0.22;
      return;
    }
    pendingDouble = Math.random() < cfg.doubleBlinkChance;
    nextBlinkIn = cfg.minIntervalSec + Math.random() * (cfg.maxIntervalSec - cfg.minIntervalSec);
  }

  return {
    trigger() {
      if (state === "idle") {
        state = "closing";
        timer = 0;
      }
    },
    update(dt, reducedMotion) {
      if (reducedMotion) {
        blinkL *= 0.85;
        blinkR *= 0.85;
        return { blinkL, blinkR };
      }
      timer += dt;
      if (state === "idle") {
        blinkL = 0;
        blinkR = 0;
        if (timer >= nextBlinkIn) {
          state = "closing";
          timer = 0;
        }
      } else if (state === "closing") {
        const t = clamp(timer / cfg.closeSec, 0, 1);
        const eased = t * t * (3 - 2 * t);
        blinkL = eased;
        // Micro 12ms natural inter-eye phase asymmetry
        blinkR = clamp((timer - 0.008) / cfg.closeSec, 0, 1);
        blinkR = blinkR * blinkR * (3 - 2 * blinkR);
        if (t >= 1) {
          state = "hold";
          timer = 0;
        }
      } else if (state === "hold") {
        blinkL = 1;
        blinkR = 1;
        if (timer >= cfg.holdSec) {
          state = "opening";
          timer = 0;
        }
      } else if (state === "opening") {
        const t = clamp(timer / cfg.openSec, 0, 1);
        const eased = 1 - Math.pow(t, 0.72);
        blinkL = clamp(eased, 0, 1);
        blinkR = clamp(1 - Math.pow(clamp(timer / (cfg.openSec * 0.96), 0, 1), 0.72), 0, 1);
        if (t >= 1) {
          state = "idle";
          timer = 0;
          blinkL = 0;
          blinkR = 0;
          scheduleNext();
        }
      }
      return { blinkL, blinkR };
    }
  };
}

function createCameraController(canvas, views, onPresetChange) {
  const cur = { ...views.hero };
  const target = { ...views.hero };
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  function setPreset(name) {
    const v = views[name];
    if (!v) return;
    target.dist = v.dist;
    target.yaw = v.yaw;
    target.pitch = v.pitch;
    target.targetY = v.targetY;
    onPresetChange(name);
  }

  canvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    target.yaw -= dx * 0.0045;
    target.pitch = clamp(target.pitch + dy * 0.0042, -0.78, 0.82);
  });

  const endDrag = () => {
    dragging = false;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.00085);
    target.dist = clamp(target.dist * factor, 1.95, 8.5);
  }, { passive: false });

  canvas.addEventListener("dblclick", () => setPreset("hero"));

  return {
    setPreset,
    update(dt, time, reducedMotion, aspect) {
      const k = 1 - Math.exp(-5.2 * dt);
      cur.dist += (target.dist - cur.dist) * k;
      cur.yaw += (target.yaw - cur.yaw) * k;
      cur.pitch += (target.pitch - cur.pitch) * k;
      cur.targetY += (target.targetY - cur.targetY) * k;

      // Keep wide rings cleanly framed on narrow portrait screens without altering desktop 16:9
      const narrowScale = aspect < 1.25 ? 1.25 / Math.max(0.6, aspect) : 1.0;
      const dist = cur.dist * narrowScale;

      // Subtle cinematic camera dolly drift while idle
      const driftYaw = reducedMotion ? 0 : Math.sin(time * 0.14) * 0.045;
      const driftPitch = reducedMotion ? 0 : Math.cos(time * 0.11) * 0.018;
      const yaw = cur.yaw + driftYaw;
      const pitch = cur.pitch + driftPitch;

      const cp = Math.cos(pitch);
      const eye = [
        dist * cp * Math.sin(yaw),
        cur.targetY + dist * Math.sin(pitch),
        dist * cp * Math.cos(yaw)
      ];
      return { eye, target: [0, cur.targetY, 0] };
    }
  };
}

function createVideoRecorder(canvas, ui) {
  let recorder = null;
  let chunks = [];
  let stopTimer = null;
  let tickTimer = null;
  let startMs = 0;

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `00:${String(s).padStart(2, "0")}`;
  }

  function pickMimeType() {
    if (typeof MediaRecorder === "undefined") return "";
    const prefs = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ];
    for (const m of prefs) {
      if (MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  function finishUI() {
    clearTimeout(stopTimer);
    clearInterval(tickTimer);
    ui.recBanner.hidden = true;
    ui.recordBtn.classList.remove("recording");
    ui.recordLabel.textContent = `Record ${SATURN_CONFIG.recordDurationSec}s Video`;
  }

  function stop() {
    if (recorder && recorder.state === "recording") {
      recorder.stop();
    } else {
      finishUI();
    }
  }

  function start() {
    if (recorder && recorder.state === "recording") {
      stop();
      return;
    }
    if (!canvas.captureStream || typeof MediaRecorder === "undefined") {
      ui.statusLine.textContent = "Video capture not supported in this browser; try Chrome or Edge over Live Server.";
      return;
    }
    const stream = canvas.captureStream(60);
    const mimeType = pickMimeType();
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 20_000_000
      });
    } catch (err) {
      ui.statusLine.textContent = `Could not start video recorder: ${err.message}`;
      return;
    }

    chunks = [];
    startMs = performance.now();
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      finishUI();
      if (!chunks.length) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "saturn-cosmic-portrait.webm";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      ui.statusLine.textContent = "Saved saturn-cosmic-portrait.webm cleanly.";
    };

    recorder.start(250);
    ui.recordBtn.classList.add("recording");
    ui.recordLabel.textContent = "Recording...";
    ui.recBanner.hidden = false;
    ui.recTimer.textContent = `Recording 00:00 / ${formatSec(SATURN_CONFIG.recordDurationSec)}`;

    tickTimer = setInterval(() => {
      const elapsed = (performance.now() - startMs) / 1000;
      ui.recTimer.textContent = `Recording ${formatSec(elapsed)} / ${formatSec(SATURN_CONFIG.recordDurationSec)}`;
    }, 250);
    stopTimer = setTimeout(stop, SATURN_CONFIG.recordDurationSec * 1000);
  }

  return { start, stop };
}

/* ============================================================================
 * APPLICATION ENTRYPOINT
 * ========================================================================== */
function init() {
  const canvas = document.getElementById("saturnCanvas");
  const ui = {
    statusLine: document.getElementById("statusLine"),
    toggleHudBtn: document.getElementById("toggleHudBtn"),
    restoreHudBtn: document.getElementById("restoreHudBtn"),
    viewHeroBtn: document.getElementById("viewHeroBtn"),
    viewCloseupBtn: document.getElementById("viewCloseupBtn"),
    viewWideBtn: document.getElementById("viewWideBtn"),
    blendRange: document.getElementById("blendRange"),
    blinkBtn: document.getElementById("blinkBtn"),
    res4kBtn: document.getElementById("res4kBtn"),
    recordBtn: document.getElementById("recordBtn"),
    recordLabel: document.getElementById("recordLabel"),
    recBanner: document.getElementById("recBanner"),
    recTimer: document.getElementById("recTimer"),
    stopRecBtn: document.getElementById("stopRecBtn")
  };

  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: true,
    powerPreference: "high-performance",
    preserveDrawingBuffer: true
  });
  if (!gl) {
    ui.statusLine.textContent = "WebGL2 is required for 3D Saturn rendering.";
    return;
  }

  const skyProg = createProgram(gl, "sky", QUAD_VS, SKY_FS);
  const haloProg = createProgram(gl, "halo", HALO_VS, HALO_FS);
  const ringProg = createProgram(gl, "ring", RING_VS, RING_FS);
  const saturnProg = createProgram(gl, "saturn", SATURN_VS, SATURN_FS);

  const quadMesh = buildQuadMesh(gl);
  const sphereMesh = buildSphereMesh(gl, 96, 160);

  // Portrait texture setup (top-down UV matching JPEG coordinates directly)
  const portraitTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, portraitTex);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array([16, 18, 26, 255])
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  let portraitReady = false;
  loadPortraitImage(SATURN_CONFIG.portrait.src, SATURN_CONFIG.portrait.fallbackScript, (img, onSecurityFail) => {
    gl.bindTexture(gl.TEXTURE_2D, portraitTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      portraitReady = true;
    } catch (err) {
      if (onSecurityFail) onSecurityFail();
      else ui.statusLine.textContent = `Could not upload portrait texture: ${err.message}`;
    }
  });

  // Resolution / 4K buffer scaling
  let ultra4k = false;
  function updateCanvasSize() {
    const wCss = Math.max(1, window.innerWidth);
    const hCss = Math.max(1, window.innerHeight);
    if (ultra4k) {
      const targetW = 3840;
      const targetH = Math.round(targetW * (hCss / wCss));
      canvas.width = targetW;
      canvas.height = clamp(targetH, 720, 2560);
    } else {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(wCss * dpr);
      canvas.height = Math.round(hCss * dpr);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  window.addEventListener("resize", updateCanvasSize);
  updateCanvasSize();

  // Reduced motion tracking
  const motionMQ = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reducedMotion = motionMQ.matches;
  motionMQ.addEventListener("change", (e) => { reducedMotion = e.matches; });

  // Interactive controllers & UI wiring
  const viewButtons = {
    hero: ui.viewHeroBtn,
    closeup: ui.viewCloseupBtn,
    wide: ui.viewWideBtn
  };
  const camCtrl = createCameraController(canvas, SATURN_CONFIG.views, (activeName) => {
    for (const [k, btn] of Object.entries(viewButtons)) {
      btn.classList.toggle("active", k === activeName);
    }
  });
  for (const [k, btn] of Object.entries(viewButtons)) {
    btn.addEventListener("click", () => camCtrl.setPreset(k));
  }

  const blinkCtrl = createBlinkController(SATURN_CONFIG.blink);
  ui.blinkBtn.addEventListener("click", () => blinkCtrl.trigger());

  ui.res4kBtn.addEventListener("click", () => {
    ultra4k = !ultra4k;
    ui.res4kBtn.classList.toggle("active", ultra4k);
    ui.res4kBtn.textContent = `4K Buffer: ${ultra4k ? "On" : "Off"}`;
    updateCanvasSize();
  });

  function setHudHidden(hidden) {
    document.body.classList.toggle("hud-hidden", hidden);
    ui.restoreHudBtn.hidden = !hidden;
  }
  ui.toggleHudBtn.addEventListener("click", () => setHudHidden(true));
  ui.restoreHudBtn.addEventListener("click", () => setHudHidden(false));

  window.addEventListener("keydown", (e) => {
    if (e.key === "h" || e.key === "H") setHudHidden(!document.body.classList.contains("hud-hidden"));
    if (e.key === "b" || e.key === "B") blinkCtrl.trigger();
  });

  const recorder = createVideoRecorder(canvas, ui);
  ui.recordBtn.addEventListener("click", () => recorder.start());
  ui.stopRecBtn.addEventListener("click", () => recorder.stop());

  // Saturn planetary coordinate basis
  const basis = buildBasis(SATURN_CONFIG.saturn.tiltXDeg, SATURN_CONFIG.saturn.tiltZDeg);
  const sunWorld = norm3(SATURN_CONFIG.saturn.sunDir);
  const sunLocal = [
    dot3(sunWorld, basis.right),
    dot3(sunWorld, basis.up),
    dot3(sunWorld, basis.fwd)
  ];

  const pCfg = SATURN_CONFIG.portrait;
  let lastTs = performance.now();
  let simTime = 0;

  function renderFrame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    simTime += reducedMotion ? dt * 0.25 : dt;

    const aspect = canvas.width / Math.max(1, canvas.height);
    const fovY = (40 * Math.PI) / 180;
    const camPose = camCtrl.update(dt, simTime, reducedMotion, aspect);
    const cam = makeLookAtProj(camPose.eye, camPose.target, fovY, aspect, 0.1, 100.0);

    const eyeLocal = [
      dot3(camPose.eye, basis.right),
      dot3(camPose.eye, basis.up),
      dot3(camPose.eye, basis.fwd)
    ];
    const camRightL = [
      dot3(cam.r, basis.right),
      dot3(cam.r, basis.up),
      dot3(cam.r, basis.fwd)
    ];
    const camUpL = [
      dot3(cam.u, basis.right),
      dot3(cam.u, basis.up),
      dot3(cam.u, basis.fwd)
    ];
    const camFwdL = [
      dot3([-cam.f[0], -cam.f[1], -cam.f[2]], basis.right),
      dot3([-cam.f[0], -cam.f[1], -cam.f[2]], basis.up),
      dot3([-cam.f[0], -cam.f[1], -cam.f[2]], basis.fwd)
    ];

    const blink = blinkCtrl.update(dt, reducedMotion);
    const blendVal = Number(ui.blendRange.value) / 100;
    const spin = simTime * SATURN_CONFIG.saturn.spinSpeed;
    const ringSpin = simTime * SATURN_CONFIG.saturn.ringSpinSpeed;

    // Subtle organic facial micro-motion (zero distortion when reducedMotion)
    const micro = reducedMotion ? 0 : 1;
    const headTilt = micro * (Math.sin(simTime * 0.41) * 0.0075 + Math.sin(simTime * 0.23 + 1.1) * 0.0038);
    const breath = micro * (Math.sin(simTime * 1.18) * 0.0018);
    const smile = micro * (0.5 + 0.5 * Math.sin(simTime * 0.62 + 0.8));
    const headShift = [
      micro * Math.sin(simTime * 0.34 + 0.5) * 0.0014,
      micro * Math.cos(simTime * 0.29) * 0.0011
    ];
    const gaze = [
      micro * Math.sin(simTime * 0.77 + 1.4) * 0.00075,
      micro * Math.cos(simTime * 0.53) * 0.00042
    ];

    gl.clearColor(0.01, 0.012, 0.024, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1. Deep space starfield & nebula backdrop
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(skyProg.prog);
    const halfY = Math.tan(fovY * 0.5);
    gl.uniform1f(skyProg.u("uTime"), simTime);
    gl.uniform2f(skyProg.u("uScale"), halfY * aspect, halfY);
    gl.uniform3fv(skyProg.u("uCamRight"), cam.r);
    gl.uniform3fv(skyProg.u("uCamUp"), cam.u);
    gl.uniform3fv(skyProg.u("uCamFwd"), cam.f);
    gl.bindVertexArray(quadMesh.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Soft golden atmospheric halo around Saturn
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(haloProg.prog);
    gl.uniformMatrix4fv(haloProg.u("uVP"), false, cam.vp);
    gl.uniform3fv(haloProg.u("uCamRight"), cam.r);
    gl.uniform3fv(haloProg.u("uCamUp"), cam.u);
    gl.uniform1f(haloProg.u("uSize"), 1.68);
    gl.uniform1f(haloProg.u("uTime"), simTime);
    gl.uniform1f(haloProg.u("uPortraitBlend"), portraitReady ? blendVal : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 3. Back half of Saturn's glowing concentric rings (behind Saturn)
    gl.useProgram(ringProg.prog);
    gl.uniformMatrix4fv(ringProg.u("uVP"), false, cam.vp);
    gl.uniform3fv(ringProg.u("uRight"), basis.right);
    gl.uniform3fv(ringProg.u("uFwd"), basis.fwd);
    gl.uniform3fv(ringProg.u("uEyeLocal"), eyeLocal);
    gl.uniform3fv(ringProg.u("uSunLocal"), sunLocal);
    gl.uniform1f(ringProg.u("uRIn"), SATURN_CONFIG.saturn.ringInner);
    gl.uniform1f(ringProg.u("uROut"), SATURN_CONFIG.saturn.ringOuter);
    gl.uniform1f(ringProg.u("uRingSpin"), ringSpin);
    gl.uniform1f(ringProg.u("uOblate"), SATURN_CONFIG.saturn.oblateness);
    gl.uniform1f(ringProg.u("uHalf"), -1.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 4. Saturn 3D globe + seamlessly blended living blinking portrait
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.useProgram(saturnProg.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, portraitTex);
    gl.uniform1i(saturnProg.u("uPortrait"), 0);
    gl.uniformMatrix4fv(saturnProg.u("uVP"), false, cam.vp);
    gl.uniform3fv(saturnProg.u("uRight"), basis.right);
    gl.uniform3fv(saturnProg.u("uUp"), basis.up);
    gl.uniform3fv(saturnProg.u("uFwd"), basis.fwd);
    gl.uniform3fv(saturnProg.u("uEyeLocal"), eyeLocal);
    gl.uniform3fv(saturnProg.u("uSunLocal"), sunLocal);
    gl.uniform3fv(saturnProg.u("uCamRightL"), camRightL);
    gl.uniform3fv(saturnProg.u("uCamUpL"), camUpL);
    gl.uniform3fv(saturnProg.u("uCamFwdL"), camFwdL);
    gl.uniform1f(saturnProg.u("uTime"), simTime);
    gl.uniform1f(saturnProg.u("uSpin"), spin);
    gl.uniform1f(saturnProg.u("uOblate"), SATURN_CONFIG.saturn.oblateness);
    gl.uniform1f(saturnProg.u("uRIn"), SATURN_CONFIG.saturn.ringInner);
    gl.uniform1f(saturnProg.u("uROut"), SATURN_CONFIG.saturn.ringOuter);
    gl.uniform1f(saturnProg.u("uPortraitBlend"), portraitReady ? blendVal : 0);
    gl.uniform1f(saturnProg.u("uBlinkL"), blink.blinkL);
    gl.uniform1f(saturnProg.u("uBlinkR"), blink.blinkR);
    gl.uniform1f(saturnProg.u("uHeadTilt"), headTilt);
    gl.uniform1f(saturnProg.u("uBreath"), breath);
    gl.uniform1f(saturnProg.u("uSmile"), smile);
    gl.uniform2fv(saturnProg.u("uHeadShift"), headShift);
    gl.uniform2fv(saturnProg.u("uGaze"), gaze);
    gl.uniform4f(saturnProg.u("uCircleBounds"), pCfg.circleCx, pCfg.circleCy, pCfg.circleR, pCfg.projectionSpan);
    gl.uniform1f(saturnProg.u("uVertShift"), pCfg.verticalShift);
    gl.uniform4f(saturnProg.u("uEyeL"), pCfg.eyeL.x, pCfg.eyeL.y, pCfg.eyeL.rx, pCfg.eyeL.ry);
    gl.uniform4f(saturnProg.u("uEyeR"), pCfg.eyeR.x, pCfg.eyeR.y, pCfg.eyeR.rx, pCfg.eyeR.ry);
    gl.uniform2f(saturnProg.u("uEyeTilt"), pCfg.eyeL.tilt, pCfg.eyeR.tilt);
    gl.uniform4f(saturnProg.u("uMouth"), pCfg.mouth.x, pCfg.mouth.y, pCfg.mouth.rx, pCfg.mouth.ry);
    gl.uniform2f(saturnProg.u("uNeckPivot"), pCfg.neckPivot.x, pCfg.neckPivot.y);
    gl.bindVertexArray(sphereMesh.vao);
    gl.drawElements(gl.TRIANGLES, sphereMesh.count, gl.UNSIGNED_INT, 0);
    gl.disable(gl.CULL_FACE);

    // 5. Front half of Saturn's glowing rings (gliding in front of lower globe & collar)
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(ringProg.prog);
    gl.uniform1f(ringProg.u("uHalf"), 1.0);
    gl.bindVertexArray(quadMesh.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    requestAnimationFrame(renderFrame);
  }

  requestAnimationFrame(renderFrame);
}

init();
