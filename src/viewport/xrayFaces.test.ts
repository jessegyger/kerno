import { describe, expect, it } from 'vitest';
import { xrayFaceKey, xrayFaceKeys } from './xrayFaces';

describe('x-ray faces', () => {
  it('keys a face by body and kernel name', () => {
    expect(xrayFaceKey('body_a', 'f1')).toBe('body_a|f1');
  });

  it('keeps every picked face, so a run of them reads through the solid', () => {
    const keys = xrayFaceKeys([
      { kind: 'topo', ref: { body: 'body_a', name: 'f1' } },
      { kind: 'topo', ref: { body: 'body_a', name: 'f2' } },
      { kind: 'topo', ref: { body: 'body_b', name: 'f1' } },
    ]);
    expect([...keys].sort()).toEqual(['body_a|f1', 'body_a|f2', 'body_b|f1']);
  });

  it('keeps an unnamed face by its mesh, so the next Shift click is visible', () => {
    const keys = xrayFaceKeys([
      { kind: 'topo', ref: { body: 'body_a', name: '' }, face: { pickToken: 'session:body_a:0' } },
      { kind: 'topo', ref: { body: 'body_a', name: '' }, face: { pickToken: 'session:body_a:1' } },
    ]);
    expect([...keys].sort()).toEqual(['body_a|session:body_a:0', 'body_a|session:body_a:1']);
  });

  it('ignores features, regions, and refs the kernel did not name', () => {
    const keys = xrayFaceKeys([
      { kind: 'feature', ref: { body: 'body_a', name: 'f1' } },
      { kind: 'region', ref: { body: 'body_a', name: 'f1' } },
      { kind: 'topo', ref: { body: 'body_a', name: '' } },
      { kind: 'topo', ref: { name: 'f9' } },
      { kind: 'topo' },
    ]);
    expect(keys.size).toBe(0);
  });

  it('adds the face the tools hold even when the list has not caught up', () => {
    const keys = xrayFaceKeys([], { bodyId: 'body_a', faceName: 'f7' });
    expect([...keys]).toEqual(['body_a|f7']);
    expect(xrayFaceKeys([], { bodyId: null, faceName: 'f7' }).size).toBe(0);
  });

  it('prefers pickToken over shared faceName so one picked face never x-rays sibling faces', () => {
    const keys = xrayFaceKeys([
      { kind: 'topo', ref: { body: 'body_a', name: 'ext_1/side' }, face: { pickToken: 'session:body_a:1' } },
    ]);
    expect([...keys]).toEqual(['body_a|session:body_a:1']);
  });
});
