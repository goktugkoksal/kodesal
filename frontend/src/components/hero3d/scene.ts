import * as T from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import { METER_SEGMENTS, segmentLevel } from "./clock";
import { createPost } from "./post";
import { buildCaseExterior, COL, type Finish } from "./vendor/pc-anatomy/chassis";
import { buildFanGeometry } from "./vendor/pc-anatomy/fan";

/**
 * The hero's picture: a closed PC case with three lit fans behind its punched
 * front and the PlayMeter meter down its front edge.
 *
 * Kept light on purpose. Everything that stands still is merged into one mesh
 * per material; the punched sheets are one textured plane each; there are no
 * shadow maps, only a soft blot under the feet. Only the fans and the meter
 * move, and the whole case leans a little toward the pointer.
 */

const PAGE = "#07080b";
const CYAN = "#00e5ff";
const VIOLET = "#7c4dff";
const PINK = "#ff2bd6";

const COLOURS: Record<Finish, string> = {
  panel: "#1a1e25",
  frame: "#2b323b",
  bright: "#8793a2",
  rubber: "#08090a",
  plastic: "#0b0d10",
};

/** The case turned so that its front looks left of the camera, toward the text. */
const HERO_YAW = -T.MathUtils.degToRad(90 + 34);
const MAX_YAW = 0.35;
const MAX_PITCH = 0.12;
/** Radians a second. */
const FAN_SPEED = 0.9;

export type HeroScene = { dispose(): void };

export type HeroSceneOptions = {
  /** When the example session started, by Date.now(). The pill has the same. */
  startedAt: number;
  /** Lean toward the pointer and sway; for devices that hover. */
  lively: boolean;
  onFirstFrame(): void;
  onError(error: unknown): void;
};

/** One geometry out of many, coloured by vertex. Takes the parts over. */
function merged(parts: { geometry: T.BufferGeometry; color: string }[]): T.BufferGeometry {
  const ready = parts.map(({ geometry, color }) => {
    const plain = geometry.index ? geometry.toNonIndexed() : geometry;
    if (plain !== geometry) geometry.dispose();
    if (!plain.getAttribute("normal")) plain.computeVertexNormals();
    for (const name of Object.keys(plain.attributes)) {
      if (name !== "position" && name !== "normal") plain.deleteAttribute(name);
    }
    const tint = new T.Color(color);
    const count = plain.getAttribute("position").count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) tint.toArray(colors, i * 3);
    plain.setAttribute("color", new T.BufferAttribute(colors, 3));
    return plain;
  });
  const one = mergeGeometries(ready, false);
  for (const each of ready) each.dispose();
  if (!one) throw new Error("hero3d: the geometry could not be merged");
  return one;
}

/**
 * Round holes punched in staggered rows, as one small tile to repeat: white
 * sheet, black holes. As an alpha map the holes are open; as a colour map
 * they are dark.
 */
function punchedTexture(renderer: T.WebGLRenderer, across: number, up: number): T.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size * 2;
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("hero3d: no 2D canvas");
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, size, size * 2);
  pen.fillStyle = "#000";
  for (const [x, y] of [
    [size / 2, size / 2],
    [0, size * 1.5],
    [size, size * 1.5],
  ]) {
    pen.beginPath();
    pen.arc(x, y, size * 0.36, 0, Math.PI * 2);
    pen.fill();
  }
  const texture = new T.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.repeat.set(across, up / 2);
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return texture;
}

/** A pool of faint light on the floor with the case's soft shadow in it. */
function floorTexture(): T.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("hero3d: no 2D canvas");
  const pool = pen.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  pool.addColorStop(0, "rgba(96, 110, 190, 0.18)");
  pool.addColorStop(0.45, "rgba(80, 90, 170, 0.06)");
  pool.addColorStop(0.8, "rgba(80, 90, 170, 0)");
  pen.fillStyle = pool;
  pen.fillRect(0, 0, size, size);
  // The contact shadow: the case's footprint, blurred.
  pen.filter = "blur(14px)";
  pen.fillStyle = "rgba(0, 0, 0, 0.92)";
  pen.fillRect(size * 0.5 - 56, size * 0.5 - 30, 112, 60);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  return texture;
}

