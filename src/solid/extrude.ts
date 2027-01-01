/**
 * Extrude command. The bar and a machine call send the same object.
 * Distance is a signed length: negative goes opposite the plane normal.
 */
import { z } from 'zod';
import { BodyMeta, DocumentModel, FeatureNode } from '../core/document/types';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { TopoRef, TopoRefSchema } from '../core/naming/topoRef';
import { hideFeatures, insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { findSketch } from '../sketch/model';
import { readLineLoops } from '../sketch/outlineProfile';
import { playheadLimit } from '../sketch/visibility';
import { documentLoops, loopLineKey, loopNestingDepths, outlineProfileRef, pointInRegion, SketchLoop } from '../sketch/loops';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { ExtrudeOperation, ExtrudeSpan } from './span';

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

const PlacementSchema = z.object({
  origin: Vec3,
  x: Vec3,
  y: Vec3,
  normal: Vec3,
});

const ProfileSchema = z.object({
  sketch: z.string(),
  /**
   * Line ids of a profile drawn with sketch entities.
   * Omit them for an outline sketch: each outline loop is already a profile.
   */
  lines: z.array(z.string()).optional(),
  /** Which outline loop to extrude. Omit to use every outline loop on the sketch. */
  outline: z.number().int().nonnegative().optional(),
  sketches: z.array(z.string()).optional(),
  plane: z.enum(['xy', 'xz', 'yz']).optional(),
  placement: PlacementSchema.optional(),
  /** A point in the region that was selected, when several regions share these lines. */
  at: z.tuple([z.number(), z.number()]).optional(),
});

const FaceSchema = z.object({
  body: z.string(),
  face: z.string(),
  /** Centroid captured at the click. Unnamed faces are found from here. */
  at: Vec3.optional(),
});

const ExtrudeSchema = z
  .object({
    profiles: z.array(ProfileSchema).optional(),
    face: FaceSchema.optional(),
    /** Every face in one pull. Each moves along its own outward normal. */
    faces: z.array(FaceSchema).min(1).optional(),
    faceRef: TopoRefSchema.optional(),
    faceRefs: z.array(TopoRefSchema).optional(),
    /** Optional snap target face ("To Object" extent): keeps extrude flush with this face across upstream edits. */
    toFace: FaceSchema.optional(),
    toFaceRef: TopoRefSchema.optional(),
    distance: ExprInputSchema,
    distance2: ExprInputSchema.optional(),
    /** Optional start-plane offset along the sketch normal (mm) for Offset / From Object starts. */
    startOffset: z.number().optional(),
    /** Optional taper angle in degrees (negative narrows inward, positive flares outward). */
    taper: ExprInputSchema.optional(),
    /** Optional opposite-side taper angle for Two Sides extrude. */
    taper2: ExprInputSchema.optional(),
    span: z.enum(['one', 'symmetric', 'two']),
    operation: z.enum(['join', 'cut', 'new']),
    /** For face operations: 'offset' (Push/Pull, default) extends adjacent walls; 'slide' moves an opposing thin-wall pair together; 'extrude' pulls straight along the face normal. */
    faceMode: z.enum(['offset', 'extrude', 'slide']).optional(),
    body: z.string().optional(),
    /** Cut only these named bodies when multiple targets are explicitly specified (e.g. Fusion Objects to Cut). */
    bodies: z.array(z.string()).optional(),
    /** Cut only this body. Fusion imports cut the body they name, nothing else. */
    onlyBody: z.boolean().optional(),
    /** Optional mesh representation ('mesh' bypasses SMLib B-Rep via manifold-3d). */
    representation: z.enum(['brep', 'mesh']).optional(),
    id: z.string().optional(),
    name: z.string().optional(),
  })
  .refine((value) => (value.profiles && value.profiles.length > 0) || !!value.face || (value.faces && value.faces.length > 0), {
    message: 'Extrude needs a closed profile or a face.',
  });

export interface ExtrudeProfile {
  sketch: string;
  lines: string[];
  sketches?: string[];
  /** Frame of the sketch this profile was picked on. Regen reads the polygon from that sketch. */
  plane?: PlaneId;
  placement?: SketchPlacement | null;
  /** Plane coordinates of a point inside the region that was selected. */
  at?: [number, number];
}

/** What a tool may send. An outline sketch omits line ids and names a loop instead. */
export interface ExtrudeProfileInput extends Omit<ExtrudeProfile, 'lines'> {
  lines?: string[];
  /** Outline loop index. Omit to extrude every outline loop. */
  outline?: number;
}

function sketchSolidProfiles(
  doc: DocumentModel,
  sketchId: string,
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
  profile: ExtrudeProfileInput,
): ExtrudeProfile[] {
  const subset: DocumentModel = {
    ...doc,
    features: doc.features.filter((feature) => feature.type !== 'sketch' || feature.id === sketchId),
  };
  const loops = documentLoops(subset, true).filter((loop) => loop.sketchId === sketchId && loop.lineIds.length > 0);
  if (loops.length === 0) return [];
  const depths = loopNestingDepths(loops);
  const kept = loops.filter((_, idx) => depths[idx]! % 2 === 0);
  const chosen = kept.length > 0 ? kept : loops;
  return chosen.map((loop) => ({
    sketch: sketchId,
    lines: [...loop.lineIds],
    plane: profile.plane ?? loop.plane ?? plane,
    ...(profile.placement || loop.placement || placement
      ? { placement: profile.placement ?? loop.placement ?? placement }
      : {}),
    ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
    ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
  }));
}

/**
 * Expands sketch profiles without explicit line ids.
 * When `outline` is omitted, uses even-odd nesting so inner hole loops are subtracted
 * from their enclosing outer loop rather than extruded solid as plugs.
 */
export function profilesForExtrude(doc: DocumentModel, profiles: ExtrudeProfileInput[]): ExtrudeProfile[] {
  const expanded: ExtrudeProfile[] = [];
  for (const profile of profiles) {
    if (profile.lines && profile.lines.length > 0) {
      expanded.push({ ...profile, lines: profile.lines });
      continue;
    }
    const found = profile.sketch ? findSketch(doc, profile.sketch) : null;
    if (!found) throw new Error(`No sketch named '${profile.sketch}'.`);
    const lineLoops = readLineLoops(found.feature.params.lineLoops);
    if (profile.outline !== undefined) {
      if (lineLoops.length > 0) {
        const lines = lineLoops[profile.outline];
        if (!lines) {
          throw new Error(`Profile loop ${profile.outline} on '${found.sketch.name}' is not a closed profile.`);
        }
        expanded.push({
          sketch: found.sketch.id,
          lines: [...lines],
          plane: profile.plane ?? found.sketch.plane,
          ...(profile.placement || found.sketch.placement
            ? { placement: profile.placement ?? found.sketch.placement }
            : {}),
          ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
          ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
        });
        continue;
      }
      const loop = found.sketch.outline[profile.outline];
      if (!loop || loop.length < 3) {
        throw new Error(`Outline loop ${profile.outline} on '${found.sketch.name}' is not a closed profile.`);
      }
      const resolved = outlineProfileRef(
        found.sketch.id,
        profile.outline,
        loop.length,
        profile.plane ?? found.sketch.plane,
        profile.placement ?? found.sketch.placement,
      );
      expanded.push({
        ...resolved,
        ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
        ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
      });
      continue;
    }

    // No explicit `lines` or `outline`: resolve closed regions on this sketch and keep even-depth
    // regions (outer contours + islands inside holes) so nested inner holes stay hollow.
    const solidProfiles = sketchSolidProfiles(doc, found.sketch.id, found.sketch.plane, found.sketch.placement, profile);
    if (solidProfiles.length > 0) {
      expanded.push(...solidProfiles);
      continue;
    }

    throw new Error(
      `Sketch '${found.sketch.name}' has no closed profile. Pass line ids, or an outline loop.`,
    );
  }
  return expanded;
}

/** Every closed region that uses this profile's lines. A circle cut by a face edge is more than one. */
export function regionsForProfile(doc: DocumentModel, profile: ExtrudeProfile): SketchLoop[] {
  const found = profile.sketch ? findSketch(doc, profile.sketch) : null;
  const sketchId = found?.sketch.id ?? profile.sketch;
  const named = new Set<string>();
  if (sketchId) named.add(sketchId);
  for (const id of profile.sketches ?? []) {
    const item = findSketch(doc, id);
    const resolved = item?.sketch.id ?? id;
    if (resolved) named.add(resolved);
  }
  const subset: DocumentModel = {
    ...doc,
    features: doc.features.filter((feature) => feature.type !== 'sketch' || named.has(feature.id)),
  };
  const want = loopLineKey(profile.lines);
  const allLoops = documentLoops(subset, true);
  const matches = allLoops.filter(
    (item) => loopLineKey(item.lineIds) === want,
  );
  const lines = profile.lines;
  if (matches.length > 0 || lines.length === 0) return matches;

  // Allow specifying a hollow region by passing both its outer boundary ids AND its inner hole
  // boundary ids together in one profile (e.g. `lines: ['cir_outer', 'cir_inner']` for a ring).
  const depths = loopNestingDepths(allLoops);
  const hollowMatches = allLoops.filter((item, idx) => {
    if (item.holes.length === 0) return false;
    const combined = new Set<string>(item.lineIds);
    for (const hid of item.holeLineIds ?? []) {
      if (hid) combined.add(hid);
    }
    for (let j = 0; j < allLoops.length; j += 1) {
      if (j === idx || depths[j] !== depths[idx]! + 1) continue;
      const child = allLoops[j]!;
      if (child.uv.length >= 3 && child.uv.every((p) => pointInRegion(p, { uv: item.uv, holes: [] }))) {
        for (const id of child.lineIds) combined.add(id);
      }
    }
    return loopLineKey([...combined]) === want;
  });
  if (hollowMatches.length > 0) return hollowMatches;

  // When an upstream edit changes the tessellation vertex count or starting vertex of a hosted
  // face outline, every outline edge still carries `face:<sketchId>:<loopIndex>:*`.
  const facePrefixOf = (id: string): string | null => {
    const m = id.match(/^face:([^:]+):(\d+):/);
    return m ? `face:${m[1]}:${m[2]}:` : null;
  };
  const outlinePrefixes = new Set<string>();
  const sketchLines: string[] = [];
  for (const id of lines) {
    const prefix = facePrefixOf(id);
    if (prefix) outlinePrefixes.add(prefix);
    else sketchLines.push(id);
  }
  if (outlinePrefixes.size > 0) {
    if (sketchLines.length === 0 && outlinePrefixes.size === 1) {
      const [prefix] = outlinePrefixes;
      const prefixMatches = allLoops.filter(
        (item) => item.lineIds.length > 0 && item.lineIds.every((id) => id.startsWith(prefix)),
      );
      if (prefixMatches.length > 0) return prefixMatches;
    } else if (sketchLines.length > 0) {
      const wantSketchKey = loopLineKey(sketchLines);
      const mixedExact = allLoops.filter((item) => {
        const itemSketch: string[] = [];
        let hasWantedOutline = false;
        for (const id of item.lineIds) {
          const p = facePrefixOf(id);
          if (p) {
            if (outlinePrefixes.has(p)) hasWantedOutline = true;
          } else {
            itemSketch.push(id);
          }
        }
        return hasWantedOutline && loopLineKey(itemSketch) === wantSketchKey;
      });
      if (mixedExact.length > 0) return mixedExact;
      const mixedSuperset = allLoops.filter(
        (item) =>
          sketchLines.every((id) => item.lineIds.includes(id)) &&
          item.lineIds.some((id) => {
            const p = facePrefixOf(id);
            return p !== null && outlinePrefixes.has(p);
          }),
      );
      if (mixedSuperset.length > 0) return mixedSuperset;

      // When a sketch profile clipped by a host face outline widens past the outline
      // (e.g. a rectangle overlapping a cylinder top widens so some edges move outside
      // the circle), the interior region still bounded by the outline loses those sketch
      // edges (becoming a subset of `sketchLines`, or the bare outline disk itself when
      // all sketch edges clear it). Only activate when every original sketch line is
      // still part of a closed loop so genuinely opened/deleted profiles still fail.
      const allSketchLinesInLoops = sketchLines.every((id) =>
        allLoops.some((item) => item.lineIds.includes(id)),
      );
      const sketchLineSet = new Set(sketchLines);
      const enclosingSketchLoops = allSketchLinesInLoops
        ? allLoops.filter(
            (item) => item.holes.length > 0 && sketchLines.every((id) => item.lineIds.includes(id)),
          )
        : [];
      const mixedSubset = allSketchLinesInLoops
        ? allLoops.filter((item) => {
            let hasWantedOutline = false;
            let sketchCount = 0;
            for (const id of item.lineIds) {
              const p = facePrefixOf(id);
              if (p) {
                if (outlinePrefixes.has(p)) hasWantedOutline = true;
              } else if (!sketchLineSet.has(id)) {
                return false;
              } else {
                sketchCount += 1;
              }
            }
            if (!hasWantedOutline) return false;
            if (sketchCount > 0) return true;
            // Pure-outline inner loop (e.g. cylinder top now wholly inside widened rectangle):
            // only match when it has no holes and sits strictly inside an enclosing sketch loop.
            if (item.holes.length > 0 || item.uv.length < 3) return false;
            return (
              Boolean(profile.at && pointInRegion(profile.at, item)) &&
              enclosingSketchLoops.some((outer) =>
                pointInRegion(item.uv[0]!, { uv: outer.uv, holes: [] }),
              )
            );
          })
        : [];
      if (profile.at && mixedSubset.length > 0) {
        const containing = mixedSubset.filter((item) => pointInRegion(profile.at!, item));
        if (containing.length > 0) return containing;
      }

      // If a sketch profile was previously clipped by a host face outline (e.g. a star spike
      // intersecting a cutout edge) and was moved/scaled clear of that outline, match the clean
      // sketch-only loop formed by those same sketch curves.
      const sketchOnlyExact = allLoops.filter((item) => loopLineKey(item.lineIds) === wantSketchKey);
      if (sketchOnlyExact.length > 0) return sketchOnlyExact;
      if (sketchLines.length >= 2) {
        const sketchOnlySuperset = allLoops.filter((item) =>
          sketchLines.every((id) => item.lineIds.includes(id)),
        );
        if (sketchOnlySuperset.length > 0) return sketchOnlySuperset;
      }
      if (mixedSubset.length > 0) return mixedSubset;
    }
  }

  // If a nested hole (e.g. a circle) was dragged across an outer boundary edge,
  // the outer region's boundary now includes that crossing curve too. Match any region
  // on this sketch whose boundary still contains all of the original profile's lines.
  if (lines.length > 1) {
    const superset = allLoops.filter(
      (item) => lines.every((id) => item.lineIds.includes(id)),
    );
    if (superset.length > 0) return superset;
  }

  // If another curve in the same sketch now crosses this profile (e.g. a circle dragged
  // halfway across a rectangle edge for a cut extrude), isolate the profile's own curves
  // so the original closed loop (e.g. the full circle) still resolves cleanly.
  const wantSet = new Set(lines);
  const usesOutline = lines.some((id) => id.startsWith('face:'));
  const isolated: DocumentModel = {
    ...subset,
    features: subset.features.map((feature) => {
      if (feature.type !== 'sketch' || feature.id !== sketchId) return feature;
      const params = feature.params as Record<string, unknown>;
      const filterIds = (arr: unknown) =>
        Array.isArray(arr)
          ? arr.filter((item) => item && typeof item === 'object' && wantSet.has((item as { id?: string }).id ?? ''))
          : arr;
      return {
        ...feature,
        params: {
          ...params,
          lines: filterIds(params.lines),
          circles: filterIds(params.circles),
          arcs: filterIds(params.arcs),
          splines: filterIds(params.splines),
          ...(!usesOutline ? { outline: [], outlineCurves: [], outlineState: undefined } : {}),
        },
      };
    }),
  };
  return documentLoops(isolated, true).filter(
    (item) => loopLineKey(item.lineIds) === want,
  );
}

export function loopGeometryDedupKey(loop: SketchLoop): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let cx = 0;
  let cy = 0;
  for (const [x, y] of loop.uv) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    cx += x;
    cy += y;
  }
  const n = Math.max(1, loop.uv.length);
  const q = (v: number) => Math.round(v * 1e3);
  const place = loop.placement
    ? `${loop.placement.origin.map(q).join(',')}|${loop.placement.normal.map(q).join(',')}`
    : '';
  return `${loop.plane}|${place}|${loop.key}|${loop.uv.length}|${loop.holes.length}|${q(minX)},${q(minY)},${q(maxX)},${q(maxY)}|${q(cx / n)},${q(cy / n)}`;
}

