import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useThreadStore } from '../solid/threadSession';
import { ThreadHud } from './ThreadHud';

describe('ThreadHud', () => {
  it('renders 3D-print clearance presets, flank angles, side, and modeled options', () => {
    useThreadStore.setState({
      active: true,
      editingId: null,
      series: 'print',
      size: 'P8',
      pitchOverride: '',
      side: 'external',
      hand: 'right',
      fit: 'loose',
      clearance: '',
      profile: 'print',
      modeled: false,
      sideLocked: false,
      fullLength: true,
      length: '10',
      offset: '',
      flipEnd: false,
      leadIn: true,
      leadOut: false,
      face: null,
      mateFace: null,
      suggestedMate: null,
      pickingMate: false,
      draggingLength: false,
      error: null,
    });
    const opened = useThreadStore.getState();
    const initial = useThreadStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, opened);
    const html = renderToStaticMarkup(<ThreadHud />);
    Object.assign(initial, saved);
    useThreadStore.setState({ active: false, face: null, error: null });

    expect(html).toContain('Thread');
    expect(html).toContain('3D Print');
    expect(html).toContain('Print Ø8');
    expect(html).toContain('45° Print');
    expect(html).toContain('Snug');
    expect(html).toContain('Loose');
    expect(html).toContain('External');
    expect(html).toContain('Internal');
    expect(html).toContain('Modeled helix');
    expect(html).toContain('Reset');
    expect(html).not.toContain('Deferred');
    expect(html).not.toContain('Turns');
    expect(html).not.toContain('Far chamfer');
    expect(html).toContain('Pick a cylinder face');
    expect(html).not.toContain('feat_');
  });

  it('shows a human face label, start and length inputs, and never a raw feat_ id', () => {
    useThreadStore.setState({
      active: true,
      editingId: null,
      series: 'metric',
      size: 'M8',
      pitchOverride: '',
      side: 'internal',
      hand: 'right',
      fit: 'standard',
      clearance: '',
      profile: 'sharp',
      modeled: true,
      sideLocked: false,
      fullLength: false,
      length: '10',
      offset: '',
      flipEnd: false,
      leadIn: true,
      leadOut: false,
      face: {
        bodyId: 'body1',
        faceName: 'feat_b28934598-29382-23bla',
        origin: [0, 0, 0],
        normal: [0, 1, 0],
        ref: {
          kind: 'topo',
          body: 'body1',
          name: 'feat_b28934598-29382-23bla',
          policy: 'best',
          signature: {
            entity: 'face',
            geomType: 'cylinder',
            frame: [0, 0, 0],
            centroid: [0, 0, 0],
            size: 1,
            bbox: [0, 0, 0, 0, 0, 0],
            neighborNames: [],
          },
        },
        radius: 4,
        cylinder: {
          origin: [0, 0, 0],
          axis: [0, 0, 1],
          radius: 4,
          tMin: 0,
          tMax: 16,
        },
        label: 'Ø8 internal',
        suggestedSide: 'internal',
      },
      mateFace: null,
      suggestedMate: null,
      pickingMate: false,
      draggingLength: false,
      error: null,
    });
    const opened = useThreadStore.getState();
    const initial = useThreadStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, opened);
    const html = renderToStaticMarkup(<ThreadHud />);
    Object.assign(initial, saved);
    useThreadStore.setState({ active: false, face: null, error: null });

    expect(html).toContain('Ø8 internal');
    expect(html).toContain('Thread length');
    expect(html).toContain('Thread offset');
    expect(html).toContain('Start (Tip)');
    expect(html).not.toContain('Thread length slider');
    expect(html).toContain('Shank clearance');
    expect(html).toContain('Flip end');
    expect(html).not.toContain('feat_b28934598');
  });
});
