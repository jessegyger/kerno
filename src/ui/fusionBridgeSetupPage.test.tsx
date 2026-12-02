import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import bridgeManifest from '../../fusion/FusionGcadBridge/FusionGcadBridge.manifest?raw';
import bridgeScript from '../../fusion/FusionGcadBridge/FusionGcadBridge.py?raw';
import { FUSION_BRIDGE_STEPS, FusionBridgeSetupSection } from './FusionBridgeSetupPage';
import { SettingsSectionPane } from './SettingsApp';

describe('Fusion bridge inside Settings', () => {
  it('renders the real add-in in the Settings section list', () => {
    const onDiskScript = readFileSync(resolve(process.cwd(), 'fusion/FusionGcadBridge/FusionGcadBridge.py'), 'utf8');
    const onDiskManifest = readFileSync(
      resolve(process.cwd(), 'fusion/FusionGcadBridge/FusionGcadBridge.manifest'),
      'utf8',
    );
    expect(bridgeScript).toBe(onDiskScript);
    expect(bridgeManifest).toBe(onDiskManifest);

    const html = renderToStaticMarkup(
      <SettingsSectionPane
        section="fusion-bridge"
        narrow={false}
        ioMode="export"
        setIoMode={() => {}}
        setSection={() => {}}
        onClose={() => {}}
      />,
    );

    expect(html).toContain('aria-label="Settings sections"');
    expect(html).toContain('Fusion bridge');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-label="Fusion bridge setup"');
    expect(html).toContain('Paste the two files');
    expect(html).toContain('Copy FusionGcadBridge.py');
    expect(html).toContain('Copy FusionGcadBridge.manifest');
    expect(html).toContain('# GCAD Bridge for Fusion 360');
    const buildMatch = onDiskScript.match(/BRIDGE_BUILD\s*=\s*'([^']+)'/);
    expect(buildMatch?.[1]).toBeTruthy();
    expect(html).toContain(buildMatch![1]);
    expect(html).toContain('com.gcad.fusionbridge');
    expect(html).not.toContain('position:fixed');
    expect(html).not.toContain('download=');
    expect(html.toLowerCase()).not.toContain('.zip');
    expect(html).not.toContain('>Download<');
    expect(html).not.toContain('>Save<');

    const visible = html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    let at = 0;
    for (const step of FUSION_BRIDGE_STEPS) {
      const next = visible.indexOf(step, at);
      expect(next).toBeGreaterThan(at);
      at = next + step.length;
    }

    const settings = readFileSync(resolve(process.cwd(), 'src/ui/SettingsApp.tsx'), 'utf8');
    const page = readFileSync(resolve(process.cwd(), 'src/ui/FusionBridgeSetupPage.tsx'), 'utf8');
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(settings).toContain("id: 'fusion-bridge'");
    expect(settings).toContain('data-settings-resize={edge}');
    expect(settings).toContain('saveSettingsFrame');
    expect(settings).not.toContain('openPage');
    expect(settings).not.toContain('Fusion bridge setup');
    expect(page).not.toMatch(/downloadBytes|createObjectURL|\.zip|saveAs|position:\s*'fixed'/);
    expect(app).not.toContain('FusionBridgeSetupGate');
    expect(html).toContain('Paste it over the .py file');
    expect(renderToStaticMarkup(<FusionBridgeSetupSection />)).toContain('Paste the two files');
  });
});