/** The polygon is rebuilt from the sketches this profile names, including an outline loop. */
export function loopsForProfiles(doc: DocumentModel, profiles: ExtrudeProfileInput[]): SketchLoop[] {
  const seenOutline = new Set<string>();
  const out: SketchLoop[] = [];
  for (const profile of profilesForExtrude(doc, profiles)) {
    const picked = chooseProfileRegion(regionsForProfile(doc, profile), profile.at);
    if (profile.lines.some((id) => id.startsWith('face:'))) {
      const dedup = loopGeometryDedupKey(picked);
      if (seenOutline.has(dedup)) continue;
      seenOutline.add(dedup);
    }
    out.push(picked);
  }
  return out;
}

/**
 * The region the pointer was in. Several regions can share one circle and the face edges that cut it.
 * Without a stored point, the larger region is the circle's interior.
 */
export function chooseProfileRegion(matches: SketchLoop[], at?: [number, number] | null): SketchLoop {
  if (matches.length === 0) throw new Error('A selected profile is no longer a closed loop.');
  if (at && Number.isFinite(at[0]) && Number.isFinite(at[1])) {
    const inside = matches.filter((item) => pointInRegion(at, item));
    if (inside.length > 0) return smallestRegion(inside);
  }
  return matches.reduce((best, item) => (polygonArea(item.uv) > polygonArea(best.uv) ? item : best));
}

