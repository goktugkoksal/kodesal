/*
 * Adapted from PC Anatomy by Yoosseph, lib/parts.ts (buildFan and its helpers)
 * https://github.com/Yoosseph/pc-anatomy
 *
 * MIT License
 * Copyright (c) 2026 Yoseph
 * The full licence text is in ./LICENSE.
 *
 * Changes for PlayMeter: geometry only, in three groups (what stands still,
 * what turns, the lit ring) for the caller to merge and colour; fewer
 * segments and no bevel or mounting holes, since the fans are seen through a
 * punched sheet; no label ring, pads, guard, cable or halo.
 */
import * as T from "three";

/**
 * One fan blade: a swept, cambered, twisted surface with real thickness and
 * closed edges. Flat quads read as a paper pinwheel; this reads as a fan.
 */
function bladeGeometry(inner: number, outer: number, thickness: number) {
  const verts: number[] = [],
    indices: number[] = [];
  const rows = 9,
    cols = 5;
  for (let side = 0; side < 2; side++)
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const t = r / (rows - 1),
          u = c / (cols - 1) - 0.5;
        // Chord widens toward the tip, and the trailing edge sweeps back.
        const chord = 0.46 + 0.34 * t - 0.22 * t * t;
        const radius = inner + t * (outer - inner);
        const angle = 0.52 * Math.pow(t, 1.15) + u * chord;
        // Camber across the chord plus pitch that flattens toward the tip.
        const camber = Math.cos(u * Math.PI) * 0.09 * (1 - 0.45 * t);
        const pitch = u * (0.42 - 0.16 * t);
        // Taper the blade thinner at the tip, like a moulded blade.
        const skin = thickness * (1 - 0.55 * t) * (1 - Math.abs(u) * 0.7);
        verts.push(
          Math.cos(angle) * radius,
          (camber + pitch) * outer + (side ? skin : -skin),
          Math.sin(angle) * radius,
        );
      }
  for (let side = 0; side < 2; side++)
    for (let r = 0; r < rows - 1; r++)
      for (let c = 0; c < cols - 1; c++) {
        const a = side * rows * cols + r * cols + c,
          b = a + 1,
          d = a + cols,
          e = d + 1;
        indices.push(...(side ? [a, d, b, b, d, e] : [a, b, d, b, e, d]));
      }
  const layer = rows * cols;
  for (let r = 0; r < rows - 1; r++)
    for (const c of [0, cols - 1]) {
      const a = r * cols + c,
        b = (r + 1) * cols + c;
      indices.push(a, a + layer, b, b, a + layer, b + layer);
    }
  for (let c = 0; c < cols - 1; c++)
    for (const r of [0, rows - 1]) {
      const a = r * cols + c,
        b = a + 1;
      indices.push(a, b, a + layer, b, b + layer, a + layer);
    }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(verts, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Square frame with a circular bore and rounded corners. */
function fanFrame(size: number, depth: number) {
  const half = size / 2,
    radius = size * 0.075;
  const shape = new T.Shape();
  shape.moveTo(-half + radius, -half);
  shape.lineTo(half - radius, -half);
  shape.quadraticCurveTo(half, -half, half, -half + radius);
  shape.lineTo(half, half - radius);
  shape.quadraticCurveTo(half, half, half - radius, half);
  shape.lineTo(-half + radius, half);
  shape.quadraticCurveTo(-half, half, -half, half - radius);
  shape.lineTo(-half, -half + radius);
  shape.quadraticCurveTo(-half, -half, -half + radius, -half);
  const bore = new T.Path();
  bore.absarc(0, 0, size * 0.474, 0, Math.PI * 2, true);
  shape.holes.push(bore);
  const geometry = new T.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: false,
    curveSegments: 40,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -depth / 2, 0);
  return geometry;
}

/**
 * An axial fan blowing along +Y, built round the origin: the frame and the
 * struts that carry the motor, the hub and its blades, and the lit diffuser
 * ring on the intake face.
 */
export function buildFanGeometry(size: number, blades = 9) {
  const depth = size * 0.213;
  const still: T.BufferGeometry[] = [fanFrame(size, depth)];
  const rotor: T.BufferGeometry[] = [];

  // Hub: barrel and domed cap.
  const hubRadius = size * 0.163;
  rotor.push(new T.CylinderGeometry(hubRadius, hubRadius * 0.96, depth * 0.78, 24));
  const cap = new T.SphereGeometry(hubRadius * 0.95, 20, 6, 0, Math.PI * 2, 0, Math.PI / 2.6);
  cap.scale(1, 0.42, 1);
  cap.translate(0, depth * 0.36, 0);
  rotor.push(cap);

  for (let i = 0; i < blades; i++) {
    const blade = bladeGeometry(hubRadius * 0.96, size * 0.462, size * 0.011);
    blade.rotateY((i / blades) * Math.PI * 2);
    rotor.push(blade);
  }

  // Four struts carrying the motor, visible through the blades from behind.
  for (let i = 0; i < 4; i++) {
    const arm = new T.BoxGeometry(size * 0.03, depth * 0.14, size * 0.44);
    arm.translate(0, 0, size * 0.25);
    arm.rotateY((i / 4) * Math.PI * 2 + 0.35);
    arm.translate(0, -depth * 0.41, 0);
    still.push(arm);
  }

  // A frosted diffuser ring around the bore. It is its own light source.
  const ring = new T.TorusGeometry(size * 0.408, size * 0.03, 8, 48);
  ring.rotateX(Math.PI / 2);
  ring.translate(0, depth * 0.44, 0);

  return { still, rotor, ring, depth };
}
