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
  });
});
