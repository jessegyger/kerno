import { describe, expect, it } from 'vitest';
import {
  deferSolidTextBrep,
  kernelSolidsWhileSolidText,
  noteAcceptedSolidRecipe,
  showSolidTextMeshPreview,
  takeAcceptedSolidRecipe,
  withoutSolidTextFaces,
} from './solidTextPreview';

const body = ['before'];
const rebuilt = ['with-text'];

describe('solid text B-rep preview', () => {
  it('defers the kernel rebuild while selecting or placing, until the checkbox is on', () => {
    expect(deferSolidTextBrep({ active: true, mode: 'solid', brepPreview: false })).toBe(true);
    expect(deferSolidTextBrep({ active: true, mode: 'solid', brepPreview: true })).toBe(false);
    expect(deferSolidTextBrep({ active: true, mode: 'sketch', brepPreview: false })).toBe(false);
    expect(deferSolidTextBrep({ active: false, mode: 'solid', brepPreview: false })).toBe(false);
  });

  it('keeps the pre-placement body on screen while placing, and shows the rebuild when asked', () => {
    const selecting = kernelSolidsWhileSolidText(
      body,
      { active: true, mode: 'solid', brepPreview: false, placing: false },
      null,
    );
    expect(selecting.solids).toBe(body);

    const placed = kernelSolidsWhileSolidText(
      rebuilt,
      { active: true, mode: 'solid', brepPreview: false, placing: true },
      selecting.hold,
    );
    expect(placed.solids).toBe(body);
    expect(placed.hold).toBe(body);

    const optedIn = kernelSolidsWhileSolidText(
      rebuilt,
      { active: true, mode: 'solid', brepPreview: true, placing: true },
      placed.hold,
    );
    expect(optedIn.solids).toBe(rebuilt);
    expect(optedIn.hold).toBe(body);

    const optedOut = kernelSolidsWhileSolidText(
      rebuilt,
      { active: true, mode: 'solid', brepPreview: false, placing: true },
      optedIn.hold,
    );
    expect(optedOut.solids).toBe(body);
  });

  it('drops an existing solid-text B-rep while it is edited again, then shows the mesh until accept', () => {
    const withText = [
      {
        faces: [{ faceName: 'body/side' }, { faceName: 'txt3d_1/text' }],
        edges: [{ edgeName: 'E{txt3d_1/text | body/side}' }, { edgeName: 'E{body/side | body/top}' }],
      },
    ];
    const without = [{ faces: [{ faceName: 'body/side' }], edges: [] }];
    const editing = kernelSolidsWhileSolidText(
      withText,
      { active: true, mode: 'solid', brepPreview: false, placing: true, existing: true },
      null,
      null,
    );
    expect(editing.solids).toBe(withText);
    const hidden = withoutSolidTextFaces(editing.solids, 'txt3d_1');
    expect(hidden[0]?.faces.map((face) => face.faceName)).toEqual(['body/side']);
    expect(hidden[0]?.edges.map((edge) => edge.edgeName)).toEqual(['E{body/side | body/top}']);

    const dropped = kernelSolidsWhileSolidText(
      withText,
      { active: true, mode: 'solid', brepPreview: false, placing: true, existing: true },
      editing.hold,
      without,
    );
    expect(dropped.solids).toBe(without);

    const accepted = kernelSolidsWhileSolidText(
      withText,
      { active: false, mode: 'solid', brepPreview: false, placing: false, existing: true },
      dropped.hold,
      without,
    );
    expect(accepted.solids).toBe(withText);
  });

  it('remembers that accept already started the rebuild', () => {
    noteAcceptedSolidRecipe('recipe-a');
    expect(takeAcceptedSolidRecipe('recipe-b')).toBe(false);
    expect(takeAcceptedSolidRecipe('recipe-a')).toBe(true);
    expect(takeAcceptedSolidRecipe('recipe-a')).toBe(false);
  });

  it('keeps the letter mesh when the B-rep is hidden, and retires it once the exact solid has caught up', () => {
    expect(
      showSolidTextMeshPreview({
        brepPreview: false,
        featureCommitted: true,
        live: false,
        kernelBusy: false,
      }),
    ).toBe(true);
    expect(
      showSolidTextMeshPreview({
        brepPreview: true,
        featureCommitted: true,
        live: false,
        kernelBusy: false,
      }),
    ).toBe(false);
    expect(
      showSolidTextMeshPreview({
        brepPreview: true,
        featureCommitted: true,
        live: true,
        kernelBusy: false,
      }),
    ).toBe(true);
  });
});
