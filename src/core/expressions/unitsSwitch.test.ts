import { afterEach, describe, expect, it } from 'vitest';
import { evaluateExpression } from './evaluator';
import { lengthMm, toLengthExpression, userLengthMm } from './parameters';
import {
  formatAreaValue,
  formatLength,
  formatLengthNumber,
  formatQuantity,
  formatUserLength,
  formatVolumeValue,
  getActiveLengthUnit,
  setActiveLengthUnit,
} from './units';
import { formatArea, formatMm } from '../../measure/measureMath';
import { useSettingsStore } from '../../ui/settingsStore';

const emptyCtx = { variables: {} };

describe('Fusion-style imperial & fractional length expressions', () => {
  afterEach(() => {
    setActiveLengthUnit('mm');
    useSettingsStore.getState().setDisplayUnit('mm');
  });

  it('evaluates inch quotes, foot quotes, cm, and smart quotes to mm', () => {
    expect(evaluateExpression('1"', emptyCtx).value).toBeCloseTo(25.4, 6);
    expect(evaluateExpression('2.5 in', emptyCtx).value).toBeCloseTo(63.5, 6);
    expect(evaluateExpression('10 cm', emptyCtx).value).toBeCloseTo(100, 6);
    expect(evaluateExpression("1'", emptyCtx).value).toBeCloseTo(304.8, 6);
    expect(evaluateExpression('1″', emptyCtx).value).toBeCloseTo(25.4, 6);
    expect(evaluateExpression('5′5″', emptyCtx).value).toBeCloseTo(1651, 6);
  });

  it('evaluates compound feet & inches like Fusion 360', () => {
    expect(evaluateExpression(`5'5"`, emptyCtx).value).toBeCloseTo(65 * 25.4, 6);
    expect(evaluateExpression(`5' 5"`, emptyCtx).value).toBeCloseTo(65 * 25.4, 6);
    expect(evaluateExpression(`5' 5.5"`, emptyCtx).value).toBeCloseTo(65.5 * 25.4, 6);
    expect(evaluateExpression(`5' 5 1/2"`, emptyCtx).value).toBeCloseTo(65.5 * 25.4, 6);
    expect(evaluateExpression(`5' 1/2"`, emptyCtx).value).toBeCloseTo(60.5 * 25.4, 6);
    expect(evaluateExpression(`5' 6`, emptyCtx).value).toBeCloseTo(66 * 25.4, 6);
    expect(evaluateExpression(`-5'5"`, emptyCtx).value).toBeCloseTo(-65 * 25.4, 6);
  });

  it('evaluates simple and mixed fractions with units', () => {
    expect(evaluateExpression('3/4"', emptyCtx).value).toBeCloseTo(0.75 * 25.4, 6);
    expect(evaluateExpression('1/2 in', emptyCtx).value).toBeCloseTo(12.7, 6);
    expect(evaluateExpression('1/2 cm', emptyCtx).value).toBeCloseTo(5, 6);
    expect(evaluateExpression('1 1/2"', emptyCtx).value).toBeCloseTo(1.5 * 25.4, 6);
    expect(evaluateExpression('2 3/8 in', emptyCtx).value).toBeCloseTo(2.375 * 25.4, 6);
    expect(evaluateExpression("1 1/4'", emptyCtx).value).toBeCloseTo(1.25 * 304.8, 6);
  });

  it('supports arithmetic combining feet, inches, and metric units', () => {
    expect(evaluateExpression(`5'5" / 2`, emptyCtx).value).toBeCloseTo((65 * 25.4) / 2, 6);
    expect(evaluateExpression(`10 cm + 1"`, emptyCtx).value).toBeCloseTo(125.4, 6);
    expect(evaluateExpression(`5' - 2"`, emptyCtx).value).toBeCloseTo(58 * 25.4, 6);
  });
});

