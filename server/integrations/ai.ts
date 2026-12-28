import type { ProjectHandle, ProjectManager } from '../db.ts';
import { sha256 } from '../db.ts';
import { getExcerpt } from '../read-model.ts';
import type { ChangeOperation, ExcerptCard } from '../../src/shared/types.ts';
import { HttpError, asStringList, errorMessage, readSecrets, writeSecrets } from './util.ts';

export interface AiSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
}

const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
};

export function getAiSettings(manager: ProjectManager): AiSettings {
  const stored = manager.setting<Partial<AiSettings>>('aiSettings', {});
  return {
    enabled: Boolean(stored?.enabled ?? DEFAULT_AI_SETTINGS.enabled),
    baseUrl: String(stored?.baseUrl || DEFAULT_AI_SETTINGS.baseUrl),
    model: String(stored?.model || DEFAULT_AI_SETTINGS.model),
  };
}

export function resolveAiApiKey(manager: ProjectManager): string {
  const secrets = readSecrets(manager);
  if (secrets.aiApiKey && String(secrets.aiApiKey).trim()) return String(secrets.aiApiKey).trim();
  return process.env.HW_AI_API_KEY ? String(process.env.HW_AI_API_KEY).trim() : '';
}

export function publicAiSettings(manager: ProjectManager) {
  const s = getAiSettings(manager);
  return { enabled: s.enabled, baseUrl: s.baseUrl, model: s.model, hasApiKey: Boolean(resolveAiApiKey(manager)) };
}

export function updateAiSettings(manager: ProjectManager, body: Record<string, unknown>) {
  const current = getAiSettings(manager);
  const next: AiSettings = { ...current };
  if (body.baseUrl !== undefined) {
    const baseUrl = String(body.baseUrl).trim();
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new HttpError(400, 'baseUrl 必须是合法的 http(s) URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(400, 'baseUrl 必须是合法的 http(s) URL（http:// 或 https://）');
    }
    next.baseUrl = baseUrl;
  }
  if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
  if (body.model !== undefined && String(body.model).trim()) next.model = String(body.model).trim();
  manager.setSetting('aiSettings', next);

  if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    writeSecrets(manager, { aiApiKey: body.apiKey.trim() });
  }
  return publicAiSettings(manager);
}

const SYSTEM_PROMPT = [
  '你是历史文献考证助手。只根据用户提供的带编号原文抽取“原文声称什么”，严格遵守以下方法论：',
  '1. 不得补充任何外部知识、背景常识或原文未明言的推断；每条命题只陈述原文直接声称的内容。',
  '2. 区分应然规定（制度、礼制要求）、传闻、推测与实际叙述，通过 speechAct（如 叙述/规定/传闻/议论）与 modality（如 实然陈述/应然规范/或然推测/传闻转述）标明。',
  '3. proposition 必须是一句简明中文命题；quote 字段必须逐字复制输入编号原文中的一段连续文字，不得改写、增删标点或省略字。',
  '4. excerptIndex 填该 quote 所在的摘录编号（从 1 开始的整数）。voice 填陈述主体或原文声音，timeRaw/placeRaw 填原文中的时间、地点原文短语（没有则空字符串）。',
  '5. 只输出 JSON 对象，结构为：{"propositions":[{"quote":"...","proposition":"...","excerptIndex":1,"speechAct":"...","modality":"...","voice":"...","timeRaw":"...","placeRaw":"..."}]}。',
].join('\n');

function findQuoteInText(quote: string, text: string): string | null {
  const exactIdx = text.indexOf(quote);
  if (exactIdx >= 0) return text.slice(exactIdx, exactIdx + quote.length);

  const compactChars: string[] = [];
  const posMap: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (!/\s/.test(text[i])) {
      compactChars.push(text[i]);
      posMap.push(i);
    }
  }
  const compact = compactChars.join('');
  const qCompact = quote.replace(/\s+/g, '');
  if (!qCompact) return null;
  const ci = compact.indexOf(qCompact);
  if (ci < 0 || ci + qCompact.length > posMap.length) return null;
  const start = posMap[ci];
  const end = posMap[ci + qCompact.length - 1];
  return text.slice(start, end + 1);
}

