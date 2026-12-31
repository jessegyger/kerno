/**
 * Loft: a solid through two or more ordered closed profiles.
 *
 * One schema serves the UI, the AI, tests and the timeline edit. `solid.loft` creates the
 * feature; `loftFeatureParams` turns the same input into stored params, so an edit
 * (feature.update) writes exactly what a fresh command would.
 *
 * Sections are sketch profiles (on any plane) or planar faces of a body, in loft order.
 * Ends: Free, Direction (leave/arrive square to the profile), or Tangent (G1: continue the
 * body face the profile was picked from). Closed runs from the last profile back to the first.
 * Transition `ruled` makes straight spans between profiles.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { hideFeatures, insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { BodyMeta, DocumentModel, Expression, FeatureNode } from '../core/document/types';
import { ExprInputSchema, type ExpressionInput, toExpression } from '../core/expressions/parameters';
import { TopoRef, TopoRefSchema } from '../core/naming/topoRef';
import type { LoftEndCondition } from '../kernel/loft';
import { loftOptionProblem } from '../kernel/loft';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { documentLoops, interiorPoint } from '../sketch/loops';
import { findSketch } from '../sketch/model';
import { type ExtrudeProfile, lastSolidBodyId, profilesForExtrude } from './extrude';

export type { LoftEndCondition };
export type LoftOperation = 'new' | 'join' | 'cut' | 'intersect';
export type LoftTransition = 'smooth' | 'ruled';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const EndSchema = z.enum(['free', 'direction', 'tangent']);

const ProfileSectionSchema = z.object({
  kind: z.literal('profile'),
  sketch: z.string(),
  /** Curve ids of the closed loop. Omit on a one-loop sketch, or pass `outline`. */
  lines: z.array(z.string()).optional(),
  sketches: z.array(z.string()).optional(),
  plane: z.enum(['xy', 'xz', 'yz']).optional(),
  placement: z
    .object({ origin: Vec3Schema, x: Vec3Schema, y: Vec3Schema, normal: Vec3Schema })
    .optional(),
  at: z.tuple([z.number(), z.number()]).optional(),
  outline: z.number().int().nonnegative().optional(),
  twist: ExprInputSchema.optional(),
});

const FaceSectionSchema = z.object({
  kind: z.literal('face'),
  body: z.string(),
  face: z.string(),
  origin: Vec3Schema.optional(),
  normal: Vec3Schema.optional(),
  faceRef: TopoRefSchema.optional(),
  twist: ExprInputSchema.optional(),
});

export const LoftSectionSchema = z.discriminatedUnion('kind', [ProfileSectionSchema, FaceSectionSchema]);

export const LoftSchema = z.object({
  sections: z.array(LoftSectionSchema).min(2),
  start: EndSchema.optional(),
  end: EndSchema.optional(),
  closed: z.boolean().optional(),
  transition: z.enum(['smooth', 'ruled']).optional(),
  operation: z.enum(['new', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
});

export type LoftProfileSection = ExtrudeProfile & { kind: 'profile'; twist?: Expression };
export interface LoftFaceSection {
  kind: 'face';
  body: string;
  face: string;
  origin?: [number, number, number];
  normal?: [number, number, number];
  twist?: Expression;
}
export type LoftStoredSection = LoftProfileSection | LoftFaceSection;

export type LoftSectionInput =
  | {
      kind: 'profile';
      sketch: string;
      lines?: string[];
      sketches?: string[];
      plane?: PlaneId;
      placement?: SketchPlacement | null;
      at?: [number, number];
      outline?: number;
      twist?: ExpressionInput;
    }
  | (Omit<LoftFaceSection, 'twist'> & { faceRef?: TopoRef; twist?: ExpressionInput });

export interface LoftInput {
  sections: LoftSectionInput[];
  start?: LoftEndCondition;
  end?: LoftEndCondition;
  closed?: boolean;
  transition?: LoftTransition;
  operation?: LoftOperation;
  body?: string;
}

/** refs key for the face section at this index. */
export function loftSectionRefKey(index: number): string {
  return `section${index}`;
}

/** Sketch ids a loft consumes. They are hidden once the loft is reached. */
export function loftSketchIds(sections: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const raw of sections) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as { kind?: unknown; sketch?: unknown; sketches?: unknown };
    if (row.kind !== 'profile') continue;
    if (Array.isArray(row.sketches) && row.sketches.length > 0) {
      for (const id of row.sketches) if (typeof id === 'string' && id) ids.push(id);
    } else if (typeof row.sketch === 'string' && row.sketch) {
      ids.push(row.sketch);
    }
  }
  return [...new Set(ids)];
}

