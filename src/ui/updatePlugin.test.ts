import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLocalUpdateStatus } from '../../viteUpdatePlugin';
import { useUpdateStore } from './updateStore';

describe('local update plugin & store', () => {
  it('reads current package version and git commit info from the repo', async () => {
    const rootDir = path.resolve(__dirname, '../..');
    const status = await getLocalUpdateStatus(rootDir);
    expect(status.available).toBe(true);
    expect(status.canUpdate).toBe(true);
    expect(status.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(status.commit.length).toBeGreaterThanOrEqual(7);
    expect(status.branch.length).toBeGreaterThan(0);
  });

  it('tracks auto-check preference and banner dismissal cleanly', () => {
    const store = useUpdateStore.getState();
    store.setAutoCheckUpdates(false);
    expect(useUpdateStore.getState().autoCheckUpdates).toBe(false);
    store.setAutoCheckUpdates(true);
    expect(useUpdateStore.getState().autoCheckUpdates).toBe(true);

    useUpdateStore.setState({ remoteCommit: 'abc1234', dismissedCommit: null });
    useUpdateStore.getState().dismissBanner();
    expect(useUpdateStore.getState().dismissedCommit).toBe('abc1234');
  });
});
