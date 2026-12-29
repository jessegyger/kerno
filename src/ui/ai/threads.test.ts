import { describe, expect, it } from 'vitest';
import { placeAiButton, placeAiReplyLine, placeAiSparkle } from './layout';
import { bindVisibleChat, chatThreadKey, chatsForStorage, emptySketchThread, peekReply, restoreChats, type SketchThread } from './threads';

const line = (text: string): SketchThread['lines'][number] => ({ role: 'assistant', text });

describe('per-sketch chat', () => {
  it('keeps the current transcript when a sketch is opened or edited', () => {
    const design = chatThreadKey('doc_a', null);
    const current: SketchThread = {
      lines: [line('A 50 mm box')],
      transcript: [{ role: 'assistant', text: 'A 50 mm box' }],
      draft: 'lid',
    };
    const entered = bindVisibleChat({ [design]: current }, design, current, 'doc_a', 'sk_new');
    expect(entered.key).toBe(design);
    expect(entered.sketchId).toBe('sk_new');
    expect(entered.current.lines.map((item) => item.text)).toEqual(['A 50 mm box']);
    expect(entered.current.draft).toBe('lid');
    const edited = bindVisibleChat(entered.threads, entered.key, entered.current, 'doc_a', 'sk_edit');
    expect(edited.current.lines.map((item) => item.text)).toEqual(['A 50 mm box']);
    expect(edited.sketchId).toBe('sk_edit');
    expect(chatThreadKey('doc_a', null)).toBe('doc_a::');
  });

  it('puts a hidden design transcript back when the sketch thread is empty', () => {
    const design = chatThreadKey('doc_a', null);
    const sketch = chatThreadKey('doc_a', 'sk_a');
    const saved: SketchThread = {
      lines: [line('Still here')],
      transcript: [{ role: 'assistant', text: 'Still here' }],
      draft: '',
    };
    const restored = bindVisibleChat({ [design]: saved }, sketch, emptySketchThread(), 'doc_a', 'sk_a');
    expect(restored.key).toBe(design);
    expect(restored.current.lines.map((item) => item.text)).toEqual(['Still here']);
  });

  it('restores a design transcript without clearing it', () => {
    const designA = chatThreadKey('doc_a', null);
    const saved: SketchThread = {
      lines: [line('The box is 50 by 40')],
      transcript: [{ role: 'assistant', text: 'The box is 50 by 40' }],
      draft: '',
    };
    const away = bindVisibleChat({ [designA]: saved }, designA, saved, 'doc_b', 'sk_b');
    expect(away.key).toBe(chatThreadKey('doc_b', null));
    expect(away.current).toEqual(emptySketchThread());
    expect(away.sketchId).toBe('sk_b');
    const back = bindVisibleChat(away.threads, away.key, away.current, 'doc_a', null);
    expect(back.current.lines.map((item) => item.text)).toEqual(['The box is 50 by 40']);
    expect(away.threads[designA].lines.map((item) => item.text)).toEqual(['The box is 50 by 40']);
  });

  it('peeks the latest reply as one line and places it to the right of the sparkle (falling back left near right edge)', () => {
    expect(peekReply([
      { role: 'user', text: 'make it' },
      { role: 'assistant', text: 'First line.\nSecond line.' },
    ])).toBe('First line. Second line.');
    const button = placeAiSparkle(768);
    const placed = placeAiReplyLine(button, 1280);
    expect(placed.button).toEqual(button);
    expect(placed.line.x).toBe(button.x + button.w + 8);
    const inset = placeAiReplyLine({ x: 400, y: button.y, w: 36, h: 36 }, 1280);
    expect(inset.button.x).toBe(400);
    expect(inset.line.x).toBe(400 + 36 + 8);
    const nearRight = placeAiReplyLine({ x: 1220, y: button.y, w: 36, h: 36 }, 1280);
    expect(nearRight.line.x + nearRight.line.w + 8).toBe(1220);
    expect(placeAiButton(1280, 768, []).x).toBe(button.x);
  });

  it('restores a design transcript from storage after a reload', () => {
    const design = chatThreadKey('doc_a', null);
    const saved: SketchThread = {
      lines: [line('The box is 50 by 40')],
      transcript: [{ role: 'assistant', text: 'The box is 50 by 40', replay: 'drop me' } as SketchThread['transcript'][number]],
      draft: 'lid',
    };
    const stored = chatsForStorage({ [design]: saved, 'doc_a::sk': saved });
    expect(stored['doc_a::sk']).toBeUndefined();
    const raw = JSON.stringify({ threads: stored });
    const restored = restoreChats<SketchThread>(raw);
    expect(restored[design].draft).toBe('lid');
    expect(restored[design].lines[0].text).toBe('The box is 50 by 40');
    expect(restored[design].transcript[0]).not.toHaveProperty('replay');
    const loaded = bindVisibleChat(restored, '', emptySketchThread(), 'doc_a', null);
    expect(loaded.current.lines.map((item) => item.text)).toEqual(['The box is 50 by 40']);
    expect(loaded.current.draft).toBe('lid');
    const again = bindVisibleChat(loaded.threads, loaded.key, emptySketchThread(), 'doc_a', null);
    expect(again.current.lines.map((item) => item.text)).toEqual(['The box is 50 by 40']);
    expect(again.current.draft).toBe('lid');
  });

  it('strips base64 image attachments before saving chats to local storage', () => {
    const design = chatThreadKey('doc_img', null);
    const img = { id: 'i1', mimeType: 'image/jpeg', data: 'HUGE_BASE64', width: 800, height: 600 };
    const saved = {
      lines: [
        { role: 'user' as const, text: '', images: [img] },
        { role: 'user' as const, text: 'Copy this', images: [img, img] },
        { role: 'assistant' as const, text: 'Built it.' },
      ],
      transcript: [
        { role: 'user', text: 'Recreate the attached reference image in 3D.', images: [img] },
        { role: 'tool', text: 'Captured iso viewport screenshot.', images: [img] },
      ],
      draft: '',
    };
    const stored = chatsForStorage({ [design]: saved as SketchThread });
    const raw = JSON.stringify({ threads: stored });
    expect(raw).not.toContain('HUGE_BASE64');
    expect(stored[design].lines[0]).not.toHaveProperty('images');
    expect(stored[design].lines[0].text).toBe('[Image]');
    expect(stored[design].lines[1].text).toBe('Copy this');
    expect(stored[design].transcript[0]).not.toHaveProperty('images');
    expect(stored[design].transcript[1]).not.toHaveProperty('images');
  });
});
