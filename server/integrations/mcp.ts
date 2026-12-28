import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import type { ProjectHandle, ProjectManager } from '../db.ts';
import { nowIso, uuid } from '../db.ts';
import { computeIndependence, getExcerpt, getSource, getTestimony, listClaims, listExcerpts, snippetAround } from '../read-model.ts';
import type { KernelApi } from '../kernel-api.ts';
import { readSecrets, writeSecrets } from './util.ts';

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export const MCP_TOOLS = [
  {
    name: 'search_evidence',
    description: '在当前历史工作台项目中检索材料原文页与摘录，返回带出处、页码和 sha256 的结构化证据片段。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID；若只有一个项目可省略' },
        query: { type: 'string', description: '检索关键词（支持中文短词子串匹配）' },
        limit: { type: 'number', description: '最多返回条数，默认 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_claim_evidence',
    description: '获取一个论点的支持、反对、限定、背景四类证据及原句出处、来源依赖关系与支撑材料独立性统计。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID；若只有一个项目可省略' },
        claimId: { type: 'string', description: '论点 ID' },
      },
      required: ['claimId'],
    },
  },
  {
    name: 'get_excerpt_context',
    description: '获取一条摘录的冻结引文、备注、完整锚点（前后缀、页码、选区矩形、上下文）与书目，以及原文页前后 500 字现场文本。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID；若只有一个项目可省略' },
        excerptId: { type: 'string', description: '摘录 ID' },
      },
      required: ['excerptId'],
    },
  },
  {
    name: 'propose_testimony',
    description: '提交一条未核验证词候选（review_state=unreviewed、origin=mcp），绝不直接进入已确认证据，需研究者在右侧工作台核验。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID；若只有一个项目可省略' },
        excerptId: { type: 'string', description: '作为依据的摘录 ID' },
        proposition: { type: 'string', description: '候选证词命题（一句中文陈述）' },
        speechAct: { type: 'string', description: '言语行为，如 叙述/规定/传闻（可选）' },
        modality: { type: 'string', description: '情态，如 实然陈述/应然规范/或然推测（可选）' },
        timeRaw: { type: 'string', description: '原文时间表述（可选）' },
        placeRaw: { type: 'string', description: '原文地点表述（可选）' },
      },
      required: ['excerptId', 'proposition'],
    },
  },
];

export function getOrCreateMcpToken(manager: ProjectManager): string {
  const secrets = readSecrets(manager);
  if (secrets.mcpToken && String(secrets.mcpToken).trim()) return String(secrets.mcpToken).trim();
  const fromSetting = manager.setting<string>('mcpToken', '');
  if (fromSetting && String(fromSetting).trim()) {
    writeSecrets(manager, { mcpToken: String(fromSetting).trim() });
    return String(fromSetting).trim();
  }
  const token = crypto.randomBytes(24).toString('hex');
  writeSecrets(manager, { mcpToken: token });
  manager.setSetting('mcpToken', token);
  return token;
}

function resolveHandle(manager: ProjectManager, rawProjectId: unknown): ProjectHandle {
  const pid = rawProjectId ? String(rawProjectId) : '';
  if (pid) {
    try {
      return manager.getProject(pid);
    } catch {
      throw new Error(`项目不存在：${pid}`);
    }
  }
  const projects = manager.listProjects();
  if (projects.length === 1) return manager.getProject(projects[0].id);
  if (!projects.length) throw new Error('当前没有已创建的项目，请先在工作台创建项目并传入 projectId');
  throw new Error('当前存在多个项目，请提供 projectId 参数以指定目标项目');
}

