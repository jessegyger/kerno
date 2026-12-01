import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './loftTool';
import { useDocumentStore } from '../core/commands/store';
import { globalCommandRegistry } from '../core/commands/registry';
import { useSelectionStore } from '../session/selection';
import { useToolCoordinator } from '../session/toolCoordinator';
import { dismissTransient } from '../ui/dismiss';
import { documentLoops } from '../sketch/loops';
import { sketchTools, toolForFeature } from '../sketch/registry';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import { lastSolidBodyId } from './extrude';
import { loftFeatureParams, loftInputProblem } from './loft';
import { loftGesture } from './loftGesture';
import { LOFT_PREVIEW_ID, loftPreviewDocument } from './loftPreview';
import { loftEndChoices, useLoftStore } from './loftSession';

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

describe('loft tool', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useLoftStore.getState().close();
  });

  it('Escape leaves Loft', () => {
    const { a, b } = threeProfiles();
    const featuresBefore = useDocumentStore.getState().document.features.map((feature) => feature.id);
    useLoftStore.getState().open();
    useLoftStore.getState().toggleProfile(a);
    useLoftStore.getState().toggleProfile(b);
    expect(useLoftStore.getState().active).toBe(true);
    expect(useLoftStore.getState().sections).toHaveLength(2);
    expect(useToolCoordinator.getState().activeToolId).toBe('loft');

    dismissTransient();

    expect(useLoftStore.getState().active).toBe(false);
    expect(useLoftStore.getState().sections).toHaveLength(0);
    expect(useLoftStore.getState().editingId).toBeNull();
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
    expect(byFeature?.gesture).toBe(loftGesture);
    const lit = byFeature!.highlight!(
      { id: 'feat_x' } as never,
      [{ faces: [{ faceName: 'feat_x/cap.start' }, { faceName: 'other/side' }], edges: [] }],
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
    useLoftStore.getState().open();
    const s = () => useLoftStore.getState();
    expect(s().active).toBe(true);
    s().toggleProfile(a);
    s().toggleProfile(c);
    s().toggleProfile(b);
    expect(s().sections.map((p) => (p.kind === 'profile' ? p.section.sketch : ''))).toEqual(['sk_a', 'sk_c', 'sk_b']);
    // The viewport highlights exactly the picked regions.
    const keys = useSelectionStore.getState().items.flatMap((i) => (i.kind === 'region' ? [i.key] : []));
    expect(keys.sort()).toEqual([a.key, b.key, c.key].sort());
    s().moveSection(2, -1);
    expect(s().sections.map((p) => (p.kind === 'profile' ? p.section.sketch : ''))).toEqual(['sk_a', 'sk_b', 'sk_c']);
    s().moveSection(0, -1); // no-op at the ends
    s().toggleProfile(b);
    expect(s().sections).toHaveLength(2);
    s().removeSection(0);
    expect(s().sections.map((p) => (p.kind === 'profile' ? p.section.sketch : ''))).toEqual(['sk_c']);
  });

  it('session: offers only the end conditions the profiles allow', () => {
    const { a, b, c } = threeProfiles();
    useLoftStore.getState().open();
    const s = () => useLoftStore.getState();
    s().toggleProfile(a);
    s().toggleProfile(b);
    expect(loftEndChoices(s().sections[0], false, 'smooth')).toEqual(['free', 'direction']);
    const face = { kind: 'face' as const, label: 'Face', face: { bodyId: 'b', faceName: 'f', origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] } };
    expect(loftEndChoices(face, false, 'smooth')).toEqual(['free', 'direction', 'tangent']);
    expect(loftEndChoices(face, true, 'smooth')).toEqual(['free']);
    expect(loftEndChoices(face, false, 'ruled')).toEqual(['free']);
    // A tangent end on a sketch profile drops back to Free; Closed forces both ends Free.
    s().setStart('tangent');
    expect(s().start).toBe('free');
    s().setStart('direction');
    s().setEnd('direction');
    expect(s().start).toBe('direction');
    s().toggleProfile(c);
    s().setClosed(true);
    expect(s().closed).toBe(true);
    expect([s().start, s().end]).toEqual(['free', 'free']);
    // Closed needs three profiles: dropping one turns it off.
    s().removeSection(2);
    expect(s().closed).toBe(false);
  });

  it('session: preview is the real command on the document up to the marker', () => {
    const { a, b } = threeProfiles();
    useLoftStore.getState().open();
    useLoftStore.getState().toggleProfile(a);
    useLoftStore.getState().toggleProfile(b);
    const preview = loftPreviewDocument(useDocumentStore.getState().document, useLoftStore.getState().input());
    const feature = preview.features.find((f) => f.id === LOFT_PREVIEW_ID);
    expect(feature?.type).toBe('solid.loft');
    expect(preview.rollbackIndex).toBeNull();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.loft')).toBe(false);
  });

  it('session: commit writes solid.loft; editing from the timeline reopens it and writes feature.update', () => {
    const { a, b, c } = threeProfiles();
    const s = () => useLoftStore.getState();
    s().open();
    s().commit();
    expect(s().error).toMatch(/two profiles/);
    s().toggleProfile(a);
    s().toggleProfile(b);
    s().setTransition('ruled');
    s().commit();
    let doc = useDocumentStore.getState().document;
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    expect(loft.params.transition).toBe('ruled');
    expect(s().active).toBe(false);

    toolForFeature('solid.loft')!.edit!(loft);
    expect(s().active).toBe(true);
    expect(s().editingId).toBe(loft.id);
    expect(s().transition).toBe('ruled');
    expect(s().sections.map((p) => (p.kind === 'profile' ? p.section.sketch : ''))).toEqual(['sk_a', 'sk_b']);
    s().toggleProfile(c);
    s().setTransition('smooth');
    s().commit();
    doc = useDocumentStore.getState().document;
    const edited = doc.features.find((f) => f.id === loft.id)!;
    expect((edited.params.sections as unknown[]).length).toBe(3);
    expect(edited.params.transition).toBe('smooth');
    expect(edited.params.body).toBe(loft.params.body);
    expect(doc.features.filter((f) => f.type === 'solid.loft')).toHaveLength(1);
  });

  it('session: per-profile twist angle, activeSectionIndex, drag-vs-type lock, and timeline edit', () => {
    const { a, b } = threeProfiles();
    const s = () => useLoftStore.getState();
    s().open();
    expect(s().activeSectionIndex).toBeNull();
    s().toggleProfile(a);
    expect(s().activeSectionIndex).toBe(0);
    s().toggleProfile(b);
    expect(s().activeSectionIndex).toBe(1);

    s().setTwist(1, '45', 'type');
    expect(s().sections[1].twist).toBe('45');
    // Drag is ignored while typed lock is active
    s().setTwist(1, '90', 'drag');
    expect(s().sections[1].twist).toBe('45');
    // Arming allows drag again
    s().armTwist(1);
    s().setTwist(1, '30', 'drag');
    expect(s().sections[1].twist).toBe('30');

    const cmdInput = s().input();
    expect(cmdInput.sections[0].twist).toBeUndefined();
    expect(cmdInput.sections[1].twist).toBe('30 deg');

    s().commit();
    const doc = useDocumentStore.getState().document;
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    toolForFeature('solid.loft')!.edit!(loft);
    expect(s().sections[0].twist).toBe('0');
    expect(s().sections[1].twist).toBe('30');
  });
});
