import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useThreadStore } from '../solid/threadSession';
import { ThreadHud } from './ThreadHud';

describe('ThreadHud', () => {
  it('renders series, size, side, modeled, and print options', () => {
    useThreadStore.setState({
      active: true,
      editingId: null,
      series: 'print',
      size: 'P8',
      side: 'external',
      hand: 'right',
      fit: 'loose',
      profile: 'print',
      modeled: false,
      sideLocked: false,
      fullLength: true,
      length: '10',
      offset: '',
      face: null,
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
    expect(html).toContain('External');
    expect(html).toContain('Internal');
    expect(html).toContain('Modeled helix');
    expect(html).toContain('Deferred');
    expect(html).toContain('Pick a cylinder face');
    expect(html).not.toContain('feat_');
  });

  it('shows a human face label, never a raw feat_ id', () => {
    useThreadStore.setState({
      active: true,
      editingId: null,
      series: 'metric',
      size: 'M8x1.25',
      side: 'internal',
      hand: 'right',
      fit: 'standard',
      profile: 'sharp',
      modeled: false,
      sideLocked: false,
      fullLength: true,
      length: '10',
      offset: '',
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
        label: 'Ø8 internal',
        suggestedSide: 'internal',
      },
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
    expect(html).not.toContain('feat_b28934598');
  });
});