function runSearchEvidence(h: ProjectHandle, args: Record<string, unknown>) {
  const query = String(args.query ?? '').trim();
  if (!query) throw new Error('query 参数不能为空');
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
  const sourceCache = new Map<string, ReturnType<typeof getSource>>();
  const sourceOf = (itemId: string) => {
    if (!sourceCache.has(itemId)) sourceCache.set(itemId, getSource(h, itemId, false));
    return sourceCache.get(itemId) || null;
  };

  const results: Array<Record<string, unknown>> = [];
  const pages = h.all<{ item_id: string; page: number; page_label: string; text: string }>(
    'SELECT item_id, page, page_label, text FROM item_pages WHERE text LIKE ? LIMIT ?',
    [`%${query}%`, limit],
  );
  for (const p of pages) {
    const src = sourceOf(p.item_id);
    results.push({
      kind: 'page',
      itemId: p.item_id,
      page: Number(p.page),
      pageLabel: p.page_label || String(p.page),
      snippet: snippetAround(p.text, query, 80),
      title: src?.title || '',
      author: src?.author || '',
      publisher: src?.publisher || '',
      publishYear: src?.publishYear || '',
      sha256: src?.sha256 || '',
    });
  }

  if (results.length < limit) {
    const { items } = listExcerpts(h, { query, limit });
    for (const ex of items) {
      if (results.length >= limit) break;
      const src = sourceOf(ex.itemId);
      results.push({
        kind: 'excerpt',
        itemId: ex.itemId,
        excerptId: ex.id,
        page: ex.anchor?.pdfPage ?? null,
        pageLabel: ex.anchor?.pageLabel || ex.source?.locatorLabel || '',
        snippet: ex.quoteText,
        title: ex.source?.title || src?.title || '',
        author: ex.source?.author || src?.author || '',
        publisher: ex.source?.publisher || src?.publisher || '',
        publishYear: ex.source?.publishYear || src?.publishYear || '',
        sha256: src?.sha256 || ex.anchor?.fileSha256 || '',
      });
    }
  }

  return { query, count: results.length, results };
}

function runGetClaimEvidence(h: ProjectHandle, args: Record<string, unknown>) {
  const claimId = String(args.claimId ?? '').trim();
  if (!claimId) throw new Error('claimId 参数不能为空');
  const claim = listClaims(h).find((c) => c.id === claimId);
  if (!claim) throw new Error(`论点不存在：${claimId}`);

  const links = h.all<{
    id: string; target_type: string; target_id: string; stance: string; warrant: string;
    inference_type: string; scope_fit: string;
  }>('SELECT * FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC', [claimId]);

  const groups: Record<string, unknown[]> = { support: [], contradict: [], qualify: [], context: [] };
  const allItemIds = new Set<string>();
  const supportItemIds = new Set<string>();

  for (const link of links) {
    const groupKey = link.stance in groups ? link.stance : 'context';
    if (link.target_type === 'excerpt') {
      const ex = getExcerpt(h, link.target_id);
      if (ex) allItemIds.add(ex.itemId);
      if (ex && groupKey === 'support') supportItemIds.add(ex.itemId);
      groups[groupKey].push({
        linkId: link.id,
        stance: groupKey,
        warrant: link.warrant,
        targetType: 'excerpt',
        targetId: link.target_id,
        quote: ex?.quoteText || '',
        pageLabel: ex?.source?.locatorLabel || ex?.anchor?.pageLabel || '',
        source: ex?.source || null,
        excerpt: ex,
      });
    } else {
      const t = getTestimony(h, link.target_id);
      const excerptItems = t?.excerpts || [];
      for (const e of excerptItems) {
        allItemIds.add(e.itemId);
        if (groupKey === 'support') supportItemIds.add(e.itemId);
      }
      groups[groupKey].push({
        linkId: link.id,
        stance: groupKey,
        warrant: link.warrant,
        targetType: 'testimony',
        targetId: link.target_id,
        proposition: t?.proposition || '',
        quotes: excerptItems.map((e) => e.quoteText),
        source: excerptItems[0]?.source || null,
        testimony: t,
      });
    }
  }

  let sourceRelations: unknown[] = [];
  const idArr = [...allItemIds];
  if (idArr.length) {
    const placeholders = idArr.map(() => '?').join(',');
    const rows = h.all<Record<string, unknown>>(
      `SELECT * FROM source_relations WHERE deleted_at IS NULL AND (from_item_id IN (${placeholders}) OR to_item_id IN (${placeholders}))`,
      [...idArr, ...idArr],
    );
    sourceRelations = rows.map((r) => ({
      id: String(r.id),
      fromItemId: String(r.from_item_id),
      toItemId: String(r.to_item_id),
      relationType: String(r.relation_type),
      confidence: String(r.confidence),
      status: String(r.status),
      note: String(r.note || ''),
    }));
  }

  const alternatives = h.all<{ id: string; explanation: string; distinguishing_evidence: string }>(
    'SELECT id, explanation, distinguishing_evidence FROM alternatives WHERE claim_id=? ORDER BY created_at ASC',
    [claimId],
  ).map((a) => ({ id: a.id, explanation: a.explanation, distinguishingEvidence: a.distinguishing_evidence }));

  return {
    claim,
    groups,
    alternatives,
    sourceRelations,
    supportItemIds: [...supportItemIds],
    independence: computeIndependence(h, [...supportItemIds]),
  };
}

