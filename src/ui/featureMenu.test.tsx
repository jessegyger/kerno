import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeatureMenu } from './featureMenu';

describe('FeatureMenu', () => {
  it('renders both orbit targets', () => {
    const html = renderToStaticMarkup(
      <FeatureMenu
        x={10}
        y={10}
        onClose={() => {}}
        onCenterOrbit={() => {}}
        onCenterHere={() => {}}
        onResetOrbit={() => {}}
      />,
    );
    expect(html).toContain('Center Orbit');
    expect(html).toContain('Center here');
    expect(html).toContain('Reset Orbit');
    expect(html.indexOf('Center here')).toBeLessThan(html.indexOf('Center Orbit'));
  });

  it('renders Repeat Last Command at the top and Selection Mode options on empty space', () => {
    const html = renderToStaticMarkup(
      <FeatureMenu
        x={10}
        y={10}
        onClose={() => {}}
        repeatAction={{ label: 'Extrude', onClick: () => {} }}
        selectionMode={{ mode: 'freeform', onChange: () => {} }}
        onResetOrbit={() => {}}
      />,
    );
    expect(html).toContain('Repeat Extrude');
    expect(html).toContain('Selection Mode');
    expect(html).toContain('Window Selection');
    expect(html).toContain('Freeform Selection');
    expect(html.indexOf('Repeat Extrude')).toBeLessThan(html.indexOf('Selection Mode'));
    expect(html.indexOf('Selection Mode')).toBeLessThan(html.indexOf('Reset Orbit'));
  });

  it('renders 4 quick sketch tool icons directly under Repeat when in sketch mode', () => {
    const html = renderToStaticMarkup(
      <FeatureMenu
        x={10}
        y={10}
        onClose={() => {}}
        repeatAction={{ label: 'Line', onClick: () => {} }}
        sketchQuickTools={[
          { id: 'line', label: 'Line', icon: <span>L</span>, onClick: () => {} },
          { id: 'rectangle', label: 'Rectangle', icon: <span>R</span>, onClick: () => {} },
          { id: 'circle', label: 'Circle', icon: <span>C</span>, onClick: () => {} },
          { id: 'arc', label: 'Arc', icon: <span>A</span>, onClick: () => {} },
        ]}
        selectionMode={{ mode: 'window', onChange: () => {} }}
        onResetOrbit={() => {}}
      />,
    );
    expect(html).toContain('Quick sketch tools');
    expect(html).toContain('aria-label="Rectangle"');
    expect(html).toContain('aria-label="Circle"');
    expect(html).toContain('aria-label="Arc"');
    expect(html.indexOf('Repeat Line')).toBeLessThan(html.indexOf('Quick sketch tools'));
    expect(html.indexOf('Quick sketch tools')).toBeLessThan(html.indexOf('Selection Mode'));
  });

  it('renders Show Grid checkbox when gridToggle is passed on open workspace', () => {
    const html = renderToStaticMarkup(
      <FeatureMenu
        x={10}
        y={10}
        onClose={() => {}}
        gridToggle={{ visible: true, onToggle: () => {} }}
        onResetOrbit={() => {}}
      />,
    );
    expect(html).toContain('Show Grid');
    expect(html).toContain('role="menuitemcheckbox"');
    expect(html.indexOf('Reset Orbit')).toBeLessThan(html.indexOf('Show Grid'));
  });
});
