import { afterEach, describe, expect, it } from 'vitest';
import {
  allowLocalBridgeAccess,
  isLocalBridgeAccessAllowed,
  isLoopbackPageHostname,
  isPrivateNetworkBridgeUrl,
  resetLocalBridgeAccessForTests,
  setPageHostnameForTests,
} from './localBridgeAccess';

describe('localBridgeAccess', () => {
  afterEach(() => {
    resetLocalBridgeAccessForTests();
  });

  it('treats loopback hostnames as local pages', () => {
    expect(isLoopbackPageHostname('localhost')).toBe(true);
    expect(isLoopbackPageHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackPageHostname('::1')).toBe(true);
    expect(isLoopbackPageHostname('mycad.space')).toBe(false);
    expect(isLoopbackPageHostname('192.168.1.10')).toBe(false);
  });

  it('classifies private-network bridge URLs', () => {
    expect(isPrivateNetworkBridgeUrl('http://127.0.0.1:8766/health')).toBe(true);
    expect(isPrivateNetworkBridgeUrl('http://localhost:8765/walker/live')).toBe(true);
    expect(isPrivateNetworkBridgeUrl('http://192.168.0.5:8766/health')).toBe(true);
    expect(isPrivateNetworkBridgeUrl('http://pc.local:8766/health')).toBe(true);
    expect(isPrivateNetworkBridgeUrl('https://mycad.space/')).toBe(false);
    expect(isPrivateNetworkBridgeUrl('/__kerno_fusion_lib/walker/live')).toBe(false);
  });

  it('starts denied on a public hostname until Connect', () => {
    setPageHostnameForTests('mycad.space');
    expect(isLocalBridgeAccessAllowed()).toBe(false);
    allowLocalBridgeAccess();
    expect(isLocalBridgeAccessAllowed()).toBe(true);
  });
});
