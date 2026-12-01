import { describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../../solid/revolve';
import '../../solid/fillet';
import '../../solid/chamfer';
import '../../solid/combine';
import '../../solid/splitBody';
import '../../solid/mirror';
import '../../solid/move';
import '../../solid/removeFaces';
import '../../solid/import';
import { globalCommandRegistry } from '../../core/commands/registry';
import { globalObservationRegistry, globalQueryRegistry } from '../../core/commands/queries';
import { buildChatRequest, completeWithProvider, type ChatTool } from './providers';
import { toolAliases } from './toolNames';

const SAFE = /^[a-zA-Z0-9_-]+$/;

function chatTools(): ChatTool[] {
  return [
    ...globalCommandRegistry.exportToolSchemas().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: { type: 'object', properties: {} },
    })),
    ...globalQueryRegistry.exportSchemas(),
    ...globalObservationRegistry.exportSchemas(),
  ] as ChatTool[];
}

describe('provider tool names', () => {
  it('finds construction.offsetPlane.create as the first tool DeepSeek rejected', () => {
    const tools = chatTools();
    expect(tools[0]?.name).toBe('construction.offsetPlane.create');
    const aliases = toolAliases(tools.map((tool) => tool.name));
    expect(aliases.toProvider('construction.offsetPlane.create')).toBe('construction_offsetPlane_create');
    for (const tool of tools) {
      const alias = aliases.toProvider(tool.name);
      expect(alias).toMatch(SAFE);
      expect(aliases.toCommand(alias)).toBe(tool.name);
    }
    expect(aliases.toProvider('a.b')).toBe('a_b');
    const collided = toolAliases(['doc.rename', 'doc_rename']);
    expect(collided.toProvider('doc.rename')).toBe('doc_rename');
    expect(collided.toProvider('doc_rename')).toBe('doc_rename_2');
    expect(collided.toCommand('doc_rename')).toBe('doc.rename');
    expect(collided.toCommand('doc_rename_2')).toBe('doc_rename');
  });

  it('sends safe names to every provider and maps the call back to the command', async () => {
    const tools = chatTools().slice(0, 3);
    const messages = [
      {
        role: 'assistant' as const,
        text: '',
        toolCalls: [{ id: 'c1', name: 'construction.offsetPlane.create', arguments: { distance: '10 mm' } }],
      },
      { role: 'tool' as const, text: 'Done.', toolCallId: 'c1', toolName: 'construction.offsetPlane.create' },
    ];
    for (const provider of ['deepseek', 'chatgpt', 'grok', 'claude', 'gemini'] as const) {
      const request = buildChatRequest({
        provider,
        model: provider === 'deepseek' ? 'deepseek-chat' : 'model',
        apiKey: 'sk-test',
        system: 'Build or edit.',
        messages,
        tools,
        thinking: false,
      });
      const body = JSON.parse(request.body ?? '') as {
        tools?: Array<{ name?: string; function?: { name?: string }; functionDeclarations?: Array<{ name: string }> }>;
        messages?: Array<{ tool_calls?: Array<{ function: { name: string } }> }>;
        contents?: Array<{ parts: Array<{ functionCall?: { name: string }; functionResponse?: { name: string } }> }>;
      };
      const declared: string[] = [];
      for (const tool of body.tools ?? []) {
        if (tool.function?.name) declared.push(tool.function.name);
        if (tool.name) declared.push(tool.name);
        for (const fn of tool.functionDeclarations ?? []) declared.push(fn.name);
      }
      for (const message of body.messages ?? []) {
        for (const call of message.tool_calls ?? []) declared.push(call.function.name);
      }
      for (const content of body.contents ?? []) {
        for (const part of content.parts) {
          if (part.functionCall?.name) declared.push(part.functionCall.name);
          if (part.functionResponse?.name) declared.push(part.functionResponse.name);
        }
      }
      expect(declared.length).toBeGreaterThan(0);
      expect(declared.every((name) => SAFE.test(name))).toBe(true);
      expect(declared).toContain('construction_offsetPlane_create');
    }

    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body)) as { tools: Array<{ function: { name: string } }> };
      expect(sent.tools[0]?.function.name).toBe('construction_offsetPlane_create');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Created the plane.',
                tool_calls: [
                  {
                    id: 'call_1',
                    function: { name: 'construction_offsetPlane_create', arguments: '{"distance":"10 mm"}' },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const turn = await completeWithProvider(
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        apiKey: 'sk-test',
        system: 'Build or edit.',
        messages: [{ role: 'user', text: 'Offset a plane' }],
        tools,
        thinking: false,
      },
      fetchImpl,
    );
    expect(turn.toolCalls[0]).toEqual({
      id: 'call_1',
      name: 'construction.offsetPlane.create',
      arguments: { distance: '10 mm' },
    });
  });
});
