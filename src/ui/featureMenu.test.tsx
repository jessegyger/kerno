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
});