export function createHeroScene(container: HTMLElement, options: HeroSceneOptions): HeroScene {
  const canvas = document.createElement("canvas");
  const renderer = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!renderer.capabilities.isWebGL2 || !(renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float"))) {
    renderer.dispose();
    throw new Error("hero3d: this browser cannot draw to a half-float target");
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = T.NoToneMapping;
  renderer.info.autoReset = false;
  container.appendChild(canvas);

  const post = createPost(renderer, PAGE);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(22, 1, 10, 200);

  // Something for the metal to reflect; a bare light on dark metal is black.
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.55;

  // A cool key from the front left, and a violet rim from behind.
  const key = new T.DirectionalLight("#cfe6ff", 2.4);
  key.position.set(3, 11, 14);
  const rim = new T.DirectionalLight(VIOLET, 6);
  rim.position.set(10, 9, -14);
  const fill = new T.HemisphereLight("#8fa6c8", "#07080b", 0.35);
  // A soft lamp from the upper left, near enough that its light falls off
  // across the side panel: a flat panel under a far light is one flat tone.
  const soft = new T.PointLight("#dbe9ff", 520, 0, 2);
  soft.position.set(-3, 12, 13);
  scene.add(key, rim, fill, soft);

  // ── The case ────────────────────────────────────────────────────────────

  const exterior = buildCaseExterior();
  const { front, vent, bounds } = exterior;
  const metalParts: { geometry: T.BufferGeometry; color: string }[] = [];
  const matteParts: { geometry: T.BufferGeometry; color: string }[] = [];
  for (const { geometry, finish } of exterior.parts) {
    (finish === "rubber" || finish === "plastic" ? matteParts : metalParts).push({ geometry, color: COLOURS[finish] });
  }

  // A thin bright line along the top edges, where a real case catches light.
  const [x0, , z0] = bounds.min;
  const [x1, , z1] = bounds.max;
  const top = bounds.max[1] - 0.1;
  for (const z of [z0 + 0.1, z1 - 0.1])
    metalParts.push({ geometry: new T.BoxGeometry(x1 - x0, 0.045, 0.045).translate((x0 + x1) / 2, top, z), color: COLOURS.bright });
  for (const x of [x0, x1])
    metalParts.push({ geometry: new T.BoxGeometry(0.045, 0.045, z1 - z0 - 0.2).translate(x, top, (z0 + z1) / 2), color: COLOURS.bright });

  // The PlayMeter mark engraved in the side panel that faces the camera: the
  // logo's four bars, a shade lighter than the panel, with no light of their
  // own. Seen from outside this side, the front of the case is on the left.
  const MARK = 0.036;
  for (const [left, height] of [
    [22, 72],
    [36, 56],
    [50, 40],
    [64, 24],
  ])
    metalParts.push({
      geometry: new T.BoxGeometry(10 * MARK, height * MARK, 0.012).translate(-(left + 5 - 48) * MARK, 3.1, z0 + 0.02),
      color: "#2b313b",
    });

  // Three fans behind the punched front, top to bottom in the brand colours.
  const FAN = 3.43;
  const fanColours = [CYAN, VIOLET, PINK];
  const pitch = front.height / front.tiles;
  const blowForward = new T.Matrix4().makeRotationZ(-Math.PI / 2);
  const fanX = front.x - 0.14 - (FAN * 0.213) / 2;
  const fanAt = (index: number) => new T.Vector3(fanX, front.y + pitch * (1 - index), front.z);
  const ringParts: { geometry: T.BufferGeometry; color: string }[] = [];
  let rotorGeometry: T.BufferGeometry | undefined;
  for (let i = 0; i < 3; i++) {
    const fan = buildFanGeometry(FAN);
    const place = new T.Matrix4().makeTranslation(fanAt(i)).multiply(blowForward);
    for (const geometry of fan.still) matteParts.push({ geometry: geometry.applyMatrix4(place), color: "#0e1013" });
    ringParts.push({ geometry: fan.ring.applyMatrix4(place), color: fanColours[i] });
    if (rotorGeometry) for (const geometry of fan.rotor) geometry.dispose();
    else rotorGeometry = merged(fan.rotor.map((geometry) => ({ geometry, color: "#1c2026" })));
  }
  // The wall behind the fans: the case is closed, so nothing shows past them.
  matteParts.push({
    geometry: new T.BoxGeometry(0.06, front.height + 0.6, front.width + 0.6).translate(fanX - FAN * 0.213 * 0.5 - 0.1, front.y, front.z),
    color: "#050607",
  });

  const model = new T.Group();
  const metal = new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.6, roughness: 0.42 });
  const matte = new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.8 });
  model.add(new T.Mesh(merged(metalParts), metal), new T.Mesh(merged(matteParts), matte));

  const glow = new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  glow.color.setScalar(2.4);
  model.add(new T.Mesh(merged(ringParts), glow));

  const rotors = fanColours.map((color, index) => {
    const material = new T.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.2,
      roughness: 0.5,
      emissive: color,
      emissiveIntensity: 0.24,
    });
    const rotor = new T.Mesh(rotorGeometry, material);
    rotor.position.copy(fanAt(index));
    model.add(rotor);
    return rotor;
  });
  const facing = new T.Quaternion().setFromRotationMatrix(blowForward);
  const turn = new T.Quaternion();
  const axis = new T.Vector3(0, 1, 0);

  // The punched front: one plane, its holes an alpha map.
  const HOLE = 0.21;
  const frontHoles = punchedTexture(renderer, front.width / HOLE, front.height / HOLE);
  const frontSheet = new T.Mesh(
    new T.PlaneGeometry(front.width, front.height),
    new T.MeshStandardMaterial({
      color: "#1a1e24",
      metalness: 0.7,
      roughness: 0.45,
      alphaMap: frontHoles,
      transparent: true,
      depthWrite: false,
    }),
  );
  frontSheet.rotation.y = Math.PI / 2;
  frontSheet.position.set(front.x, front.y, front.z);
  frontSheet.renderOrder = 2;
  model.add(frontSheet);

  // The top vent: the same tile as a colour map, on the solid roof.
  const ventHoles = punchedTexture(renderer, vent.width / 0.19, vent.depth / 0.19);
  ventHoles.colorSpace = T.SRGBColorSpace;
  const ventSheet = new T.Mesh(
    new T.PlaneGeometry(vent.width, vent.depth),
    new T.MeshStandardMaterial({ color: "#20252c", metalness: 0.7, roughness: 0.45, map: ventHoles }),
  );
  ventSheet.rotation.x = -Math.PI / 2;
  ventSheet.position.set(vent.x, vent.y, vent.z);
  model.add(ventSheet);

  // ── The meter: twelve segments down the front edge that faces the camera ─

  const [edgeX, , edgeZ] = exterior.frontEdge.right;
  const SEGMENT = { width: 0.36, height: 0.6, gap: 0.2 };
  const meterHeight = METER_SEGMENTS * (SEGMENT.height + SEGMENT.gap) - SEGMENT.gap;
  // Across the corner, facing out between the front and the side.
  const outward = new T.Vector3(1, 0, -1).normalize();
  const meterYaw = -Math.PI / 4;
  const corner = new T.Vector3(edgeX - COL / 2, 0, edgeZ + COL / 2);
  const housing = new T.BoxGeometry(SEGMENT.width + 0.16, meterHeight + 0.3, 0.12)
    .rotateY(meterYaw)
    .translate(corner.x + outward.x * 0.27, 0, corner.z + outward.z * 0.27);
  const housingMesh = new T.Mesh(housing, new T.MeshStandardMaterial({ color: "#07080a", metalness: 0.3, roughness: 0.6 }));
  model.add(housingMesh);

  const lamp = new T.MeshBasicMaterial({ toneMapped: false });
  // A segment is an outline with a fill laid just inside it. Unlit, the fill
  // is faint and the outline a thin line of the segment's colour; lit, both
  // are the same and it reads as one lamp.
  const LINE = 0.04;
  const outline = new T.InstancedMesh(new T.BoxGeometry(SEGMENT.width, SEGMENT.height, 0.05), lamp, METER_SEGMENTS);
  const meter = new T.InstancedMesh(
    new T.BoxGeometry(SEGMENT.width - LINE * 2, SEGMENT.height - LINE * 2, 0.06),
    lamp,
    METER_SEGMENTS,
  );
  const segmentColours: T.Color[] = [];
  const spot = new T.Object3D();
  const [cyan, violet, pink] = [CYAN, VIOLET, PINK].map((color) => new T.Color(color));
  for (let i = 0; i < METER_SEGMENTS; i++) {
    spot.position.set(
      corner.x + outward.x * 0.335,
      -meterHeight / 2 + SEGMENT.height / 2 + i * (SEGMENT.height + SEGMENT.gap),
      corner.z + outward.z * 0.335,
    );
    spot.rotation.set(0, meterYaw, 0);
    spot.updateMatrix();
    meter.setMatrixAt(i, spot.matrix);
    outline.setMatrixAt(i, spot.matrix);
    // The logo's gradient, bottom to top.
    const along = i / (METER_SEGMENTS - 1);
    segmentColours.push(
      along < 0.5 ? cyan.clone().lerp(violet, along * 2) : violet.clone().lerp(pink, along * 2 - 1),
    );
  }
  /** An unlit segment still shows its colour, so the twelve read as a scale:
   *  faintly filled, and outlined well under what blooms. */
  const UNLIT = 0.11;
  const UNLIT_LINE = 0.5;
  const LIT = 2.8;
  const shade = new T.Color();
  const showMeter = (elapsed: number) => {
    for (let i = 0; i < METER_SEGMENTS; i++) {
      const level = segmentLevel(i, elapsed);
      meter.setColorAt(i, shade.copy(segmentColours[i]).multiplyScalar(UNLIT + level * (LIT - UNLIT)));
      outline.setColorAt(i, shade.copy(segmentColours[i]).multiplyScalar(UNLIT_LINE + level * (LIT - UNLIT_LINE)));
    }
    if (meter.instanceColor) meter.instanceColor.needsUpdate = true;
    if (outline.instanceColor) outline.instanceColor.needsUpdate = true;
  };
  showMeter(Date.now() - options.startedAt);
  model.add(outline, meter);

  // ── The floor: a blurred blot under the feet, no shadow maps ────────────

  const floorMap = floorTexture();
  const floor = new T.Mesh(
    new T.PlaneGeometry(30, 30),
    new T.MeshBasicMaterial({ map: floorMap, transparent: true, depthWrite: false, toneMapped: false }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((bounds.min[0] + bounds.max[0]) / 2, bounds.min[1] - 0.02, (bounds.min[2] + bounds.max[2]) / 2);
  floor.renderOrder = -1;
  model.add(floor);

  // The model sits centred in a group that is turned to the hero angle; the
  // rig above it is what leans toward the pointer.
  const centre = new T.Vector3().fromArray(bounds.min).add(new T.Vector3().fromArray(bounds.max)).multiplyScalar(0.5);
  model.position.copy(centre).negate();
  const turned = new T.Group();
  turned.rotation.y = HERO_YAW;
  turned.add(model);
  const rig = new T.Group();
  rig.add(turned);
  scene.add(rig);

  // ── Framing ─────────────────────────────────────────────────────────────

  const corners: T.Vector3[] = [];
  for (const x of [bounds.min[0], bounds.max[0]])
    for (const y of [bounds.min[1], bounds.max[1]])
      for (const z of [bounds.min[2], bounds.max[2]])
        corners.push(new T.Vector3(x, y, z).sub(centre).applyAxisAngle(axis, HERO_YAW));
  const look = new T.Vector3(0, 0, 0);
  const from = new T.Vector3(0, Math.sin(0.17), Math.cos(0.17));
  const probe = new T.Vector3();
  /** Back the camera off until the whole case is inside the picture, with air. */
  const frame = () => {
    let distance = 60;
    for (let pass = 0; pass < 4; pass++) {
      camera.position.copy(from).multiplyScalar(distance);
      camera.lookAt(look);
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();
      let reach = 0;
      for (const point of corners) {
        probe.copy(point).project(camera);
        reach = Math.max(reach, Math.abs(probe.x) / 0.8, Math.abs(probe.y) / 0.9);
      }
      distance *= reach;
    }
    camera.position.copy(from).multiplyScalar(distance);
    camera.lookAt(look);
  };

  const resize = () => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    const pixels = renderer.getDrawingBufferSize(new T.Vector2());
    post.setSize(pixels.x, pixels.y);
    camera.aspect = width / height;
    frame();
  };

  // ── Motion ──────────────────────────────────────────────────────────────

  const lean = { yaw: 0, pitch: 0, toYaw: 0, toPitch: 0 };
  const onPointer = (event: PointerEvent) => {
    const box = container.getBoundingClientRect();
    const x = (event.clientX - (box.left + box.width / 2)) / (window.innerWidth / 2);
    const y = (event.clientY - (box.top + box.height / 2)) / (window.innerHeight / 2);
    lean.toYaw = T.MathUtils.clamp(x, -1, 1) * MAX_YAW;
    lean.toPitch = T.MathUtils.clamp(y, -1, 1) * MAX_PITCH;
  };

  let request = 0;
  let last = 0;
  let clock = 0;
  let angle = 0;
  let drawn = false;
  let dead = false;
  let seen = true;

  const render = (now: number) => {
    request = 0;
    if (dead) return;
    const delta = Math.min((now - last) / 1000, 0.1);
    last = now;
    clock += delta;
    try {
      angle += delta * FAN_SPEED;
      rotors.forEach((rotor, index) => {
        rotor.quaternion.copy(facing).multiply(turn.setFromAxisAngle(axis, angle + index * 0.7));
      });
      showMeter(Date.now() - options.startedAt);
      if (options.lively) {
        const ease = 1 - Math.exp(-delta * 3.5);
        lean.yaw += (lean.toYaw - lean.yaw) * ease;
        lean.pitch += (lean.toPitch - lean.pitch) * ease;
        rig.rotation.y = lean.yaw + Math.sin(clock * 0.45) * 0.05;
        rig.rotation.x = lean.pitch + Math.sin(clock * 0.31) * 0.012;
      }
      renderer.info.reset();
      post.render(scene, camera);
      if (!drawn) {
        drawn = true;
        if (process.env.NODE_ENV !== "production") {
          const { calls, triangles } = renderer.info.render;
          console.info(`hero3d: ${calls} draw calls, ${triangles} triangles a frame (post-processing included)`);
        }
        options.onFirstFrame();
      }
    } catch (error) {
      dead = true;
      options.onError(error);
      return;
    }
    play();
  };

  const play = () => {
    if (request !== 0 || dead || !seen || document.hidden) return;
    request = requestAnimationFrame(render);
  };
  const pause = () => {
    if (request !== 0) cancelAnimationFrame(request);
    request = 0;
  };
  /** Stopped time is not played time: the fans pick up where they were. */
  const resume = () => {
    last = performance.now();
    play();
  };

  const onVisibility = () => (document.hidden ? pause() : resume());
  const watcher = new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
    if (seen) resume();
    else pause();
  });
  const sizer = new ResizeObserver(resize);
  const onLost = (event: Event) => {
    event.preventDefault();
    dead = true;
    pause();
    options.onError(new Error("hero3d: the WebGL context was lost"));
  };

  resize();
  watcher.observe(container);
  sizer.observe(container);
  document.addEventListener("visibilitychange", onVisibility);
  canvas.addEventListener("webglcontextlost", onLost);
  if (options.lively) window.addEventListener("pointermove", onPointer, { passive: true });
  // The shaders compile off the main thread where the browser can; the first
  // frame waits for them instead of stalling the page.
  renderer.compileAsync(scene, camera).then(resume, (error) => {
    if (dead) return;
    dead = true;
    options.onError(error);
  });

  return {
    dispose() {
      dead = true;
      pause();
      watcher.disconnect();
      sizer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      window.removeEventListener("pointermove", onPointer);
      scene.traverse((object) => {
        if (!(object instanceof T.Mesh)) return;
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          for (const value of Object.values(material)) if (value instanceof T.Texture) value.dispose();
          material.dispose();
        }
        if (object instanceof T.InstancedMesh) object.dispose();
      });
      environment.dispose();
      post.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
