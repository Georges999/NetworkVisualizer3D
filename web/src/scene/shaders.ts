/** GLSL for the scene. Edges are cubic curves stored in a texture, so lines and packets always agree. */

export const EDGE_TEXELS = 6;

const curve = /* glsl */ `
uniform highp sampler2D uEdges;
vec4 edge(int e, int k) { return texelFetch(uEdges, ivec2(k, e), 0); }
vec3 curveAt(int e, float t) {
  float s = 1.0 - t;
  return s*s*s*edge(e,0).xyz + 3.0*s*s*t*edge(e,1).xyz + 3.0*s*t*t*edge(e,2).xyz + t*t*t*edge(e,3).xyz;
}
uniform vec2 uViewport;
/** Offsets a curve point sideways by a width in pixels. */
vec4 ribbon(int e, float t, float side, float px) {
  vec4 a = projectionMatrix * modelViewMatrix * vec4(curveAt(e, t), 1.0);
  vec4 b = projectionMatrix * modelViewMatrix * vec4(curveAt(e, t + 0.01), 1.0);
  vec2 d = (b.xy / b.w - a.xy / a.w) * uViewport;
  d = length(d) > 1e-5 ? normalize(d) : vec2(1.0, 0.0);
  a.xy += vec2(-d.y, d.x) * side * px / uViewport * 2.0 * a.w;
  return a;
}`;

/** texel 0–3: control points. 4: colour, opacity. 5: width, 1/length, reveal, packet opacity. */
export const lineVertex = /* glsl */ `
${curve}
attribute vec2 aAt;
varying float vSide; varying float vT; varying vec4 vColor; varying float vReveal;
void main() {
  int e = gl_InstanceID;
  vec4 c = edge(e, 4), s = edge(e, 5);
  vSide = aAt.y; vT = aAt.x; vColor = c; vReveal = s.z;
  if (c.a < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position = ribbon(e, aAt.x, aAt.y, s.x + 1.0);
}`;
export const lineFragment = /* glsl */ `
varying float vSide; varying float vT; varying vec4 vColor; varying float vReveal;
void main() {
  if (vT > vReveal) discard;
  float a = 1.0 - smoothstep(0.35, 1.0, abs(vSide));
  gl_FragColor = vec4(vColor.rgb, vColor.a * a);
}`;

export const packetVertex = /* glsl */ `
${curve}
uniform float uTime; uniform float uScale; uniform vec3 uDown; uniform vec3 uUp;
attribute vec2 aAt;
/** edge, start, duration, +1 up / -1 down */
attribute vec4 aFlight;
/** size, sideways offset */
attribute vec2 aBody;
varying float vAlong; varying float vSide; varying vec3 vColor; varying float vA;
void main() {
  float p = (uTime - aFlight.y) / aFlight.z;
  int e = int(aFlight.x);
  vec4 s = edge(e, 4);
  if (p <= 0.0 || p >= 1.0 || s.a < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // Trails are the same length in space whatever the length of the curve.
  float len = min(0.4, (0.32 + 0.4 * aBody.x) * edge(e, 5).y);
  float head = p * (1.0 + len);
  float at = clamp(head - len * (1.0 - aAt.x), 0.0, 1.0);
  float t = aFlight.w > 0.0 ? at : 1.0 - at;
  vAlong = aAt.x; vSide = aAt.y;
  vColor = aFlight.w > 0.0 ? uUp : uDown;
  vA = smoothstep(0.0, 0.04, p) * edge(e, 5).w;
  gl_Position = ribbon(e, t, aAt.y * mix(0.35, 1.0, aAt.x) + aBody.y, (1.6 + 1.4 * aBody.x) * uScale);
}`;
export const packetFragment = /* glsl */ `
varying float vAlong; varying float vSide; varying vec3 vColor; varying float vA;
void main() {
  float a = (1.0 - vSide * vSide) * vAlong * vAlong * (1.0 - smoothstep(0.9, 1.0, vAlong));
  float core = smoothstep(0.6, 0.9, vAlong);
  gl_FragColor = vec4(vColor * (0.95 + 0.85 * core), a * vA);
}`;

export const nodeVertex = /* glsl */ `
uniform vec2 uViewport; uniform float uTime;
attribute vec3 aPos;
/** radius in px, opacity, pulse, shape */
attribute vec4 aLook;
attribute vec3 aTint;
varying vec2 vP; varying vec4 vLook; varying vec3 vTint; varying float vR;
void main() {
  vP = position.xy; vLook = aLook; vTint = aTint;
  float r = aLook.x * 2.6; vR = r;
  if (aLook.y < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 c = projectionMatrix * modelViewMatrix * vec4(aPos, 1.0);
  c.xy += position.xy * r / uViewport * 2.0 * c.w;
  gl_Position = c;
}`;
/** shape 0: dot. 1: position fix, a circled dot as on a chart. 2: disc behind an icon. 3: open ring. */
export const nodeFragment = /* glsl */ `
varying vec2 vP; varying vec4 vLook; varying vec3 vTint; varying float vR;
float ring(float d, float r, float w) { return 1.0 - smoothstep(w, w + 1.2, abs(d - r)); }
void main() {
  float d = length(vP) * vR, r = vLook.x;
  float a; vec3 c = vTint;
  if (vLook.w < 0.5) a = (1.0 - smoothstep(r - 1.0, r, d));
  else if (vLook.w < 1.5) a = max(1.0 - smoothstep(r * 0.3 - 0.8, r * 0.3 + 0.2, d), ring(d, r, 0.7));
  else if (vLook.w < 2.5) { a = 1.0 - smoothstep(r - 1.0, r, d); c = mix(c, vec3(1.0), 0.0); a *= 0.9; }
  else a = ring(d, r, 0.8);
  float glow = exp(-max(0.0, d - r) / (r * 0.55)) * vLook.z * 0.55 * step(r, d);
  gl_FragColor = vec4(c * (1.0 + vLook.z * 0.9), max(a, glow) * vLook.y);
}`;

