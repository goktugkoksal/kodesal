import * as T from "three";

/**
 * The picture's finish: bloom for what is brighter than white, then tone
 * mapping, onto a canvas that is clear wherever nothing was drawn, so that
 * the page behind it (its colour, its grid of dots) shows right up to the
 * case.
 *
 * The scene is drawn once into a half-float target, where the fan rings and
 * the meter are several times brighter than anything lit, so a threshold
 * above 1 picks out exactly those. Six full-screen draws in all, against the
 * thirteen of three's own bloom pass.
 */

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BRIGHT = /* glsl */ `
uniform sampler2D map;
uniform float threshold;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(map, vUv).rgb;
  float peak = max(c.r, max(c.g, c.b));
  gl_FragColor = vec4(c * smoothstep(threshold, threshold + 0.6, peak), 1.0);
}`;

const BLUR = /* glsl */ `
uniform sampler2D map;
uniform vec2 step;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(map, vUv).rgb * 0.2270270270;
  c += texture2D(map, vUv + step * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(map, vUv - step * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(map, vUv + step * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(map, vUv - step * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}`;

const COMPOSE = /* glsl */ `
uniform sampler2D map;
uniform sampler2D near;
uniform sampler2D far;
uniform float strength;
varying vec2 vUv;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 encode(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec4 scene = texture2D(map, vUv);
  vec3 glow = (texture2D(near, vUv).rgb * 0.6 + texture2D(far, vUv).rgb) * strength;
  // Where nothing was drawn the page shows through, exactly; the shadow
  // under the case darkens it. The colour goes out premultiplied, so light
  // with nothing behind it (the bloom) covers as much as it is bright.
  vec3 colour = encode(aces(scene.rgb + glow));
  float cover = max(clamp(scene.a, 0.0, 1.0), max(colour.r, max(colour.g, colour.b)));
  gl_FragColor = vec4(colour, cover);
}`;

export function createPost(renderer: T.WebGLRenderer) {
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const triangle = new T.BufferGeometry();
  triangle.setAttribute("position", new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  triangle.setAttribute("uv", new T.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));

  const target = (samples = 0) =>
    new T.WebGLRenderTarget(1, 1, {
      type: T.HalfFloatType,
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      depthBuffer: samples > 0,
      samples,
    });
  const scene = target(4);
  const half = target();
  const quarter = [target(), target()];
  const eighth = [target(), target()];

  const material = (fragmentShader: string, uniforms: Record<string, T.IUniform>) =>
    new T.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false });
  const bright = material(BRIGHT, { map: { value: scene.texture }, threshold: { value: 1.25 } });
  const blur = material(BLUR, { map: { value: null }, step: { value: new T.Vector2() } });
  const compose = material(COMPOSE, {
    map: { value: scene.texture },
    near: { value: quarter[1].texture },
    far: { value: eighth[1].texture },
    strength: { value: 0.9 },
  });

  const quad = new T.Mesh(triangle, bright);
  quad.frustumCulled = false;

  const draw = (shader: T.ShaderMaterial, into: T.WebGLRenderTarget | null) => {
    quad.material = shader;
    renderer.setRenderTarget(into);
    renderer.render(quad, camera);
  };
  const smear = (from: T.WebGLRenderTarget, into: T.WebGLRenderTarget, x: number, y: number) => {
    blur.uniforms.map.value = from.texture;
    blur.uniforms.step.value.set(x / from.width, y / from.height);
    draw(blur, into);
  };

  return {
    setSize(width: number, height: number) {
      const size = (divide: number) => [Math.max(1, Math.round(width / divide)), Math.max(1, Math.round(height / divide))] as const;
      scene.setSize(width, height);
      half.setSize(...size(2));
      for (const each of quarter) each.setSize(...size(4));
      for (const each of eighth) each.setSize(...size(8));
    },
    render(world: T.Scene, view: T.Camera) {
      renderer.setRenderTarget(scene);
      renderer.clear();
      renderer.render(world, view);
      draw(bright, half);
      smear(half, quarter[0], 1, 0);
      smear(quarter[0], quarter[1], 0, 1);
      smear(quarter[1], eighth[0], 1, 0);
      smear(eighth[0], eighth[1], 0, 1);
      draw(compose, null);
    },
    dispose() {
      for (const each of [scene, half, ...quarter, ...eighth]) each.dispose();
      for (const each of [bright, blur, compose]) each.dispose();
      triangle.dispose();
    },
  };
}
