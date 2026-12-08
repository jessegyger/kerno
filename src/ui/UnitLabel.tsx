import type { CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import type { DisplayLengthUnit } from '../core/expressions/units';
import { hudUnitStyle } from './hudStyles';

function toDisplayUnit(raw: string | undefined): DisplayLengthUnit {
  return raw === 'cm' || raw === 'in' ? raw : 'mm';
}

export function useDisplayLengthUnit(): DisplayLengthUnit {
  return useDocumentStore((s) => toDisplayUnit(s.document.units?.length));
}

export function LengthUnitLabel({ style }: { style?: CSSProperties }) {
  const unit = useDisplayLengthUnit();
  return <span style={style ?? hudUnitStyle}>{unit}</span>;
}
