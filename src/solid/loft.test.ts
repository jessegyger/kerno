import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './loft';
import '../plugins/registry';
import { useDocumentStore } from '../core/commands/store';
import { globalCommandRegistry } from '../core/commands/registry';
import { useSelectionStore } from '../session/selection';
import { useToolCoordinator } from '../session/toolCoordinator';
import { dismissTransient } from '../ui/dismiss';
import { documentLoops, interiorPoint, type SketchLoop } from '../sketch/loops';
import { sketchTools, toolForFeature } from '../sketch/registry';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import { usePluginStore } from '../plugins/registry';
import { usePluginToolStore } from '../plugins/session';
import { pluginGesture } from '../plugins/pluginGesture';
import type { PluginProfileValue } from '../plugins/types';
import { lastSolidBodyId } from './extrude';
import { loftEndChoices, loftFeatureParams, loftInputProblem } from './loft';
import { LOFT_PREVIEW_ID, loftPreviewDocument } from './loftPreview';

const dispatch = (type: string, params: Record<string, unknown>) =>
  useDocumentStore.getState().dispatch({ type, version: 1, params, meta: { source: 'test' } });

/** Square on XY, circle 40 above, circle 80 above: three profiles on three planes. */
function threeProfiles() {
  dispatch('sketch.create', {
    id: 'sk_a',
    plane: 'xy',
    outline: [[[-20, -20], [20, -20], [20, 20], [-20, 20]]],
  });
  for (const [id, z, r] of [['sk_b', 40, 10], ['sk_c', 80, 16]] as const) {
    dispatch('sketch.create', {
      id,
      plane: 'xy',
      placement: { origin: [0, 0, z], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
    });
    dispatch('sketch.addCircle', { sketch: id, plane: 'xy', center: [0, 0], radius: String(r) });
  }
  const loops = documentLoops(useDocumentStore.getState().document);
  const loop = (id: string) => loops.find((l) => l.sketchId === id)!;
  return { a: loop('sk_a'), b: loop('sk_b'), c: loop('sk_c') };
}

function profileFromLoop(loop: SketchLoop): PluginProfileValue {
  return {
    kind: 'sketch',
    uv: loop.uv,
    sketchId: loop.sketchId,
    loopKey: loop.key,
    label: loop.sketchId,
  };
}

function pickLoop(loop: SketchLoop) {
  usePluginToolStore.getState().pickProfile(profileFromLoop(loop));
}

function currentSections(): PluginProfileValue[] {
  const raw = usePluginToolStore.getState().values.sections;
  return Array.isArray(raw) ? (raw as PluginProfileValue[]) : [];
}

describe('loft tool', () => {
  beforeAll(async () => {
    await usePluginStore.getState().initPlugins();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    usePluginToolStore.getState().close();
  });

  it('Escape leaves Loft', () => {
    const { a, b } = threeProfiles();
    const featuresBefore = useDocumentStore.getState().document.features.map((feature) => feature.id);
    usePluginToolStore.getState().open('loft');
    pickLoop(a);
    pickLoop(b);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(currentSections()).toHaveLength(2);
    expect(useToolCoordinator.getState().activeToolId).toBe('pluginTool');

    dismissTransient();

    expect(usePluginToolStore.getState().active).toBe(false);
    expect(currentSections()).toHaveLength(0);
    expect(usePluginToolStore.getState().editingId).toBeNull();
    expect(useToolCoordinator.getState().activeToolId).toBeNull();
    expect(useSelectionStore.getState().items).toHaveLength(0);
    expect(useDocumentStore.getState().document.features.map((feature) => feature.id)).toEqual(featuresBefore);
  });

  it('registers in the Solid menu with timeline edit, highlight and gesture in one place', () => {
    const tool = sketchTools().find((t) => t.id === 'loft');
    expect(tool?.section).toBe('Solid');
    expect(tool?.label).toBe('Loft');
    const byFeature = toolForFeature('solid.loft');
    expect(byFeature?.edit).toBeTypeOf('function');
    expect(byFeature?.highlight).toBeTypeOf('function');
    expect(byFeature?.gesture).toBe(pluginGesture);
    const lit = byFeature!.highlight!(
      { id: 'feat_x', type: 'solid.loft', params: { body: 'b1' }, outputs: { bodies: ['b1'] } } as never,
      [{ bodyId: 'b1', faces: [{ faceName: 'feat_x/cap.start' }, { faceName: 'other/side' }], edges: [] }],
    );
    expect(lit.faces).toEqual(['feat_x/cap.start']);
  });

  it('exports a JSON schema for the AI like every other command', () => {
    const tool = globalCommandRegistry.exportToolSchemas().find((t) => t.name === 'solid.loft');
    expect(tool?.description).toMatch(/profile/i);
    expect(JSON.stringify(tool?.parameters)).toContain('sections');
  });

  it('a command with sketch names only (no line ids) lofts, hides the sketches, and undoes', () => {
    threeProfiles();
    dispatch('solid.loft', {
      sections: [
        { kind: 'profile', sketch: 'sk_a' },
        { kind: 'profile', sketch: 'sk_b' },
        { kind: 'profile', sketch: 'sk_c' },
      ],
    });
    const doc = useDocumentStore.getState().document;
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    expect(loft.name).toBe('Loft1');
    expect(loft.params).toMatchObject({ start: 'free', end: 'free', closed: false, transition: 'smooth', operation: 'new' });
    const sections = loft.params.sections as { kind: string; lines: string[] }[];
    expect(sections).toHaveLength(3);
    expect(sections.every((s) => s.kind === 'profile' && s.lines.length > 0)).toBe(true);
    expect(doc.bodies[String(loft.params.body)]).toBeTruthy();
    expect(lastSolidBodyId(doc)).toBe(loft.params.body);
    // Sketches are consumed once the loft is reached, and come back when the marker is before it.
    for (const id of ['sk_a', 'sk_b', 'sk_c']) {
      const index = doc.features.findIndex((f) => f.id === id);
      expect(sketchShownAtPlayhead(doc, index)).toBe(false);
      expect(sketchShownAtPlayhead({ ...doc, rollbackIndex: doc.features.length - 1 }, index)).toBe(true);
    }
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.loft')).toBe(false);
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.loft')).toBe(true);
  });

  it('refuses impossible options with a sentence before the kernel runs', () => {
    const profile = { kind: 'profile' as const, sketch: 's' };
    const face = { kind: 'face' as const, body: 'b', face: 'f' };
    expect(loftInputProblem({ sections: [profile] })).toMatch(/at least two/);
    expect(loftInputProblem({ sections: [profile, profile], closed: true })).toMatch(/three or more/);
    expect(loftInputProblem({ sections: [profile, profile, profile], closed: true, start: 'direction' })).toMatch(/no ends/);
    expect(loftInputProblem({ sections: [profile, profile], transition: 'ruled', end: 'direction' })).toMatch(/ruled/i);
    expect(loftInputProblem({ sections: [profile, profile], start: 'tangent' })).toMatch(/body face/);
    expect(loftInputProblem({ sections: [face, profile], start: 'tangent' })).toBeNull();
    threeProfiles();
    expect(() =>
      dispatch('solid.loft', { sections: [{ kind: 'profile', sketch: 'sk_a' }], operation: 'new' }),
    ).toThrow();
  });

  it('defaults to Join when a body face is a profile, and Cut needs a body', () => {
    threeProfiles();
    const doc = useDocumentStore.getState().document;
    const cut = () =>
      loftFeatureParams(doc, {
        sections: [{ kind: 'profile', sketch: 'sk_a' }, { kind: 'profile', sketch: 'sk_b' }],
        operation: 'cut',
      });
    expect(cut).toThrow(/needs a body/);
    const joined = loftFeatureParams(doc, {
      sections: [{ kind: 'face', body: 'body_x', face: 'feat/top' }, { kind: 'profile', sketch: 'sk_b' }],
    });
    expect(joined.operation).toBe('join');
    expect(joined.body).toBe('body_x');
  });

  it('session: clicks add profiles in order, click again removes, arrows reorder', () => {
    const { a, b, c } = threeProfiles();
    usePluginToolStore.getState().open('loft');
    const s = () => usePluginToolStore.getState();
    expect(s().active).toBe(true);
    pickLoop(a);
    pickLoop(c);
    pickLoop(b);
    expect(currentSections().map((p) => (p.kind === 'sketch' ? p.sketchId : ''))).toEqual(['sk_a', 'sk_c', 'sk_b']);
    // The viewport highlights exactly the picked regions.
    const keys = useSelectionStore.getState().items.flatMap((i) => (i.kind === 'region' ? [i.key] : []));
    expect(keys.sort()).toEqual([a.key, b.key, c.key].sort());
    s().moveLoftSection(2, -1);
    expect(currentSections().map((p) => (p.kind === 'sketch' ? p.sketchId : ''))).toEqual(['sk_a', 'sk_b', 'sk_c']);
    s().moveLoftSection(0, -1); // no-op at the ends
    pickLoop(b);
    expect(currentSections()).toHaveLength(2);
    s().removeLoftSection(0);
    expect(currentSections().map((p) => (p.kind === 'sketch' ? p.sketchId : ''))).toEqual(['sk_c']);
  });

  it('session: offers only the end conditions the profiles allow', () => {
    const { a, b, c } = threeProfiles();
    usePluginToolStore.getState().open('loft');
    const s = () => usePluginToolStore.getState();
    pickLoop(a);
    pickLoop(b);
    expect(loftEndChoices(currentSections()[0], false, 'smooth')).toEqual(['free', 'direction']);
    const face = { kind: 'face' as const, label: 'Face', bodyId: 'b', faceName: 'f', origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    expect(loftEndChoices(face, false, 'smooth')).toEqual(['free', 'direction', 'tangent']);
    expect(loftEndChoices(face, true, 'smooth')).toEqual(['free']);
    expect(loftEndChoices(face, false, 'ruled')).toEqual(['free']);
    // A tangent end on a sketch profile drops back to Free; Closed forces both ends Free.
    s().setValue('start', 'tangent');
    expect(s().values.start).toBe('free');
    s().setValue('start', 'direction');
    s().setValue('end', 'direction');
    expect(s().values.start).toBe('direction');
    pickLoop(c);
    s().setValue('closed', true);
    expect(s().values.closed).toBe(true);
    expect([s().values.start, s().values.end]).toEqual(['free', 'free']);
    // Closed needs three profiles: dropping one turns it off.
    s().removeLoftSection(2);
    expect(s().values.closed).toBe(false);
  });

  it('session: preview is the real command on the document up to the marker', () => {
    const { a, b } = threeProfiles();
    const preview = loftPreviewDocument(useDocumentStore.getState().document, {
      sections: [
        { kind: 'profile', sketch: a.sketchId, lines: a.lineIds, plane: a.plane, ...(a.placement ? { placement: a.placement } : {}), at: interiorPoint(a) },
        { kind: 'profile', sketch: b.sketchId, lines: b.lineIds, plane: b.plane, ...(b.placement ? { placement: b.placement } : {}), at: interiorPoint(b) },
      ],
      start: 'free',
      end: 'free',
      closed: false,
      transition: 'smooth',
      operation: 'new',
    });
    const feature = preview.features.find((f) => f.id === LOFT_PREVIEW_ID);
    expect(feature?.type).toBe('solid.loft');
    expect(preview.rollbackIndex).toBeNull();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.loft')).toBe(false);
  });

  it('session: commit writes solid.loft; editing from the timeline reopens it and writes feature.update', () => {
    const { a, b } = threeProfiles();
    const s = () => usePluginToolStore.getState();
    s().open('loft');
    s().commit();
    expect(s().error).toMatch(/2 profiles|two profiles/i);
    pickLoop(a);
    pickLoop(b);
    s().setValue('ruled', true);
    s().commit();
    let doc = useDocumentStore.getState().document;
    const loft = doc.features.find((f) => f.type === 'plugin.feature' && f.params.pluginId === 'loft')!;
    expect(loft).toBeTruthy();
    expect((loft.params.values as Record<string, unknown>).ruled).toBe(true);
    expect(s().active).toBe(false);

    // Editing a legacy solid.loft feature from the timeline reopens it and writes feature.update
    useDocumentStore.getState().reset();
    const { a: a2, b: b2, c: c2 } = threeProfiles();
    dispatch('solid.loft', {
      sections: [
        { kind: 'profile', sketch: a2.sketchId },
        { kind: 'profile', sketch: b2.sketchId },
      ],
      transition: 'ruled',
    });
    doc = useDocumentStore.getState().document;
    const legacyLoft = doc.features.find((f) => f.type === 'solid.loft')!;
    toolForFeature('solid.loft')!.edit!(legacyLoft);
    expect(s().active).toBe(true);
    expect(s().editingId).toBe(legacyLoft.id);
    expect(s().values.ruled).toBe(true);
    expect(currentSections().map((p) => (p.kind === 'sketch' ? p.sketchId : ''))).toEqual(['sk_a', 'sk_b']);
    pickLoop(c2);
    s().setValue('ruled', false);
    s().commit();
    doc = useDocumentStore.getState().document;
    const edited = doc.features.find((f) => f.id === legacyLoft.id)!;
    expect((edited.params.sections as unknown[]).length).toBe(3);
    expect(edited.params.transition).toBe('smooth');
    expect(edited.params.body).toBe(legacyLoft.params.body);
    expect(doc.features.filter((f) => f.type === 'solid.loft')).toHaveLength(1);
  });

  it('session: per-profile twist angle, activeLoftSectionIndex, and timeline edit', () => {
    const { a, b } = threeProfiles();
    const s = () => usePluginToolStore.getState();
    s().open('loft');
    expect(s().activeLoftSectionIndex).toBeNull();
    pickLoop(a);
    expect(s().activeLoftSectionIndex).toBe(0);
    pickLoop(b);
    expect(s().activeLoftSectionIndex).toBe(1);

    s().setLoftSectionTwist(1, '30');
    expect(currentSections()[1]?.twist).toBe('30');

    s().commit();
    const doc = useDocumentStore.getState().document;
    const loft = doc.features.find((f) => f.type === 'plugin.feature' && f.params.pluginId === 'loft')!;
    toolForFeature('solid.loft')!.edit!(loft);
    expect(currentSections()[0]?.twist ?? '0').toBe('0');
    expect(currentSections()[1]?.twist).toBe('30');
  });
});