function smallestRegion(matches: SketchLoop[]): SketchLoop {
  return matches.reduce((best, item) => (polygonArea(item.uv) < polygonArea(best.uv) ? item : best));
}

function polygonArea(uv: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < uv.length; i++) {
    const p = uv[i];
    const q = uv[(i + 1) % uv.length];
    twice += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(twice) * 0.5;
}

function intentProfile(profile: ExtrudeProfile): ExtrudeProfile {
  return {
    sketch: profile.sketch,
    lines: [...profile.lines],
    ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
    ...(profile.plane ? { plane: profile.plane } : {}),
    ...(profile.placement ? { placement: profile.placement } : {}),
    ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
  };
}

export function lastSolidBodyId(doc: DocumentModel): string | null {
  let body: string | null = null;
  const limit = playheadLimit(doc);
  for (let i = 0; i < limit; i++) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed) continue;
    if (feature.type === 'solid.box') {
      if (feature.params.corner === undefined && feature.params.plane === undefined) {
        body = 'body_main';
      } else if (typeof feature.params.body === 'string' && feature.params.body) {
        body = feature.params.body;
      } else if (!feature.params.operation || feature.params.operation === 'new_body') {
        body = `body_${feature.id}`;
      }
    } else if (
      feature.type === 'solid.cylinder' ||
      feature.type === 'solid.sphere' ||
      feature.type === 'solid.torus' ||
      feature.type === 'solid.pipe' ||
      feature.type === 'solid.coil' ||
      feature.type === 'solid.sweep' ||
      feature.type === 'plugin.feature'
    ) {
      const op =
        feature.type === 'plugin.feature' && feature.params.values && typeof feature.params.values === 'object'
          ? (feature.params.values as Record<string, unknown>).operation
          : feature.params.operation;
      if (typeof feature.params.body === 'string' && feature.params.body) {
        body = feature.params.body;
      } else if (!op || op === 'new_body') {
        body = `body_${feature.id}`;
      }
    } else if (
      (feature.type === 'solid.extrude' ||
        feature.type === 'solid.revolve' ||
        feature.type === 'solid.loft' ||
        feature.type === 'solid.import') &&
      typeof feature.params.body === 'string'
    ) {
      body = feature.params.body;
    }
  }
  return body;
}

