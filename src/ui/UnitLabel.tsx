import type { CSSProperties } from 'react';
import { useSettingsStore } from './settingsStore';
import { hudUnitStyle } from './hudStyles';

export function useDisplayLengthUnit() {
  return useSettingsStore((s) => s.displayUnit);
}

export function LengthUnitLabel({ style }: { style?: CSSProperties }) {
  const unit = useSettingsStore((s) => s.displayUnit);
  return <span style={style ?? hudUnitStyle}>{unit}</span>;
}
