import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useHoleStore } from '../solid/holeSession';
import { HoleHud } from './HoleHud';

describe('hole pictures', () => {
  it('draws hole type, tap, thread, offset, and drill point as pictures', () => {
    useHoleStore.getState().open();
    const opened = useHoleStore.getState();
    const initial = useHoleStore.getInitialState();
    const saved = { ...initial };
    Object.assign(initial, opened);
    const html = renderToStaticMarkup(<HoleHud />);
    Object.assign(initial, saved);
    useHoleStore.getState().close();
    for (const label of [
      'Clearance',
      'Counterbore',
      'Countersink',
      'Heat-set',
      'No tap',
      'Straight tap',
      'Bottoming tap',
      'No thread',
      'Coarse thread',
      'Fine thread',
      'No offset',
      'Offset hole',
      'Flat drill point',
      '118 degree drill point',
      '135 degree drill point',
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
      expect(html).not.toContain(`>${label}<`);
    }
    expect(html).toContain('<svg');
    for (const size of ['M2', 'M3', 'M4', 'M5']) expect(html).toContain(`>${size}<`);
    const diameterAt = html.indexOf('aria-label="Hole diameter in millimeters"');
    const depthAt = html.indexOf('aria-label="Hole depth"');
    const sizeAt = html.indexOf('>M2<');
    const typeAt = html.indexOf('aria-label="Clearance"');
    expect(diameterAt).toBeGreaterThan(-1);
    expect(diameterAt).toBeLessThan(depthAt);
    expect(depthAt).toBeLessThan(sizeAt);
    expect(sizeAt).toBeLessThan(typeAt);
    const typeButton = html.slice(Math.max(0, typeAt - 800), typeAt + 400);
    expect(typeButton).toContain('height:46px');
  });
});
