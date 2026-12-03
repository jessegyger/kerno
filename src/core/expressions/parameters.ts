/**
 * Turn the document parameter table into values the expression evaluator can see.
 * Values stay in millimeters and radians.
 */
import { z } from 'zod';
import { DocumentModel, Expression, UnitKind } from '../document/types';
import { EvalContext, evaluateExpression } from './evaluator';
import {
  type DisplayLengthUnit,
  getActiveLengthUnit,
  lengthUnitFactor,
  Quantity,
} from './units';

export type ExpressionInput = string | number | Expression;

export const UnitKindSchema = z.enum(['length', 'angle', 'count', 'scalar', 'area', 'volume', 'boolean']);

export const ExpressionSchema = z.object({
  expr: z.string(),
  unit: UnitKindSchema,
});

export const ExprInputSchema = z.union([z.string(), z.number(), ExpressionSchema]);

export function asExprString(value: ExpressionInput): string {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? value : value.expr;
}

export function toExpression(value: ExpressionInput, unit: UnitKind = 'length'): Expression {
  if (typeof value === 'number') return { expr: String(value), unit };
  return typeof value === 'string' ? { expr: value, unit } : value;
}

export function parameterContext(doc: DocumentModel): EvalContext {
  const pending = Object.values(doc.parameters);
  const variables: Record<string, number | Quantity> = {};
  // The bound is the original count. Resolving one shrinks `pending`, so a
  // dependent variable still gets a later pass.
  const passes = pending.length;

  for (let pass = 0; pass < passes && pending.length > 0; pass++) {
    let progressed = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      try {
        variables[pending[i].name] = evaluateExpression(asExprString(pending[i].expr), { variables });
        pending.splice(i, 1);
        progressed = true;
      } catch {
        // Depends on a parameter that is not resolved yet.
      }
    }
    if (!progressed) break;
  }

  return { variables };
}

/** A length expression, in millimeters. A unitless number is millimeters. */
export function lengthMm(expr: ExpressionInput, ctx: EvalContext): number {
  const text = asExprString(expr);
  const quantity = evaluateExpression(text, ctx);
  const isLength = quantity.dim.length === 1 && quantity.dim.angle === 0;
  const isScalar = quantity.dim.length === 0 && quantity.dim.angle === 0;
  if (!isLength && !isScalar) {
    throw new Error(`Expected a length, got '${text}'`);
  }
  if (!Number.isFinite(quantity.value)) {
    throw new Error(`Length '${text}' is not a finite number`);
  }
  return quantity.value;
}

/**
 * Evaluates a user-typed length input in millimeters using the active display unit
 * for bare unitless numbers (e.g. typing `2` while in Inches returns 50.8 mm).
 * Explicit units (`10 mm`, `2.5 cm`, `1"`, `5'5"`, `3/4"`) and length variables
 * always evaluate in their own unit.
 */
export function userLengthMm(
  expr: ExpressionInput,
  ctx: EvalContext,
  unit: DisplayLengthUnit = getActiveLengthUnit(),
): number {
  const text = asExprString(expr);
  const quantity = evaluateExpression(text, ctx);
  const isLength = quantity.dim.length === 1 && quantity.dim.angle === 0;
  const isScalar = quantity.dim.length === 0 && quantity.dim.angle === 0;
  if (!isLength && !isScalar) {
    throw new Error(`Expected a length, got '${text}'`);
  }
  if (!Number.isFinite(quantity.value)) {
    throw new Error(`Length '${text}' is not a finite number`);
  }
  return isScalar ? quantity.value * lengthUnitFactor(unit) : quantity.value;
}

/**
 * Converts a user-typed length string into a self-describing Expression so stored
 * `.krno` features keep their exact physical size even if display units change later.
 */
export function toLengthExpression(
  value: ExpressionInput,
  ctx: EvalContext = { variables: {} },
  unit: DisplayLengthUnit = getActiveLengthUnit(),
): Expression {
  if (typeof value !== 'string') return toExpression(value, 'length');
  const trimmed = value.trim();
  if (!trimmed || unit === 'mm') return { expr: trimmed || '0', unit: 'length' };
  try {
    const q = evaluateExpression(trimmed, ctx);
    if (q.dim.length === 0 && q.dim.angle === 0) {
      const needsParens = /[+\-*/%^()]/.test(trimmed.replace(/^[+-]/, ''));
      return {
        expr: needsParens ? `(${trimmed}) * 1 ${unit}` : `${trimmed} ${unit}`,
        unit: 'length',
      };
    }
  } catch {
    // Keep raw text if invalid so validation reports the original input
  }
  return { expr: trimmed, unit: 'length' };
}

/** An angle expression, in degrees. A unitless number is degrees. */
export function angleDeg(expr: ExpressionInput, ctx: EvalContext): number {
  const text = asExprString(expr);
  const quantity = evaluateExpression(text, ctx);
  const isAngle = quantity.dim.length === 0 && quantity.dim.angle === 1;
  const isScalar = quantity.dim.length === 0 && quantity.dim.angle === 0;
  if (!isAngle && !isScalar) {
    throw new Error(`Expected an angle, got '${text}'`);
  }
  if (!Number.isFinite(quantity.value)) {
    throw new Error(`Angle '${text}' is not a finite number`);
  }
  return isAngle ? (quantity.value * 180) / Math.PI : quantity.value;
}