function parseModelJson(content: string): unknown {
  let s = String(content || '').trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first >= 0 && last > first) return JSON.parse(s.slice(first, last + 1));
    throw new Error('AI 输出不是合法 JSON');
  }
}

export async function proposeTestimonies(
  h: ProjectHandle,
  manager: ProjectManager,
  kernel: { assertNetworkAllowed(projectId: string | undefined, url: string, dataClass?: 'metadata' | 'fulltext' | 'original' | 'note'): void },
  body: Record<string, unknown>,
) {
  const warnings: string[] = [];
  const requestedIds = asStringList(body.excerptIds);
  if (!requestedIds.length) throw new HttpError(400, '请提供要抽取的摘录 ID（excerptIds）');

  const ids = requestedIds.slice(0, 30);
  if (requestedIds.length > 30) warnings.push(`单次最多处理 30 条摘录，已截取前 30 条（共请求 ${requestedIds.length} 条）`);

  const inputs: Array<{ id: string; text: string; excerpt: ExcerptCard }> = [];
  for (const id of ids) {
    const ex = getExcerpt(h, id);
    const exists = h.get<{ n: number }>('SELECT 1 AS n FROM excerpts WHERE id=? AND deleted_at IS NULL', [id]);
    if (!ex || !exists) {
      warnings.push(`摘录 ${id} 不存在或不属于当前项目，已跳过`);
      continue;
    }
    let text = ex.quoteText;
    if (text.length > 6000) {
      warnings.push(`摘录 ${id} 原文超过 6000 字（${text.length} 字），已截断至 6000 字`);
      text = text.slice(0, 6000);
    }
    if (!text.trim()) {
      warnings.push(`摘录 ${id} 原文为空，已跳过`);
      continue;
    }
    inputs.push({ id, text, excerpt: ex });
  }

  if (!inputs.length) throw new HttpError(400, '没有可用于抽取的有效摘录原文');

  const settings = getAiSettings(manager);
  const base = settings.baseUrl.replace(/\/+$/, '');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  try {
    kernel.assertNetworkAllowed(h.id, url, 'fulltext');
  } catch (err) {
    throw new HttpError(403, `AI 全文外发被网络政策拦截：${errorMessage(err)}`);
  }

  const apiKey = resolveAiApiKey(manager);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new HttpError(400, `AI baseUrl 配置无效：${settings.baseUrl}`);
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsedUrl.hostname);
  if (!apiKey && !isLocal) {
    throw new HttpError(400, '尚未配置 AI API Key：请先在设置中填写 API Key（仅本机 localhost/127.0.0.1 模型允许免密钥调用）');
  }

  const userPrompt = [
    '请从以下编号原文中抽取证词命题（只陈述原文声称的内容，quote 逐字复制连续原文）：',
    ...inputs.map((input, i) => `\n【摘录 ${i + 1}】\n${input.text}`),
  ].join('\n');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const doRequest = async (includeResponseFormat: boolean) => {
    const payload: Record<string, unknown> = {
      model: settings.model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.1,
    };
    if (includeResponseFormat) payload.response_format = { type: 'json_object' };
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) });
    } catch (err) {
      throw new HttpError(502, `无法连接 AI 服务（${url}）：${errorMessage(err)}。请确认模型服务地址正确且已启动，并检查网络政策/白名单。`);
    }
    return res;
  };

  let response = await doRequest(true);
  if (!response.ok) {
    const errText = (await response.text().catch(() => '')).slice(0, 500);
    if (response.status === 400 || /response_format|json_object|not support|unsupported|不支持/i.test(errText)) {
      response = await doRequest(false);
      if (!response.ok) {
        const retryText = (await response.text().catch(() => '')).slice(0, 500);
        throw new HttpError(502, `AI 服务返回错误（HTTP ${response.status}）：${retryText || response.statusText}`);
      }
    } else {
      throw new HttpError(502, `AI 服务返回错误（HTTP ${response.status}）：${errText || response.statusText}`);
    }
  }

  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new HttpError(502, 'AI 服务响应不是有效的 JSON');
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new HttpError(502, 'AI 服务返回内容为空');
  }

  let parsed: any;
  try {
    parsed = parseModelJson(content);
  } catch {
    throw new HttpError(502, 'AI 返回内容无法解析为 JSON，未生成候选');
  }
  const rawProps: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.propositions)
      ? parsed.propositions
      : [];

  const changeSet: ChangeOperation[] = [];
  const proposals: Array<Record<string, unknown>> = [];
  const rejected: Array<{ quote: string; proposition: string; reason: string }> = [];
  const REJECT_REASON = '引文片段不在输入原文中，已按无锚点防幻觉规则拦截';

  for (const raw of rawProps) {
    const p = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {};
    const quoteRaw = typeof p.quote === 'string' ? p.quote : '';
    const proposition = typeof p.proposition === 'string' ? p.proposition.trim() : '';
    if (!quoteRaw.trim() || !proposition) {
      rejected.push({ quote: quoteRaw, proposition, reason: REJECT_REASON });
      continue;
    }
    const idxNum = Number(p.excerptIndex);
    let ordered = inputs;
    if (Number.isInteger(idxNum) && idxNum >= 1 && idxNum <= inputs.length) {
      ordered = [inputs[idxNum - 1], ...inputs.filter((_, j) => j !== idxNum - 1)];
    }

    let hit: { input: (typeof inputs)[number]; matched: string } | null = null;
    for (const input of ordered) {
      const matched = findQuoteInText(quoteRaw, input.text);
      if (matched !== null) {
        hit = { input, matched };
        break;
      }
    }

    if (!hit) {
      rejected.push({ quote: quoteRaw, proposition, reason: REJECT_REASON });
      continue;
    }

    const strField = (key: string) => (p[key] !== undefined && p[key] !== null && String(p[key]) !== '' ? String(p[key]) : undefined);
    changeSet.push({
      type: 'create_testimony',
      proposition,
      excerptIds: [hit.input.id],
      speechAct: strField('speechAct'),
      modality: strField('modality'),
      polarity: strField('polarity'),
      voice: strField('voice'),
      timeRaw: strField('timeRaw'),
      placeRaw: strField('placeRaw'),
      reviewState: 'unreviewed',
    });
    proposals.push({
      excerptId: hit.input.id,
      excerptIndex: inputs.indexOf(hit.input) + 1,
      originalQuote: hit.matched,
      quote: hit.matched,
      proposition,
      speechAct: strField('speechAct') || '',
      modality: strField('modality') || '',
      voice: strField('voice') || '',
      timeRaw: strField('timeRaw') || '',
      placeRaw: strField('placeRaw') || '',
      sourceTitle: hit.input.excerpt.source?.title || '',
      locatorLabel: hit.input.excerpt.source?.locatorLabel || '',
    });
  }

  const mdLines = [
    `# AI 证词候选预览（模型：${settings.model}）`,
    '',
    `共生成 ${changeSet.length} 条未核验候选，拦截 ${rejected.length} 条无法核对原文的引文。以下结果尚未写入证词库，需研究者人工确认后通过批次接口应用。`,
    '',
    '## 待核验候选',
    '',
  ];
  for (const [i, prop] of proposals.entries()) {
    mdLines.push(
      `### ${i + 1}. ${String(prop.proposition)}`,
      `> ${String(prop.originalQuote)}`,
      `- 出处：${String(prop.sourceTitle)} ${String(prop.locatorLabel)}`,
      `- 言语行为：${prop.speechAct || '未标注'}；情态：${prop.modality || '未标注'}；时间：${prop.timeRaw || '-'}；地点：${prop.placeRaw || '-'}`,
      '',
    );
  }
  if (rejected.length) {
    mdLines.push('## 已拦截项（引文不在原文中）', '');
    for (const r of rejected) mdLines.push(`- 命题：${r.proposition}；模型引文：${r.quote}（${r.reason}）`);
    mdLines.push('');
  }

  h.audit({
    action: 'ai/propose-testimonies',
    targetType: 'project',
    targetId: h.id,
    after: {
      model: settings.model,
      baseUrl: settings.baseUrl,
      promptVersion: 'testimony-v1',
      inputExcerptIds: inputs.map((i) => i.id),
      inputHashes: inputs.map((i) => sha256(i.text)),
      acceptedCount: changeSet.length,
      rejectedCount: rejected.length,
    },
  });

  return {
    changeSet,
    proposals,
    rejected,
    markdown: mdLines.join('\n'),
    warnings,
    model: settings.model,
    promptVersion: 'testimony-v1',
  };
}
