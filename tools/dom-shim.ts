/**
 * Just enough DOM for the render modules to be constructed under Node.
 *
 * The landscape builders call `document.createElement('canvas')` to generate
 * textures procedurally. They never read the pixels back, so a stub 2D context
 * is enough to run terrain, flora, buildings, compound and props headlessly —
 * which is what makes `tools/smoke.ts` possible without a browser.
 *
 * Import this for its side effects, before anything from `src/render/`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const context = {
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 1,
  clearRect() {},
  fillRect() {},
  beginPath() {},
  moveTo() {},
  lineTo() {},
  quadraticCurveTo() {},
  closePath() {},
  fill() {},
  stroke() {},
  arc() {},
  createLinearGradient() {
    return { addColorStop() {} };
  },
  createImageData(w: number, h: number) {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  },
  putImageData() {},
};

const g = globalThis as any;

if (!g.document) {
  g.document = {
    createElement(tag: string) {
      if (tag !== 'canvas') return {};
      return {
        width: 0,
        height: 0,
        style: {},
        getContext: () => context,
        addEventListener() {},
      };
    },
    createElementNS(_ns: string, tag: string) {
      return g.document.createElement(tag);
    },
  };
}

if (!g.self) g.self = globalThis;
if (!g.window) g.window = { devicePixelRatio: 1, addEventListener() {} };
