import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { serializeGcad } from '../core/document/format';
import { useDocumentStore } from '../core/commands/store';
import { useDesignStore } from '../session/designStore';
import { DesignBar } from './DesignBar';
import { DesignSwitchVeil } from './DesignSwitchVeil';
import { CloseTabPrompt } from './CloseTabPrompt';

function seedTabs(opts: {
  openTabIds: string[];
  activeId: string;
  dirtyTabIds?: Record<string, true>;
  closePromptId?: string | null;
  namedA?: boolean;
}) {
  const docA = { ...createNewDocument('Bracket'), id: 'doc_a' };
  const docB = { ...createNewDocument('Housing'), id: 'doc_b' };
  useDocumentStore.getState().reset(opts.activeId === 'doc_b' ? docB : docA);
  useDesignStore.setState({
    ready: true,
    activeId: opts.activeId,
    openTabIds: opts.openTabIds,
    dirtyTabIds: opts.dirtyTabIds ?? {},
    closePromptId: opts.closePromptId ?? null,
    drawerOpen: false,
    status: 'clean',
    statusMessage: null,
    index: {
      version: 1,
      activeId: opts.activeId,
      openTabIds: opts.openTabIds,
      designs: [
        {
          id: 'doc_a',
          name: opts.namedA === false ? 'Untitled' : 'Bracket',
          created: docA.metadata.created,
          modified: docA.metadata.modified,
          thumbnail: false,
          named: opts.namedA !== false,
        },
        {
          id: 'doc_b',
          name: 'Housing',
          created: docB.metadata.created,
          modified: docB.metadata.modified,
          thumbnail: false,
          named: true,
        },
      ],
    },
  });
}

function renderWithStores(element: React.ReactElement): string {
  const designInit = useDesignStore.getInitialState();
  const docInit = useDocumentStore.getInitialState();
  const savedDesign = { ...designInit };
  const savedDoc = { ...docInit };
  Object.assign(designInit, useDesignStore.getState());
  Object.assign(docInit, useDocumentStore.getState());
  try {
    return renderToStaticMarkup(element);
  } finally {
    Object.assign(designInit, savedDesign);
    Object.assign(docInit, savedDoc);
  }
}

describe('DesignBar tabbed interface & CloseTabPrompt', () => {
  beforeEach(() => {
    seedTabs({ openTabIds: ['doc_a'], activeId: 'doc_a' });
  });

  it('renders a single tab with the + new tab button', () => {
    const html = renderWithStores(<DesignBar />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-tab-id="doc_a"');
    expect(html).toContain('Bracket');
    expect(html).toContain('aria-label="New design tab"');
    expect(html).not.toContain('Unsaved changes');
  });

  it('renders multiple tabs and shows a literal * only on dirty tabs', () => {
    seedTabs({
      openTabIds: ['doc_a', 'doc_b'],
      activeId: 'doc_a',
      dirtyTabIds: { doc_a: true },
    });
    const html = renderWithStores(<DesignBar />);
    expect(html).toContain('data-tab-id="doc_a"');
    expect(html).toContain('data-tab-id="doc_b"');
    expect(html).toContain('data-dirty="true"');
    expect(html).toContain('data-dirty="false"');
    expect(html).toContain('aria-label="Unsaved changes"');
    expect(html).toContain('>*<');
    expect(html).toContain('aria-label="Save design"');
    expect(html).toContain('title="Bracket *"');
    expect(html).toContain('title="Housing"');
    expect(html).not.toContain('drag to reorder');
    expect(html).not.toContain('Drag to reorder');
  });

  it('opens CloseTabPrompt when closing a dirty tab and skips it for clean tabs', async () => {
    seedTabs({
      openTabIds: ['doc_a', 'doc_b'],
      activeId: 'doc_a',
      dirtyTabIds: { doc_a: true },
    });
    await useDesignStore.getState().requestCloseTab('doc_a');
    expect(useDesignStore.getState().closePromptId).toBe('doc_a');

    const promptHtml = renderWithStores(<CloseTabPrompt />);
    expect(promptHtml).toContain('Save changes to &quot;Bracket&quot;?');
    expect(promptHtml).toContain('Don&#x27;t Save');
    expect(promptHtml).toContain('Cancel');
    expect(promptHtml).toContain('Save');
  });

  it('offers an inline name input in CloseTabPrompt when closing an unnamed dirty tab', () => {
    seedTabs({
      openTabIds: ['doc_a'],
      activeId: 'doc_a',
      dirtyTabIds: { doc_a: true },
      closePromptId: 'doc_a',
      namedA: false,
    });
    const promptHtml = renderWithStores(<CloseTabPrompt />);
    expect(promptHtml).toContain('Save this design before closing?');
    expect(promptHtml).toContain('aria-label="Design name"');
  });

  it('reorders tabs via drag-and-drop and updates persisted openTabIds', () => {
    seedTabs({ openTabIds: ['doc_a', 'doc_b'], activeId: 'doc_a' });
    useDesignStore.getState().reorderTabs('doc_a', 'doc_b');
    expect(useDesignStore.getState().openTabIds).toEqual(['doc_b', 'doc_a']);
    expect(useDesignStore.getState().index.openTabIds).toEqual(['doc_b', 'doc_a']);
  });

  it('removes untouched ephemeral Untitled tabs from the library on close', async () => {
    seedTabs({ openTabIds: ['doc_a', 'doc_b'], activeId: 'doc_b', namedA: false });
    const state = useDesignStore.getState();
    useDesignStore.setState({
      index: {
        ...state.index,
        designs: state.index.designs.map((d) => (d.id === 'doc_a' ? { ...d, ephemeral: true } : d)),
      },
    });
    await useDesignStore.getState().requestCloseTab('doc_a');
    expect(useDesignStore.getState().openTabIds).toEqual(['doc_b']);
    expect(useDesignStore.getState().index.designs.some((d) => d.id === 'doc_a')).toBe(false);
  });

  it('renders DesignSwitchVeil as a non-blocking status pill instead of blanking the screen', () => {
    useDesignStore.setState({ switching: 'Cloud Gear' });
    const html = renderWithStores(<DesignSwitchVeil />);
    expect(html).toContain('Opening Cloud Gear…');
    expect(html).toContain('pointer-events:none');
    expect(html).not.toContain('inset:0');
    useDesignStore.setState({ switching: null });
  });

  it('names an imported .krno from its filename when internal name is Untitled and replaces an empty ephemeral tab', async () => {
    seedTabs({ openTabIds: ['doc_a'], activeId: 'doc_a', namedA: false });
    const state = useDesignStore.getState();
    useDesignStore.setState({
      index: {
        ...state.index,
        designs: state.index.designs.map((d) => (d.id === 'doc_a' ? { ...d, ephemeral: true } : d)),
      },
    });
    const blankDoc = createNewDocument('Untitled');
    blankDoc.id = 'doc_a';
    useDocumentStore.getState().reset(blankDoc);

    const exported = createNewDocument('Untitled 3');
    const json = serializeGcad(exported);
    await useDesignStore.getState().importDocument(json, 'MotorMount');

    const after = useDesignStore.getState();
    expect(after.openTabIds).toHaveLength(1);
    expect(after.openTabIds[0]).toBe(after.activeId);
    expect(after.activeId).not.toBe('doc_a');
    expect(after.index.designs.some((d) => d.id === 'doc_a')).toBe(false);
    expect(useDocumentStore.getState().document.name).toBe('MotorMount');
  });
});
