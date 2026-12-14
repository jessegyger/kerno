import { describe, expect, it } from 'vitest';
import {
  MAX_AI_IMAGE_EDGE,
  clampImageDimensions,
  providerSupportsImages,
  splitDataUrl,
  toImageDataUrl,
  type AiImageAttachment,
} from './images';

describe('AI image helpers', () => {
  it('clamps oversized image dimensions while preserving aspect ratio', () => {
    expect(clampImageDimensions(800, 600)).toEqual({ width: 800, height: 600 });
    expect(clampImageDimensions(3136, 1568)).toEqual({ width: MAX_AI_IMAGE_EDGE, height: 784 });
    expect(clampImageDimensions(1000, 2000, 1000)).toEqual({ width: 500, height: 1000 });
    expect(clampImageDimensions(0, -10)).toEqual({ width: 1, height: 1 });
  });

  it('splits and reconstructs base64 data URLs cleanly', () => {
    const sample: AiImageAttachment = {
      id: 'img_1',
      mimeType: 'image/png',
      data: 'iVBORw0KGgo=',
      width: 10,
      height: 10,
    };
    const url = toImageDataUrl(sample);
    expect(url).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(splitDataUrl(url)).toEqual({ mimeType: 'image/png', data: 'iVBORw0KGgo=' });
    expect(splitDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(splitDataUrl('not-a-data-url')).toBeNull();
  });

  it('identifies vision-capable providers accurately', () => {
    expect(providerSupportsImages('claude')).toBe(true);
    expect(providerSupportsImages('gemini')).toBe(true);
    expect(providerSupportsImages('chatgpt')).toBe(true);
    expect(providerSupportsImages('grok')).toBe(true);
    expect(providerSupportsImages('deepseek')).toBe(false);
  });
});
