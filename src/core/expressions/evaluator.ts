/**
 * Safe, unit-aware Pratt expression evaluator.
 * No eval(), no Function(). Complete deterministic evaluation.
 */
import {
  Quantity,
  Dimension,
  DIM_SCALAR,
  DIM_LENGTH,
  DIM_ANGLE,
  sameDimension,
  parseUnit,
} from './units';

export interface EvalContext {
  variables: Record<string, number | Quantity>;
  defaultUnit?: 'length' | 'angle' | 'scalar';
}

type TokenType =
  | 'NUMBER'
  | 'IDENT'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(input[i + 1]))) {
      const start = i;
      while (i < len && /[0-9.]/.test(input[i])) i++;
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        i++;
        if (i < len && (input[i] === '+' || input[i] === '-')) i++;
        while (i < len && /[0-9]/.test(input[i])) i++;
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), pos: start });
      continue;
    }

    if (/[a-zA-Z_°"']/.test(ch)) {
      const start = i;
      while (i < len && /[a-zA-Z0-9_°"']/.test(input[i])) i++;
      tokens.push({ type: 'IDENT', value: input.slice(start, i), pos: start });
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', pos: i++ });
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', pos: i++ });
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ type: 'COMMA', value: ch, pos: i++ });
      continue;
    }

    const two = input.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<>' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ type: 'OP', value: two === '<>' ? '!=' : two, pos: i });
      i += 2;
      continue;
    }

    if (['+', '-', '*', '/', '%', '^', '<', '>', '!'].includes(ch)) {
      tokens.push({ type: 'OP', value: ch, pos: i++ });
      continue;
    }

    throw new Error(`Unexpected character '${ch}' at index ${i}`);
  }

  tokens.push({ type: 'EOF', value: '', pos: len });
  return tokens;
}

class Parser {
  private tokens: Token[];
  private idx = 0;
  private ctx: EvalContext;

  constructor(tokens: Token[], ctx: EvalContext) {
    this.tokens = tokens;
    this.ctx = ctx;
  }

  private peek(): Token {
    return this.tokens[this.idx];
  }

  private advance(): Token {
    return this.tokens[this.idx++];
  }

  private match(type: TokenType, val?: string): boolean {
    const t = this.peek();
    if (t.type === type && (val === undefined || t.value === val)) {
      this.advance();
      return true;
    }
    return false;
  }

  public parse(): Quantity {
    const res = this.parseBinary(0);
    if (this.peek().type !== 'EOF') {
      throw new Error(`Unexpected token '${this.peek().value}' at index ${this.peek().pos}`);
    }
    return res;
  }

  private getPrecedence(op: string): number {
    switch (op) {
      case '||':
      case 'or':
        return 1;
      case '&&':
      case 'and':
        return 2;
      case '==':
      case '!=':
      case '<':
      case '<=':
      case '>':
      case '>=':
        return 3;
      case '+':
      case '-':
        return 4;
      case '*':
      case '/':
      case '%':
        return 5;
      case '^':
        return 6;
      default:
        return 0;
    }
  }

  private peekBinaryOp(): string | null {
    const tok = this.peek();
    if (tok.type === 'OP' && tok.value !== '!') return tok.value;
    if (tok.type === 'IDENT') {
      const lower = tok.value.toLowerCase();
      if (lower === 'and' || lower === 'or') return lower;
    }
    return null;
  }

  private parseBinary(minPrec: number): Quantity {
    let left = this.parseUnary();

    while (true) {
      const op = this.peekBinaryOp();
      if (!op) break;
      const prec = this.getPrecedence(op);
      if (prec < minPrec) break;

      this.advance(); // consume op
      const nextPrec = op === '^' ? prec : prec + 1; // right-associative for '^'
      const right = this.parseBinary(nextPrec);

      left = this.applyOp(op, left, right);
    }

    return left;
  }