/** Read stored sections back, tolerating older or hand-written params. */
export function storedLoftSections(feature: FeatureNode): LoftStoredSection[] {
  const raw = Array.isArray(feature.params.sections) ? feature.params.sections : [];
  const out: LoftStoredSection[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.kind === 'face' && typeof row.body === 'string' && typeof row.face === 'string') {
      out.push({
        kind: 'face',
        body: row.body,
        face: row.face,
        ...(Array.isArray(row.origin) ? { origin: row.origin as [number, number, number] } : {}),
        ...(Array.isArray(row.normal) ? { normal: row.normal as [number, number, number] } : {}),
        ...(row.twist !== undefined ? { twist: toExpression(row.twist as ExpressionInput, 'angle') } : {}),
      });
      continue;
    }
    if (row.kind === 'profile' && typeof row.sketch === 'string') {
      out.push({
        kind: 'profile',
        sketch: row.sketch,
        lines: Array.isArray(row.lines) ? row.lines.map(String) : [],
        ...(Array.isArray(row.sketches) ? { sketches: row.sketches.map(String) } : {}),
        ...(row.plane === 'xy' || row.plane === 'xz' || row.plane === 'yz' ? { plane: row.plane } : {}),
        ...(row.placement && typeof row.placement === 'object'
          ? { placement: row.placement as SketchPlacement }
          : {}),
        ...(Array.isArray(row.at) && row.at.length >= 2
          ? { at: [Number(row.at[0]), Number(row.at[1])] as [number, number] }
          : {}),
        ...(row.twist !== undefined ? { twist: toExpression(row.twist as ExpressionInput, 'angle') } : {}),
      });
    }
  }
  return out;
}

function asEnd(value: unknown): LoftEndCondition {
  return value === 'direction' || value === 'tangent' ? value : 'free';
}

/** Problems a person can fix before the kernel runs. Returns a sentence or null. */
export function loftInputProblem(input: Pick<LoftInput, 'sections' | 'start' | 'end' | 'closed' | 'transition'>): string | null {
  const start = asEnd(input.start);
  const end = asEnd(input.end);
  const option = loftOptionProblem(input.sections.length, {
    start,
    end,
    closed: !!input.closed,
    ruled: input.transition === 'ruled',
  });
  if (option) return option;
  const first = input.sections[0];
  const last = input.sections[input.sections.length - 1];
  if (start === 'tangent' && first?.kind !== 'face') {
    return 'Start: Tangent needs the first profile to be a body face, so there is a face to continue.';
  }
  if (end === 'tangent' && last?.kind !== 'face') {
    return 'End: Tangent needs the last profile to be a body face, so there is a face to continue.';
  }
  return null;
}

/** A sketch named with no curves: its one closed region. Several regions need a choice. */
function onlyRegionOf(doc: DocumentModel, sketchRef: string, index: number): ExtrudeProfile[] {
  const found = findSketch(doc, sketchRef);
  if (!found) throw new Error(`Profile ${index + 1}: no sketch named '${sketchRef}'.`);
  const loops = documentLoops(doc, true).filter((loop) => loop.sketchId === found.sketch.id);
  if (loops.length === 0) throw new Error(`Profile ${index + 1}: sketch '${found.sketch.name}' has no closed region.`);
  if (loops.length > 1) {
    throw new Error(
      `Profile ${index + 1}: sketch '${found.sketch.name}' has ${loops.length} regions. Pass lines for the one to loft.`,
    );
  }
  const loop = loops[0];
  return [
    {
      sketch: loop.sketchId,
      lines: [...loop.lineIds],
      ...(loop.sketchIds.length > 1 ? { sketches: [...loop.sketchIds] } : {}),
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
      at: interiorPoint(loop),
    },
  ];
}

/**
 * Stored params and refs for a loft. Profiles are expanded to their loop curves here,
 * so regen never guesses which loop of a sketch was meant.
 */