export function inferredProfileTargetBodyId(
  doc: DocumentModel,
  profiles: readonly Pick<ExtrudeProfile, 'sketch' | 'sketches'>[],
  toFace?: { body?: string } | null,
): string | null {
  const limit = playheadLimit(doc);
  const liveBodies = new Set<string>();
  const sketchById = new Map<string, FeatureNode>();
  for (let i = 0; i < limit; i++) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed) continue;
    if (feature.type === 'sketch') {
      sketchById.set(feature.id, feature);
      continue;
    }
    if (feature.type === 'solid.box') {
      if (feature.params.corner === undefined && feature.params.plane === undefined) {
        liveBodies.add('body_main');
      } else if (typeof feature.params.body === 'string' && feature.params.body) {
        liveBodies.add(feature.params.body);
      } else if (!feature.params.operation || feature.params.operation === 'new_body') {
        liveBodies.add(`body_${feature.id}`);
      }
    } else if (
      feature.type === 'solid.cylinder' ||
      feature.type === 'solid.sphere' ||
      feature.type === 'solid.torus' ||
      feature.type === 'solid.pipe' ||
      feature.type === 'solid.coil' ||
      feature.type === 'solid.sweep' ||
      feature.type === 'plugin.feature'
    ) {
      const op =
        feature.type === 'plugin.feature' && feature.params.values && typeof feature.params.values === 'object'
          ? (feature.params.values as Record<string, unknown>).operation
          : feature.params.operation;
      if (typeof feature.params.body === 'string' && feature.params.body) {
        liveBodies.add(feature.params.body);
      } else if (!op || op === 'new_body') {
        liveBodies.add(`body_${feature.id}`);
      }
    } else if (
      (feature.type === 'solid.extrude' ||
        feature.type === 'solid.revolve' ||
        feature.type === 'solid.loft' ||
        feature.type === 'solid.import') &&
      typeof feature.params.body === 'string'
    ) {
      liveBodies.add(feature.params.body);
    }
    if (Array.isArray(feature.outputs?.bodies)) {
      for (const id of feature.outputs.bodies) {
        if (typeof id === 'string' && id) liveBodies.add(id);
      }
    }
  }
  for (const profile of profiles) {
    const sketchIds = profile.sketches?.length ? profile.sketches : [profile.sketch];
    for (const skId of sketchIds) {
      const sk = sketchById.get(skId);
      if (!sk) continue;
      const hostRef = sk.refs?.host;
      const hostBody =
        hostRef && !Array.isArray(hostRef) && hostRef.kind === 'topo'
          ? hostRef.body
          : typeof (sk.params.hostFace as { body?: unknown } | undefined)?.body === 'string'
            ? ((sk.params.hostFace as { body: string }).body)
            : null;
      if (hostBody && liveBodies.has(hostBody)) return hostBody;
    }
  }
  if (typeof toFace?.body === 'string' && toFace.body && liveBodies.has(toFace.body)) {
    return toFace.body;
  }
  return lastSolidBodyId(doc);
}

