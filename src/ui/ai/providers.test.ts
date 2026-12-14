import { describe, expect, it } from 'vitest';
import { aiRelayTarget } from '../../cloud/aiRelay';
import { globalCommandRegistry } from '../../core/commands/registry';
import { globalObservationRegistry, globalQueryRegistry } from '../../core/commands/queries';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../../solid/revolve';
import '../../solid/fillet';
import '../../solid/chamfer';
import '../../solid/shell';
import '../../solid/hole';
import '../../solid/combine';
import '../../solid/splitBody';
import '../../solid/mirror';
import '../../solid/patternRect';
import '../../solid/patternCirc';
import '../../solid/removeFaces';
import '../../construction/planes';
import {
  buildChatRequest,
  completeWithProvider,
  listProviderModels,
  modelChoices,
  pairedTranscript,
  parseListedModels,
  parseModelTurn,
  providerErrorMessage,
  sanitizeGeminiSchema,
  sendToProvider,
  trimTranscript,
  type TranscriptMessage,
} from './providers';
import { openProviderStream } from './stream';

describe('model providers', () => {
  it('uses only the models that key returned', () => {
    const live = parseListedModels('chatgpt', {
      data: [{ id: 'gpt-4.1' }, { id: 'whisper-1' }, { id: 'gpt-4.1-mini' }],
    });
    expect(modelChoices(live)).toEqual(['gpt-4.1', 'gpt-4.1-mini']);
    expect(modelChoices(null)).toEqual([]);
    expect(parseListedModels('gemini', {
      models: [
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      ],
    })).toEqual(['gemini-2.5-flash']);
  });

  it('reads a tool call from each provider shape', () => {
    expect(
      parseModelTurn('claude', {
        content: [
          { type: 'thinking', thinking: 'Looking at the sketch.' },
          { type: 'tool_use', id: 'tu_1', name: 'sketch.addLine', input: { sketch: 'sk' } },
        ],
      }).toolCalls,
    ).toEqual([{ id: 'tu_1', name: 'sketch.addLine', arguments: { sketch: 'sk' } }]);
    expect(
      parseModelTurn('gemini', {
        candidates: [{ content: { parts: [{ functionCall: { name: 'solid.extrude', args: { distance: '10 mm' } } }] } }],
      }).toolCalls[0]?.name,
    ).toBe('solid.extrude');
    expect(
      parseModelTurn('grok', {
        choices: [{ message: { content: 'Done.', tool_calls: [{ id: 'c1', function: { name: 'feature.delete', arguments: '{"id":"a"}' } }] } }],
      }).toolCalls,
    ).toEqual([{ id: 'c1', name: 'feature.delete', arguments: { id: 'a' } }]);
  });

  it('keeps tool results paired with the assistant call that produced them', () => {
    const history = pairedTranscript([
      { role: 'tool', text: 'orphan', toolCallId: 'old', toolName: 'sketch.create' },
      { role: 'user', text: 'Make a box' },
      {
        role: 'assistant',
        text: '',
        thinking: 'A 20 mm box.',
        toolCalls: [{ id: 'c1', name: 'sketch_create', arguments: {} }],
      },
      { role: 'tool', text: 'Done.', toolCallId: 'c1', toolName: 'sketch_create' },
      { role: 'assistant', text: 'The box is ready.' },
      { role: 'user', text: 'Make it taller' },
    ]);
    expect(history.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
    expect(history.some((message) => message.role === 'tool' && message.toolCallId === 'old')).toBe(false);
    const request = buildChatRequest({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-test',
      system: 'Build.',
      messages: history,
      tools: [],
      thinking: true,
    });
    const body = JSON.parse(request.body ?? '{}') as {
      messages: Array<{ role: string; tool_calls?: unknown; reasoning_content?: string; tool_call_id?: string }>;
    };
    const roles = body.messages.map((message) => message.role);
    expect(roles[0]).toBe('system');
    const toolAt = roles.indexOf('tool');
    expect(body.messages[toolAt - 1].tool_calls).toBeTruthy();
    expect(body.messages[toolAt - 1].reasoning_content).toBe('A 20 mm box.');
    expect(roles.filter((role) => role === 'tool').length).toBe(1);
  });

  it('strips the API key from an error and relays only when the browser blocks the call', async () => {
    expect(providerErrorMessage('{"error":{"message":"bad key sk-secret"}}', 'sk-secret')).toBe('bad key …');
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (String(url).startsWith('https://api.openai.com')) throw new Error('Failed to fetch');
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;
    const relayed = await sendToProvider(
      {
        provider: 'chatgpt',
        path: '/v1/models',
        method: 'GET',
        headers: { authorization: 'Bearer sk-secret' },
      },
      fetchImpl,
    );
    expect(relayed.status).toBe(200);
    expect(calls[1]).toBe('/api/ai/relay');
    expect(aiRelayTarget('chatgpt', '/v1/chat/completions')).toEqual({
      host: 'api.openai.com',
      path: '/v1/chat/completions',
    });
    expect(aiRelayTarget('chatgpt', 'https://example.com')).toBeNull();
    expect(aiRelayTarget('chatgpt', '/v1/../../secret')).toBeNull();
  });

  it('sanitizes every registered CAD tool schema for Gemini without prefixItems, const, or unsupported keys', () => {
    const FORBIDDEN = new Set(['prefixItems', 'const', 'additionalProperties', 'propertyNames', '$schema']);
    const assertClean = (node: unknown, path: string): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach((entry, i) => assertClean(entry, `${path}[${i}]`));
        return;
      }
      const rec = node as Record<string, unknown>;
      for (const [key, val] of Object.entries(rec)) {
        expect(FORBIDDEN.has(key), `Forbidden key "${key}" at ${path}`).toBe(false);
        if (key === 'type') expect(val, `Null type at ${path}`).not.toBe('null');
        assertClean(val, `${path}.${key}`);
      }
      if (rec.type === 'array') {
        expect(rec.items, `Array missing items at ${path}`).toBeTruthy();
      }
    };

    const tupleSchema = sanitizeGeminiSchema({
      type: 'object',
      properties: {
        pt: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 },
        kind: { const: 'rect', type: 'string' },
        opt: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        bag: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { type: 'number' } },
      },
      required: ['pt'],
    });
    assertClean(tupleSchema, 'tupleSchema');
    const props = tupleSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.pt).toEqual({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 });
    expect(props.kind).toEqual({ type: 'string', enum: ['rect'] });
    expect(props.opt).toEqual({ type: 'number', nullable: true });
    expect(props.bag).toEqual({ type: 'object' });

    const allTools = [
      ...globalCommandRegistry.exportToolSchemas(),
      ...globalQueryRegistry.exportSchemas(),
      ...globalObservationRegistry.exportSchemas(),
    ];
    expect(allTools.length).toBeGreaterThan(10);
    const req = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'test-key',
      system: 'Build.',
      messages: [{ role: 'user', text: 'Make a box' }],
      tools: allTools,
      thinking: true,
      thinkingLevel: 'high',
    });
    const body = JSON.parse(req.body ?? '{}') as {
      tools?: Array<{ functionDeclarations?: Array<{ name: string; parameters?: unknown; parametersJsonSchema?: unknown }> }>;
      generationConfig?: { maxOutputTokens?: number; thinkingConfig?: Record<string, unknown> };
    };
    const decls = body.tools?.[0]?.functionDeclarations ?? [];
    expect(decls.length).toBe(allTools.length);
    // Modern Gemini uses parametersJsonSchema (native JSON Schema 2020-12) and high maxOutputTokens
    expect(decls.some((d) => d.parametersJsonSchema !== undefined)).toBe(true);
    expect(decls.every((d) => d.parameters === undefined)).toBe(true);
    expect(body.generationConfig?.maxOutputTokens).toBe(65536);
    expect(body.generationConfig?.thinkingConfig).toEqual({
      thinkingLevel: 'HIGH',
      includeThoughts: true,
    });

    // Legacy schema fallback mode sanitizes EVERY registered tool cleanly under `parameters`
    const legacyReq = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'test-key',
      system: 'Build.',
      messages: [{ role: 'user', text: 'Make a box' }],
      tools: allTools,
      thinking: true,
      thinkingLevel: 'high',
      geminiLegacySchema: true,
    });
    const legacyBody = JSON.parse(legacyReq.body ?? '{}') as {
      tools?: Array<{ functionDeclarations?: Array<{ name: string; parameters?: unknown }> }>;
    };
    for (const decl of legacyBody.tools?.[0]?.functionDeclarations ?? []) {
      if (decl.parameters) assertClean(decl.parameters, decl.name);
    }
  });

  it('retries Gemini MALFORMED_FUNCTION_CALL once and surfaces MAX_TOKENS instead of silent Done', async () => {
    let calls = 0;
    const retryMock = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: 'Designing gears.', thought: true }] },
                finishReason: 'MALFORMED_FUNCTION_CALL',
              },
            ],
          })}\n\n`,
          { status: 200 },
        );
      }
      return new Response(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ functionCall: { name: 'sketch_create', args: { plane: 'XY' } } }],
              },
              finishReason: 'STOP',
            },
          ],
        })}\n\n`,
        { status: 200 },
      );
    }) as typeof fetch;

    const recovered = await completeWithProvider(
      {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        apiKey: 'k',
        system: 'Build.',
        messages: [{ role: 'user', text: 'Make gears' }],
        tools: [{ name: 'sketch.create', description: 'Create sketch', parameters: { type: 'object', properties: { plane: { type: 'string' } } } }],
        thinking: true,
        thinkingLevel: 'medium',
      },
      retryMock,
    );
    expect(calls).toBe(2);
    expect(recovered.toolCalls).toHaveLength(1);
    expect(recovered.toolCalls[0]?.name).toBe('sketch.create');

    const maxTokMock = (async () =>
      new Response(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: 'Still thinking...', thought: true }] },
              finishReason: 'MAX_TOKENS',
            },
          ],
        })}\n\n`,
        { status: 200 },
      )) as typeof fetch;

    const truncated = await completeWithProvider(
      {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        apiKey: 'k',
        system: 'Build.',
        messages: [{ role: 'user', text: 'Make gears' }],
        tools: [],
        thinking: true,
        thinkingLevel: 'high',
      },
      maxTokMock,
    );
    expect(truncated.text).toContain('MAX_TOKENS');

    // In-stream 503 high-demand error sent inside SSE data chunk must throw the real error, not print "Done."
    const inStreamErrMock = (async () =>
      new Response(
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Starting...', thought: true }] } }] })}\n\n` +
          `data: ${JSON.stringify({ error: { code: 503, message: 'This model is currently experiencing high demand.' } })}\n\n`,
        { status: 200 },
      )) as typeof fetch;

    await expect(
      completeWithProvider(
        {
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          apiKey: 'k',
          system: 'Build.',
          messages: [{ role: 'user', text: 'Make gears' }],
          tools: [],
          thinking: true,
          thinkingLevel: 'medium',
        },
        inStreamErrMock,
      ),
    ).rejects.toThrow(/high demand/i);

    // Prematurely dropped stream (thinking only, no finishReason) must report the drop instead of "Done."
    const droppedMock = (async () =>
      new Response(
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Thinking...', thought: true }] } }] })}\n\n`,
        { status: 200 },
      )) as typeof fetch;

    const dropped = await completeWithProvider(
      {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        apiKey: 'k',
        system: 'Build.',
        messages: [{ role: 'user', text: 'Make gears' }],
        tools: [],
        thinking: true,
        thinkingLevel: 'medium',
      },
      droppedMock,
    );
    expect(dropped.text).toMatch(/stream dropped/i);
  });

  it('sends thinkingBudget for Gemini 2.5, thinkingLevel for Gemini 4, and falls back gracefully on unsupported tiers', async () => {
    const req25 = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      apiKey: 'k',
      system: 's',
      messages: [{ role: 'user', text: 'hi' }],
      tools: [],
      thinking: true,
      thinkingLevel: 'high',
    });
    const body25 = JSON.parse(req25.body ?? '{}') as { generationConfig?: { thinkingConfig?: Record<string, unknown> } };
    expect(body25.generationConfig?.thinkingConfig).toEqual({ thinkingBudget: 12288, includeThoughts: true });

    const seenLevels: Array<string | undefined> = [];
    const fetchMock = (async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        generationConfig?: { thinkingConfig?: { thinkingLevel?: string } };
      };
      const lvl = parsed.generationConfig?.thinkingConfig?.thinkingLevel;
      seenLevels.push(lvl);
      if (lvl === 'XHIGH') {
        return new Response(JSON.stringify({ error: { message: 'thinkingLevel XHIGH not supported' } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Ready.' }] } }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const turn = await completeWithProvider(
      {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        apiKey: 'k',
        system: 's',
        messages: [{ role: 'user', text: 'hi' }],
        tools: [],
        thinking: true,
        thinkingLevel: 'xhigh',
      },
      fetchMock,
    );
    expect(seenLevels).toEqual(['XHIGH', 'HIGH']);
    expect(turn.text).toBe('Ready.');
  });

  it('preserves Gemini thoughtSignature on streamed tool calls and groups parallel tool results', () => {
    const parser = openProviderStream('gemini', true);
    parser.push(
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Planning sketch.', thought: true },
                { functionCall: { name: 'sketch_create', args: { plane: 'XY' } }, thoughtSignature: 'sig_abc123' },
              ],
            },
          },
        ],
      })}\n\n`,
    );
    const snap = parser.finish();
    expect(snap.thinking).toBe('Planning sketch.');
    expect(snap.toolCalls).toHaveLength(1);
    expect(snap.replay).toBeTruthy();

    const req = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'k',
      system: 's',
      messages: [
        { role: 'user', text: 'Start' },
        {
          role: 'assistant',
          text: '',
          thinking: 'Planning sketch.',
          toolCalls: [
            { id: 'c1', name: 'sketch.create', arguments: { plane: 'XY' } },
            { id: 'c2', name: 'model.summary', arguments: {} },
          ],
          replay: [
            { text: 'Planning sketch.', thought: true },
            { functionCall: { name: 'sketch_create', args: { plane: 'XY' } }, thoughtSignature: 'sig_abc123' },
            { functionCall: { name: 'model_summary', args: {} } },
          ],
        },
        { role: 'tool', text: 'sk1', toolCallId: 'c1', toolName: 'sketch.create' },
        { role: 'tool', text: '{}', toolCallId: 'c2', toolName: 'model.summary' },
      ],
      tools: [
        { name: 'sketch.create', description: 'Create sketch', parameters: { type: 'object', properties: { plane: { type: 'string' } } } },
        { name: 'model.summary', description: 'Summary', parameters: { type: 'object', properties: {} } },
      ],
      thinking: true,
      thinkingLevel: 'medium',
    });
    const body = JSON.parse(req.body ?? '{}') as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
    // Model turn preserves thoughtSignature verbatim
    expect(body.contents[1]?.role).toBe('model');
    expect(body.contents[1]?.parts[1]?.thoughtSignature).toBe('sig_abc123');
    // Both parallel tool results are grouped into ONE single user turn
    expect(body.contents[2]?.role).toBe('user');
    expect(body.contents[2]?.parts).toHaveLength(2);
  });

  it('follows Gemini nextPageToken pagination to fetch all available models', async () => {
    const urls: string[] = [];
    const fetchMock = (async (url: string) => {
      urls.push(String(url));
      if (String(url).includes('pageToken=page2')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          models: [{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }],
          nextPageToken: 'page2',
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const listed = await listProviderModels('gemini', 'k', fetchMock);
    expect(listed).toEqual(['gemini-2.5-pro', 'gemini-4-hydrogen']);
    expect(urls).toHaveLength(2);
  });

  it('filters out unusable Gemini models (nano-banana, gemma, image, tts, live, robotics) and sorts newest first', () => {
    const raw = parseListedModels('gemini', {
      models: [
        { name: 'models/gemini-1.5-flash-001', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/nano-banana-pro-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemma-3-27b-it', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/learnlm-2.0-flash-experimental', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-image-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.0-flash-live-001', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-robotics-er-1.5-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-computer-use-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/deep-research-pro-preview-12-2025', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-1.0-pro-vision-latest', supportedGenerationMethods: ['generateContent'] },
      ],
    });
    expect(modelChoices(raw)).toEqual([
      'gemini-4-hydrogen',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-1.5-flash-001',
    ]);
  });

  it('strips unanswered replay functionCalls after Stop and merges consecutive model turns for Gemini', () => {
    const transcript: TranscriptMessage[] = [
      { role: 'user', text: 'Build a test part' },
      {
        role: 'assistant',
        text: 'Starting primitives.',
        toolCalls: [
          { id: 'c1', name: 'solid.box', arguments: {} },
          { id: 'c2', name: 'solid.cylinder', arguments: {} },
        ],
        replay: [
          { text: 'Starting primitives.' },
          { functionCall: { name: 'solid_box', args: {} }, thoughtSignature: 'sig1' },
          { functionCall: { name: 'solid_cylinder', args: {} } },
        ],
      },
      // User clicked Stop before any tool result ran, pushing Stopped.
      { role: 'assistant', text: 'Stopped.' },
      { role: 'user', text: 'Why did it stop?' },
    ];
    const req = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'k',
      system: 'Build.',
      messages: transcript,
      tools: [
        { name: 'solid.box', description: 'Box', parameters: { type: 'object', properties: {} } },
        { name: 'solid.cylinder', description: 'Cylinder', parameters: { type: 'object', properties: {} } },
      ],
      thinking: true,
    });
    const body = JSON.parse(req.body ?? '{}') as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
    // Must alternate cleanly: user -> model (merged text, zero functionCalls) -> user
    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    const modelParts = body.contents[1]?.parts ?? [];
    expect(modelParts.some((p) => 'functionCall' in p)).toBe(false);
    expect(modelParts.map((p) => p.text)).toEqual(['Starting primitives.', 'Stopped.']);
  });

  it('anchors long single-turn tool histories with the leading user prompt when trimming', () => {
    const transcript: TranscriptMessage[] = [{ role: 'user', text: 'Build every CAD tool' }];
    for (let i = 0; i < 20; i += 1) {
      transcript.push({
        role: 'assistant',
        text: '',
        toolCalls: [{ id: `c_${i}`, name: 'solid.box', arguments: {} }],
        replay: [{ functionCall: { name: 'solid_box', args: {} } }],
      });
      transcript.push({ role: 'tool', text: `box_${i}`, toolCallId: `c_${i}`, toolName: 'solid.box' });
    }
    transcript.push({ role: 'assistant', text: 'Stopped.' });

    const trimmed = trimTranscript(transcript, 30);
    expect(trimmed[0]?.role).toBe('user');
    expect(trimmed[0]?.text).toBe('Build every CAD tool');

    const req = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: 'k',
      system: 'Build.',
      messages: [...trimmed, { role: 'user', text: 'Hello?' }],
      tools: [{ name: 'solid.box', description: 'Box', parameters: { type: 'object', properties: {} } }],
      thinking: true,
    });
    const body = JSON.parse(req.body ?? '{}') as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
    // First content entry MUST be role 'user' so Gemini never rejects an orphaned model functionCall turn
    expect(body.contents[0]?.role).toBe('user');
    expect(body.contents[body.contents.length - 1]?.role).toBe('user');
    // Every model functionCall turn must be immediately preceded by a user turn and followed by a functionResponse user turn
    for (let i = 0; i < body.contents.length; i += 1) {
      const turn = body.contents[i]!;
      const hasFnCall = turn.parts.some((p) => 'functionCall' in p);
      if (hasFnCall) {
        expect(i).toBeGreaterThan(0);
        expect(body.contents[i - 1]?.role).toBe('user');
        expect(body.contents[i + 1]?.role).toBe('user');
        expect(body.contents[i + 1]?.parts.some((p) => 'functionResponse' in p)).toBe(true);
      }
    }
  });

  it('serializes user reference images and viewport tool screenshots across all providers', () => {
    const refImg = { id: 'img_ref', mimeType: 'image/png' as const, data: 'REFDATA', width: 800, height: 600 };
    const snapImg = { id: 'img_snap', mimeType: 'image/jpeg' as const, data: 'SNAPDATA', width: 1024, height: 768 };
    const transcript: TranscriptMessage[] = [
      { role: 'user', text: 'Copy this bracket', images: [refImg] },
      {
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'tc_1', name: 'viewport.screenshot', arguments: { view: 'iso' } }],
      },
      {
        role: 'tool',
        text: 'Captured iso viewport screenshot (1024x768).',
        toolCallId: 'tc_1',
        toolName: 'viewport.screenshot',
        images: [snapImg],
      },
    ];
    const tools = [{ name: 'viewport.screenshot', description: 'Capture', parameters: { type: 'object', properties: {} } }];

    // Claude: base64 image blocks in user message and inside tool_result content array
    const claudeReq = buildChatRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      apiKey: 'k',
      system: 'Build.',
      messages: transcript,
      tools,
      thinking: false,
    });
    const claudeBody = JSON.parse(claudeReq.body ?? '{}') as { messages: Array<{ role: string; content: unknown[] }> };
    expect(claudeBody.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'REFDATA' } },
        { type: 'text', text: 'Copy this bracket' },
      ],
    });
    expect(claudeBody.messages[2]).toEqual({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'tc_1',
          content: [
            { type: 'text', text: 'Captured iso viewport screenshot (1024x768).' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SNAPDATA' } },
          ],
        },
      ],
    });

    // Gemini: inlineData in user turn and appended to the tool functionResponse user turn
    const geminiReq = buildChatRequest({
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      apiKey: 'k',
      system: 'Build.',
      messages: transcript,
      tools,
      thinking: false,
    });
    const geminiBody = JSON.parse(geminiReq.body ?? '{}') as { contents: Array<{ role: string; parts: unknown[] }> };
    expect(geminiBody.contents[0]).toEqual({
      role: 'user',
      parts: [{ inlineData: { mimeType: 'image/png', data: 'REFDATA' } }, { text: 'Copy this bracket' }],
    });
    expect(geminiBody.contents[2]).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { name: 'viewport_screenshot', response: { result: 'Captured iso viewport screenshot (1024x768).' } } },
        { inlineData: { mimeType: 'image/jpeg', data: 'SNAPDATA' } },
      ],
    });

    // ChatGPT & Grok: image_url blocks in user message + companion user message after tool result
    for (const provider of ['chatgpt', 'grok'] as const) {
      const req = buildChatRequest({
        provider,
        model: provider === 'chatgpt' ? 'gpt-5' : 'grok-4',
        apiKey: 'k',
        system: 'Build.',
        messages: transcript,
        tools,
        thinking: false,
      });
      const body = JSON.parse(req.body ?? '{}') as { messages: Array<{ role: string; content: unknown }> };
      expect(body.messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'Copy this bracket' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,REFDATA' } },
        ],
      });
      expect(body.messages[3]).toMatchObject({ role: 'tool', content: 'Captured iso viewport screenshot (1024x768).' });
      expect(body.messages[4]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'Attached image(s) returned by the previous tool call.' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,SNAPDATA' } },
        ],
      });
    }

    // DeepSeek: text-only, omits image_url blocks safely
    const dsReq = buildChatRequest({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'k',
      system: 'Build.',
      messages: transcript,
      tools,
      thinking: false,
    });
    const dsBody = JSON.parse(dsReq.body ?? '{}') as { messages: Array<{ role: string; content: unknown }> };
    expect(dsBody.messages[1]).toEqual({ role: 'user', content: 'Copy this bracket' });
    expect(dsBody.messages).toHaveLength(4);
  });
});
