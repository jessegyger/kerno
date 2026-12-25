import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Browser } from './Browser';
import { TIMELINE_HEIGHT_PX } from './chromeLayout';
import { TIMELINE_THUMB_PAINT, TIMELINE_THUMB_PX, timelineBarPadding, timelineThumb } from './Timeline';

describe('timeline and browser scroll chrome', () => {
  it('uses a 4px thumb, quieter than the 9px panel scrollbar', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const rule = html.match(/\.gcad-chrome-scroll::-webkit-scrollbar\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('width: 4px');
    expect(rule).toContain('height: 4px');
    expect(rule).not.toContain('width: 9px');
    expect(html).toContain('scrollbar-color: color-mix(in srgb, var(--gcad-text-muted, #8f8a80)');
    expect(html).toContain('.gcad-timeline-scroll::-webkit-scrollbar');
    expect(html).toMatch(/\.gcad-timeline-scroll::-webkit-scrollbar\s*\{[^}]*display:\s*none/);
  });

  it('sizes a timeline thumb that is easy to grab and hides it when the row fits', () => {
    expect(timelineThumb(0, 400, 400, 400)).toBeNull();
    const thumb = timelineThumb(0, 2000, 400, 400);
    expect(thumb).toBeTruthy();
    expect(thumb!.width).toBeGreaterThanOrEqual(48);
    expect(thumb!.width).toBeLessThan(400);
    expect(thumb!.left).toBe(0);
    const mid = timelineThumb(800, 2000, 400, 400);
    expect(mid!.left).toBeGreaterThan(0);
    expect(mid!.left + mid!.width).toBeLessThanOrEqual(400);
    // Thinner than the rejected 12px amber rail, and not the 4px edge bar.
    expect(TIMELINE_THUMB_PX).toBeGreaterThan(4);
    expect(TIMELINE_THUMB_PX).toBeLessThan(12);
    expect(TIMELINE_THUMB_PAINT).toContain('--gcad-text');
    expect(TIMELINE_THUMB_PAINT).toContain('--gcad-timeline-bg');
    expect(TIMELINE_THUMB_PAINT).not.toContain('timeline-playhead');
    // The 32px bar stays flush. The thumb lane exists only while the row overflows.
    expect(TIMELINE_HEIGHT_PX).toBe(32);
    expect(timelineBarPadding(false)).toBe('0 8px');
    expect(timelineBarPadding(true)).toBe(`${TIMELINE_THUMB_PX}px 8px 0`);
  });

  it('caps the browser above the timeline, scrolls inside it, and keeps empty browser space click-through', () => {
    const html = renderToStaticMarkup(<Browser />);
    expect(html).toContain('data-chrome-scroll="browser"');
    expect(html).toContain('gcad-chrome-scroll');
    expect(html).toContain('overflow-y:auto');
    expect(html).toContain('100dvh');
    expect(html).toContain('aria-label="Browser"');
    const scrollTag = html.match(/<div[^>]*data-chrome-scroll="browser"[^>]*>/)?.[0] ?? '';
    expect(scrollTag).toContain('pointer-events:none');
    expect(html).toContain('pointer-events:auto');
  });
});
