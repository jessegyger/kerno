/**
 * Colored chrome icons for File / Insert menu entries that otherwise blend into
 * muted toolbar text. Colors track theme palette tokens.
 */
import { Boxes, Layers, Printer, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { cssVar } from './theme';

function Tint({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', color, flex: 'none' }}>
      {children}
    </span>
  );
}

/** Autodesk/Fusion-adjacent orange via construction palette. */
export function FusionLibraryIcon({ size = 15 }: { size?: number }) {
  return (
    <Tint color={cssVar('palette-construction')}>
      <Boxes size={size} />
    </Tint>
  );
}

/** Green parts/library cue via primitives palette. */
export function AssetsIcon({ size = 15 }: { size?: number }) {
  return (
    <Tint color={cssVar('palette-primitives')}>
      <Layers size={size} />
    </Tint>
  );
}

/** Brand accent so Prepare-to-Print stands out from chrome. */
export function PrintIcon({ size = 15 }: { size?: number }) {
  return (
    <Tint color={cssVar('accent')}>
      <Printer size={size} />
    </Tint>
  );
}

/** Printer & filament profiles cue via solid palette. */
export function PrintProfilesIcon({ size = 15 }: { size?: number }) {
  return (
    <Tint color={cssVar('palette-solid')}>
      <SlidersHorizontal size={size} />
    </Tint>
  );
}
