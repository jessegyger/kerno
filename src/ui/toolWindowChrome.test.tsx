import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolHudShell } from './ToolHudShell';

function shell(opts: { variant?: 'tool' | 'panel'; title?: string }) {
  return renderToStaticMarkup(
    <ToolHudShell
      category="analysis"
      title={opts.title ?? 'Sketch Walker'}
      toolId="sketch-walker"
      variant={opts.variant}
      as="div"
      onClose={() => {}}
      closeLabel="Close window"
      closeTitle="Close window"
    >
      <div>body</div>
    </ToolHudShell>,
  );
}

describe('ToolHudShell window chrome', () => {
  it('gives panels minimize and maximize controls beside the close button', () => {
    const html = shell({ variant: 'panel' });
    expect(html).toContain('data-window-variant="panel"');
    expect(html).toContain('aria-label="Minimize window"');
    expect(html).toContain('aria-label="Maximize window"');
    expect(html).toContain('aria-label="Close window"');
    // Upper-right order: minimize, maximize, close.
    expect(html.indexOf('Minimize window')).toBeLessThan(html.indexOf('Maximize window'));
    expect(html.indexOf('Maximize window')).toBeLessThan(html.indexOf('Close window'));
    // Maximize is the Windows-style square, not diagonal arrows.
    expect(html).toContain('<rect x="1.75"');
  });

  it('keeps tool bars to the close button only', () => {
    const html = shell({ variant: 'tool' });
    expect(html).toContain('data-window-variant="tool"');
    expect(html).not.toContain('Minimize window');
    expect(html).not.toContain('Maximize window');
    expect(html).toContain('aria-label="Close window"');
  });

  it('truncates a long title before it can cover the window buttons', () => {
    const html = shell({
      variant: 'panel',
      title: 'Sketch Walker · A Very Long Design Name That Runs Past The Header',
    });
    expect(html).toContain('text-overflow:ellipsis');
    expect(html).toContain('overflow:hidden');
    expect(html).toContain('aria-label="Close window"');
  });
});
