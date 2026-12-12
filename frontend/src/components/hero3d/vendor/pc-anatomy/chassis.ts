/*
 * Adapted from PC Anatomy by Yoosseph, lib/chassis.ts
 * https://github.com/Yoosseph/pc-anatomy
 *
 * MIT License
 * Copyright (c) 2026 Yoseph
 * The full licence text is in ./LICENSE.
 *
 * Changes for PlayMeter: the exterior only (corner columns, rails, panels,
 * feet, front panel frame, lid frame, front I/O plate); the glass side is a
 * solid panel like the other side; nothing of the inside is built; the punched
 * front and lid are left to the caller as two rectangles; the parts come back
 * as placed geometry by finish, for the caller to merge, not as meshes.
 */
import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export type Vec3 = [x: number, y: number, z: number];

/** What a part is made of; the caller picks the colours. */
export type Finish = "panel" | "frame" | "bright" | "rubber" | "plastic";

export type Part = { geometry: T.BufferGeometry; finish: Finish };

/**
 * The case's outer planes. Axes as in the source: +X front, −X rear, +Y up.
 * One unit is about 35 mm.
 */
export const SHELL = {
  REAR: -6.6,
  FRONT: 6.6,
  FLOOR: -6.5,
  ROOF: 6.5,
  /** The side that is glass in the source. */
  LEFT: 3.15,
  RIGHT: -3.95,
} as const;

/** The corner columns' section. */
export const COL = 0.36;

