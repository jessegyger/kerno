import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SketchToolbar } from './SketchToolbar';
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
});