function withBody(doc: DocumentModel, id: string): Record<string, BodyMeta> {
  if (doc.bodies[id]) return doc.bodies;
  return {
    ...doc.bodies,
    [id]: { id, name: nextDisplayName(doc, 'body', 'Body'), color: '#ded8ce', visible: true, opacity: 1 },
  };
}

globalCommandRegistry.register({
  type: 'solid.extrude',
  version: 1,
  description:
    'Extrudes closed sketch profiles, or pulls one or more faces. Omit lines to automatically extrude the sketch’s outer closed regions with any nested inner loops subtracted as holes (ideal for rings, tubes, hollow letters, and plates with holes). An outline loop is a profile: pass outline as a loop index to extrude one specific loop, or omit it to extrude outer regions with holes subtracted. Never pass an inner hole loop as a second separate profile unless you intentionally want to fill the hole solid. A rectangle profile has two driving dimensions, width and height. distance is the driving dimension of this extrude, not a sketch dimension. distance accepts "20", "20 mm", or {expr, unit}. span one follows the sketch normal in the positive-distance direction only: XY is +Z, XZ is -Y, YZ is +X. Negative distance goes the opposite way. symmetric goes both ways. two uses distance and distance2. The result states which way span one goes. operation is join, cut, or new. A profile extrude hides its sketches. Side faces are named side.posX (+X), side.negX, side.posY, side.negY, side.posZ, and side.negZ.',
  schema: ExtrudeSchema,
  execute: (doc, params) => {
    const listed = (params.faces as { body: string; face: string; at?: [number, number, number] }[] | undefined) ?? [];
    const single = params.face as { body: string; face: string; at?: [number, number, number] } | undefined;
    const faceList = listed.length > 0 ? listed : single ? [single] : [];
    const faceRef = params.faceRef as TopoRef | undefined;
    const faceRefs = (params.faceRefs as TopoRef[] | undefined) ?? [];
    const listedProfiles = (params.profiles as ExtrudeProfileInput[] | undefined) ?? [];
    const profiles: ExtrudeProfile[] = listedProfiles.length > 0 ? profilesForExtrude(doc, listedProfiles) : [];
    if (faceList.length === 0) loopsForProfiles(doc, profiles);
    const operation = params.operation as ExtrudeOperation;
    const span = params.span as ExtrudeSpan;
    const toFace = params.toFace as { body: string; face: string; at?: [number, number, number] } | undefined;
    const existing = inferredProfileTargetBodyId(doc, profiles, toFace);
    if (faceList.length === 0 && operation === 'cut' && !existing && !params.body) throw new Error('Cut needs a body.');
    const minted = mintId('body_');
    const faceMode =
      params.faceMode === 'extrude'
        ? 'extrude'
        : params.faceMode === 'slide'
          ? 'slide'
          : 'offset';
    const body = faceList.length
      ? faceMode === 'extrude' && operation === 'new'
        ? params.body || minted
        : faceList[0].body
      : params.body || (operation === 'new' ? minted : existing || minted);
    if (faceList.length === 0 && operation === 'cut' && !existing && !doc.bodies[body] && body !== 'body_main') {
      throw new Error('Cut needs a body.');
    }
    const bodyIds =
      faceList.length && !(faceMode === 'extrude' && operation === 'new')
        ? [...new Set(faceList.map((item) => item.body))]
        : [body];
    const storedFaces = faceList.map((item) => ({
      body: item.body,
      face: item.face,
      ...(item.at ? { at: item.at } : {}),
    }));
    const toFaceRef = params.toFaceRef as TopoRef | undefined;
    const refs: FeatureNode['refs'] =
      storedFaces.length > 1 && faceRefs.length === storedFaces.length
        ? { face: faceRefs[0], faces: faceRefs }
        : faceRef
          ? { face: faceRef }
          : {};
    if (toFaceRef && span === 'one') {
      refs.toFace = toFaceRef;
    }
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.extrude',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.extrude', 'Extrude'),
      suppressed: false,
      params: {
        ...(profiles.length ? { profiles: profiles.map(intentProfile) } : {}),
        ...(storedFaces.length === 1 ? { face: storedFaces[0] } : {}),
        ...(storedFaces.length > 1 ? { face: storedFaces[0], faces: storedFaces } : {}),
        ...(toFace && span === 'one' ? { toFace: { body: toFace.body, face: toFace.face, ...(toFace.at ? { at: toFace.at } : {}) } } : {}),
        distance: toExpression(params.distance, 'length'),
        distance2: toExpression(params.distance2 || '0', 'length'),
        ...(typeof params.startOffset === 'number' && Number.isFinite(params.startOffset) && Math.abs(params.startOffset) > 1e-4
          ? { startOffset: params.startOffset }
          : {}),
        ...(params.taper !== undefined ? { taper: toExpression(params.taper, 'angle') } : {}),
        ...(params.taper2 !== undefined ? { taper2: toExpression(params.taper2, 'angle') } : {}),
        span,
        operation,
        ...(faceMode !== 'offset' ? { faceMode } : {}),
        body,
        ...(params.bodies && params.bodies.length > 0 ? { bodies: params.bodies } : {}),
        ...(params.onlyBody ? { onlyBody: true } : {}),
        ...(faceList.length === 0 && params.representation === 'mesh' ? { representation: 'mesh' } : {}),
      },
      refs,
      status: 'ok',
      outputs: { bodies: bodyIds },
    };
    const hide = new Set(profiles.flatMap((profile) => (profile.sketches?.length ? profile.sketches : [profile.sketch])));
    const hidden = hideFeatures(doc, hide);
    let bodies = hidden.bodies;
    for (const id of bodyIds) bodies = withBody({ ...hidden, bodies }, id);
    return insertFeature({ ...hidden, bodies }, feat);
  },
});