export function buildCaseExterior() {
  const { REAR, FRONT, FLOOR, ROOF, LEFT, RIGHT } = SHELL;
  const DEPTH = FRONT - REAR,
    HEIGHT = ROOF - FLOOR,
    WIDTH = LEFT - RIGHT,
    MIDX = (FRONT + REAR) / 2,
    MIDZ = (LEFT + RIGHT) / 2;

  const parts: Part[] = [];
  /** A panel. Rounded, because a folded steel edge is never a knife edge. */
  const slab = (size: Vec3, radius = 0.012): T.BufferGeometry =>
    new RoundedBoxGeometry(...size, 2, Math.min(radius, Math.min(...size) * 0.45));
  /** A flat sheet, square-edged. */
  const sheet = (size: Vec3): T.BufferGeometry => new T.BoxGeometry(...size);
  const put = (geometry: T.BufferGeometry, finish: Finish, at: Vec3) => {
    geometry.translate(...at);
    parts.push({ geometry, finish });
  };

  // ── Frame: columns and rails ────────────────────────────────────────────

  // The four extruded corner columns. Every panel lands on one, and the
  // front-side column is the edge the eye follows down the case.
  for (const [cx, cz] of [
    [FRONT - COL / 2, LEFT - COL / 2],
    [FRONT - COL / 2, RIGHT + COL / 2],
    [REAR + COL / 2, LEFT - COL / 2],
    [REAR + COL / 2, RIGHT + COL / 2],
  ] as const) {
    put(slab([COL, HEIGHT, COL], 0.05), "frame", [cx, 0, cz]);
    // A chamfer down the outer arris: it holds a bright line the flat faces
    // never do.
    const arris = new T.BoxGeometry(COL * 0.36, HEIGHT, COL * 0.36);
    arris.rotateY(Math.PI / 4);
    put(arris, "bright", [
      cx + (cx > MIDX ? 1 : -1) * COL * 0.46,
      0,
      cz + (cz > MIDZ ? 1 : -1) * COL * 0.46,
    ]);
  }

  // Top and bottom rails, tying the columns into a frame on all four sides.
  for (const sy of [-1, 1] as const) {
    const y = sy > 0 ? ROOF - 0.19 : FLOOR + 0.19;
    for (const cz of [LEFT - COL / 2, RIGHT + COL / 2])
      put(slab([DEPTH - COL * 2, 0.34, COL], 0.04), "frame", [MIDX, y, cz]);
    for (const cx of [FRONT - COL / 2, REAR + COL / 2])
      put(slab([COL, 0.34, WIDTH - COL * 2], 0.04), "frame", [cx, y, MIDZ]);
  }

  // ── Shell: rear, floor, roof and the two sides, all solid ───────────────

  put(sheet([0.1, HEIGHT - 0.38, WIDTH - COL * 2]), "panel", [REAR + 0.05, 0, MIDZ]);
  put(sheet([DEPTH - COL * 2, 0.1, WIDTH - COL * 2]), "panel", [MIDX, FLOOR + 0.05, MIDZ]);
  put(sheet([DEPTH - COL * 2, 0.09, WIDTH - COL * 2]), "panel", [MIDX, ROOF - 0.05, MIDZ]);

  // A side panel: a folded sheet with a pull strip and four thumbscrews.
  for (const side of [-1, 1] as const) {
    const z = side > 0 ? LEFT + 0.04 : RIGHT - 0.04;
    put(slab([DEPTH - COL * 2 - 0.1, HEIGHT - 0.5, 0.08], 0.02), "panel", [MIDX, 0, z]);
    put(slab([DEPTH - COL * 2 - 0.5, 0.05, 0.04], 0.01), "frame", [MIDX, 0, z + side * 0.06]);
    for (const sy of [-1, 1])
      for (const sx of [-1, 1]) {
        const screw = new T.CylinderGeometry(0.08, 0.08, 0.05, 12);
        screw.rotateX(Math.PI / 2);
        put(screw, "bright", [
          MIDX + (sx * (DEPTH - COL * 2 - 0.7)) / 2,
          (sy * (HEIGHT - 1.1)) / 2,
          z + side * 0.06,
        ]);
      }
  }

  // Four feet: an aluminium puck on a rubber pad.
  for (const fx of [REAR + 0.75, FRONT - 0.75])
    for (const fz of [RIGHT + 0.75, LEFT - 0.75]) {
      put(slab([0.72, 0.2, 0.72], 0.06), "frame", [fx, FLOOR - 0.1, fz]);
      put(slab([0.56, 0.22, 0.56], 0.09), "rubber", [fx, FLOOR - 0.28, fz]);
    }

  // ── Front panel: a frame round the punched sheet the fans breathe through ─

  const PANEL_H = HEIGHT - 0.38 * 2 - 0.04;
  const PANEL_W = WIDTH - COL * 2 - 0.06;
  const PANEL_X = FRONT - 0.045;
  const RAIL = 0.26;
  const TILES = 3;
  const openH = PANEL_H - RAIL * 2,
    openW = PANEL_W - RAIL * 2;
  for (const sign of [-1, 1]) {
    put(slab([0.08, RAIL, PANEL_W], 0.02), "frame", [PANEL_X, (sign * (PANEL_H - RAIL)) / 2, MIDZ]);
    put(slab([0.08, openH, RAIL], 0.02), "frame", [PANEL_X, 0, MIDZ + (sign * (PANEL_W - RAIL)) / 2]);
    // A bright line where the sheet meets its frame.
    put(sheet([0.02, 0.03, openW]), "bright", [PANEL_X + 0.04, sign * (PANEL_H / 2 - RAIL), MIDZ]);
    put(sheet([0.02, openH, 0.03]), "bright", [PANEL_X + 0.04, 0, MIDZ + sign * (PANEL_W / 2 - RAIL)]);
  }
  // The sheet is stiffened by a bar between each pair of fans.
  for (let i = 1; i < TILES; i++)
    put(sheet([0.06, 0.07, openW]), "frame", [PANEL_X - 0.02, -openH / 2 + (openH / TILES) * i, MIDZ]);

  // ── Lid: a raised frame round the punched top vent, and the front I/O ───

  /** The solid strip of roof ahead of the vent, carrying the front I/O. */
  const FRONT_BAND = 1.35;
  const vent = {
    width: DEPTH - COL * 2 - 0.45 - FRONT_BAND,
    depth: WIDTH - COL * 2 - 0.9,
    x: MIDX + (0.45 - FRONT_BAND) / 2,
  };
  const LIP = 0.3;
  for (const sign of [-1, 1]) {
    put(slab([vent.width + LIP * 2, 0.07, LIP], 0.02), "frame", [
      vent.x,
      ROOF + 0.01,
      MIDZ + (sign * (vent.depth + LIP)) / 2,
    ]);
    put(slab([LIP, 0.07, vent.depth], 0.02), "frame", [vent.x + (sign * (vent.width + LIP)) / 2, ROOF + 0.01, MIDZ]);
  }

  // Front I/O along the top front edge: power button, two ports, audio.
  const u = (mm: number) => mm / 35;
  const IO_X = FRONT - COL - FRONT_BAND / 2;
  put(slab([u(26), u(1.6), u(110)], 0.01), "frame", [IO_X, ROOF + u(0.8), MIDZ]);
  const disc = (radius: number, height: number) => new T.CylinderGeometry(radius, radius, height, 20);
  put(disc(u(8.5), u(1.4)), "bright", [IO_X, ROOF + u(2.3), MIDZ + u(38)]);
  put(disc(u(6.6), u(2.2)), "panel", [IO_X, ROOF + u(2.7), MIDZ + u(38)]);
  put(sheet([u(6.6), u(0.4), u(14.6)]), "plastic", [IO_X, ROOF + u(1.7), MIDZ + u(12)]);
  put(sheet([u(6.6), u(0.4), u(14.6)]), "plastic", [IO_X, ROOF + u(1.7), MIDZ - u(10)]);
  put(sheet([u(3.9), u(0.4), u(9.4)]), "plastic", [IO_X, ROOF + u(1.7), MIDZ - u(28)]);
  put(disc(u(4.5), u(0.9)), "plastic", [IO_X, ROOF + u(1.9), MIDZ - u(44)]);

  return {
    parts,
    /** The whole case, feet included. */
    bounds: {
      min: [REAR, FLOOR - 0.39, RIGHT - 0.1] as Vec3,
      max: [FRONT, ROOF + 0.1, LEFT + 0.1] as Vec3,
    },
    /** The opening in the front panel, in the Y-Z plane, for the punched sheet. */
    front: { x: PANEL_X, y: 0, z: MIDZ, width: openW, height: openH, tiles: TILES },
    /** The top vent, in the X-Z plane. */
    vent: { x: vent.x, y: ROOF + 0.012, z: MIDZ, width: vent.width, depth: vent.depth },
    /** The front columns' outer corners, where the front panel meets a side. */
    frontEdge: {
      left: [FRONT, 0, LEFT] as Vec3,
      right: [FRONT, 0, RIGHT] as Vec3,
      height: HEIGHT,
    },
  };
}
