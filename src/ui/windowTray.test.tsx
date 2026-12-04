import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MinimizedWindowTray, TrayPill } from './windowTray';
import { MaximizeGlyph, RestoreGlyph } from './windowGlyphs';

describe('minimized window tray', () => {
  it('renders a restore pill with the window title and live status', () => {
    const html = renderToStaticMarkup(
      <TrayPill
        title="Sketch Walker"
        detail="Step 3/12 · Extrude"
        onRestore={() => {}}
        restoreLabel="Sketch Walker: Bracket"
      />,
    );
    expect(html).toContain('data-window-tray-pill="true"');
    expect(html).toContain('aria-label="Restore Sketch Walker: Bracket"');
    expect(html).toContain('Sketch Walker');
    expect(html).toContain('Step 3/12 · Extrude');
  });

  it('renders a hidden tray host when nothing is minimized', () => {
    const html = renderToStaticMarkup(<MinimizedWindowTray />);
    expect(html).toContain('data-window-tray="true"');
    expect(html).toContain('display:none');
  });

  it('draws a Windows-style square maximize glyph and a restore-down pair', () => {
    const maximize = renderToStaticMarkup(<MaximizeGlyph />);
    expect(maximize).toContain('<rect');
    expect(maximize).not.toContain('<path');

    const restore = renderToStaticMarkup(<RestoreGlyph />);
    expect(restore).toContain('<path');
    expect(restore).toContain('<rect');
  });
});
