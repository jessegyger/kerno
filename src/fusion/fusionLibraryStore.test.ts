import { describe, expect, it } from 'vitest';
import type { LibraryDesignEntry } from './bridge';
import {
  CURRENT_DUMP_VERSION,
  emptyLibraryIndex,
  importLibraryFolderFiles,
  recomputeLibraryIndex,
} from './fusionLibraryStorage';
import {
  sortAndFilterLibraryDesigns,
  useFusionLibraryStore,
} from './fusionLibraryStore';
import { assessLibraryImport } from './libraryImportStatus';
import { resetLocalBridgeAccessForTests, setPageHostnameForTests } from './localBridgeAccess';

function makeEntry(
  key: string,
  name: string,
  overrides: Partial<LibraryDesignEntry> = {},
): LibraryDesignEntry {
  return {
    key,
    designId: `file:${key}`,
    name,
    project: 'Hardware',
    folder: 'Cases',
    updated: '2026-11-20T10:00:00Z',
    bodyCount: 2,
    sketchCount: 1,
    featureCount: 3,
    timelineCount: 4,
    componentCount: 1,
    files: {},
    stepBytes: 0,
    metaBytes: 0,
    totalBytes: 0,
    hasStep: false,
    hasManifest: false,
    hasThumb: false,
    dumpVersion: CURRENT_DUMP_VERSION,
    ...overrides,
  };
}

