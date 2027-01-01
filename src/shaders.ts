export const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const COMMON = /* glsl */ `
varying vec2 vUv;
uniform float uAspect, uTime;
uniform vec2 uEye[2];
uniform vec2 uHit[2];
uniform float uBeam[2];   // per-eye beam strength
uniform float uGlow[2];   // per-eye heat
uniform float uRadius, uReach, uFront, uImpact, uFlash;
uniform sampler2D uMask;  // R: object being heated
uniform float uHeat;
uniform vec3 uBlast;      // centre of the last explosion, and its age

// Object images are stored the way the camera sees them
vec2 raw(vec2 uv) { return 1.0 - uv; }

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; } return s; }

// x: distance from the beam axis, y: 0..1 position along it
vec2 beamAt(vec2 p, int i) {
  vec2 a = uEye[i], ab = (uHit[i] - a) * uReach;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return vec2(length(p - a - ab * t), t);
}`;

/** Light-emitting parts only, on black, so bloom never touches the video. */
export const FX_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uBurn;
uniform float uRoll;

void main() {
  vec2 p = vec2(vUv.x * uAspect, vUv.y);
  vec3 col = vec3(0.0);
  const vec3 RED = vec3(1.0, 0.035, 0.01), HOT = vec3(1.0, 0.5, 0.3);

  for (int i = 0; i < 2; i++) {
    // Glowing eye, squashed to the shape of the eyelids
    vec2 d = p - uEye[i];
    float c = cos(-uRoll), s = sin(-uRoll);
    d = mat2(c, s, -s, c) * d;
    float e = length(d * vec2(0.75, 1.25)) / uRadius;
    float g = uGlow[i];
    col += RED * g * (3.0 * exp(-e * e * 0.8) + 0.5 * exp(-e * 0.7));
    col += HOT * g * g * 2.2 * exp(-e * e * 3.5);

    float power = uBeam[i];
    if (power > 0.001) {
      vec2 b = beamAt(p, i);
      float along = b.y * length(uHit[i] - uEye[i]);
      float flow = noise(vec2(along * 26.0 - uTime * 42.0, float(i) * 9.0 + uTime * 3.0));
      float flicker = 0.88 + 0.12 * sin(uTime * 71.0 + float(i)) * sin(uTime * 43.0);
      float w = uRadius * mix(0.42, mix(0.8, 2.6, uFront), b.y) * (0.85 + 0.3 * flow) * flicker;
      float x = b.x / w;
      col += power * (HOT * 4.5 * exp(-x * x * 3.2) + RED * 3.0 * exp(-x * 0.9) + RED * 0.3 * exp(-x * 0.2));

      // Muzzle flare, and a full lens flare when staring down the camera
      float r = length(d) / uRadius, ang = atan(d.y, d.x);
      float rays = pow(noise(vec2(ang * 5.0, uTime * 7.0 + float(i) * 5.0)), 3.0);
      float big = mix(1.0, 3.2, uFront);
      col += power * HOT * 2.6 * exp(-r * r / (big * big));
      col += power * RED * (1.0 + 3.0 * uFront) * rays * exp(-r / (big * 2.6));
      col += power * mix(RED, HOT, 0.25) * mix(0.35, 1.6, uFront)
        * exp(-abs(d.y) / (uRadius * mix(0.16, 0.4, uFront))) * exp(-abs(d.x) / (uRadius * mix(6.0, 22.0, uFront)));
    }

    // Molten point of impact
    float q = length(p - uHit[i]) / uRadius;
    float boil = 0.7 + 0.6 * noise(p * 60.0 + uTime * 9.0);
    col += uImpact * power * boil * (HOT * 4.0 * exp(-q * q * 0.35) + vec3(1.0, 0.16, 0.03) * 1.6 * exp(-q * 0.5));
  }

  // Cooling embers in the burn trail
  float heat = texture2D(uBurn, vUv).g;
  float crackle = smoothstep(0.25, 0.8, fbm(p * 38.0) + heat * 0.35);
  col += vec3(1.0, 0.2, 0.03) * heat * heat * 2.2 * crackle;

  // An object about to give way, glowing through its cracks
  float hot = texture2D(uMask, raw(vUv)).r * uHeat;
  float veins = 1.0 - abs(2.0 * fbm(p * 22.0) - 1.0);
  col += vec3(1.0, 0.2, 0.03) * hot * hot * (0.25 + 3.2 * smoothstep(0.86, 0.99, veins) + 1.2 * pow(uHeat, 6.0));

  // Fireball and shockwave
  float away = length(p - uBlast.xy), age = uBlast.z;
  if (age < 1.2) {
    float size = 0.05 + 0.24 * (1.0 - exp(-age * 9.0));
    float ball = exp(-pow(away / size, 2.0) * (1.4 + 1.6 * fbm(p * 14.0 - age * 3.0)));
    col += mix(vec3(1.0, 0.16, 0.03), vec3(1.0, 0.75, 0.45), exp(-age * 8.0)) * ball * 7.0 * exp(-age * 6.5);
    col += vec3(1.0, 0.45, 0.2) * 0.7 * exp(-pow((away - age * 1.7) / 0.02, 2.0)) * exp(-age * 5.0);
  }

  col += vec3(1.0, 0.1, 0.05) * uFlash * 0.5;
  gl_FragColor = vec4(min(col, 12.0), 1.0);
}`;

/** R: char, G: heat. Each frame fades the last and stamps the new segment. */
export const BURN_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uPrev;
uniform vec2 uFrom[2], uTo[2];
uniform float uStamp[2];
uniform float uAspect, uRadius, uDt, uScorch;
uniform sampler2D uMask;
void main() {
  vec2 v = texture2D(uPrev, vUv).rg;
  v *= vec2(exp(-uDt / 4.5), exp(-uDt / 0.9));
  v = max(v - vec2(0.02, 0.05) * uDt, 0.0);
  vec2 p = vec2(vUv.x * uAspect, vUv.y);
  for (int i = 0; i < 2; i++) {
    vec2 ab = uTo[i] - uFrom[i];
    float t = clamp(dot(p - uFrom[i], ab) / max(dot(ab, ab), 1e-7), 0.0, 1.0);
    float d = length(p - uFrom[i] - ab * t) / uRadius;
    v = max(v, uStamp[i] * vec2(exp(-d * d * 0.16), exp(-d * d * 0.45)));
  }
  // The gap left by an explosion smoulders
  float gap = texture2D(uMask, 1.0 - vUv).g * uScorch;
  v = max(v, gap * vec2(0.9, 0.75));
  gl_FragColor = vec4(v, 0.0, 1.0);
}`;