export const globeVertex = /* glsl */ `
varying vec3 vN; varying vec3 vView; varying vec3 vWorldN;
void main() {
  vN = normalize(position);
  vWorldN = normalize(mat3(modelMatrix) * position);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vView = normalize(cameraPosition - w.xyz);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const globeFragment = /* glsl */ `
uniform sampler2D uMap; uniform vec3 uSun; uniform float uOpacity;
uniform vec3 uAbyss, uDeep, uShoal, uLand, uCoast, uHome; uniform float uReach, uReachOn;
varying vec3 vN; varying vec3 vView; varying vec3 vWorldN;
float iso(float d, float at, float w) { return 1.0 - smoothstep(0.0, w, abs(d - at)); }
void main() {
  vec3 n = normalize(vN);
  float lon = atan(-n.z, n.x), lat = asin(clamp(n.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.2831853 + 0.5, lat / 3.14159265 + 0.5);
  vec3 m = texture2D(uMap, uv).rgb;
  float coast = m.r * 255.0 / 16.0 - 8.0;
  float cw = max(fwidth(coast), 0.02);
  float land = smoothstep(-cw, cw, coast);
  float sea = m.b * 255.0 / 4.0, sw = max(fwidth(sea), 0.05) * 1.3;

  // Soundings: lines at growing distances from shore, as on a nautical chart
  float lines = iso(sea, 3.0, sw) * 0.55 + iso(sea, 8.0, sw) * 0.36 + iso(sea, 16.0, sw) * 0.24 + iso(sea, 28.0, sw) * 0.15;
  vec3 water = mix(uShoal, uDeep, smoothstep(0.0, 9.0, sea));
  water = mix(water, uAbyss, smoothstep(8.0, 60.0, sea) * 0.75);
  water += uCoast * lines * 0.32;

  vec2 g = vec2(lon, lat) * 57.29578 / 15.0;
  vec2 gw = vec2(min(fwidth(g.x), fwidth(fract(g.x + 12.0) )), fwidth(g.y));
  vec2 gl = 1.0 - smoothstep(vec2(0.0), gw * 1.1, abs(fract(g - 0.5) - 0.5));
  float grid = max(gl.x * step(abs(lat), 1.31), gl.y);
  water += uCoast * grid * 0.07;

  float bd = m.g * 255.0 / 32.0, bw = max(fwidth(bd), 0.03);
  float border = (1.0 - smoothstep(0.5, 0.5 + bw * 1.3, bd)) * step(0.4, coast);
  vec3 ground = uLand * (0.92 + 0.12 * smoothstep(0.0, 6.0, coast)) + uCoast * (border * 0.2 + grid * 0.04);
  vec3 c = mix(water, ground, land);
  c += uCoast * iso(coast, 0.0, cw * 1.6) * 0.5;

  float day = smoothstep(-0.12, 0.22, dot(n, uSun));
  c *= mix(0.5, 1.12, day);
  // How far light could have gone: beyond the circle is out of reach, with a soft edge for uncertainty.
  float km = acos(clamp(dot(n, uHome), -1.0, 1.0)) * 6371.0;
  c *= 1.0 - 0.58 * uReachOn * smoothstep(uReach, uReach + 400.0, km);
  c += uCoast * uReachOn * (iso(km, uReach, max(fwidth(km), 1.0) * 1.8) * 0.9 + 0.16 * smoothstep(uReach * 0.55, uReach, km) * step(km, uReach));
  float facing = max(dot(normalize(vWorldN), vView), 0.0);
  c = mix(c, uCoast * 0.55, pow(1.0 - facing, 3.5) * 0.55);
  gl_FragColor = vec4(c, uOpacity);
}`;

export const airVertex = /* glsl */ `
varying vec3 vN; varying vec3 vView;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix) * normal);
  vView = normalize(cameraPosition - w.xyz);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const airFragment = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity;
varying vec3 vN; varying vec3 vView;
void main() {
  float a = pow(clamp(-dot(normalize(vN), vView), 0.0, 1.0), 2.6);
  gl_FragColor = vec4(uColor, a * uOpacity);
}`;

/** The home-network floor: a compass rose with bearing ticks. */
export const floorVertex = /* glsl */ `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
export const floorFragment = /* glsl */ `
uniform vec3 uColor; uniform float uOpacity; varying vec2 vP;
float line(float v, float w) { return 1.0 - smoothstep(0.0, w, abs(v)); }
void main() {
  float r = length(vP), a = atan(vP.y, vP.x) * 57.29578, w = fwidth(r) * 1.1;
  float o = line(r - 1.05, w) * 0.3 + line(r - 4.1, w) * 0.16 + line(r - 5.0, w) * 0.4 + line(r - 5.35, w) * 0.4;
  float arc = r * 0.0174533;
  float five = abs(fract(a / 5.0 - 0.5) - 0.5) * 5.0 * arc, thirty = abs(fract(a / 30.0 - 0.5) - 0.5) * 30.0 * arc;
  o += line(five, w) * step(5.0, r) * step(r, 5.17) * 0.7;
  o += line(thirty, w) * step(5.0, r) * step(r, 5.35) * 0.8;
  o += line(thirty, w) * step(1.05, r) * step(r, 5.0) * 0.1;
  o += (1.0 - smoothstep(0.0, 5.0, r)) * 0.08;
  gl_FragColor = vec4(uColor, o * uOpacity * (1.0 - smoothstep(5.4, 6.0, r)));
}`;