  private parseUnary(): Quantity {
    const tok = this.peek();
    if (tok.type === 'OP' && (tok.value === '+' || tok.value === '-' || tok.value === '!')) {
      const op = this.advance().value;
      const operand = this.parseUnary();
      if (op === '!') return { value: operand.value === 0 ? 1 : 0, dim: DIM_SCALAR };
      return op === '-'
        ? { value: -operand.value, dim: operand.dim }
        : operand;
    }
    if (tok.type === 'IDENT' && tok.value.toLowerCase() === 'not') {
      this.advance();
      const operand = this.parseUnary();
      return { value: operand.value === 0 ? 1 : 0, dim: DIM_SCALAR };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Quantity {
    const tok = this.peek();

    if (tok.type === 'NUMBER') {
      this.advance();
      const val = parseFloat(tok.value);
      let dim: Dimension = DIM_SCALAR;
      let factor = 1.0;

      // Check if immediately followed by unit identifier (e.g. 50mm, 30deg)
      if (this.peek().type === 'IDENT') {
        const u = parseUnit(this.peek().value);
        if (u) {
          this.advance();
          dim = u.dim;
          factor = u.factor;
        }
      } else if (this.ctx.defaultUnit === 'length') {
        dim = DIM_LENGTH;
      } else if (this.ctx.defaultUnit === 'angle') {
        dim = DIM_ANGLE;
        factor = Math.PI / 180; // default angle entry is degrees
      }

      return { value: val * factor, dim };
    }

    if (tok.type === 'IDENT') {
      const name = this.advance().value;

      // Function call: e.g. sin(30deg)
      if (this.peek().type === 'LPAREN') {
        return this.parseFunctionCall(name);
      }

      // Built-in constants
      if (name.toLowerCase() === 'pi') return { value: Math.PI, dim: DIM_SCALAR };
      if (name.toLowerCase() === 'e') return { value: Math.E, dim: DIM_SCALAR };
      if (name.toLowerCase() === 'tau') return { value: Math.PI * 2, dim: DIM_SCALAR };
      if (name.toLowerCase() === 'true') return { value: 1, dim: DIM_SCALAR };
      if (name.toLowerCase() === 'false') return { value: 0, dim: DIM_SCALAR };

      // Variable lookup in context
      if (this.ctx.variables[name] !== undefined) {
        const v = this.ctx.variables[name];
        return typeof v === 'number' ? { value: v, dim: DIM_SCALAR } : v;
      }

      throw new Error(`Unknown identifier '${name}'`);
    }

    if (tok.type === 'LPAREN') {
      this.advance();
      const expr = this.parseBinary(0);
      if (!this.match('RPAREN')) {
        throw new Error(`Missing closing parenthesis`);
      }
      return expr;
    }

    throw new Error(`Unexpected token '${tok.value}'`);
  }

  private parseFunctionCall(name: string): Quantity {
    this.advance(); // consume '('
    const args: Quantity[] = [];

    if (!this.match('RPAREN')) {
      while (true) {
        args.push(this.parseBinary(0));
        if (this.match('COMMA')) continue;
        if (this.match('RPAREN')) break;
        throw new Error(`Expected ',' or ')' in function call`);
      }
    }

    const fn = name.toLowerCase();
    switch (fn) {
      case 'sin':
        return { value: Math.sin(args[0].value), dim: DIM_SCALAR };
      case 'cos':
        return { value: Math.cos(args[0].value), dim: DIM_SCALAR };
      case 'tan':
        return { value: Math.tan(args[0].value), dim: DIM_SCALAR };
      case 'asin':
        return { value: Math.asin(args[0].value), dim: DIM_ANGLE };
      case 'acos':
        return { value: Math.acos(args[0].value), dim: DIM_ANGLE };
      case 'atan':
        return { value: Math.atan(args[0].value), dim: DIM_ANGLE };
      case 'atan2':
        return { value: Math.atan2(args[0].value, args[1].value), dim: DIM_ANGLE };
      case 'sqrt':
        return { value: Math.sqrt(args[0].value), dim: args[0].dim };
      case 'abs':
        return { value: Math.abs(args[0].value), dim: args[0].dim };
      case 'min':
        return { value: Math.min(...args.map((a) => a.value)), dim: args[0].dim };
      case 'max':
        return { value: Math.max(...args.map((a) => a.value)), dim: args[0].dim };
      case 'clamp':
        return {
          value: Math.max(args[1].value, Math.min(args[0].value, args[2].value)),
          dim: args[0].dim,
        };
      case 'round':
        return { value: Math.round(args[0].value), dim: args[0].dim };
      case 'floor':
        return { value: Math.floor(args[0].value), dim: args[0].dim };
      case 'ceil':
        return { value: Math.ceil(args[0].value), dim: args[0].dim };
      case 'if':
        if (args.length < 3) throw new Error(`if() requires 3 arguments: if(condition, then, else)`);
        return args[0].value !== 0 ? args[1] : args[2];
      default:
        throw new Error(`Unknown function '${name}'`);
    }
  }

  private applyOp(op: string, a: Quantity, b: Quantity): Quantity {
    switch (op) {
      case '+':
        if (!sameDimension(a.dim, b.dim)) {
          throw new Error(`Dimension mismatch in addition: incompatible units`);
        }
        return { value: a.value + b.value, dim: a.dim };
      case '-':
        if (!sameDimension(a.dim, b.dim)) {
          throw new Error(`Dimension mismatch in subtraction: incompatible units`);
        }
        return { value: a.value - b.value, dim: a.dim };
      case '*':
        return {
          value: a.value * b.value,
          dim: { length: a.dim.length + b.dim.length, angle: a.dim.angle + b.dim.angle },
        };
      case '/':
        if (b.value === 0) throw new Error(`Division by zero`);
        return {
          value: a.value / b.value,
          dim: { length: a.dim.length - b.dim.length, angle: a.dim.angle - b.dim.angle },
        };
      case '%':
        return { value: a.value % b.value, dim: a.dim };
      case '^':
        return { value: Math.pow(a.value, b.value), dim: a.dim };
      case '==':
        return { value: Math.abs(a.value - b.value) <= 1e-9 ? 1 : 0, dim: DIM_SCALAR };
      case '!=':
        return { value: Math.abs(a.value - b.value) > 1e-9 ? 1 : 0, dim: DIM_SCALAR };
      case '<':
        return { value: a.value < b.value ? 1 : 0, dim: DIM_SCALAR };
      case '<=':
        return { value: a.value <= b.value + 1e-9 ? 1 : 0, dim: DIM_SCALAR };
      case '>':
        return { value: a.value > b.value ? 1 : 0, dim: DIM_SCALAR };
      case '>=':
        return { value: a.value >= b.value - 1e-9 ? 1 : 0, dim: DIM_SCALAR };
      case '&&':
      case 'and':
        return { value: a.value !== 0 && b.value !== 0 ? 1 : 0, dim: DIM_SCALAR };
      case '||':
      case 'or':
        return { value: a.value !== 0 || b.value !== 0 ? 1 : 0, dim: DIM_SCALAR };
      default:
        throw new Error(`Unsupported operator '${op}'`);
    }
  }
}

const UNIT_TOKEN_RE = '(?:"|\'|mm|cm|m|in|ft|yd|um|µm|mil|thou)';

/**
 * Rewrites Fusion 360-style imperial and fractional length notations into standard
 * arithmetic expressions before tokenization:
 * - Smart quotes (′, ’, ″, ”) -> ASCII ' / "
 * - Compound feet & inches: 5'5", 5' 5", 5' 5.5", 5' 5 1/2", 5' 1/2", 5' 6
 * - Mixed fractions: 1 1/2", 2 3/8 in, 1 1/4', 1 1/2
 * - Simple fractions with trailing unit: 3/4", 1/2 in, 1/2 cm
 */
export function preprocessLengthSyntax(input: string): string {
  let s = input
    .replace(/[\u2032\u2019]/g, "'")
    .replace(/[\u2033\u201D]/g, '"');

  // 1. Feet + mixed-fraction inches: e.g. 5' 5 1/2" or 5'5 1/2 in
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*'\s*(\d+)\s+(\d+)\s*\/\s*(\d+)\s*(?:"|in\b)?/gi,
    '((($1 ft) + (($2 + $3 / $4) * 1 in)))',
  );

  // 2. Feet + simple-fraction inches: e.g. 5' 1/2" or 5'1/2"
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*'\s*(\d+)\s*\/\s*(\d+)\s*(?:"|in\b)?/gi,
    '((($1 ft) + (($2 / $3) * 1 in)))',
  );

