import { describe, expect, it } from 'vitest';
import { landOnMeetingPlane } from './meet';

describe('meeting a face', () => {
  it('lands on the face when the pull is already on that plane', () => {
    expect(landOnMeetingPlane(10, [10], 0.05)).toBe(10);
  });

  it('lands on the face when the pull is a hair short or a hair past', () => {
    expect(landOnMeetingPlane(9.98, [10], 0.05)).toBe(10);
    expect(landOnMeetingPlane(10.02, [10], 0.05)).toBe(10);
  });

  it('keeps a pull that stops short of the face', () => {
    expect(landOnMeetingPlane(9.5, [10], 0.05)).toBe(9.5);
  });

  it('locks a drag that has reached the face', () => {
    expect(landOnMeetingPlane(23.2, [24], 1)).toBe(24);
    expect(landOnMeetingPlane(22, [24], 1)).toBe(22);
  });

  it('does not pull a backwards drag onto a face in front', () => {
    expect(landOnMeetingPlane(-4, [24], 1)).toBe(-4);
  });
});
