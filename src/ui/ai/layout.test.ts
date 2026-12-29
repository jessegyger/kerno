import { describe, expect, it } from 'vitest';
import {
  boxesOverlap,
  chatSticks,
  thinkingTailOffset,
  clampChatFrame,
  formatElapsed,
  placeAiActivity,
  placeAiButton,
  placeAiClosed,
  placeAiSparkle,
  placeAiReplyLine,
  placeAiError,
  placeAiPanel,
  resizedChatFrame,
  type Box,
} from './layout';

const toolbar: Box = { x: 400, y: 12, w: 480, h: 48 };
const browser: Box = { x: 12, y: 44, w: 180, h: 160 };

function clearOf(box: Box, obstacles: Box[], timelineTop: number) {
  expect(box.y + box.h).toBeLessThanOrEqual(timelineTop - 8);
  for (const obstacle of obstacles) expect(boxesOverlap(box, obstacle)).toBe(false);
}

describe('AI chat placement', () => {
  it('keeps the desktop button in the lower left, above the timeline and clear of the browser', () => {
    const obstacles = [toolbar, browser];
    const button = placeAiButton(1280, 768, obstacles);
    expect(button.x).toBeLessThan(40);
    expect(button.y).toBeGreaterThan(browser.y + browser.h);
    clearOf(button, obstacles, 768);
  });

  it('opens on the desktop without covering the browser, toolbar, or timeline', () => {
    const obstacles = [toolbar, browser];
    const panel = placeAiPanel(1280, 768, obstacles);
    expect(panel.w).toBe(480);
    expect(panel.h).toBe(300);
    clearOf(panel, obstacles, 768);
    const activity = placeAiActivity(1280, 768, obstacles, panel);
    clearOf(activity, [...obstacles, panel], 768);
  });

  it('fits a 412px phone without covering the browser, toolbar, or timeline', () => {
    const phoneToolbar: Box = { x: 8, y: 44, w: 332, h: 48 };
    const phoneBrowser: Box = { x: 12, y: 110, w: 200, h: 240 };
    const obstacles = [phoneToolbar, phoneBrowser];
    const button = placeAiButton(412, 883, obstacles);
    const panel = placeAiPanel(412, 883, obstacles);
    clearOf(button, obstacles, 883);
    clearOf(panel, obstacles, 883);
    expect(panel.x).toBeLessThan(40);
    expect(panel.w).toBeGreaterThan(360);
    expect(panel.h).toBe(300);
  });

  it('moves beside a browser that reaches the timeline', () => {
    const phoneToolbar: Box = { x: 8, y: 44, w: 332, h: 48 };
    const tallBrowser: Box = { x: 12, y: 110, w: 190, h: 760 };
    const obstacles = [phoneToolbar, tallBrowser];
    const button = placeAiButton(412, 883, obstacles);
    const panel = placeAiPanel(412, 883, obstacles);
    clearOf(button, obstacles, 883);
    clearOf(panel, obstacles, 883);
    expect(panel.x).toBeGreaterThanOrEqual(tallBrowser.x + tallBrowser.w);
    expect(button.x).toBeGreaterThanOrEqual(tallBrowser.x + tallBrowser.w);
  });

  it('opens beside a tall desktop browser on the left instead of jumping past a centered toolbar to the far right', () => {
    const wideToolbar: Box = { x: 420, y: 12, w: 600, h: 48 };
    const tallBrowser: Box = { x: 12, y: 44, w: 210, h: 720 };
    const panel = placeAiPanel(1440, 820, [wideToolbar, tallBrowser]);
    expect(panel.x).toBe(tallBrowser.x + tallBrowser.w + 8);
    expect(panel.x).toBeLessThan(300);
    clearOf(panel, [wideToolbar, tallBrowser], 820);
  });

  it('puts an error to the right of the closed reply line', () => {
    const button = placeAiSparkle(768);
    const reply = placeAiReplyLine(button, 1280).line;
    const placed = placeAiError(button, 1280, 800, 768, reply);
    expect(placed.left).toBe(reply.x + reply.w + 8);
    const error: Box = { x: placed.left, y: 800 - placed.bottom - 18, w: 180, h: 18 };
    expect(boxesOverlap(error, reply)).toBe(false);
    expect(boxesOverlap(error, button)).toBe(false);
  });

  it('moves the error line off the chat block', () => {
    const block: Box = { x: 8, y: 700, w: 300, h: 60 };
    const placed = placeAiError(block, 1280, 800, 768);
    const line: Box = { x: placed.left, y: 800 - placed.bottom - 18, w: 80, h: 18 };
    expect(boxesOverlap(line, block)).toBe(false);
  });

  it('shifts a collapsed thinking window onto its newest line', () => {
    expect(thinkingTailOffset(90, 90)).toBe(0);
    expect(thinkingTailOffset(91, 90)).toBe(0);
    expect(thinkingTailOffset(200, 90)).toBe(110);
  });

  it('stops sticking once the reader scrolls up and sticks again at the bottom', () => {
    expect(chatSticks(0, 400, 200)).toBe(false);
    expect(chatSticks(100, 400, 200)).toBe(false);
    expect(chatSticks(190, 400, 200)).toBe(true);
    expect(chatSticks(200, 400, 200)).toBe(true);
  });

  it('resizes from the corner and keeps a dragged window reachable', () => {
    const origin = { x: 8, y: 500, w: 480, h: 220 };
    const grown = resizedChatFrame(origin, 40, 30, 1280, 800, { right: true, bottom: true });
    expect(grown.w).toBe(520);
    expect(grown.h).toBe(250);
    expect(grown.x).toBe(8);
    const widerOnly = resizedChatFrame(origin, 80, 40, 1280, 800, { right: true, bottom: false });
    expect(widerOnly.w).toBe(560);
    expect(widerOnly.h).toBe(220);
    const dragged = clampChatFrame({ x: 20, y: 80, w: 480, h: 220 }, 1280, 800);
    expect(boxesOverlap(dragged, { x: 12, y: 44, w: 180, h: 160 })).toBe(true);
    const parked = clampChatFrame({ x: -400, y: 900, w: 480, h: 220 }, 1280, 800, 768);
    expect(parked.x).toBe(8);
    expect(parked.y + parked.h).toBeLessThanOrEqual(760);
    expect(parked.x + parked.w).toBeLessThanOrEqual(1272);
  });

  it('keeps the closed sparkle in the corner while a reply and Stop sit beside it', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(42_000)).toBe('0:42');
    expect(formatElapsed(75_000)).toBe('1:15');
    const button = placeAiSparkle(768);
    const idle = placeAiClosed(button, 1280, { reply: true, working: false });
    const working = placeAiClosed(button, 1280, { reply: true, working: true });
    expect(idle.button).toEqual(button);
    expect(working.button).toEqual(button);
    expect(idle.line).toBeTruthy();
    expect(idle.line!.x).toBe(button.x + button.w + 8);
    expect(idle.line!.x).toBeLessThan(120);
    expect(working.timer!.y).toBeLessThan(button.y);
    expect(working.stop!.y).toBeLessThan(button.y);

    // Even when bumped right to clear a tall browser, the reply preview stays to the RIGHT of the AI button
    const bumpedButton: Box = { x: 240, y: button.y, w: button.w, h: button.h };
    const bumped = placeAiClosed(bumpedButton, 1280, { reply: true, working: false });
    expect(bumped.line).toBeTruthy();
    expect(bumped.line!.x).toBe(bumpedButton.x + bumpedButton.w + 8);
    expect(working.stop!.w).toBe(28);
    expect(working.button.x + working.button.w).toBeLessThanOrEqual(1280 - 8);
  });
});