function runGetExcerptContext(h: ProjectHandle, args: Record<string, unknown>) {
  const excerptId = String(args.excerptId ?? '').trim();
  if (!excerptId) throw new Error('excerptId 参数不能为空');
  const ex = getExcerpt(h, excerptId);
  if (!ex) throw new Error(`摘录不存在：${excerptId}`);

  let pageRow = ex.anchor?.pdfPage
    ? h.get<{ page: number; page_label: string; text: string }>(
      'SELECT page, page_label, text FROM item_pages WHERE item_id=? AND page=?',
      [ex.itemId, ex.anchor.pdfPage],
    )
    : undefined;
  if (!pageRow && ex.quoteText) {
    pageRow = h.get<{ page: number; page_label: string; text: string }>(
      'SELECT page, page_label, text FROM item_pages WHERE item_id=? AND text LIKE ? LIMIT 1',
      [ex.itemId, `%${ex.quoteText.slice(0, 40)}%`],
    );
  }
  if (!pageRow) {
    pageRow = h.get<{ page: number; page_label: string; text: string }>(
      'SELECT page, page_label, text FROM item_pages WHERE item_id=? ORDER BY page ASC LIMIT 1',
      [ex.itemId],
    );
  }

  let before = ex.anchor?.contextBefore || '';
  let after = ex.anchor?.contextAfter || '';
  if (pageRow && pageRow.text) {
    const fullQuote = ex.anchor?.quote || ex.quoteText;
    let idx = pageRow.text.indexOf(fullQuote);
    if (idx < 0) idx = pageRow.text.indexOf(ex.quoteText);
    if (idx >= 0) {
      before = pageRow.text.slice(Math.max(0, idx - 500), idx);
      after = pageRow.text.slice(idx + fullQuote.length, idx + fullQuote.length + 500);
    } else {
      before = pageRow.text.slice(0, 500);
      after = pageRow.text.slice(500, 1000);
    }
  }

  return {
    ...ex,
    source: ex.source || getSource(h, ex.itemId),
    liveContext: {
      label: '原文页现场文本（非冻结摘录，仅供上下文参考）',
      page: pageRow ? Number(pageRow.page) : null,
      pageLabel: pageRow?.page_label || '',
      contextBefore: before,
      contextAfter: after,
    },
  };
}

function runProposeTestimony(h: ProjectHandle, args: Record<string, unknown>) {
  const excerptId = String(args.excerptId ?? '').trim();
  const proposition = typeof args.proposition === 'string' ? args.proposition.trim() : '';
  if (!excerptId) throw new Error('excerptId 参数不能为空');
  if (!proposition) throw new Error('proposition 不能为空字符串');
  const ex = getExcerpt(h, excerptId);
  if (!ex) throw new Error(`摘录不存在或不属于该项目：${excerptId}`);

  const speechAct = args.speechAct ? String(args.speechAct) : '叙述';
  const modality = args.modality ? String(args.modality) : '实然陈述';
  const timeRaw = args.timeRaw ? String(args.timeRaw) : '';
  const placeRaw = args.placeRaw ? String(args.placeRaw) : '';

  const candidateId = uuid();
  h.transaction(() => {
    const now = nowIso();
    h.run(
      `INSERT INTO testimonies(id, proposition, voice, speech_act, modality, polarity, time_raw, place_raw, review_state, origin, origin_plugin, batch_id, created_at, updated_at)
       VALUES(?,?, '', ?, ?, '肯定', ?, ?, 'unreviewed', 'mcp', '', '', ?, ?)`,
      [candidateId, proposition, speechAct, modality, timeRaw, placeRaw, now, now],
    );
    h.run('INSERT INTO testimony_excerpts(testimony_id, excerpt_id) VALUES(?,?)', [candidateId, excerptId]);
    h.audit({
      action: 'mcp/propose_testimony',
      targetType: 'testimony',
      targetId: candidateId,
      actorType: 'mcp',
      actorId: 'mcp-agent',
      after: { proposition, excerptId, reviewState: 'unreviewed', origin: 'mcp' },
    });
    h.emit('testimony.created', { id: candidateId, reviewState: 'unreviewed', origin: 'mcp', excerptIds: [excerptId] });
  });

  return {
    candidateId,
    reviewState: 'unreviewed',
    message: '已保存为未核验证词候选，需研究者在右侧工作台核验后才会进入正式证据。',
  };
}