describe('fusionLibraryStorage & sortAndFilterLibraryDesigns', () => {
  it('recomputes exact STEP, metadata, and whole-library sizes from file records', () => {
    const idx = emptyLibraryIndex();
    idx.designs['wallet'] = makeEntry('wallet', 'Womens Wallet', {
      version: '11',
      exportedVersion: '10',
      files: {
        'model.step': { filename: 'model.step', size: 120_000, mime: 'application/step' },
        'meta.json': { filename: 'meta.json', size: 2_500, mime: 'application/json' },
        'manifest.json': { filename: 'manifest.json', size: 18_000, mime: 'application/json' },
        'thumb.png': { filename: 'thumb.png', size: 9_500, mime: 'image/png' },
      },
    });
    idx.designs['bracket'] = makeEntry('bracket', 'Bracket', {
      version: '2',
      exportedVersion: '2',
      files: {
        'meta.json': { filename: 'meta.json', size: 800, mime: 'application/json' },
      },
    });

    const computed = recomputeLibraryIndex(idx);
    expect(computed.designs['wallet']!.needsUpdate).toBe(true);
    expect(computed.designs['bracket']!.needsUpdate).toBe(false);
    expect(computed.designCount).toBe(2);
    expect(computed.stepCount).toBe(1);
    expect(computed.manifestCount).toBe(1);
    expect(computed.thumbCount).toBe(1);
    expect(computed.exportedCount).toBe(1);
    expect(computed.designs['wallet']!.stepBytes).toBe(120_000);
    expect(computed.designs['wallet']!.metaBytes).toBe(20_500);
    expect(computed.designs['wallet']!.totalBytes).toBe(150_000);
    expect(computed.totalBytes).toBe(150_800);
  });

  it('filters and sorts library designs by search, status filter, and STEP size', () => {
    const a = makeEntry('a', 'Alpha Bracket', {
      project: 'Shop',
      hasStep: true,
      allBodiesExported: true,
      stepBytes: 5000,
      totalBytes: 6000,
      bodyCount: 1,
      files: {
        'model.step': { filename: 'model.step', size: 5000, mime: 'application/step' },
      },
    });
    const b = makeEntry('b', 'Beta Wallet', {
      project: 'Leather',
      hasStep: true,
      allBodiesExported: true,
      hasManifest: true,
      stepBytes: 45000,
      totalBytes: 60000,
      bodyCount: 18,
      files: {
        'model.step': { filename: 'model.step', size: 45000, mime: 'application/step' },
        'manifest.json': { filename: 'manifest.json', size: 15000, mime: 'application/json' },
      },
    });
    const c = makeEntry('c', 'Gamma SketchOnly', {
      project: 'Leather',
      hasStep: false,
      bodyCount: 0,
    });
    const incomplete = makeEntry('inc', 'Incomplete Desk', {
      project: 'Shop',
      hasStep: true,
      allBodiesExported: false,
      bodyCount: 6,
      stepBytes: 9000,
      files: {
        'model.step': { filename: 'model.step', size: 9000, mime: 'application/step' },
      },
    });
    const designs = { a, b, c, incomplete };
    expect(assessLibraryImport(incomplete).incomplete).toBe(true);

    expect(
      sortAndFilterLibraryDesigns(designs, {
        search: 'leather',
        filter: 'all',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
      }).map((d) => d.key),
    ).toEqual(['b', 'c']);

    expect(
      sortAndFilterLibraryDesigns(designs, {
        search: '',
        filter: 'has-step',
        projectFilter: 'all',
        sortBy: 'step-size',
        sortDir: 'desc',
      }).map((d) => d.key),
    ).toEqual(['b', 'inc', 'a']);

    expect(
      sortAndFilterLibraryDesigns(designs, {
        search: '',
        filter: 'no-manifest',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
      }).map((d) => d.key),
    ).toEqual(['a', 'inc']);

    expect(
      sortAndFilterLibraryDesigns(designs, {
        search: '',
        filter: 'not-exported',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
      }).map((d) => d.key),
    ).toEqual(['c']);

    expect(
      sortAndFilterLibraryDesigns(designs, {
        search: '',
        filter: 'incomplete',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
      }).map((d) => d.key),
    ).toEqual(['inc']);

    expect(
      sortAndFilterLibraryDesigns(
        {
          a: { ...a, created: '2020-01-01T00:00:00Z', updated: '2020-01-01T00:00:00Z' },
          b: { ...b, created: '2016-05-01T00:00:00Z', updated: '2026-01-01T00:00:00Z' },
          c: { ...c, created: '', updated: '' },
        },
        {
          search: '',
          filter: 'all',
          projectFilter: 'all',
          sortBy: 'created',
          sortDir: 'asc',
        },
      ).map((d) => d.key),
    ).toEqual(['b', 'a', 'c']);

    expect(
      sortAndFilterLibraryDesigns(
        {
          a: { ...a, updated: '2020-01-01T00:00:00Z' },
          b: { ...b, updated: '2026-01-01T00:00:00Z' },
          c: { ...c, updated: '' },
        },
        {
          search: '',
          filter: 'all',
          projectFilter: 'all',
          sortBy: 'updated',
          sortDir: 'desc',
        },
      ).map((d) => d.key),
    ).toEqual(['b', 'a', 'c']);
  });

  it('reconstructs and measures an imported local folder structure without OPFS', async () => {
    const metaJson = JSON.stringify({
      designId: 'file:123',
      name: 'Imported Hinge',
      project: 'Hardware',
      bodyCount: 4,
      sketchCount: 2,
      featureCount: 5,
      timelineCount: 7,
      componentCount: 2,
    });
    const fakeFile = (rel: string, content: string): File => {
      const f = new File([content], rel.split('/').pop()!, { type: 'text/plain' });
      Object.defineProperty(f, 'webkitRelativePath', { value: rel });
      return f;
    };

    const res = await importLibraryFolderFiles([
      fakeFile('gcad-fusion-library/designs/file_123/meta.json', metaJson),
      fakeFile('gcad-fusion-library/designs/file_123/model.step', 'ISO-10303-21;'),
    ]);

    expect(res.importedDesigns).toBe(1);
    expect(res.importedFiles).toBe(2);
    const entry = res.index.designs['file_123']!;
    expect(entry.name).toBe('Imported Hinge');
    expect(entry.hasStep).toBe(true);
    expect(entry.stepBytes).toBe('ISO-10303-21;'.length);
    expect(entry.bodyCount).toBe(4);
  });

  it('defaults to step+f3d export and opt-in autoCloudSync off', () => {
    expect(useFusionLibraryStore.getState().formats).toEqual(['step', 'f3d']);
    expect(useFusionLibraryStore.getState().walkTimeline).toBe(true);
    expect(useFusionLibraryStore.getState().autoCloudSync).toBe(false);
  });

  it('marks Bridge disconnected and surfaces offline cache guidance when bridge fails mid-session', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    const prevState = useFusionLibraryStore.getState();
    useFusionLibraryStore.setState({
      connected: true,
      bridgeUrl: 'http://127.0.0.1:8765',
      library: {
        ...emptyLibraryIndex(),
        designs: {
          demo: makeEntry('demo', 'Offline Demo', { hasStep: true }),
        },
      },
    });

    try {
      await expect(
        useFusionLibraryStore.getState().loadFileBytes('demo', 'model.step'),
      ).rejects.toThrow(/once cached, it opens offline without Fusion/i);
      expect(useFusionLibraryStore.getState().connected).toBe(false);
    } finally {
      useFusionLibraryStore.setState({
        connected: prevState.connected,
        bridgeUrl: prevState.bridgeUrl,
        library: prevState.library,
      });
      globalThis.fetch = prevFetch;
    }
  });

  it('exports items one by one, unchecks each success live, and continues past corrupted/failing designs', async () => {
    const prevFetch = globalThis.fetch;
    const jobResults: Record<string, { designId: string; fail?: boolean }> = {};
    let seq = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, product: 'Kerno Bridge', version: '1.0' }), { status: 200 });
      }
      if (url.endsWith('/library/export')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { designIds?: string[] };
        const id = `j-${++seq}`;
        const did = body.designIds?.[0] ?? '';
        jobResults[id] = { designId: did, fail: did === 'file:bad' };
        return new Response(JSON.stringify({ jobId: id }), { status: 200 });
      }
      if (url.includes('/library/job/')) {
        const id = url.split('/').pop()!;
        const info = jobResults[id]!;
        const idx = emptyLibraryIndex();
        idx.designs['good1'] = makeEntry('good1', 'Good 1', { hasStep: true });
        idx.designs['bad'] = makeEntry('bad', 'Corrupt File', { lastError: info.fail ? 'Corrupt document' : null });
        idx.designs['good2'] = makeEntry('good2', 'Good 2', { hasStep: info.designId === 'file:good2' || seq >= 3 });
        if (info.fail) {
          return new Response(
            JSON.stringify({
              id,
              kind: 'export',
              state: 'done',
              step: 1,
              total: 1,
              completed: 0,
              failed: 1,
              message: 'Failed bad item',
              errors: [{ key: 'bad', name: 'Corrupt File', error: 'Corrupt document' }],
              library: idx,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            id,
            kind: 'export',
            state: 'done',
            step: 1,
            total: 1,
            completed: 1,
            failed: 0,
            message: 'OK',
            errors: [],
            library: idx,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const prevState = useFusionLibraryStore.getState();
    useFusionLibraryStore.setState({
      connected: true,
      bridgeUrl: 'http://127.0.0.1:8765',
      selectedKeys: ['good1', 'bad', 'good2'],
      library: {
        ...emptyLibraryIndex(),
        designs: {
          good1: makeEntry('good1', 'Good 1', { designId: 'file:good1' }),
          bad: makeEntry('bad', 'Corrupt File', { designId: 'file:bad' }),
          good2: makeEntry('good2', 'Good 2', { designId: 'file:good2' }),
        },
      },
    });

    try {
      await useFusionLibraryStore.getState().exportKeys(['good1', 'bad', 'good2']);
      const st = useFusionLibraryStore.getState();
      // Both good1 and good2 were unchecked live while bad stayed checked for review.
      expect(st.selectedKeys).toEqual(['bad']);
      expect(st.job?.state).toBe('done');
      expect(st.job?.completed).toBe(2);
      expect(st.job?.failed).toBe(1);
    } finally {
      useFusionLibraryStore.setState({
        connected: prevState.connected,
        bridgeUrl: prevState.bridgeUrl,
        library: prevState.library,
        selectedKeys: prevState.selectedKeys,
        job: prevState.job,
        errorMessage: prevState.errorMessage,
        statusMessage: prevState.statusMessage,
      });
      globalThis.fetch = prevFetch;
    }
  });

  it('hydrates cached OPFS thumbnails on openPage even when Fusion Bridge is completely offline', async () => {
    const prevFetch = globalThis.fetch;
    const prevNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const prevState = useFusionLibraryStore.getState();

    // Minimal in-memory OPFS mock holding library.json + designs/offline_1/thumb.png.
    const idx = emptyLibraryIndex();
    idx.designs['offline_1'] = makeEntry('offline_1', 'Offline Bracket', {
      hasThumb: true,
      hasStep: true,
      files: {
        'thumb.png': { filename: 'thumb.png', size: 4, mime: 'image/png' },
        'model.step': { filename: 'model.step', size: 16, mime: 'application/step' },
      },
    });
    const opfsTree = new Map<string, Uint8Array | string>([
      ['fusion-library/library.json', JSON.stringify(recomputeLibraryIndex(idx))],
      ['fusion-library/designs/offline_1/thumb.png', new Uint8Array([137, 80, 78, 71])],
    ]);
    const makeDir = (prefix: string): FileSystemDirectoryHandle =>
      ({
        getDirectoryHandle: async (name: string) =>
          makeDir(prefix ? `${prefix}/${name}` : name),
        getFileHandle: async (name: string) => {
          const full = `${prefix}/${name}`;
          const payload = opfsTree.get(full);
          if (payload === undefined) throw new DOMException('Not found', 'NotFoundError');
          return {
            getFile: async () => ({
              text: async () => String(payload),
              arrayBuffer: async () =>
                typeof payload === 'string'
                  ? new TextEncoder().encode(payload).buffer
                  : payload.slice().buffer,
            }),
          } as unknown as FileSystemFileHandle;
        },
      }) as unknown as FileSystemDirectoryHandle;

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { storage: { getDirectory: async () => makeDir('') } },
    });
    globalThis.fetch = (async () => {
      throw new TypeError('Bridge offline');
    }) as typeof fetch;

    useFusionLibraryStore.setState({
      ready: false,
      open: false,
      connected: false,
      library: emptyLibraryIndex(),
      cloudDesigns: {},
      thumbs: {},
      activeKey: 'offline_1',
    });

    try {
      await useFusionLibraryStore.getState().openPage();
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (useFusionLibraryStore.getState().thumbs['offline_1']) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(useFusionLibraryStore.getState().connected).toBe(false);
      expect(useFusionLibraryStore.getState().thumbs['offline_1']).toMatch(
        /^(?:data:image\/png;base64,|blob:)/,
      );
    } finally {
      if (prevNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', prevNavigatorDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'navigator');
      }
      useFusionLibraryStore.setState({
        ready: prevState.ready,
        open: prevState.open,
        connected: prevState.connected,
        library: prevState.library,
        cloudDesigns: prevState.cloudDesigns,
        thumbs: prevState.thumbs,
        activeKey: prevState.activeKey,
      });
      globalThis.fetch = prevFetch;
    }
  });

  it('does not probe 127.0.0.1 on openPage until the user clicks Connect', async () => {
    const prevFetch = globalThis.fetch;
    const prevState = useFusionLibraryStore.getState();
    const probed: string[] = [];

    resetLocalBridgeAccessForTests();
    setPageHostnameForTests('mycad.space');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      probed.push(url);
      throw new TypeError(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    useFusionLibraryStore.setState({
      ready: false,
      open: false,
      connected: false,
      library: emptyLibraryIndex(),
      cloudDesigns: {},
      thumbs: {},
      activeKey: null,
    });

    try {
      await useFusionLibraryStore.getState().openPage();
      expect(useFusionLibraryStore.getState().connected).toBe(false);
      expect(probed.some((u) => u.includes('127.0.0.1') || u.includes('localhost:876'))).toBe(false);

      await useFusionLibraryStore.getState().connect({ silent: true });
      expect(probed.some((u) => u.includes('127.0.0.1') || u.includes('localhost:876'))).toBe(false);

      // Explicit Connect (non-silent) is allowed to probe — and is what unlocks the session.
      probed.length = 0;
      await useFusionLibraryStore.getState().connect();
      expect(probed.some((u) => u.includes('127.0.0.1') || u.includes('localhost:876'))).toBe(true);
    } finally {
      resetLocalBridgeAccessForTests();
      useFusionLibraryStore.setState({
        ready: prevState.ready,
        open: prevState.open,
        connected: prevState.connected,
        library: prevState.library,
        cloudDesigns: prevState.cloudDesigns,
        thumbs: prevState.thumbs,
        activeKey: prevState.activeKey,
        connecting: false,
      });
      globalThis.fetch = prevFetch;
    }
  });

  it('waits patiently through temporary "did not answer in time" timeouts while Fusion crunches heavy mesh-to-BRep designs', async () => {
    const prevFetch = globalThis.fetch;
    const prevState = useFusionLibraryStore.getState();
    let jobPollCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/library/export')) {
        return new Response(JSON.stringify({ jobId: 'heavy-1' }), { status: 200 });
      }
      if (url.includes('/library/job/heavy-1')) {
        jobPollCount += 1;
        if (jobPollCount <= 2) {
          // Simulate two consecutive 60s busy timeouts while Fusion crunches Mesh-to-BRep on main thread.
          throw new Error(
            'Fusion did not answer http://127.0.0.1:8765/library/job/heavy-1 in time. Fusion may be busy with another command; try again.',
          );
        }
        const idx = emptyLibraryIndex();
        idx.designs['heavy'] = makeEntry('heavy', 'Huge MeshToBrep', { hasStep: true });
        return new Response(
          JSON.stringify({
            id: 'heavy-1',
            kind: 'export',
            state: 'done',
            step: 1,
            total: 1,
            completed: 1,
            failed: 0,
            message: 'Finished 1/1 design(s).',
            errors: [],
            library: idx,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    useFusionLibraryStore.setState({
      connected: true,
      bridgeUrl: 'http://127.0.0.1:8765',
      selectedKeys: ['heavy'],
      library: {
        ...emptyLibraryIndex(),
        designs: {
          heavy: makeEntry('heavy', 'Huge MeshToBrep', { designId: 'file:heavy' }),
        },
      },
    });

    try {
      await useFusionLibraryStore.getState().exportKeys(['heavy']);
      const st = useFusionLibraryStore.getState();
      expect(jobPollCount).toBe(3);
      expect(st.connected).toBe(true);
      expect(st.selectedKeys).toEqual([]);
      expect(st.job?.state).toBe('done');
      expect(st.job?.completed).toBe(1);
      expect(st.job?.failed).toBe(0);
    } finally {
      useFusionLibraryStore.setState({
        connected: prevState.connected,
        bridgeUrl: prevState.bridgeUrl,
        library: prevState.library,
        selectedKeys: prevState.selectedKeys,
        job: prevState.job,
        errorMessage: prevState.errorMessage,
        statusMessage: prevState.statusMessage,
      });
      globalThis.fetch = prevFetch;
    }
  }, 15_000);
});
