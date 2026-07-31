import * as THREE from 'three';
import { Noise2D } from '../core/noise';

/**
 * Small geometry kit shared by the flora, buildings, compound and props.
 *
 * The rule everything here serves: a whole model is merged into one geometry
 * with its colours baked into vertices, so it draws in a single call and can be
 * instanced. Materials are per *object type*, never per part.
 */

export interface Part {
  geo: THREE.BufferGeometry;
  color: string;
  /**
   * Index of the bone that carries this part, for `{ skinned: true }` merges.
   * Rigid: every vertex is weighted 1.0 to it, which makes skinning equivalent
   * to parenting the part to that bone. Ignored by unskinned merges.
   */
  bone?: number;
}

export interface MergeOptions {
  /** Keep the UV channel. Only the textured foliage needs it. */
  uv?: boolean;
  /** Emit `skinIndex`/`skinWeight` from each part's `bone`, for a SkinnedMesh. */
  skinned?: boolean;
}

/** A coloured box, positioned by its centre. */
export function box(
  w: number,
  h: number,
  d: number,
  color: string,
  x = 0,
  y = 0,
  z = 0,
): Part {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.translate(x, y, z);
  return { geo, color };
}

/** A coloured cylinder, positioned by its centre. */
export function cyl(
  rTop: number,
  rBottom: number,
  h: number,
  color: string,
  x = 0,
  y = 0,
  z = 0,
  segments = 8,
): Part {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, h, segments);
  geo.translate(x, y, z);
  return { geo, color };
}

/**
 * A right-triangle prism, thickness along Z. Used for gable ends and ramps.
 * The triangle spans x in [-w/2, w/2] and y in [0, h], apex at x = 0.
 */
export function gableEnd(w: number, h: number, thickness: number, color: string): Part {
  const t = thickness / 2;
  const verts = new Float32Array([
    // front face
    -w / 2, 0, t, w / 2, 0, t, 0, h, t,
    // back face
    w / 2, 0, -t, -w / 2, 0, -t, 0, h, -t,
    // bottom
    -w / 2, 0, -t, w / 2, 0, -t, w / 2, 0, t,
    -w / 2, 0, -t, w / 2, 0, t, -w / 2, 0, t,
    // left slope
    -w / 2, 0, -t, -w / 2, 0, t, 0, h, t,
    -w / 2, 0, -t, 0, h, t, 0, h, -t,
    // right slope
    w / 2, 0, t, w / 2, 0, -t, 0, h, -t,
    w / 2, 0, t, 0, h, -t, 0, h, t,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return { geo, color };
}

/** An icosahedron pushed around by noise: a canopy blob, a boulder, rubble. */
export function lumpySphere(radius: number, seed: number, amount: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, 1);
  const noise = new Noise2D(seed);
  const pos = geo.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = noise.at(v.x * 3.1 + 10, v.z * 3.1 + v.y * 1.7 + 10) - 0.5;
    v.multiplyScalar(1 + n * amount * 2);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Concatenates parts into one geometry with baked vertex colours, so a whole
 * tree or house is a single draw instead of one per material. Consumes and
 * disposes the inputs.
 */
export function mergeParts(parts: Part[], opts: MergeOptions = {}): THREE.BufferGeometry {
  const flat = parts.map((p) => {
    const geo = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    if (geo !== p.geo) p.geo.dispose();
    return { geo, color: new THREE.Color(p.color), bone: p.bone ?? 0 };
  });
  const total = flat.reduce((sum, p) => sum + p.geo.getAttribute('position').count, 0);

  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  const uvs = opts.uv ? new Float32Array(total * 2) : null;
  const skinIndex = opts.skinned ? new Uint16Array(total * 4) : null;
  const skinWeight = opts.skinned ? new Float32Array(total * 4) : null;

  let offset = 0;
  for (const { geo, color, bone } of flat) {
    const p = geo.getAttribute('position');
    const n = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      const k = offset + i;
      positions[k * 3] = p.getX(i);
      positions[k * 3 + 1] = p.getY(i);
      positions[k * 3 + 2] = p.getZ(i);
      if (n) {
        normals[k * 3] = n.getX(i);
        normals[k * 3 + 1] = n.getY(i);
        normals[k * 3 + 2] = n.getZ(i);
      }
      colors[k * 3] = color.r;
      colors[k * 3 + 1] = color.g;
      colors[k * 3 + 2] = color.b;
      if (uvs && uv) {
        uvs[k * 2] = uv.getX(i);
        uvs[k * 2 + 1] = uv.getY(i);
      }
      if (skinIndex && skinWeight) {
        skinIndex[k * 4] = bone;
        skinWeight[k * 4] = 1;
      }
    }
    offset += p.count;
    geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (skinIndex && skinWeight) {
    merged.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
    merged.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Bends geometry about its own base as if in wind. The phase comes from the
 * instance's world position, so a field ripples rather than twitching as one.
 */
export function applyWind(
  material: THREE.Material,
  time: { value: number },
  amount: number,
  speed: number,
  scale: number,
): void {
  // Without a distinct cache key, three can hand this material a program that
  // was compiled for another material with the same parameters — and the
  // injection below silently does nothing.
  material.customProgramCacheKey = () => `wind:${amount}:${speed}:${scale}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader =
      'uniform float uTime;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           vec3 windOrigin = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
         #else
           vec3 windOrigin = vec3(0.0);
         #endif
         float windPhase = uTime * ${speed.toFixed(2)}
           + windOrigin.x * ${(0.45 / scale).toFixed(3)}
           + windOrigin.z * ${(0.31 / scale).toFixed(3)};
         float windBend = (sin(windPhase) + 0.4 * sin(windPhase * 2.3)) * ${amount.toFixed(3)};
         float windUp = max(transformed.y, 0.0);
         transformed.x += windBend * windUp;
         transformed.z += windBend * 0.55 * windUp;`,
      );
  };
}
