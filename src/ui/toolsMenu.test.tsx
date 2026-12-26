import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SketchToolbar, classifyMenuDragIntent } from './SketchToolbar';
import { FxMark, ToolsMark } from './marks';

describe('Tools menu (formerly Construction / Layers)', () => {
  it('exposes Tools labeling and Fx Variables affordance on the compact toolbar', () => {
    const html = renderToStaticMarkup(<SketchToolbar />);
    expect(html).toContain('aria-label="Tools"');
    expect(html).toContain('title="Tools — construction, analysis, variables"');
    expect(html).not.toContain('Construction &amp; analysis');
    expect(html).not.toContain('aria-label="Construction tools"');
  });

  it('renders ToolsMark and FxMark without throwing', () => {
    expect(renderToStaticMarkup(<ToolsMark size={15} />)).toContain('<svg');
    expect(renderToStaticMarkup(<FxMark size={15} />)).toContain('<svg');
  });

  it('treats vertical dropdown drags as scroll and sideways drags as tear-off', () => {
    // Small tap jitter stays pending so clicks work normally.
    expect(classifyMenuDragIntent(2, 4)).toBe('pending');
    expect(classifyMenuDragIntent(-5, 6)).toBe('pending');

    // Dragging up or down scrolls instead of tearing off.
    expect(classifyMenuDragIntent(0, 10)).toBe('scroll');
    expect(classifyMenuDragIntent(3, -12)).toBe('scroll');
    expect(classifyMenuDragIntent(8, 9)).toBe('scroll');
    expect(classifyMenuDragIntent(-10, 14, true)).toBe('scroll');

    // Dragging sideways tears the tool off.
    expect(classifyMenuDragIntent(14, 3)).toBe('tear-off');
    expect(classifyMenuDragIntent(-16, -5)).toBe('tear-off');
    expect(classifyMenuDragIntent(11, 2, true)).toBe('tear-off');
    expect(classifyMenuDragIntent(-18, 12)).toBe('tear-off');
  });
});
