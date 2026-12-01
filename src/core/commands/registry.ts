/**
 * Command Registry & API Gateway
 * "Everything is an API Endpoint" — human UI and AI agents use identical commands.
 */
import { z } from 'zod';
import { DocumentModel } from '../document/types';

export interface Command<P = unknown> {
  type: string;
  version: number;
  params: P;
  meta?: {
    source: 'ui' | 'ai' | 'macro' | 'test';
    label?: string;
  };
}

export interface Transaction {
  label: string;
  commands: Command[];
}

export interface CommandHandler<P = unknown> {
  type: string;
  version: number;
  description: string;
  schema: z.ZodType<P>;
  execute: (doc: DocumentModel, params: P, meta?: Command['meta']) => DocumentModel;
}

export class CommandRegistry {
  private handlers = new Map<string, CommandHandler<any>>();

  public register<P>(handler: CommandHandler<P>): void {
    if (this.handlers.has(handler.type)) {
      throw new Error(`Command '${handler.type}' is already registered.`);
    }
    this.handlers.set(handler.type, handler);
  }

  public get<P>(type: string): CommandHandler<P> | undefined {
    return this.handlers.get(type);
  }

  public validate<P>(cmd: Command<P>): P {
    const handler = this.handlers.get(cmd.type);
    if (!handler) {
      throw new Error(`Unknown command type '${cmd.type}'.`);
    }
    return parseParams(handler.schema, cmd.params);
  }

  public execute<P>(doc: DocumentModel, cmd: Command<P>, options?: { dryRun?: boolean }): DocumentModel {
    const handler = this.handlers.get(cmd.type);
    if (!handler) {
      throw new Error(`Unknown command type '${cmd.type}'.`);
    }
    const validatedParams = parseParams(handler.schema, cmd.params);
    const target = options?.dryRun ? structuredClone(doc) : doc;
    return handler.execute(target, validatedParams, cmd.meta);
  }

  public dryRun(
    doc: DocumentModel,
    cmdOrTxn: Command | Transaction,
  ): { ok: true; doc: DocumentModel } | { ok: false; doc: DocumentModel; error: string } {
    const commands = 'commands' in cmdOrTxn ? cmdOrTxn.commands : [cmdOrTxn];
    let cur = structuredClone(doc);
    try {
      for (const cmd of commands) {
        cur = this.execute(cur, cmd);
      }
      return { ok: true, doc: cur };
    } catch (err) {
      return {
        ok: false,
        doc,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Export all command schemas as JSON-Schema for AI tool calling / MCP
   */
  public exportToolSchemas(): Array<{ name: string; description: string; parameters: unknown }> {
    const tools: Array<{ name: string; description: string; parameters: unknown }> = [];
    for (const [name, handler] of this.handlers.entries()) {
      const base = zodToJsonSchema(handler.schema) as {
        type?: string;
        properties?: Record<string, unknown>;
        required?: string[];
      };
      tools.push({
        name,
        description: handler.description,
        parameters: {
          ...base,
          type: 'object',
          properties: {
            ...(base.properties ?? {}),
            dryRun: { type: 'boolean' },
          },
          required: base.required ?? [],
        },
      });
    }
    return tools;
  }
}

const OUTLINE_SENTENCE =
  'outline must be a closed loop of [x, y] points, or a list of those loops. Example: [[[0,0],[30,0],[30,40],[0,40]]].';

/** One sentence for the chat. A Zod issue list is not a reply. */
export function validationSentence(error: z.ZodError): string {
  if (error.issues.some((issue) => issue.path.includes('outline'))) return OUTLINE_SENTENCE;
  const issue = error.issues[0];
  if (!issue) return 'That command is not valid.';
  const message = issue.message.trim().replace(/\s+/g, ' ');
  const sentence = /[.!?]$/.test(message) ? message : `${message}.`;
  const where = issue.path.map(String).join('.');
  return where ? `${where}: ${sentence}` : sentence;
}

function parseParams<P>(schema: z.ZodType<P>, params: unknown): P {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  throw new Error(validationSentence(parsed.error));
}

export function zodToJsonSchema(schema: z.ZodType): unknown {
  if (schema instanceof z.ZodObject) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(schema.shape)) {
      const field = value as z.ZodType;
      properties[key] = zodToJsonSchema(field);
      if (!(field instanceof z.ZodOptional) && !(field instanceof z.ZodDefault)) {
        required.push(key);
      }
    }
    return { type: 'object', properties, required };
  }
  if (schema instanceof z.ZodOptional) return zodToJsonSchema(schema.unwrap());
  if (schema instanceof z.ZodNullable) {
    return { anyOf: [zodToJsonSchema(schema.unwrap()), { type: 'null' }] };
  }
  if (schema instanceof z.ZodDefault) return zodToJsonSchema(schema._def.innerType);
  if (schema instanceof z.ZodEffects) return zodToJsonSchema(schema._def.schema);
  if (schema instanceof z.ZodString) return { type: 'string' };
  if (schema instanceof z.ZodNumber) return { type: 'number' };
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodLiteral) {
    return { const: schema.value, type: typeof schema.value };
  }
  if (schema instanceof z.ZodEnum) return { type: 'string', enum: [...schema.options] };
  if (schema instanceof z.ZodNativeEnum) {
    return { enum: Object.values(schema.enum) };
  }
  if (schema instanceof z.ZodArray) {
    return { type: 'array', items: zodToJsonSchema(schema.element) };
  }
  if (schema instanceof z.ZodTuple) {
    const items = (schema.items as z.ZodType[]).map(zodToJsonSchema);
    return {
      type: 'array',
      prefixItems: items,
      minItems: items.length,
      maxItems: items.length,
    };
  }
  if (schema instanceof z.ZodUnion) {
    return { anyOf: (schema.options as z.ZodType[]).map(zodToJsonSchema) };
  }
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const options = Array.from(schema.options.values()) as z.ZodType[];
    return { anyOf: options.map(zodToJsonSchema) };
  }
  if (schema instanceof z.ZodRecord) {
    return {
      type: 'object',
      propertyNames: zodToJsonSchema(schema.keySchema),
      additionalProperties: zodToJsonSchema(schema.valueSchema),
    };
  }
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) {
    return {
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'object', additionalProperties: true },
        { type: 'array' },
        { type: 'null' },
      ],
    };
  }
  return {};
}

export const globalCommandRegistry = new CommandRegistry();
