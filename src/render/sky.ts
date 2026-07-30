import * as THREE from 'three';
import type { SkySample } from './palette';

/**
 * The sky is one inverted sphere with a procedural shader: gradient, horizon
 * glow biased toward the sun, a sun and moon disc, drifting cloud, and stars
 * that come out as the sample darkens. No textures, no geometry per element.
 *
 * The dome follows the camera and is excluded from fog, so the world's fog
 * colour can be set from `horizon` and distant terrain dissolves into the
 * actual sky rather than into a mismatched slab.
 */

const VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;
  uniform vec3 uCloud;
  uniform vec3 uSunDir;
  uniform float uCloudOpacity;
  uniform float uDarkness;
  uniform float uTime;
  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float hash31(vec3 p) {
    return fract(sin(dot(p, vec3(12.9898, 78.233, 45.164))) * 43758.5453);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += vnoise(p) * a;
      p *= 2.07;
      a *= 0.5;
    }
    return s;
  }

  float starField(vec3 d) {
    vec3 p = d * 74.0;
    vec3 i = floor(p);
    vec3 f = fract(p);
    float h = hash31(i);
    vec3 c = vec3(hash31(i + 11.0), hash31(i + 23.0), hash31(i + 37.0));
    float dist = length(f - c);
    float twinkle = 0.6 + 0.4 * sin(uTime * 1.7 + h * 40.0);
    return smoothstep(0.16, 0.0, dist) * step(0.982, h) * twinkle;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float up = clamp(dir.y, -1.0, 1.0);

    // Gradient: horizon to zenith above, dimming into haze below. The low
    // exponent pulls the zenith colour down toward the horizon, because the
    // game camera only ever shows the first ~15° of sky.
    float k = pow(clamp(up, 0.0, 1.0), 0.3);
    vec3 col = mix(uHorizon, uZenith, k);
    col = mix(col, uHorizon * 0.55, smoothstep(0.0, -0.25, up));

    // Glow, strongest toward the sun and hugging the horizon.
    float sd = max(dot(dir, uSunDir), 0.0);
    float band = exp(-abs(up) * 7.0);
    col += uGlow * (pow(sd, 5.0) * 0.55 + pow(sd, 1.6) * band * 0.5);

    // Stars, only above the horizon and only once it is dark.
    float night = smoothstep(0.28, 0.75, uDarkness);
    col += vec3(0.85, 0.9, 1.0) * starField(dir) * night * smoothstep(-0.02, 0.16, up);

    // Moon opposite the sun, with a soft halo.
    float md = max(dot(dir, -uSunDir), 0.0);
    col += vec3(0.78, 0.82, 0.95) * pow(md, 220.0) * 0.6 * night;
    col += vec3(0.95, 0.96, 1.0) * smoothstep(0.99955, 0.99975, md) * night;

    // Sun disc, only while it is up.
    float sunUp = smoothstep(-0.06, 0.08, uSunDir.y);
    col += uGlow * smoothstep(0.9991, 0.99955, sd) * 1.4 * sunUp;

    // Two cloud layers projected onto a plane overhead, scrolling apart.
    if (up > 0.015) {
      vec2 uv = dir.xz / max(up, 0.06);
      float c1 = fbm(uv * 0.55 + vec2(uTime * 0.006, uTime * 0.004));
      float c2 = fbm(uv * 1.3 - vec2(uTime * 0.011, uTime * 0.003));
      float cover = smoothstep(0.48, 0.86, c1 * 0.7 + c2 * 0.45);
      cover *= smoothstep(0.015, 0.22, up);
      col = mix(col, uCloud, cover * uCloudOpacity);
    }

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export class Sky {
  readonly mesh: THREE.Mesh;
  private uniforms;

  constructor(radius = 300) {
    this.uniforms = {
      uZenith: { value: new THREE.Color('#3f80cc') },
      uHorizon: { value: new THREE.Color('#a9cbe8') },
      uGlow: { value: new THREE.Color('#fff6e0') },
      uCloud: { value: new THREE.Color('#ffffff') },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uCloudOpacity: { value: 0.35 },
      uDarkness: { value: 0 },
      uTime: { value: 0 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), material);
    this.mesh.frustumCulled = false;
    // Drawn first, behind everything, and never occludes.
    this.mesh.renderOrder = -1000;
  }

  /** Keeps the dome centred on the viewer so it can never be walked out of. */
  follow(x: number, y: number, z: number): void {
    this.mesh.position.set(x, y, z);
  }

  update(sample: SkySample, sunDir: THREE.Vector3, elapsed: number): void {
    this.uniforms.uZenith.value.copy(sample.zenith);
    this.uniforms.uHorizon.value.copy(sample.horizon);
    this.uniforms.uGlow.value.copy(sample.glow);
    this.uniforms.uCloud.value.copy(sample.cloud);
    this.uniforms.uCloudOpacity.value = sample.cloudOpacity;
    this.uniforms.uDarkness.value = sample.darkness;
    this.uniforms.uSunDir.value.copy(sunDir).normalize();
    this.uniforms.uTime.value = elapsed;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
