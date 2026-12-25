import { describe, expect, it } from 'vitest';
import {
  computeQuickActionsPosition,
  quickActionGroupsFor,
  quickActionToolIdsFor,
  useQuickActionsStore,
} from './quickActionsStore';

describe('quickActionsStore', () => {
  it('maps each selection kind to the expected quick action tools and groups', () => {
    expect(quickActionGroupsFor('face')).toEqual({
      primary: ['pushPull', 'createSketch'],
      more: ['extrude', 'move'],
    });
    expect(quickActionGroupsFor('edge')).toEqual({
      primary: ['fillet', 'chamfer3d'],
      more: [],
    });
    expect(quickActionGroupsFor('region')).toEqual({
      primary: ['extrude'],
      more: [],
    });
    expect(quickActionGroupsFor('sketchLine')).toEqual({
      primary: ['sketchFillet', 'chamfer'],
      more: ['offset'],
    });
    expect(quickActionGroupsFor('blank')).toEqual({
      primary: ['line', 'rectangle', 'circle', 'arc'],
      more: ['box', 'cylinder', 'sphere'],
    });
    expect(quickActionToolIdsFor('face')).toEqual(['pushPull', 'createSketch', 'extrude', 'move']);
    expect(quickActionToolIdsFor('edge')).toEqual(['fillet', 'chamfer3d']);
    expect(quickActionToolIdsFor('region')).toEqual(['extrude']);
    expect(quickActionToolIdsFor('sketchLine')).toEqual(['sketchFillet', 'chamfer', 'offset']);
    expect(quickActionToolIdsFor('blank')).toEqual(['line', 'rectangle', 'circle', 'arc', 'box', 'cylinder', 'sphere']);
  });

  it('tracks anchor show and hide with incrementing nonce', () => {
    useQuickActionsStore.getState().hide();
    expect(useQuickActionsStore.getState().anchor).toBeNull();

    useQuickActionsStore.getState().show(120, 240, 'face');
    const first = useQuickActionsStore.getState().anchor;
    expect(first?.kind).toBe('face');
    expect(first?.x).toBe(120);
    expect(first?.y).toBe(240);

    useQuickActionsStore.getState().show(180, 300, 'edge');
    const second = useQuickActionsStore.getState().anchor;
    expect(second?.kind).toBe('edge');
    expect(second!.nonce).toBeGreaterThan(first!.nonce);

    useQuickActionsStore.getState().hide();
    expect(useQuickActionsStore.getState().anchor).toBeNull();
  });

  it('clamps floating pill cleanly inside viewport bounds', () => {
    const pos = computeQuickActionsPosition(
      { x: 390, y: 40 },
      { width: 120, height: 46 },
      { vw: 400, vh: 800 },
      56,
    );
    expect(pos.left).toBeLessThanOrEqual(400 - 120 - 12);
    expect(pos.left).toBeGreaterThanOrEqual(12);
    expect(pos.top).toBeGreaterThanOrEqual(56);
    expect(pos.top).toBeLessThanOrEqual(800 - 46 - 64);
  });
});
