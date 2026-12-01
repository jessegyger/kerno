import { describe, expect, it } from 'vitest';
import { buildChatRequest, completeWithProvider } from './providers';
import { mergeStreamedLine, openProviderStream, replyAlreadyShown } from './stream';

const tool = {
  name: 'construction.offsetPlane.create',
  description: 'Offset a plane',
  parameters: { type: 'object', properties: {} },
};

function deepseekEvent(delta: Record<string, string>): string {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

describe('streaming model tokens', () => {
  it('keeps streamed text when thinking arrives without it', () => {
    const kept = mergeStreamedLine({ text: 'A 20 mm box.' }, { text: '', thinking: 'The sketch comes first.' });
    expect(kept.text).toBe('A 20 mm box.');
    expect(kept.thinking).toBe('The sketch comes first.');
    const grown = mergeStreamedLine(kept, { text: 'A 20 mm box.', thinking: 'The sketch comes first.\nThen extrude.' });
    expect(grown.text).toBe('A 20 mm box.');
    expect(grown.thinking).toContain('Then extrude.');
  });

  it('grows the thinking block and then the reply, one event at a time', () => {
    const parser = openProviderStream('deepseek', true);
    const shots = parser.push(
      [
        deepseekEvent({ reasoning_content: 'The ' }),
        deepseekEvent({ reasoning_content: 'cube is new.' }),
        deepseekEvent({ content: 'I will ' }),
        deepseekEvent({ content: 'start a sketch.' }),
        'data: [DONE]\n\n',
      ].join(''),
    );
    expect(shots.map((shot) => [shot.thinking, shot.text])).toEqual([
      ['The ', ''],
      ['The cube is new.', ''],
      ['The cube is new.', 'I will '],
      ['The cube is new.', 'I will start a sketch.'],
    ]);
    const quiet = openProviderStream('deepseek', false);
    const hidden = quiet.push(deepseekEvent({ reasoning_content: 'secret' }) + deepseekEvent({ content: 'Answer.' }));
    expect(hidden.map((shot) => shot.thinking)).toEqual(['']);
    expect(hidden.map((shot) => shot.text)).toEqual(['Answer.']);
  });

  it('does not request thinking when it is off, and streams tokens before the response ends', async () => {
    const off = JSON.parse(
      buildChatRequest({
        provider: 'deepseek',
        model: 'deepseek-chat',
        apiKey: 'sk',
        system: 's',
        messages: [],
        tools: [tool],
        thinking: false,
      }).body ?? '',
    ) as { stream?: boolean; thinking?: { type?: string } };
    expect(off.stream).toBe(true);
    expect(off.thinking).toEqual({ type: 'disabled' });
    const on = JSON.parse(
      buildChatRequest({
        provider: 'deepseek',
        model: 'deepseek-reasoner',
        apiKey: 'sk',
        system: 's',
        messages: [],
        tools: [tool],
        thinking: true,
      }).body ?? '',
    ) as { thinking?: { type?: string } };
    expect(on.thinking).toEqual({ type: 'enabled' });

    const encoder = new TextEncoder();
    const chunks = [
      deepseekEvent({ reasoning_content: 'Looking' }),
      deepseekEvent({ reasoning_content: ' at the empty document.' }),
      deepseekEvent({ content: 'A 20 mm cube.' }),
    ];
    let index = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      },
    });
    const seen: Array<{ thinking: string; text: string }> = [];
    let settled = false;
    const turn = await completeWithProvider(
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        apiKey: 'sk',
        system: 's',
        messages: [{ role: 'user', text: 'Design a cube' }],
        tools: [tool],
        thinking: true,
        onDelta: (partial) => {
          expect(settled).toBe(false);
          seen.push({ ...partial });
        },
      },
      (async () => new Response(body, { status: 200 })) as typeof fetch,
    );
    settled = true;
    expect(seen.map((partial) => partial.thinking)).toEqual([
      'Looking',
      'Looking at the empty document.',
      'Looking at the empty document.',
    ]);
    expect(seen.map((partial) => partial.text)).toEqual(['', '', 'A 20 mm cube.']);
    expect(turn.thinking).toBe('Looking at the empty document.');
    expect(turn.text).toBe('A 20 mm cube.');
    expect(replyAlreadyShown(['A 20 mm cube.'], 'A 20 mm cube.')).toBe(true);
    expect(replyAlreadyShown(['A 20 mm cube.'], 'A 20 mm cube.\nDone.')).toBe(false);
  });
});