  // 3. Feet + decimal/integer inches: e.g. 5'5", 5' 5.5", 5' 6
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)\s*(?:"|in\b)?/gi,
    '(($1 ft) + ($2 in))',
  );

  // 4. Mixed fraction with trailing unit: e.g. 1 1/2", 2 3/8 in, 1 1/4'
  s = s.replace(
    new RegExp(`(?<![a-zA-Z0-9_.])(\\d+)\\s+(\\d+)\\s*\\/\\s*(\\d+)\\s*(${UNIT_TOKEN_RE})(?![a-zA-Z0-9_])`, 'gi'),
    '(($1 + $2 / $3) * 1 $4)',
  );

  // 5. Simple fraction with trailing unit: e.g. 3/4", 1/2 in, 1/2 cm
  s = s.replace(
    new RegExp(`(?<![a-zA-Z0-9_.])(\\d+)\\s*\\/\\s*(\\d+)\\s*(${UNIT_TOKEN_RE})(?![a-zA-Z0-9_])`, 'gi'),
    '(($1 / $2) * 1 $3)',
  );

  // 6. Bare mixed fraction without unit: e.g. 1 1/2
  s = s.replace(
    /(?<![a-zA-Z0-9_.])(\d+)\s+(\d+)\s*\/\s*(\d+)(?![a-zA-Z0-9_.])/g,
    '($1 + $2 / $3)',
  );

  return s;
}

/**
 * Evaluate an expression string with variable context and unit handling.
 */
export function evaluateExpression(exprStr: string, ctx: EvalContext = { variables: {} }): Quantity {
  const trimmed = exprStr.trim();
  if (!trimmed) {
    return { value: 0, dim: DIM_SCALAR };
  }
  const normalized = preprocessLengthSyntax(trimmed);
  const tokens = tokenize(normalized);
  const parser = new Parser(tokens, ctx);
  return parser.parse();
}
