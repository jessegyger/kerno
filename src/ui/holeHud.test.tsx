import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useHoleStore } from '../solid/holeSession';
import { HoleHud } from './HoleHud';

describe('hole hud', () => {
  it('renders the revamped vertical Hole HUD with X-Ray, Purpose presets, Size picker, and Drill & Tap chart', () => {
    useHoleStore.getState().open();
    const opened = useHoleStore.getState();
    const initial = useHoleStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, opened);
    const html = renderToStaticMarkup(<HoleHud />);
    Object.assign(initial, saved);
    useHoleStore.getState().close();

    expect(html).toContain('>X-Ray<');
    expect(html).toContain('aria-label="Hole purpose"');
    expect(html).toContain('>Clear<');
    expect(html).toContain('>PLA<');
    expect(html).toContain('>Tap<');
    expect(html).toContain('>Insert<');
    expect(html).toContain('>Press<');
    expect(html).toContain('>Custom<');
    expect(html).toContain('aria-label="Hole size"');
    for (const size of ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10']) {
      expect(html).toContain(`value="${size}"`);
    }
    expect(html).toContain('aria-label="Hole diameter in millimeters"');
    expect(html).toContain('aria-label="Hole depth"');
    expect(html).toContain('>Simple<');
    expect(html).toContain('>C&#x27;bore<');
    expect(html).toContain('>C&#x27;sink<');
    expect(html).toContain('Drill &amp; Tap Chart');
    expect(html).toContain('Point / Offset');
  });

  it('auto-enables X-Ray and shows a clear note when below-face start offset is turned on', () => {
    useHoleStore.getState().open();
    useHoleStore.getState().setOffsetMode('offset');
    expect(useHoleStore.getState().xray).toBe(true);
    const opened = useHoleStore.getState();
    const initial = useHoleStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, opened);
    const html = renderToStaticMarkup(<HoleHud />);
    Object.assign(initial, saved);
    useHoleStore.getState().close();

    expect(html).toContain('Below face');
    expect(html).toContain('aria-label="Hole offset in millimeters"');
  });
});
