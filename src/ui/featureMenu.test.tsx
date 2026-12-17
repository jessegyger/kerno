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
});