function executeTool(manager: ProjectManager, name: string, args: Record<string, unknown>): unknown {
  const h = resolveHandle(manager, args.projectId);
  switch (name) {
    case 'search_evidence':
      return runSearchEvidence(h, args);
    case 'get_claim_evidence':
      return runGetClaimEvidence(h, args);
    case 'get_excerpt_context':
      return runGetExcerptContext(h, args);
    case 'propose_testimony':
      return runProposeTestimony(h, args);
    default:
      throw new Error(`未知工具：${name}`);
  }
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

export function createMcpRouter({ manager, kernel: _kernel }: { manager: ProjectManager; kernel?: KernelApi }): express.Router {
  const router = express.Router();
  const sessionId = crypto.randomUUID();

  router.use(express.json({ limit: '4mb' }));

  router.use((req: Request, res: Response, next) => {
    const expected = getOrCreateMcpToken(manager);
    const auth = String(req.headers.authorization || '').trim();
    if (auth) {
      if (auth === `Bearer ${expected}`) return next();
      return res.status(401).json({ error: 'MCP 认证失败：Bearer Token 不正确' });
    }
    const remote = req.socket?.remoteAddress || '';
    if (LOOPBACK_IPS.has(remote) || req.ip === '127.0.0.1' || req.ip === '::1') return next();
    return res.status(401).json({ error: 'MCP 认证失败：非本机回环请求必须携带 Authorization: Bearer Token' });
  });

  const handleRpc = (msg: unknown): Record<string, unknown> | null => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return jsonRpcError(null, -32600, 'Invalid Request：JSON-RPC 消息必须是对象');
    }
    const m = msg as { method?: unknown; params?: Record<string, unknown>; id?: unknown };
    const method = typeof m.method === 'string' ? m.method : '';
    const params = m.params && typeof m.params === 'object' ? m.params : {};

    if (method.startsWith('notifications/') || m.id === undefined) return null;

    if (!method) return jsonRpcError(m.id ?? null, -32600, 'Invalid Request：缺少 method');

    switch (method) {
      case 'initialize':
        return jsonRpcResult(m.id, {
          protocolVersion: params.protocolVersion ? String(params.protocolVersion) : '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'historia-workbench', version: '0.1.0' },
        });
      case 'ping':
        return jsonRpcResult(m.id, {});
      case 'tools/list':
        return jsonRpcResult(m.id, { tools: MCP_TOOLS });
      case 'tools/call': {
        const toolName = params.name ? String(params.name) : '';
        const toolArgs = params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
        try {
          if (!MCP_TOOLS.some((t) => t.name === toolName)) throw new Error(`未知工具：${toolName}`);
          const resultObj = executeTool(manager, toolName, toolArgs);
          return jsonRpcResult(m.id, { content: [{ type: 'text', text: JSON.stringify(resultObj, null, 2) }] });
        } catch (err) {
          return jsonRpcResult(m.id, {
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          });
        }
      }
      default:
        return jsonRpcError(m.id, -32601, `Method not found: ${method}`);
    }
  };

  router.post('/', (req: Request, res: Response) => {
    res.set('Mcp-Session-Id', sessionId);
    const body = req.body as unknown;
    if (Array.isArray(body)) {
      if (!body.length) {
        res.status(400).json(jsonRpcError(null, -32600, 'Invalid Request：空批量数组'));
        return;
      }
      const responses = body.map(handleRpc).filter((r): r is Record<string, unknown> => r !== null);
      if (!responses.length) res.status(202).end();
      else res.status(200).json(responses);
      return;
    }
    const response = handleRpc(body);
    if (!response) {
      res.status(202).end();
      return;
    }
    res.status(200).json(response);
  });

  router.get('/', (_req: Request, res: Response) => {
    res.set('Allow', 'POST');
    res.status(405).json({ error: 'MCP Streamable HTTP 端点不支持 GET SSE 流（客户端可返回 405 并继续使用 POST JSON-RPC）' });
  });

  router.delete('/', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  return router;
}
