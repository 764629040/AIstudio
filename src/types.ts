export interface StepMeta {
  id: string;
  name: string;
  mode: '共创' | '执行';
  dir: string;
  prefix: string;
  ext: string;
  deliver: string;
  nextHint: string;
}

export interface DecisionQuestion {
  id: string;
  field: string;
  title: string;
  multi: boolean;
  options: { label: string; effect: string }[];
}

export interface RootStatus {
  primaryRoot: string;
  activeRoot: string;
  isPrimary: boolean;
  exists: boolean;
  writable: boolean;
  ok: boolean;
}

export interface AiChannelConfigView {
  enabled: boolean;
  provider: 'openai-compatible' | 'gemini';
  label: string;
  baseUrl: string;
  textModel: string;
  imageModel: string;
  updatedAt?: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  hasEnvGeminiKey: boolean;
}

export interface SystemInfo {
  root: RootStatus;
  lanIp: string;
  port: number;
  steps: StepMeta[];
  s1Decisions: DecisionQuestion[];
  mcpScriptPath: string;
  aiChannel?: AiChannelConfigView;
}

export interface ProjectSummary {
  name: string;
  currentStep: string;
  gatesPassed: number;
  finalCount: number;
  updatedAt: number;
}

export interface FileEntry {
  name: string;
  rel: string;
  ext: string;
  size: number;
  mtime: number;
}

export type StepStatus4 = '未开始' | '进行中' | '待修' | '已完成';

export interface LintIssue {
  code: string;
  loc: string;
  fieldName?: string;
  excerpt: string;
  problem: string;
  fix: string;
  impact: string;
}

export interface LintReport {
  step: string;
  passed: boolean;
  started?: boolean;
  issues: LintIssue[];
  checkedFiles?: string[];
}

export interface InboxTask {
  id: string;
  created_at: string;
  step: string;
  action: string;
  category?: 'recorded' | string;
  target?: { file?: string; originalRel?: string };
  payload?: Record<string, string>;
  status: 'pending' | 'done';
  completed_at?: string;
}

export interface AssetMetaEntry {
  targetDir: string;
  entityName: string;
  roleTag: string;
  note: string;
  updatedAt: string;
}

export interface ImportedFileRecord {
  originalRel: string;
  destRel: string;
  step: 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'UNASSIGNED';
  matchStatus: 'matched' | 'recorded';
  categoryLabel: string;
  usageHint: string;
  size: number;
  ext: string;
}

export interface ImportManifest {
  importedAt: string;
  sourceFolder: string;
  totalFiles: number;
  matchedCount: number;
  recordedCount: number;
  extractedPitchFields: string[];
  items: ImportedFileRecord[];
}

export interface StarAdoption {
  rel: string;
  adoptedAt: string;
  stepId: string;
}

export type S7Protocol = 'doubao-five-part' | 'compact';

export interface SkillFileEntry {
  rel: string;
  title: string;
  role: string;
  content: string;
}

export interface AssetLinkageItem {
  entityKey: string;
  entityLabel: string;
  status: 'unlocked' | 'stale' | 'synced';
  starRel: string | null;
  starUpdatedAt: string | null;
  downstreamFiles: { rel: string; step: 'S5' | 'S6' | 'S7'; reason: string }[];
  suggestion: string;
}

export interface AssetLinkageSummary {
  totalLinked: number;
  unlockedCount: number;
  staleCount: number;
  syncedCount: number;
  items: AssetLinkageItem[];
}

export interface ProjectDetail {
  name: string;
  root: RootStatus;
  state: {
    dramaName: string;
    currentStep: string;
    s7Protocol?: S7Protocol;
    stars: Record<string, StarAdoption>;
    stepGates: Record<string, string>;
    exampleFields?: string[];
    manualFields?: string[];
    assetMeta?: Record<string, AssetMetaEntry>;
  };
  stepStatuses?: Record<string, StepStatus4>;
  files: FileEntry[];
  byDir: Record<string, FileEntry[]>;
  episodes?: string[];
  aspectRatio?: '16:9' | '9:16' | 'auto';
  aspectLabel?: string;
  assetLinkage?: AssetLinkageSummary;
  inbox: { tasks: InboxTask[] };
  outbox: { status: string; message: string; updatedAt?: string };
  importManifest?: ImportManifest | null;
  lintReports: Record<string, LintReport>;
  contextBrief: string;
  ledgers: {
    flowStatus: string;
    progress: string;
    changeLog: string;
    auditLog: string;
    canvasBoard: string;
  };
}

export interface EvolutionSkillFile {
  rel: string;
  title: string;
  lines: number;
  size: number;
  mtime: number;
  content: string;
}

export interface EvolutionTask {
  id: string;
  createdAt: string;
  sourceType: 'link' | 'prompt_sample' | 'skill_repo' | 'screenshot_note' | string;
  category: 'auto' | 'story' | 'action_vfx' | 'emotional' | 'literary' | 'adapter' | string;
  rawInput: string;
  userGoal: string;
  attachments: string[];
  status: 'pending' | 'processing' | 'done' | 'rejected';
  resultSummary: string;
  purifiedNotes: string;
  updatedFiles: string[];
  completedAt: string;
}

export interface EvolutionHistoryRecord {
  id: string;
  createdAt: string;
  taskId: string;
  targetRel: string;
  backupRel: string;
  changeSummary: string;
  purifiedNotes: string;
  linesAfter: number;
  action: 'apply' | 'rollback';
}

export interface EvolutionStateResponse {
  ok: boolean;
  skillRoot: string;
  isPrimarySkill: boolean;
  evoRoot: string;
  mcpScriptPath: string;
  cliScriptPath: string;
  skillFiles: EvolutionSkillFile[];
  queue: EvolutionTask[];
  history: EvolutionHistoryRecord[];
}

export interface StageGlobalAlert {
  targetStep: string;
  title: string;
  detail: string;
  actionLabel: string;
}

export interface StageSkeletonDraft {
  oneLine: string;
  gate1: string;
  gate2: string;
  gate3: string;
  act1: string;
  act2: string;
  act3: string;
}

export interface StageBrainstormDraft {
  mode: 's1_fields' | 's2_skeleton' | 'doc_replace' | 's6_image_prompt' | 's8_review_plan';
  summary?: string;
  fields?: Record<string, string>;
  skeleton?: StageSkeletonDraft;
  markdown?: string | null;
  imagePrompt?: string;
  recommendedStep?: string;
}

export interface StageBrainstormResponse {
  ok: boolean;
  stepId: string;
  roleTitle: string;
  engine: string;
  pendingLintCount: number;
  reply: string;
  followUps?: string[];
  globalAlerts?: StageGlobalAlert[];
  draft?: StageBrainstormDraft | null;
}