describe('Display unit switch (mm / cm / in) without resizing existing models', () => {
  afterEach(() => {
    setActiveLengthUnit('mm');
    useSettingsStore.getState().setDisplayUnit('mm');
  });

  it('defaults to metric mm', () => {
    expect(getActiveLengthUnit()).toBe('mm');
    expect(useSettingsStore.getState().displayUnit).toBe('mm');
  });

  it('keeps stored bare-number lengthMm in mm even when display unit is inches or cm', () => {
    setActiveLengthUnit('in');
    expect(lengthMm('25.4', emptyCtx)).toBeCloseTo(25.4, 6);
    setActiveLengthUnit('cm');
    expect(lengthMm('25.4', emptyCtx)).toBeCloseTo(25.4, 6);
  });

  it('interprets bare user inputs in the active display unit while preserving explicit units', () => {
    setActiveLengthUnit('in');
    expect(userLengthMm('2', emptyCtx)).toBeCloseTo(50.8, 6);
    expect(userLengthMm('1 1/2', emptyCtx)).toBeCloseTo(38.1, 6);
    expect(userLengthMm('10 mm', emptyCtx)).toBeCloseTo(10, 6);
    expect(userLengthMm('5 cm', emptyCtx)).toBeCloseTo(50, 6);
    expect(userLengthMm(`5'5"`, emptyCtx)).toBeCloseTo(1651, 6);

    setActiveLengthUnit('cm');
    expect(userLengthMm('2.5', emptyCtx)).toBeCloseTo(25, 6);
    expect(userLengthMm('1"', emptyCtx)).toBeCloseTo(25.4, 6);
  });

  it('persists bare user inputs with explicit units when active unit is cm or in', () => {
    setActiveLengthUnit('in');
    const exprIn = toLengthExpression('2', emptyCtx);
    expect(exprIn.expr).toBe('2 in');
    expect(lengthMm(exprIn, emptyCtx)).toBeCloseTo(50.8, 6);

    const exprFracIn = toLengthExpression('1 1/2', emptyCtx);
    expect(lengthMm(exprFracIn, emptyCtx)).toBeCloseTo(38.1, 6);

    // Explicit units are preserved verbatim
    const exprExplicit = toLengthExpression(`5'5"`, emptyCtx);
    expect(exprExplicit.expr).toBe(`5'5"`);
    expect(lengthMm(exprExplicit, emptyCtx)).toBeCloseTo(1651, 6);

    setActiveLengthUnit('cm');
    const exprCm = toLengthExpression('3.5', emptyCtx);
    expect(exprCm.expr).toBe('3.5 cm');
    expect(lengthMm(exprCm, emptyCtx)).toBeCloseTo(35, 6);
  });

  it('formats lengths, areas, volumes, and measure outputs in the active display unit', () => {
    setActiveLengthUnit('mm');
    expect(formatLength(25.4)).toBe('25.4 mm');
    expect(formatMm(25.4)).toBe('25.4 mm');
    expect(formatAreaValue(100)).toBe('100 mm²');
    expect(formatVolumeValue(1000)).toBe('1000 mm³');

    useSettingsStore.getState().setDisplayUnit('cm');
    expect(getActiveLengthUnit()).toBe('cm');
    expect(formatLength(25.4)).toBe('2.54 cm');
    expect(formatMm(25.4)).toBe('2.54 cm');
    expect(formatArea(100)).toBe('1 cm²');
    expect(formatVolumeValue(1000)).toBe('1 cm³');

    useSettingsStore.getState().setDisplayUnit('in');
    expect(getActiveLengthUnit()).toBe('in');
    expect(formatLengthNumber(25.4)).toBe('1');
    expect(formatLength(25.4)).toBe('1 in');
    expect(formatMm(25.4)).toBe('1 in');
    expect(formatLength(12.7)).toBe('0.5 in');
    expect(formatArea(25.4 * 25.4)).toBe('1 in²');
    expect(formatVolumeValue(25.4 ** 3)).toBe('1 in³');
    expect(formatQuantity(50.8, { length: 1, angle: 0 })).toBe('2 in');
  });

  it('round-trips dragged millimeter distances cleanly in mm, cm, and in modes without 25.4x blowup', () => {
    setActiveLengthUnit('in');
    const draggedIn = formatUserLength(25.4);
    expect(draggedIn).toBe('1');
    expect(userLengthMm(draggedIn, emptyCtx)).toBeCloseTo(25.4, 6);

    const draggedHalfIn = formatUserLength(12.7);
    expect(draggedHalfIn).toBe('0.5');
    expect(userLengthMm(draggedHalfIn, emptyCtx)).toBeCloseTo(12.7, 6);

    setActiveLengthUnit('cm');
    const draggedCm = formatUserLength(25.4);
    expect(draggedCm).toBe('2.54');
    expect(userLengthMm(draggedCm, emptyCtx)).toBeCloseTo(25.4, 6);
  });
});
