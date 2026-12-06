export async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function apiUpload(project: string, targetDir: string, file: File): Promise<{ ok: boolean; rel: string }> {
  const fd = new FormData();
  fd.append('targetDir', targetDir);
  fd.append('fileName', file.name);
  fd.append('file', file);
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}/upload`, {
    method: 'POST',
    body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '上传失败');
  }
  return res.json();
}

export interface FolderImportResponse {
  ok: boolean;
  name: string;
  currentStep: string;
  appended?: boolean;
  summary: {
    totalFiles: number;
    matchedCount: number;
    recordedCount: number;
    extractedPitchFields: string[];
    recordedItems?: {
      destRel: string;
      originalRel: string;
      step: string;
      categoryLabel: string;
      usageHint: string;
    }[];
  };
}

export async function apiImportFolder(formData: FormData): Promise<FolderImportResponse> {
  const res = await fetch('/api/projects/import-folder', {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '文件夹导入失败');
  }
  return res.json() as Promise<FolderImportResponse>;
}

export async function apiDeleteProject(project: string): Promise<{ ok: boolean; deleted: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '删除剧目失败');
  }
  return res.json() as Promise<{ ok: boolean; deleted: string }>;
}

export function exportProjectUrl(project: string): string {
  return `/api/projects/${encodeURIComponent(project)}/export`;
}

export function exportSkillBundleUrl(): string {
  return '/api/skills/export';
}

export interface ReclassifyPayload {
  rel: string;
  targetDir: string;
  newName?: string;
  entityName?: string;
  roleTag?: string;
  note?: string;
  applyEntityPrefix?: boolean;
  taskId?: string;
}

export async function apiReclassifyFile(
  project: string,
  payload: ReclassifyPayload,
): Promise<{ ok: boolean; oldRel: string; newRel: string }> {
  return apiPost<{ ok: boolean; oldRel: string; newRel: string }>(
    `/api/projects/${encodeURIComponent(project)}/files/reclassify`,
    payload,
  );
}

export function mediaUrl(project: string, rel: string): string {
  return `/api/media/${encodeURIComponent(project)}/${rel
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

export interface FsChangeEvent {
  event?: string;
  project?: string;
  name?: string;
  rel?: string;
  autosave?: boolean;
  ts?: number;
}

export function subscribeEvents(onChange: (evt: FsChangeEvent) => void): () => void {
  const es = new EventSource('/api/events');
  const handler = (e: MessageEvent) => {
    try {
      onChange(JSON.parse(e.data) as FsChangeEvent);
    } catch {
      onChange({});
    }
  };
  es.addEventListener('fs-change', handler);
  es.addEventListener('project-created', handler);
  es.addEventListener('project-deleted', handler);
  return () => es.close();
}

export async function apiEnqueueEvolution(payload: {
  sourceType: string;
  category: string;
  rawInput: string;
  userGoal: string;
  files?: File[];
}): Promise<{ ok: boolean }> {
  const fd = new FormData();
  fd.append('sourceType', payload.sourceType);
  fd.append('category', payload.category);
  fd.append('rawInput', payload.rawInput);
  fd.append('userGoal', payload.userGoal);
  for (const f of payload.files || []) {
    fd.append('files', f);
  }
  const res = await fetch('/api/evolution/enqueue', { method: 'POST', body: fd });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '提交进进化队列失败');
  }
  return res.json();
}

export async function apiGetAiChannel() {
  return apiGet<{
    ok: boolean;
    channel: import('./types.ts').AiChannelConfigView;
  }>('/api/ai-channel');
}

export async function apiSaveAiChannel(payload: {
  enabled?: boolean;
  provider?: 'openai-compatible' | 'gemini';
  label?: string;
  baseUrl?: string;
  apiKey?: string;
  textModel?: string;
  imageModel?: string;
}) {
  return apiPost<{
    ok: boolean;
    channel: import('./types.ts').AiChannelConfigView;
  }>('/api/ai-channel', payload);
}

export async function apiTestAiChannel(payload?: {
  provider?: 'openai-compatible' | 'gemini';
  baseUrl?: string;
  apiKey?: string;
  textModel?: string;
  imageModel?: string;
}) {
  return apiPost<{
    ok: boolean;
    provider: 'openai-compatible' | 'gemini';
    latencyMs: number;
    models: string[];
    gatewayInfo?: Record<string, unknown>;
    error?: string;
  }>('/api/ai-channel/test', payload || {});
}

export async function apiStageBrainstorm(
  project: string,
  payload: {
    stepId: string;
    activeRel?: string;
    currentDoc?: string;
    messages: { role: 'user' | 'assistant'; text: string }[];
  },
) {
  return apiPost<import('./types.ts').StageBrainstormResponse>(
    `/api/projects/${encodeURIComponent(project)}/stage-brainstorm`,
    payload,
  );
}

export async function apiGenerateImageDebug(
  project: string,
  payload: {
    stepId: 'S4' | 'S6';
    targetDir?: string;
    filePrefix?: string;
    prompt: string;
    aspectRatio?: '16:9' | '9:16' | 'auto';
    refRels?: string[];
  },
) {
  return apiPost<{ ok: boolean; rels: string[]; engine: string }>(
    `/api/projects/${encodeURIComponent(project)}/generate-image-debug`,
    payload,
  );
}
