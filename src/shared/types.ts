export type ISODateTime = string;

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
  archived: boolean;
  counts?: { sources: number; excerpts: number; testimonies: number; claims: number; drafts: number };
}

export interface AnchorInput {
  kind?: 'text' | 'region' | 'page';
  pdfPage?: number | null;
  pageLabel?: string;
  quote: string;
  prefix?: string;
  suffix?: string;
  startOffset?: number | null;
  endOffset?: number | null;
  rects?: Array<{ x: number; y: number; width: number; height: number }>;
  bbox?: { x: number; y: number; width: number; height: number } | null;
  contextBefore?: string;
  contextAfter?: string;
  snapshotBase64?: string;
}

export interface AnchorRecord extends Required<Omit<AnchorInput, 'rects' | 'bbox' | 'snapshotBase64'>> {
  id: string;
  itemId: string;
  kind: 'text' | 'region' | 'page';
  pdfPage: number | null;
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  bbox: { x: number; y: number; width: number; height: number } | null;
  snapshotPath: string;
  snapshotUrl: string;
  fileSha256: string;
  status: 'resolved' | 'needs_review' | 'broken';
  repairedFromAnchorId: string | null;
  createdAt: string;
}

export interface SourceRecord {
  id: string;
  workId: string;
  editionId: string;
  title: string;
  author: string;
  workType: string;
  genre: string;
  language: string;
  sourceRole: string;
  editionTitle: string;
  editor: string;
  publisher: string;
  publishPlace: string;
  publishYear: string;
  editionNote: string;
  label: string;
  fileName: string;
  relativePath: string;
  fileUrl: string;
  readingPdfUrl?: string;
  sha256: string;
  mimeType: string;
  size: number;
  pageCount: number;
  sourceUrl: string;
  externalIds: Record<string, string>;
  textContent?: string;
  hasText: boolean;
  compositionDateRaw: string;
  eventDateRaw: string;
  archiveNo: string;
  sourceNote: string;
  tags: string[];
  meta: Record<string, unknown>;
  anchorCount?: number;
  excerptCount?: number;
  zoteroSelectUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExcerptCard {
  id: string;
  itemId: string;
  anchorId: string;
  quoteText: string;
  transcription: string;
  note: string;
  tags: string[];
  origin: string;
  originPlugin: string;
  reviewState: 'unreviewed' | 'accepted' | 'rejected' | 'modified';
  batchId: string;
  createdAt: string;
  updatedAt: string;
  anchor?: AnchorRecord | null;
  source?: {
    itemId: string;
    title: string;
    author: string;
    genre: string;
    editionTitle: string;
    publisher: string;
    publishYear: string;
    archiveNo: string;
    locatorLabel: string;
  };
}

export interface TestimonyRecord {
  id: string;
  proposition: string;
  voice: string;
  speechAct: string;
  modality: string;
  polarity: string;
  timeRaw: string;
  placeRaw: string;
  reviewState: 'unreviewed' | 'accepted' | 'rejected' | 'modified';
  origin: string;
  originPlugin: string;
  batchId: string;
  createdAt: string;
  updatedAt: string;
  excerptIds?: string[];
  excerpts?: ExcerptCard[];
}

export interface ClaimRecord {
  id: string;
  questionId: string | null;
  statement: string;
  scopeNote: string;
  status: string;
  confidence: string;
  origin: string;
  batchId: string;
  createdAt: string;
  updatedAt: string;
  counts?: { support: number; contradict: number; qualify: number; context: number };
  warnings?: string[];
}

export interface EvidenceLink {
  id: string;
  claimId: string;
  targetType: 'excerpt' | 'testimony';
  targetId: string;
  stance: 'support' | 'contradict' | 'qualify' | 'context';
  warrant: string;
  inferenceType: string;
  scopeFit: string;
  silenceNote: string;
  origin: string;
  batchId: string;
  createdAt: string;
  updatedAt: string;
  excerpt?: ExcerptCard | null;
  testimony?: TestimonyRecord | null;
}

export interface ClaimDetail extends ClaimRecord {
  groups: Record<'support' | 'contradict' | 'qualify' | 'context', EvidenceLink[]>;
  alternatives: Array<{ id: string; explanation: string; distinguishingEvidence: string }>;
  independence: { supportClusterCount: number; supportItemCount: number; clusters: Array<{ itemIds: string[] }> };
}

export interface SourceRelation {
  id: string;
  fromItemId: string;
  toItemId: string;
  relationType: 'cites' | 'derives_from' | 'common_source';
  basisExcerptId: string | null;
  confidence: string;
  status: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface IndependenceResult {
  requestedIds: string[];
  clusters: Array<{ id: string; itemIds: string[] }>;
  clusterCount: number;
  itemCount: number;
  relationCount: number;
}

export interface CustomFieldDefinition {
  pluginId: string;
  key: string;
  label: string;
  appliesTo: 'item' | 'source' | 'excerpt' | 'testimony' | 'claim';
  type: 'string' | 'text' | 'number' | 'boolean' | 'enum' | 'string-list';
  options?: string[];
  default?: unknown;
  description?: string;
  searchable?: boolean;
  showInCard?: boolean;
}

export interface ChecklistContribution {
  pluginId: string;
  id: string;
  title: string;
  appliesToGenre?: string[];
  appliesToTag?: string[];
  items: string[];
}

export interface ExportRecipeContribution {
  pluginId: string;
  id: string;
  title: string;
  target: 'sources' | 'excerpts' | 'claims';
  format: 'markdown' | 'text' | 'csv';
  template: string;
}

export interface PluginCommandContribution {
  pluginId: string;
  id: string;
  title: string;
  description?: string;
  runtime: string;
  contextTypes: Array<'selection' | 'excerpt' | 'item' | 'project'>;
  defaultEnabled?: boolean;
}

export interface EffectiveContributions {
  customFields: CustomFieldDefinition[];
  checklists: ChecklistContribution[];
  exportRecipes: ExportRecipeContribution[];
  commands: PluginCommandContribution[];
}

export type ChangeOperation =
  | { type: 'create_excerpt'; itemId: string; quoteText: string; note?: string; transcription?: string; tags?: string[]; anchor?: AnchorInput; reviewState?: ExcerptCard['reviewState'] }
  | { type: 'create_testimony'; proposition: string; excerptIds?: string[]; voice?: string; speechAct?: string; modality?: string; polarity?: string; timeRaw?: string; placeRaw?: string; reviewState?: TestimonyRecord['reviewState'] }
  | { type: 'create_claim'; statement: string; questionId?: string; scopeNote?: string }
  | { type: 'link_evidence'; claimId: string; targetType: 'excerpt' | 'testimony'; targetId: string; stance: EvidenceLink['stance']; warrant?: string }
  | { type: 'add_item_tags'; itemId: string; tags: string[] }
  | { type: 'update_excerpt'; excerptId: string; note?: string; tags?: string[] };

export interface CommandRunResult {
  summary: string;
  markdown?: string;
  warnings?: string[];
  changeSet?: ChangeOperation[];
  data?: Record<string, unknown>;
  durationMs: number;
}

export interface BatchRecord {
  id: string;
  label: string;
  origin: string;
  status: string;
  summary: Record<string, unknown>;
  createdAt: string;
  revertedAt: string | null;
  operationCount?: number;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  apiVersion?: string;
  minHostVersion?: string;
  runtime: 'declarative' | 'python-sidecar' | 'node-sidecar';
  entry?: string;
  defaultEnabled?: boolean;
  permissions?: {
    projectRead?: string[];
    projectWrite?: string[];
    network?: string[];
    subprocess?: string[];
    files?: string[];
  };
  configDefaults?: Record<string, unknown>;
  contributes?: {
    customFields?: Array<Omit<CustomFieldDefinition, 'pluginId'>>;
    checklists?: Array<Omit<ChecklistContribution, 'pluginId'>>;
    exportRecipes?: Array<Omit<ExportRecipeContribution, 'pluginId'>>;
    commands?: Array<Omit<PluginCommandContribution, 'pluginId' | 'runtime'> & {
      contextTypes?: Array<'selection' | 'excerpt' | 'item' | 'project'>;
      action?: Record<string, unknown>;
    }>;
  };
}

export interface InstalledPluginRecord {
  id: string;
  name: string;
  version: string;
  runtime: string;
  installDir: string;
  sourceType: string;
  manifest: PluginManifest;
  enabled: boolean;
  effectiveEnabled?: boolean;
  state: 'enabled' | 'disabled' | 'error';
  error: string;
  packageSha256: string;
  builtin: boolean;
  installedAt: string;
  updatedAt: string;
}

export interface ProfileRecord {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  isActive: boolean;
  pluginEnabled: Record<string, boolean>;
  patchYaml: string;
  layout: Record<string, unknown>;
  preferences: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface EffectiveConfig {
  values: Record<string, unknown>;
  sources: Record<string, string>;
  layers: Array<{ id: string; label: string; patch: Record<string, unknown> }>;
}
