import { describe, expect, it } from 'vitest';
import { nextPreviewHold } from './previewHold';

describe('extrude preview hold', () => {
  it('draws a live preview while extrude is open', () => {
    expect(nextPreviewHold(true, false, null, 4, 'ready')).toEqual({ hold: null, clear: false });
  });

  it('clears when extrude closes without a new solid', () => {
    expect(nextPreviewHold(false, false, null, 3, 'ready')).toEqual({ hold: null, clear: true });
  });

  it('keeps the preview for the rebuild a commit is about to start', () => {
    expect(nextPreviewHold(false, true, null, 3, 'ready')).toEqual({ hold: 3, clear: false });
  });

  it('keeps the preview until that rebuild has finished', () => {
    expect(nextPreviewHold(false, false, 3, 3, 'ready')).toEqual({ hold: 3, clear: false });
    expect(nextPreviewHold(false, false, 3, 4, 'regenerating')).toEqual({ hold: 3, clear: false });
  });

  it('drops the preview once the finished solid is ready', () => {
    expect(nextPreviewHold(false, false, 3, 4, 'ready')).toEqual({ hold: null, clear: true });
  });

  it('drops the preview when the rebuild fails', () => {
    expect(nextPreviewHold(false, false, 3, 4, 'error')).toEqual({ hold: null, clear: true });
  });
});