/** Webcam frame, lit and distorted by the effect, with the light layer on top. */
export const COMPOSITE_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uVideo, uFx, uBurn, uFill, uSnap, uShards;
uniform vec2 uShake;
uniform float uSmoke, uShattering;

vec3 cameraAt(vec2 uv) { return texture2D(uVideo, vec2(1.0 - uv.x, uv.y)).rgb; } // mirrored

/** The camera view with destroyed objects painted out, except where something has moved since. */
vec3 scene(vec2 uv) {
  vec3 live = cameraAt(uv);
  vec4 fill = texture2D(uFill, raw(uv));
  if (fill.a < 0.01) return live;
  vec3 now = vec3(0.0), then = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    vec2 o = (vec2(i % 3, i / 3) - 1.0) * vec2(0.006 / uAspect, 0.006);
    now += sqrt(cameraAt(uv + o)) / 9.0;
    then += sqrt(texture2D(uSnap, raw(uv + o)).rgb) / 9.0;
  }
  float same = 1.0 - smoothstep(0.2, 0.34, length(now - then));
  vec3 patch_ = fill.rgb * (0.97 + 0.06 * hash(uv * 900.0 + fract(uTime)));
  return mix(live, patch_, same * smoothstep(0.2, 0.9, fill.a));
}

void main() {
  vec2 uv = (vUv - 0.5) * (1.0 - 2.0 * length(uShake)) + 0.5 + uShake;
  vec2 p = vec2(uv.x * uAspect, uv.y);
  float total = max(uBeam[0], uBeam[1]), haze = 0.0, light = 0.0, smoke = 0.0;

  for (int i = 0; i < 2; i++) {
    float b = beamAt(p, i).x, h = length(p - uHit[i]), e = length(p - uEye[i]);
    haze += uBeam[i] * (exp(-b / (uRadius * 3.0)) + uImpact * exp(-h / (uRadius * 7.0)));
    light += uBeam[i] * (0.9 * exp(-b * 9.0) + 0.25 * exp(-b * 2.2) + uImpact * 1.2 * exp(-h * 6.0));
    light += uGlow[i] * 0.7 * exp(-e / (uRadius * 4.5));
    // Smoke climbs from the burn
    vec2 s = p - uHit[i];
    float rise = s.y / 0.5;
    float width = 0.02 + 0.13 * max(rise, 0.0);
    float sway = (fbm(vec2(s.y * 5.0 - uTime * 0.9, 3.0)) - 0.5) * 0.22 * max(rise, 0.0);
    float plume = exp(-pow((s.x + sway) / width, 2.0)) * smoothstep(-0.03, 0.06, rise) * smoothstep(1.0, 0.15, rise);
    smoke += 0.5 * plume * smoothstep(0.25, 0.75, fbm(s * 11.0 + vec2(0.0, -uTime * 2.4)));
  }

  vec2 warp = vec2(noise(p * 34.0 + vec2(0, -uTime * 14.0)), noise(p * 34.0 + vec2(7, -uTime * 14.0))) - 0.5;
  vec2 suv = uv + warp * min(haze, 1.5) * 0.011;
  // The shockwave bends the picture as it passes
  vec2 out_ = p - uBlast.xy;
  float ring = exp(-pow((length(out_) - uBlast.z * 1.7) / 0.05, 2.0)) * exp(-uBlast.z * 4.0);
  suv -= normalize(out_ + 1e-5) * ring * 0.03 / vec2(uAspect, 1.0);
  vec3 base = scene(clamp(suv, 0.001, 0.999));

  float hot = texture2D(uMask, raw(suv)).r * uHeat;
  base = mix(base, base * 0.25 + vec3(0.5, 0.05, 0.01) * hot, hot * 0.75);

  float char_ = texture2D(uBurn, uv).r;
  base *= 1.0 - 0.94 * smoothstep(0.12, 0.75, char_ * (0.7 + 0.6 * fbm(p * 30.0)));

  if (uShattering > 0.5) {
    vec4 shard = texture2D(uShards, uv);
    base = base * (1.0 - min(shard.a, 1.0)) + shard.rgb;
  }

  float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
  base *= 1.0 - 0.42 * total; // camera exposure drops against the beam
  base = mix(base, luma * vec3(1.25, 0.1, 0.05), 1.0 - exp(-light * 1.3)); // lit by red light alone
  base += (luma * 0.5 + 0.01) * light * vec3(1.0, 0.03, 0.01);
  base = mix(base, vec3(0.05, 0.042, 0.04) + light * vec3(0.3, 0.03, 0.01), clamp(smoke * uSmoke, 0.0, 0.75));

  vec3 fx = max(texture2D(uFx, uv).rgb, 0.0);
  vec3 col = 1.0 - (1.0 - clamp(base, 0.0, 1.0)) * exp(-fx);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

/** One tumbling piece of a shattered object. */
export const SHARD_VERTEX = /* glsl */ `
attribute vec2 aCenter;
attribute vec3 aVelocity, aSpin;
uniform float uAge, uLife;
varying vec2 vFrom;
varying float vLight;
mat3 turn(vec3 a) {
  vec3 s = sin(a), c = cos(a);
  return mat3(c.z, s.z, 0, -s.z, c.z, 0, 0, 0, 1) * mat3(c.y, 0, -s.y, 0, 1, 0, s.y, 0, c.y) * mat3(1, 0, 0, 0, c.x, s.x, 0, -s.x, c.x);
}
void main() {
  vFrom = aCenter + position.xy;
  float flown = (1.0 - exp(-1.6 * uAge)) / 1.6; // air drag
  mat3 r = turn(aSpin * flown);
  vec3 at = vec3(aCenter, 0.0) + aVelocity * flown + vec3(0.0, -0.95 * uAge * uAge, 0.0);
  float near = 1.0 + 0.5 * at.z;
  vec3 p = at + r * position * max(near, 0.2) * (1.0 - smoothstep(0.75, 1.0, uAge / uLife));
  vLight = 0.45 + 0.55 * abs((r * vec3(0.0, 0.0, 1.0)).z);
  gl_Position = projectionMatrix * vec4(p.xy, 0.0, 1.0);
}`;

export const SHARD_FRAGMENT = /* glsl */ `
uniform sampler2D uImage;
uniform float uAge, uAspect;
varying vec2 vFrom;
varying float vLight;
void main() {
  vec4 c = texture2D(uImage, 1.0 - vec2(vFrom.x / uAspect, vFrom.y));
  if (c.a < 0.5) discard;
  float ember = exp(-uAge * 2.4);
  float rim = 1.0 - smoothstep(0.5, 0.95, c.a);
  vec3 col = c.rgb * vLight * mix(0.45, 1.0, ember) + vec3(1.0, 0.22, 0.03) * ember * (0.35 + 1.5 * rim);
  gl_FragColor = vec4(col, 1.0);
}`;