export function loftFeatureParams(
  doc: DocumentModel,
  input: LoftInput,
  existingBody?: string,
): { params: Record<string, unknown>; refs: FeatureNode['refs']; body: string; operation: LoftOperation } {
  const problem = loftInputProblem(input);
  if (problem) throw new Error(problem);

  const refs: FeatureNode['refs'] = {};
  const sections: LoftStoredSection[] = input.sections.map((section, index) => {
    if (section.kind === 'face') {
      if (section.faceRef) refs[loftSectionRefKey(index)] = section.faceRef;
      return {
        kind: 'face',
        body: section.body,
        face: section.face,
        ...(section.origin ? { origin: section.origin } : {}),
        ...(section.normal ? { normal: section.normal } : {}),
        ...(section.twist !== undefined ? { twist: toExpression(section.twist, 'angle') } : {}),
      };
    }
    const { kind: _kind, twist, ...profileInput } = section;
    const expanded = section.lines?.length || section.outline !== undefined
      ? profilesForExtrude(doc, [profileInput])
      : onlyRegionOf(doc, section.sketch, index);
    if (expanded.length !== 1) {
      throw new Error(
        `Profile ${index + 1} on '${section.sketch}' is ${expanded.length} loops. Pick one region, or pass lines or outline.`,
      );
    }
    const profile = expanded[0];
    return {
      kind: 'profile',
      sketch: profile.sketch,
      lines: [...profile.lines],
      ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
      ...(profile.plane ? { plane: profile.plane } : {}),
      ...(profile.placement ? { placement: profile.placement } : {}),
      ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
      ...(twist !== undefined ? { twist: toExpression(twist, 'angle') } : {}),
    };
  });

  const faceBody = sections.find((s): s is LoftFaceSection => s.kind === 'face')?.body;
  const operation: LoftOperation = input.operation ?? (faceBody ? 'join' : 'new');
  const existing = lastSolidBodyId(doc);
  if ((operation === 'cut' || operation === 'intersect') && !existing && !input.body && !faceBody) {
    throw new Error(`${operation === 'cut' ? 'Cut' : 'Intersect'} needs a body.`);
  }
  const body =
    input.body ||
    (operation === 'new'
      ? existingBody || mintId('body_')
      : faceBody || existing || existingBody || mintId('body_'));

  return {
    params: {
      sections,
      start: asEnd(input.start),
      end: asEnd(input.end),
      closed: !!input.closed,
      transition: input.transition === 'ruled' ? 'ruled' : 'smooth',
      operation,
      body,
    },
    refs,
    body,
    operation,
  };
}

/** End conditions allowed for a given first/last section under the current Closed / Transition mode. */
export function loftEndChoices(
  section: { kind: string } | undefined,
  closed: boolean,
  transition: LoftTransition,
): LoftEndCondition[] {
  if (closed || transition === 'ruled') return ['free'];
  if (section?.kind === 'face') return ['free', 'direction', 'tangent'];
  return ['free', 'direction'];
}

function withBody(doc: DocumentModel, id: string): Record<string, BodyMeta> {
  if (doc.bodies[id]) return doc.bodies;
  return {
    ...doc.bodies,
    [id]: { id, name: nextDisplayName(doc, 'body', 'Body'), color: '#ded8ce', visible: true, opacity: 1 },
  };
}

globalCommandRegistry.register({
  type: 'solid.loft',
  version: 1,
  description:
    'Lofts a solid through two or more closed profiles in order. Each section is {kind:"profile", sketch, lines?} (a closed sketch loop on any plane; lines can be omitted for a one-loop sketch) or {kind:"face", body, face} (a flat body face). start and end are free, direction (leave square to the profile) or tangent (continue the body face the profile came from; face sections only). closed:true runs back to the first profile (3+ profiles, free ends). transition is smooth or ruled. operation is new, join, cut, or intersect.',
  schema: LoftSchema,
  execute: (doc, params) => {
    const input = params as unknown as LoftInput;
    const { params: stored, refs, body, operation } = loftFeatureParams(doc, input);
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.loft',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.loft', 'Loft'),
      suppressed: false,
      params: stored,
      refs,
      status: 'ok',
      outputs: { bodies: [body] },
    };
    const hidden = hideFeatures(doc, new Set(loftSketchIds(stored.sections as unknown[])));
    const bodies = operation === 'cut' || operation === 'intersect' ? hidden.bodies : withBody(hidden, body);
    return insertFeature({ ...hidden, bodies }, feat);
  },
});
