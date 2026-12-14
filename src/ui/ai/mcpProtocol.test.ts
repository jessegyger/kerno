import { describe, expect, it } from 'vitest';
import {
  extractMcpToken,
  handleMcpJsonRpc,
  isValidMcpToken,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  type McpRelayBackend,
} from './mcpProtocol';
import { generateMcpToken, mcpConfigSnippet, useMcpStore } from './mcpBridge';

const sampleBackend: McpRelayBackend = {
  listTools: async () => [
    {
      name: 'solid_box',
      description: 'Create a box',
      inputSchema: { type: 'object', properties: { width: { type: 'number' } } },
    },
    {
      name: 'viewport_screenshot',
      description: 'Capture 3D viewport',
      inputSchema: { type: 'object', properties: { view: { type: 'string' } } },
    },
  ],
  callTool: async (name, args) => {
    if (name === 'viewport_screenshot') {
      return {
        ok: true,
        text: `Captured ${String(args.view ?? 'iso')} view.`,
        images: [{ mimeType: 'image/jpeg', data: 'JPEGDATA' }],
      };
    }
    if (name === 'fail_me') {
      return { ok: false, text: 'Invalid geometry.' };
    }
    return { ok: true, text: `Ran ${name} with ${JSON.stringify(args)}` };
  },
};

describe('MCP protocol & bridge helpers', () => {
  it('generates and validates secure pairing tokens and config snippets', () => {
    const tok = generateMcpToken();
    expect(tok.startsWith('krn_mcp_')).toBe(true);
    expect(isValidMcpToken(tok)).toBe(true);
    expect(isValidMcpToken('short')).toBe(false);
    expect(isValidMcpToken('bad token with spaces!!')).toBe(false);

    const fromQuery = extractMcpToken(new URL(`https://mycad.space/api/mcp?token=${tok}`), null);
    expect(fromQuery).toBe(tok);

    const fromHeader = extractMcpToken(new URL('https://mycad.space/api/mcp'), `Bearer ${tok}`);
    expect(fromHeader).toBe(tok);

    const snippet = JSON.parse(mcpConfigSnippet(tok)) as { mcpServers: { kerno: { url: string } } };
    expect(snippet.mcpServers.kerno.url).toContain(`/api/mcp?token=${tok}`);
  });

  it('handles initialize, notifications, ping, tools/list, and tools/call with text and images', async () => {
    const init = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      sampleBackend,
    );
    expect(init.status).toBe(200);
    expect(init.body?.result).toMatchObject({
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: MCP_SERVER_NAME },
      capabilities: { tools: { listChanged: false } },
    });

    const notif = await handleMcpJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, sampleBackend);
    expect(notif).toEqual({ status: 202, body: null });

    const ping = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, sampleBackend);
    expect(ping.body).toEqual({ jsonrpc: '2.0', id: 2, result: {} });

    const listed = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, sampleBackend);
    const tools = (listed.body?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual(['solid_box', 'viewport_screenshot']);

    const snap = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'viewport_screenshot', arguments: { view: 'front' } },
      },
      sampleBackend,
    );
    expect(snap.body?.result).toEqual({
      content: [
        { type: 'text', text: 'Captured front view.' },
        { type: 'image', data: 'JPEGDATA', mimeType: 'image/jpeg' },
      ],
      isError: false,
    });

    const err = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'fail_me', arguments: {} } },
      sampleBackend,
    );
    expect(err.body?.result).toEqual({
      content: [{ type: 'text', text: 'Invalid geometry.' }],
      isError: true,
    });
  });

  it('reports clientInfo.name on initialize and blocks chat send when no agent is actively listening', async () => {
    let seenClient: string | null = null;
    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'Antigravity', version: '2.0' } },
      },
      { ...sampleBackend, onInitialize: (name) => { seenClient = name; } },
    );
    expect(seenClient).toBe('Antigravity');

    useMcpStore.setState({
      enabled: true,
      status: 'connected',
      agentListening: false,
      busy: false,
      waitingForReply: false,
    });
    const res = useMcpStore.getState().sendUserMessage({ text: 'Hello?' });
    expect(res.ok).toBe(false);
    expect(useMcpStore.getState().waitingForReply).toBe(false);
  });

  it('exports design tab, live viewport camera, and section analysis tools in the AI/MCP catalog', async () => {
    await import('../../core/commands/coreCommands');
    const { exportAiTools } = await import('./aiTools');
    const names = new Set(exportAiTools({ includeViewportScreenshot: true }).map((t) => t.name));
    expect(names.has('design.list')).toBe(true);
    expect(names.has('design.new')).toBe(true);
    expect(names.has('design.rename')).toBe(true);
    expect(names.has('design.switch')).toBe(true);
    expect(names.has('viewport.camera')).toBe(true);
    expect(names.has('viewport.screenshot')).toBe(true);
    expect(names.has('analysis.section.create')).toBe(true);
    expect(names.has('analysis.section.update')).toBe(true);
    expect(names.has('analysis.section.delete')).toBe(true);
    expect(names.has('chat.reply')).toBe(false);

    const mcpNames = new Set(
      exportAiTools({ includeViewportScreenshot: true, includeMcpChatTools: true }).map((t) => t.name),
    );
    expect(mcpNames.has('chat.reply')).toBe(true);
    expect(mcpNames.has('chat.wait_message')).toBe(true);
  });
});
