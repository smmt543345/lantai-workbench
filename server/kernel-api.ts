import type {
  CommandRunResult, EffectiveConfig, EffectiveContributions, InstalledPluginRecord, ProfileRecord,
} from '../src/shared/types.ts';

export interface KernelApi {
  init(): Promise<void>;
  listPlugins(): Promise<InstalledPluginRecord[]>;
  installFromDirectory(directory: string): Promise<InstalledPluginRecord>;
  installFromBuffer(buffer: Buffer, filename?: string): Promise<InstalledPluginRecord>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<InstalledPluginRecord>;
  uninstallPlugin(pluginId: string, removeData?: boolean): Promise<{ keptExtensionValues: number }>;
  reloadPlugin(pluginId: string): Promise<InstalledPluginRecord>;
  getContributions(projectId?: string): Promise<EffectiveContributions>;
  runCommand(commandId: string, input: { projectId: string; context: Record<string, unknown> }): Promise<CommandRunResult>;
  listProfiles(): ProfileRecord[];
  getActiveProfile(): ProfileRecord;
  activateProfile(id: string): Promise<ProfileRecord>;
  createProfile(input: { name: string; baseProfileId?: string; description?: string }): Promise<ProfileRecord>;
  updateProfile(id: string, patch: { name?: string; description?: string; patchYaml?: string; pluginEnabled?: Record<string, boolean> }): Promise<ProfileRecord>;
  getEffectiveConfig(projectId?: string): Promise<EffectiveConfig>;
  saveProjectPolicy(projectId: string, patchYaml: string): Promise<void>;
  savePreferences(patchYaml: string): Promise<void>;
  saveSessionPatch(patch: Record<string, unknown> | null): Promise<void>;
  assertNetworkAllowed(projectId: string | undefined, url: string, dataClass?: 'metadata' | 'fulltext' | 'original' | 'note'): void;
  validateExtensionValue(pluginId: string, fieldKey: string, targetType: string, value: unknown): void;
  shutdown(): Promise<void>;
}
