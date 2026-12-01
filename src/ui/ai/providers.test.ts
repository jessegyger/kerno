import { describe, expect, it } from 'vitest';
import { aiRelayTarget } from '../../cloud/aiRelay';
import {
  buildChatRequest,
  modelChoices,
  pairedTranscript,
  parseListedModels,
  parseModelTurn,
  providerErrorMessage,
  sendToProvider,
} from './providers';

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
});
