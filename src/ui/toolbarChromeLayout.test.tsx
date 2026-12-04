import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssetsIcon, FusionLibraryIcon, PrintIcon } from './menuChromeIcons';
import { SketchToolbar } from './SketchToolbar';

describe('toolbar chrome colors and grouping', () => {
  it('keeps the Tools wrench control on the compact toolbar', () => {
    const html = renderToStaticMarkup(<SketchToolbar />);
    expect(html).toContain('aria-label="Tools"');
    expect(html).toContain('title="Tools — construction, analysis, variables"');
  });

  it('tints Fusion Library, Assets, and Print with theme palette tokens', () => {
    expect(renderToStaticMarkup(<FusionLibraryIcon size={15} />)).toContain(
      'var(--gcad-palette-construction)',
    );
    expect(renderToStaticMarkup(<AssetsIcon size={15} />)).toContain('var(--gcad-palette-primitives)');
    expect(renderToStaticMarkup(<PrintIcon size={15} />)).toContain('var(--gcad-accent)');
  });
});
