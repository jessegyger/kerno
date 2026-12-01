/**
 * Named variables are document parameters. An input keeps the name, and
 * evaluation reads the current value, so editing the variable updates every use.
 */
import { DocumentModel, Parameter, UnitKind } from '../document/types';
import { EvalContext, evaluateExpression } from './evaluator';
import { asExprString, parameterContext } from './parameters';
import { Dimension, formatQuantity, Quantity } from './units';

const RESERVED = new Set([
  'pi',
  'e',
  'tau',
  'true',
  'false',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sqrt',
  'abs',
  'min',
  'max',
  'clamp',
  'round',
  'floor',
  'ceil',
  'mm',
  'um',
  'cm',
  'm',
  'in',
  'ft',
  'yd',
  'mil',
  'thou',
  'deg',
  'rad',
  'turn',
  'grad',
]);

/** Keys whose string values are expressions, not names or ids. */
const EXPRESSION_KEYS = new Set([
  'expr',
  'length',
  'angle',
  'radius',
  'minor',
  'distance',
  'distance1',
  'distance2',
  'angle2',
  'width',
  'depth',
  'height',
  'tx',
  'ty',
  'tz',
  'rx',
  'ry',
  'rz',
]);

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

export function isVariableName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toLowerCase());
}

export function variableNameIssue(
  name: string,
  parameters: Record<string, Parameter>,
  exceptId?: string,
): string | null {
  const trimmed = name.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return 'Use a name like width or hole_count.';
  if (RESERVED.has(trimmed.toLowerCase())) return `'${trimmed}' is reserved.`;
  const clash = Object.values(parameters).find(
    (param) => param.id !== exceptId && param.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (clash) return `There is already a variable named ${clash.name}.`;
  return null;
}

/**
 * The name he typed. A space becomes an underscore. When that name is taken,
 * the next free one is the same text plus a short number, and the add or rename continues.
 */
export function freeVariableName(
  name: string,
  parameters: Record<string, Parameter>,
  exceptId?: string,
): { name: string } | { error: string } {
  const trimmed = name.trim().replace(/ /g, '_');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return { error: 'Use a name like width or hole_count.' };
  if (RESERVED.has(trimmed.toLowerCase())) return { error: `'${trimmed}' is reserved.` };
  const taken = (candidate: string) =>
    Object.values(parameters).some(
      (param) => param.id !== exceptId && param.name.toLowerCase() === candidate.toLowerCase(),
    );
  if (!taken(trimmed)) return { name: trimmed };
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${trimmed}${suffix}`;
    if (!RESERVED.has(candidate.toLowerCase()) && !taken(candidate)) return { name: candidate };
  }
  return { error: `There is already a variable named ${trimmed}.` };
}

export function orderedParameters(parameters: Record<string, Parameter>): Parameter[] {
  return Object.values(parameters);
}

export function contextForParameters(parameters: Record<string, Parameter>): EvalContext {
  return parameterContext({ parameters } as DocumentModel);
}

function isIdentChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

/** The identifier the caret is in, including the character just typed. */
export function identifierSpan(text: string, caret: number): { start: number; end: number } | null {
  if (!text) return null;
  const at = Math.max(0, Math.min(caret, text.length));
  let index = at;
  if (index > 0 && !isIdentChar(text[index]) && isIdentChar(text[index - 1])) index -= 1;
  if (index >= text.length || !isIdentChar(text[index])) return null;
  if (!/[A-Za-z_]/.test(text[index]) && !(index > 0 && /[A-Za-z_]/.test(text[index - 1]))) return null;
  let start = index;
  while (start > 0 && isIdentChar(text[start - 1])) start -= 1;
  if (!/[A-Za-z_]/.test(text[start])) return null;
  let end = start + 1;
  while (end < text.length && isIdentChar(text[end])) end += 1;
  if (at < start || at > end) return null;
  return { start, end };
}

export function matchingVariableNames(prefix: string, names: readonly string[]): string[] {
  const needle = prefix.toLowerCase();
  if (!needle) return [];
  return names.filter((name) => name.toLowerCase().startsWith(needle));
}

export interface VariableOffer {
  start: number;
  end: number;
  prefix: string;
  names: string[];
}

export function variableOffer(text: string, caret: number, names: readonly string[]): VariableOffer | null {
  const span = identifierSpan(text, caret);
  if (!span) return null;
  const prefix = text.slice(span.start, span.end);
  const matches = matchingVariableNames(prefix, names);
  if (matches.length === 0) return null;
  return { ...span, prefix, names: matches };
}

export function acceptVariableName(
  text: string,
  caret: number,
  name: string,
): { text: string; caret: number } | null {
  const span = identifierSpan(text, caret);
  if (!span) return null;
  const next = text.slice(0, span.start) + name + text.slice(span.end);
  return { text: next, caret: span.start + name.length };
}

export function rewriteIdentifier(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  IDENT.lastIndex = 0;
  return text.replace(IDENT, (token) => (token === from ? to : token));
}

export function expressionMentions(text: string, name: string): boolean {
  IDENT.lastIndex = 0;
  for (const match of text.matchAll(IDENT)) {
    if (match[0] === name) return true;
  }
  return false;
}

/** Flip the sign of an expression without touching a plain number's formatting. */
export function negateExpression(expr: string): string {
  const trimmed = expr.trim();
  if (trimmed.startsWith('-(') && trimmed.endsWith(')')) return trimmed.slice(2, -1);
  if (trimmed.startsWith('-')) return trimmed.slice(1).trim();
  return `-(${trimmed})`;
}

export function principalAxis(dir: readonly number[]): 0 | 1 | 2 | null {
  const ax = dir.map((value) => Math.abs(value));
  const dominant = (index: 0 | 1 | 2) => ax[index] > 0.999 && ax.filter((_, i) => i !== index).every((value) => value < 1e-6);
  if (dominant(0)) return 0;
  if (dominant(1)) return 1;
  if (dominant(2)) return 2;
  return null;
}

/**
 * A typed expression on a principal move axis. The stored text evaluates to the
 * component, so a later edit of the variable moves the body again.
 */
export function expressionOnAxis(
  dir: readonly number[],
  text: string,
): { axis: 0 | 1 | 2; expr: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const axis = principalAxis(dir);
  if (axis === null) return null;
  const expr = dir[axis] < 0 ? negateExpression(trimmed) : trimmed;
  return { axis, expr };
}

function dimensionFits(kind: UnitKind, dim: Dimension): boolean {
  if (kind === 'length') return dim.angle === 0 && (dim.length === 0 || dim.length === 1);
  if (kind === 'angle') return dim.length === 0 && (dim.angle === 0 || dim.angle === 1);
  if (kind === 'area') return dim.angle === 0 && dim.length === 2;
  if (kind === 'volume') return dim.angle === 0 && dim.length === 3;
  return dim.length === 0 && dim.angle === 0;
}

export function expressionIssue(expr: string, ctx: EvalContext, unitKind: UnitKind): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return 'Enter a value.';
  try {
    const quantity = evaluateExpression(trimmed, ctx);
    if (!Number.isFinite(quantity.value)) return 'Not a finite number.';
    if (!dimensionFits(unitKind, quantity.dim)) return `Expected a ${unitKind}.`;
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function contextWithout(ctx: EvalContext, name: string): EvalContext {
  if (ctx.variables[name] === undefined) return ctx;
  const variables = { ...ctx.variables };
  delete variables[name];
  return { variables };
}

export function variableValueLabel(
  param: Parameter,
  ctx: EvalContext,
  units: { length: DocumentModel['units']['length']; angle: DocumentModel['units']['angle'] },
): { label: string; error: string | null } {
  const resolved = ctx.variables[param.name];
  if (resolved !== undefined) {
    const quantity: Quantity = typeof resolved === 'number' ? { value: resolved, dim: { length: 0, angle: 0 } } : resolved;
    if (!dimensionFits(param.unitKind, quantity.dim)) {
      return { label: formatQuantity(quantity.value, quantity.dim, units.length, units.angle), error: `Expected a ${param.unitKind}.` };
    }
    return { label: formatQuantity(quantity.value, quantity.dim, units.length, units.angle), error: null };
  }
  const error = expressionIssue(asExprString(param.expr), contextWithout(ctx, param.name), param.unitKind);
  return { label: '', error: error ?? 'This variable did not resolve.' };
}

function rewriteNode(value: unknown, key: string | null, from: string, to: string): { value: unknown; changed: boolean } {
  if (typeof value === 'string') {
    if (!key || !EXPRESSION_KEYS.has(key)) return { value, changed: false };
    const next = rewriteIdentifier(value, from, to);
    return { value: next, changed: next !== value };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const mapped = rewriteNode(item, null, from, to);
      if (mapped.changed) changed = true;
      return mapped.value;
    });
    return { value: changed ? next : value, changed };
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const record = value as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(record)) {
      const mapped = rewriteNode(child, childKey, from, to);
      next[childKey] = mapped.value;
      if (mapped.changed) changed = true;
    }
    return { value: changed ? next : value, changed };
  }
  return { value, changed: false };
}

export function rewriteDocumentIdentifiers(doc: DocumentModel, from: string, to: string): DocumentModel {
  if (!from || from === to) return doc;
  const mapped = rewriteNode(doc, null, from, to);
  return mapped.changed ? (mapped.value as DocumentModel) : doc;
}

export function countVariableUses(doc: DocumentModel, name: string, exceptId?: string): number {
  let count = 0;
  const visit = (value: unknown, key: string | null, skip: boolean) => {
    if (skip) return;
    if (typeof value === 'string') {
      if (key && EXPRESSION_KEYS.has(key) && expressionMentions(value, name)) count += 1;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, null, false);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
        visit(child, childKey, false);
      }
    }
  };
  for (const [id, param] of Object.entries(doc.parameters)) {
    if (id === exceptId) continue;
    visit(param.expr, 'expr', false);
  }
  visit(doc.features, null, false);
  return count;
}

export function reorderParameters(doc: DocumentModel, ids: readonly string[]): DocumentModel {
  const current = doc.parameters;
  const next: Record<string, Parameter> = {};
  const seen = new Set<string>();
  for (const id of ids) {
    const param = current[id];
    if (!param || seen.has(id)) continue;
    next[id] = param;
    seen.add(id);
  }
  for (const [id, param] of Object.entries(current)) {
    if (!seen.has(id)) next[id] = param;
  }
  const same = Object.keys(current).every((id, index) => Object.keys(next)[index] === id);
  return same ? doc : { ...doc, parameters: next };
}
