/**
 * Turn the document parameter table into values the expression evaluator can see.
 * Values stay in millimeters and radians.
 */
import { z } from 'zod';
import { DocumentModel, Expression, UnitKind } from '../document/types';
import { EvalContext, evaluateExpression } from './evaluator';
import { Quantity } from './units';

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
