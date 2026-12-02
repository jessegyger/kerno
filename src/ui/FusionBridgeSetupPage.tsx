/**
 * Fusion bridge setup, shown inside Settings.
 * The script and manifest are the files in fusion/FusionGcadBridge. Copy is the only way to take them.
 */
import { useRef, useState, type CSSProperties } from 'react';
import bridgeManifest from '../../fusion/FusionGcadBridge/FusionGcadBridge.manifest?raw';
import bridgeScript from '../../fusion/FusionGcadBridge/FusionGcadBridge.py?raw';
import { cssVar } from './theme';

export const FUSION_BRIDGE_STEPS = [
  'In Fusion, open Utilities → Add-Ins → Scripts and Add-Ins.',
  'On the Add-Ins tab, click Create. Choose Add-in, Python, and the name FusionGcadBridge.',
  'Replace FusionGcadBridge.py with the script below, and FusionGcadBridge.manifest with the manifest below.',
  'Leave both files in the folder Fusion just created: %APPDATA%\\Autodesk\\Autodesk Fusion 360\\API\\AddIns\\FusionGcadBridge on Windows, or ~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionGcadBridge on Mac.',
  'Restart Fusion. On the Add-Ins tab, select GCAD Bridge and click Run. Leave Run on Startup ticked.',
  'In Kerno, open File → Fusion Import… (or My Fusion Library) and press Connect. Fusion\'s Text Commands panel prints that GCAD Bridge is serving on 127.0.0.1. Localhost, LAN, and mycad.space connect automatically with no token needed (token.txt is only required for third-party web origins).',
] as const;

const FILES: { name: string; where: string; text: string }[] = [
  {
    name: 'FusionGcadBridge.py',
    where: 'This is the add-in script. Paste it over the .py file Fusion created.',
    text: bridgeScript,
  },
  {
    name: 'FusionGcadBridge.manifest',
    where: 'This tells Fusion the folder is the GCAD Bridge add-in. Paste it over the .manifest file in the same folder.',
    text: bridgeManifest,
  },
];

export function FusionBridgeSetupSection() {
  return (
    <div aria-label="Fusion bridge setup" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>Fusion bridge setup</div>
      <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45, marginTop: -8 }}>
        Paste the two files below into the add-in Fusion creates, then run GCAD Bridge.
      </div>
      <ol style={stepsStyle}>
        {FUSION_BRIDGE_STEPS.map((step) => (
          <li key={step} style={{ margin: '0 0 8px', lineHeight: 1.45 }}>
            {step}
          </li>
        ))}
      </ol>
      {FILES.map((file) => (
        <CopyBlock key={file.name} name={file.name} where={file.where} text={file.text} />
      ))}
    </div>
  );
}

function CopyBlock({ name, where, text }: { name: string; where: string; text: string }) {
  const [note, setNote] = useState<'idle' | 'copied' | 'selected'>('idle');
  const areaRef = useRef<HTMLTextAreaElement>(null);

  return (
    <section style={blockStyle}>
      <div style={blockHeadStyle}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>{name}</div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2, lineHeight: 1.4 }}>{where}</div>
        </div>
        <button
          type="button"
          aria-label={`Copy ${name}`}
          onClick={() => {
            void copyText(text, areaRef.current).then((result) => {
              setNote(result);
              window.setTimeout(() => setNote('idle'), 1600);
            });
          }}
          style={copyBtnStyle}
        >
          {note === 'copied' ? 'Copied' : note === 'selected' ? 'Selected' : 'Copy'}
        </button>
      </div>
      <textarea ref={areaRef} readOnly value={text} aria-label={name} spellCheck={false} style={scriptStyle} />
    </section>
  );
}

async function copyText(text: string, area: HTMLTextAreaElement | null): Promise<'copied' | 'selected'> {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    if (area) {
      area.focus();
      area.select();
    }
    return 'selected';
  }
}

const stepsStyle: CSSProperties = {
  margin: 0,
  paddingLeft: 20,
  fontSize: 13,
  color: cssVar('text'),
};

const blockStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
};

const blockHeadStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 12,
};

const copyBtnStyle: CSSProperties = {
  height: 28,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  flex: 'none',
};

const scriptStyle: CSSProperties = {
  width: '100%',
  height: 220,
  resize: 'vertical',
  boxSizing: 'border-box',
  margin: 0,
  padding: 12,
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 11.5,
  lineHeight: 1.45,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  whiteSpace: 'pre',
  overflow: 'auto',
};
