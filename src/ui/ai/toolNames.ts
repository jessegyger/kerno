/**
 * Provider function names must match ^[a-zA-Z0-9_-]+$.
 * Command ids such as construction.offsetPlane.create stay dotted inside GCAD.
 * Dots and any other character become underscores on the way out, and the
 * model's call is mapped back to the real command on the way in.
 */
const SAFE_TOOL_NAME = /^[a-zA-Z0-9_-]+$/;

export function providerToolName(commandName: string): string {
  const safe = commandName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return safe.length > 0 ? safe : 'tool';
}

export interface ToolAliases {
  toProvider(commandName: string): string;
  toCommand(providerName: string): string;
}

export function toolAliases(commandNames: string[]): ToolAliases {
  const toProvider = new Map<string, string>();
  const toCommand = new Map<string, string>();
  const used = new Set<string>();
  for (const commandName of commandNames) {
    let alias = providerToolName(commandName);
    if (!SAFE_TOOL_NAME.test(alias)) alias = 'tool';
    if (used.has(alias)) {
      let suffix = 2;
      while (used.has(`${alias}_${suffix}`)) suffix += 1;
      alias = `${alias}_${suffix}`;
    }
    used.add(alias);
    toProvider.set(commandName, alias);
    toCommand.set(alias, commandName);
  }
  return {
    toProvider(commandName: string) {
      return toProvider.get(commandName) ?? providerToolName(commandName);
    },
    toCommand(providerName: string) {
      return toCommand.get(providerName) ?? providerName;
    },
  };
}
