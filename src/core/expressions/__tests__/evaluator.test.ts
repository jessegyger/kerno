import { describe, it, expect } from 'vitest';
import { evaluateExpression } from '../evaluator';

describe('Expression Evaluator', () => {
  it('evaluates basic arithmetic and precedence', () => {
    expect(evaluateExpression('2 + 3 * 4').value).toBe(14);
    expect(evaluateExpression('(2 + 3) * 4').value).toBe(20);
    expect(evaluateExpression('10 / 2 - 1').value).toBe(4);
    expect(evaluateExpression('2 ^ 3').value).toBe(8);
  });

  it('handles length units converted to base mm', () => {
    expect(evaluateExpression('10mm').value).toBe(10);
    expect(evaluateExpression('1cm').value).toBe(10);
    expect(evaluateExpression('1in').value).toBeCloseTo(25.4, 5);
    expect(evaluateExpression('10mm + 20mm').value).toBe(30);
  });

  it('handles math functions and constants', () => {
    expect(evaluateExpression('sin(0)').value).toBe(0);
    expect(evaluateExpression('cos(0)').value).toBe(1);
    expect(evaluateExpression('sqrt(16)').value).toBe(4);
    expect(evaluateExpression('min(10, 5, 20)').value).toBe(5);
    expect(evaluateExpression('max(10, 5, 20)').value).toBe(20);
    expect(evaluateExpression('pi').value).toBeCloseTo(Math.PI, 6);
  });

  it('evaluates variables from context', () => {
    const ctx = { variables: { width: 80, wall: 3 } };
    expect(evaluateExpression('width / 2 + wall', ctx).value).toBe(43);
  });

  it('supports Fusion-style semicolon args, comparisons, booleans, and if()', () => {
    const ctx = {
      variables: {
        UnitsWidth: 2,
        UnitsHeight: 6,
        _GridfinityWidthUnit: 42,
        _GridfinityTolerance: 0.5,
        EnableScoop: 1,
        MagnetDiameter: 6.5,
      },
    };
    expect(evaluateExpression('( max(1; UnitsWidth) * _GridfinityWidthUnit ) - _GridfinityTolerance', ctx).value).toBeCloseTo(83.5, 5);
    expect(evaluateExpression('EnableScoop and UnitsHeight >= 2', ctx).value).toBe(1);
    expect(evaluateExpression('not false and (UnitsHeight == 6 or UnitsHeight < 2)', ctx).value).toBe(1);
    expect(evaluateExpression('if(UnitsHeight == 2; 7 mm; if(UnitsHeight == 3; 14 mm; 21 mm))', ctx).value).toBe(21);
    expect(evaluateExpression('min(max(MagnetDiameter; 2 mm); 9.5 mm)', ctx).value).toBe(6.5);
  });
});
