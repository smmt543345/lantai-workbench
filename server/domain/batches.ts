import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, parseJson, uuid } from '../db.ts';
import { getExcerpt, listExcerpts } from '../read-model.ts';
import type { ChangeOperation } from '../../src/shared/types.ts';
import { HttpError, insertAnchor, parseTags, requireSource, s, syncExcerptFts } from './common.ts';

type Row = Record<string, unknown>;

const ROLLBACK_TABLES = new Set(['excerpts', 'testimonies', 'claims', 'evidence_links', 'items']);
const VALID_OP_TYPES = new Set([
  'create_excerpt', 'create_testimony', 'create_claim', 'link_evidence', 'add_item_tags', 'update_excerpt',
]);
const STANCES = new Set(['support', 'contradict', 'qualify', 'context']);

function fullRow(h: ProjectHandle, table: string, id: string): Row | undefined {
  return h.get<Row>(`SELECT * FROM ${table} WHERE id=?`, [id]);
}

function recordBatchOp(
  h: ProjectHandle, batchId: string, tableName: string, recordId: string,
  opType: 'insert' | 'update', before: Row | null, after: Row | null,
): void {
  h.run(
    `INSERT INTO batch_operations(batch_id, table_name, record_id, op_type, before_json, after_json)
     VALUES(?,?,?,?,?,?)`,
    [batchId, tableName, recordId, opType, before ? jsonText(before) : '', after ? jsonText(after) : ''],
  );
}

function assertTargetExists(h: ProjectHandle, targetType: string, targetId: string): void {
  if (targetType === 'excerpt') {
    if (!h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [targetId])) {
      throw new HttpError(400, `证据链接的摘录不存在：${targetId}`);
    }
  } else if (targetType === 'testimony') {
    if (!h.get('SELECT id FROM testimonies WHERE id=? AND deleted_at IS NULL', [targetId])) {
      throw new HttpError(400, `证据链接的证词不存在：${targetId}`);
    }
  } else {
    throw new HttpError(400, `不支持的证据目标类型：${targetType}`);
  }
}

function applyOneOperation(h: ProjectHandle, op: ChangeOperation, batchId: string, batchOrigin: string): { tableName: string; recordId: string } {
  switch (op.type) {
    case 'create_excerpt': {
      const item = requireSource(h, op.itemId);
      const quoteText = s(op.quoteText || op.transcription);
      if (!quoteText.trim()) throw new HttpError(400, 'create_excerpt 缺少非空 quoteText');
      let anchorInput = op.anchor;
      if (!anchorInput || !s(anchorInput.quote).trim()) {
        const pages = h.all<{ page: number; page_label: string; text: string }>(
          'SELECT page, page_label, text FROM item_pages WHERE item_id=? ORDER BY page ASC',
          [op.itemId],
        );
        const isPdf = s(item.mime_type).includes('pdf');
        let foundInPages = false;
        for (const p of pages) {
          const idx = p.text.indexOf(quoteText);
          if (idx >= 0) {
            anchorInput = {
              kind: 'text',
              quote: quoteText,
              pdfPage: isPdf ? p.page : null,
              pageLabel: p.page_label,
            };
            foundInPages = true;
            break;
          }
        }
        if (!foundInPages) {
          if (s(item.text_content).includes(quoteText)) {
            anchorInput = { kind: 'text', quote: quoteText };
          } else {
            const fallbackPage = pages[0]?.page ?? (Number(item.page_count) > 0 ? Number(item.page_count) : null);
            anchorInput = { kind: 'page', pdfPage: fallbackPage, quote: quoteText };
          }
        }
      }
      const anchor = insertAnchor(h, op.itemId, { quote: quoteText, ...anchorInput }, {
        transcription: op.transcription,
        status: anchorInput?.kind === 'page' && !op.anchor ? 'needs_review' : 'resolved',
      });
      const id = uuid();
      const now = nowIso();
      const reviewState = op.reviewState || (batchOrigin === 'human' ? 'accepted' : 'unreviewed');
      h.run(
        `INSERT INTO excerpts(id, item_id, anchor_id, quote_text, transcription, note, tags_json, origin, origin_plugin, review_state, batch_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id, op.itemId, anchor.id, quoteText, s(op.transcription), s(op.note),
          jsonText(parseTags(op.tags)), batchOrigin, '', reviewState, batchId, now, now,
        ],
      );
      syncExcerptFts(h, id);
      recordBatchOp(h, batchId, 'excerpts', id, 'insert', null, fullRow(h, 'excerpts', id)!);
      return { tableName: 'excerpts', recordId: id };
    }

    case 'create_testimony': {
      const proposition = s(op.proposition).trim();
      if (!proposition) throw new HttpError(400, 'create_testimony 缺少 proposition');
      const excerptIds = Array.isArray(op.excerptIds) ? [...new Set(op.excerptIds.map(String))] : [];
      for (const eid of excerptIds) {
        if (!h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [eid])) {
          throw new HttpError(400, `证词关联的摘录不存在：${eid}`);
        }
      }
      const id = uuid();
      const now = nowIso();
      const reviewState = op.reviewState || (batchOrigin === 'human' ? 'accepted' : 'unreviewed');
      h.run(
        `INSERT INTO testimonies(id, proposition, voice, speech_act, modality, polarity, time_raw, place_raw, review_state, origin, origin_plugin, batch_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id, proposition, s(op.voice), s(op.speechAct, '叙述') || '叙述', s(op.modality, '实然陈述') || '实然陈述',
          s(op.polarity, '肯定') || '肯定', s(op.timeRaw), s(op.placeRaw), reviewState, batchOrigin, '', batchId, now, now,
        ],
      );
      for (const eid of excerptIds) {
        h.run('INSERT OR IGNORE INTO testimony_excerpts(testimony_id, excerpt_id) VALUES(?,?)', [id, eid]);
      }
      recordBatchOp(h, batchId, 'testimonies', id, 'insert', null, fullRow(h, 'testimonies', id)!);
      return { tableName: 'testimonies', recordId: id };
    }

    case 'create_claim': {
      const statement = s(op.statement).trim();
      if (!statement) throw new HttpError(400, 'create_claim 缺少 statement');
      if (op.questionId && !h.get('SELECT id FROM questions WHERE id=? AND deleted_at IS NULL', [op.questionId])) {
        throw new HttpError(400, `所属问题不存在：${op.questionId}`);
      }
      const id = uuid();
      const now = nowIso();
      h.run(
        `INSERT INTO claims(id, question_id, statement, scope_note, status, confidence, origin, batch_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [id, op.questionId || null, statement, s(op.scopeNote), 'open', 'medium', batchOrigin, batchId, now, now],
      );
      recordBatchOp(h, batchId, 'claims', id, 'insert', null, fullRow(h, 'claims', id)!);
      return { tableName: 'claims', recordId: id };
    }

    case 'link_evidence': {
      if (!h.get('SELECT id FROM claims WHERE id=? AND deleted_at IS NULL', [op.claimId])) {
        throw new HttpError(400, `论点不存在：${op.claimId}`);
      }
      if (!STANCES.has(op.stance)) throw new HttpError(400, `非法的证据立场：${op.stance}`);
      if (!['excerpt', 'testimony'].includes(op.targetType)) throw new HttpError(400, `非法的证据目标类型：${op.targetType}`);
      assertTargetExists(h, op.targetType, op.targetId);
      const id = uuid();
      const now = nowIso();
      h.run(
        `INSERT INTO evidence_links(id, claim_id, target_type, target_id, stance, warrant, inference_type, scope_fit, silence_note, origin, batch_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id, op.claimId, op.targetType, op.targetId, op.stance, s(op.warrant), 'direct', '', '',
          batchOrigin, batchId, now, now,
        ],
      );
      recordBatchOp(h, batchId, 'evidence_links', id, 'insert', null, fullRow(h, 'evidence_links', id)!);
      return { tableName: 'evidence_links', recordId: id };
    }

    case 'add_item_tags': {
      const item = requireSource(h, op.itemId);
      const add = parseTags(op.tags);
      const before = fullRow(h, 'items', op.itemId)!;
      const currentTags = parseJson<string[]>(item.tags_json, []);
      const merged = [...new Set([...currentTags, ...add])];
      h.run('UPDATE items SET tags_json=?, updated_at=? WHERE id=?', [jsonText(merged), nowIso(), op.itemId]);
      recordBatchOp(h, batchId, 'items', op.itemId, 'update', before, fullRow(h, 'items', op.itemId)!);
      return { tableName: 'items', recordId: op.itemId };
    }

    case 'update_excerpt': {
      const ex = h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [op.excerptId]);
      if (!ex) throw new HttpError(400, `摘录不存在：${op.excerptId}`);
      const before = fullRow(h, 'excerpts', op.excerptId)!;
      const note = op.note !== undefined ? s(op.note) : s(before.note);
      const tags = op.tags !== undefined ? parseTags(op.tags) : parseJson<string[]>(s(before.tags_json), []);
      h.run('UPDATE excerpts SET note=?, tags_json=?, updated_at=? WHERE id=?', [note, jsonText(tags), nowIso(), op.excerptId]);
      syncExcerptFts(h, op.excerptId);
      recordBatchOp(h, batchId, 'excerpts', op.excerptId, 'update', before, fullRow(h, 'excerpts', op.excerptId)!);
      return { tableName: 'excerpts', recordId: op.excerptId };
    }

    default:
      throw new HttpError(400, `不允许的批次操作类型：${String((op as { type?: unknown }).type)}`);
  }
}

export function applyBatch(
  h: ProjectHandle,
  input: { label?: string; origin?: string; operations?: ChangeOperation[] },
): { batchId: string; results: Array<Record<string, unknown>>; count: number } {
  if (!Array.isArray(input.operations)) throw new HttpError(400, 'operations 必须为数组');
  const ops = input.operations;
  for (const op of ops) {
    if (!op || typeof op !== 'object' || !VALID_OP_TYPES.has((op as { type?: string }).type || '')) {
      throw new HttpError(400, `批次包含非法操作类型：${String((op as { type?: unknown } | null)?.type)}`);
    }
  }
  const origin = s(input.origin, 'human') || 'human';
  const label = s(input.label, '批量变更') || '批量变更';
  const batchId = uuid();

  const results = h.transaction(() => {
    const now = nowIso();
    h.run(
      'INSERT INTO change_batches(id, label, origin, status, summary_json, created_at) VALUES(?,?,?,?,?,?)',
      [batchId, label, origin, 'applied', '{}', now],
    );
    const out: Array<Record<string, unknown>> = [];
    const countsByType: Record<string, number> = {};
    ops.forEach((op, index) => {
      const r = applyOneOperation(h, op, batchId, origin);
      countsByType[op.type] = (countsByType[op.type] || 0) + 1;
      out.push({ index, type: op.type, ok: true, ...r, id: r.recordId });
    });
    h.run('UPDATE change_batches SET summary_json=? WHERE id=?', [jsonText({ operationCount: ops.length, countsByType }), batchId]);
    h.audit({
      action: 'batch.apply', targetType: 'batch', targetId: batchId, batchId,
      after: { label, origin, count: ops.length, results: out },
    });
    return out;
  });
  h.emit('batch.applied', { batchId, count: ops.length });
  return { batchId, results, count: ops.length };
}

function rowMatchesSnapshot(current: Row, snapshot: Row | null): { ok: boolean; mismatched: string[] } {
  if (!snapshot) return { ok: false, mismatched: [] };
  const mismatched: string[] = [];
  for (const [k, v] of Object.entries(snapshot)) {
    if (k === 'deleted_at' || k === 'updated_at') continue;
    if (String(current[k] ?? '') !== String(v ?? '')) mismatched.push(k);
  }
  return { ok: mismatched.length === 0, mismatched };
}

const tableColumnCache = new Map<string, string[]>();
function tableColumns(h: ProjectHandle, table: string): string[] {
  let cols = tableColumnCache.get(table);
  if (!cols) {
    cols = h.all<{ name: string }>(`PRAGMA table_info(${table})`).map((r) => r.name);
    tableColumnCache.set(table, cols);
  }
  return cols;
}

export function rollbackBatch(h: ProjectHandle, batchId: string) {
  const batch = h.get<Row>('SELECT * FROM change_batches WHERE id=?', [batchId]);
  if (!batch) throw new HttpError(404, `批次不存在：${batchId}`);
  if (batch.status === 'reverted') {
    return { batchId, status: 'reverted', reverted: [], conflicts: [], count: 0, conflictCount: 0, alreadyReverted: true };
  }

  const ops = h.all<Row>('SELECT * FROM batch_operations WHERE batch_id=? ORDER BY seq DESC', [batchId]);
  const outcome = h.transaction(() => {
    const reverted: Array<Record<string, unknown>> = [];
    const conflicts: Array<Record<string, unknown>> = [];
    const now = nowIso();

    for (const op of ops) {
      const tableName = s(op.table_name);
      const recordId = s(op.record_id);
      const opType = s(op.op_type);
      const seq = Number(op.seq);
      if (!ROLLBACK_TABLES.has(tableName)) {
        conflicts.push({ seq, tableName, recordId, reason: `表 ${tableName} 不在允许回滚的白名单内` });
        continue;
      }
      const current = fullRow(h, tableName, recordId);
      const before = parseJson<Row | null>(op.before_json, null);
      const after = parseJson<Row | null>(op.after_json, null);
      const cmp = current ? rowMatchesSnapshot(current, after) : { ok: false, mismatched: [] };

      if (opType === 'insert') {
        if (!current || current.deleted_at) {
          conflicts.push({ seq, tableName, recordId, reason: '记录不存在或已被软删除' });
          continue;
        }
        if (!cmp.ok) {
          conflicts.push({ seq, tableName, recordId, reason: '记录已被后续人工修改，跳过软删', fields: cmp.mismatched });
          continue;
        }
        h.run(`UPDATE ${tableName} SET deleted_at=?, updated_at=? WHERE id=?`, [now, now, recordId]);
        if (tableName === 'excerpts') h.run('DELETE FROM excerpt_fts WHERE excerpt_id=?', [recordId]);
        reverted.push({ seq, tableName, recordId, opType, action: 'soft_deleted' });
      } else if (opType === 'update') {
        if (!current || current.deleted_at) {
          conflicts.push({ seq, tableName, recordId, reason: '记录不存在或已被软删除' });
          continue;
        }
        if (!cmp.ok) {
          conflicts.push({ seq, tableName, recordId, reason: '记录当前字段与批次执行后快照不一致，跳过恢复', fields: cmp.mismatched });
          continue;
        }
        if (!before) {
          conflicts.push({ seq, tableName, recordId, reason: '缺少 before 快照' });
          continue;
        }
        const cols = tableColumns(h, tableName).filter((c) => c !== 'id' && Object.prototype.hasOwnProperty.call(before, c));
        const assignments = cols.map((c) => `${c}=?`);
        const vals: unknown[] = cols.map((c) => (c === 'updated_at' ? now : before[c]));
        vals.push(recordId);
        h.run(`UPDATE ${tableName} SET ${assignments.join(', ')} WHERE id=?`, vals);
        if (tableName === 'excerpts') syncExcerptFts(h, recordId);
        reverted.push({ seq, tableName, recordId, opType, action: 'restored' });
      } else {
        conflicts.push({ seq, tableName, recordId, reason: `未知操作记录类型：${opType}` });
      }
    }

    const status = conflicts.length === 0 ? 'reverted' : 'partially_reverted';
    h.run('UPDATE change_batches SET status=?, reverted_at=? WHERE id=?', [
      status, status === 'reverted' ? now : null, batchId,
    ]);
    h.audit({
      action: 'batch.rollback', targetType: 'batch', targetId: batchId, batchId,
      before: { status: batch.status },
      after: { status, reverted: reverted.length, conflicts },
    });
    return { status, reverted, conflicts };
  });
  h.emit('batch.rolled_back', { batchId, status: outcome.status });
  return {
    batchId,
    status: outcome.status,
    reverted: outcome.reverted,
    conflicts: outcome.conflicts,
    count: outcome.reverted.length,
    conflictCount: outcome.conflicts.length,
  };
}

export function runWorkflow(
  h: ProjectHandle,
  rule: Row,
  body: { dryRun?: boolean; limit?: number },
): Record<string, unknown> {
  if (s(rule.target_type, 'excerpt') !== 'excerpt') {
    throw new HttpError(400, `工作流暂不支持 targetType=${s(rule.target_type)}`);
  }
  const condition = parseJson<Record<string, unknown>>(rule.condition_json, {});
  const actions = parseJson<Array<Record<string, unknown>>>(rule.actions_json, []);
  const list = listExcerpts(h, {
    query: s(condition.query) || undefined,
    tag: s(condition.tag) || undefined,
    reviewState: s(condition.reviewState) || undefined,
    limit: 2000,
  }).items;

  let re: RegExp | null = null;
  if (condition.regex !== undefined && String(condition.regex).trim()) {
    try {
      re = new RegExp(String(condition.regex), 'u');
    } catch (err) {
      throw new HttpError(400, `工作流条件正则无效：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const matched = list.filter((ex) => {
    if (condition.genre && ex.source?.genre !== String(condition.genre)) return false;
    if (re && !re.test(`${ex.quoteText}\n${ex.note}\n${ex.transcription}`)) return false;
    return true;
  });

  const limit = body.limit !== undefined && body.limit !== null ? Math.max(0, Number(body.limit)) : undefined;
  const selected = limit !== undefined ? matched.slice(0, limit) : matched;

  const operations: ChangeOperation[] = [];
  const tagState = new Map<string, string[]>(selected.map((ex) => [ex.id, [...ex.tags]]));
  for (const ex of selected) {
    for (const action of actions) {
      const type = s(action.type);
      if (type === 'add_excerpt_tag') {
        const tag = s(action.tag).trim();
        if (!tag) continue;
        const current = tagState.get(ex.id) || [];
        if (!current.includes(tag)) {
          const next = [...current, tag];
          tagState.set(ex.id, next);
          operations.push({ type: 'update_excerpt', excerptId: ex.id, tags: next });
        }
      } else if (type === 'create_testimony_candidate') {
        operations.push({
          type: 'create_testimony',
          proposition: ex.quoteText,
          excerptIds: [ex.id],
          modality: s(action.modality) || '实然陈述',
          voice: s(action.voice),
          speechAct: s(action.speechAct) || '叙述',
          reviewState: 'unreviewed',
        });
      } else if (type === 'update_excerpt') {
        operations.push({
          type: 'update_excerpt',
          excerptId: ex.id,
          note: action.note !== undefined ? String(action.note) : ex.note,
          tags: Array.isArray(action.tags) ? action.tags.map(String) : ex.tags,
        });
      } else {
        throw new HttpError(400, `工作流动作类型不支持：${type}`);
      }
    }
  }

  const dryRun = body.dryRun !== undefined ? Boolean(body.dryRun) : false;
  if (dryRun) {
    return {
      dryRun: true,
      workflowId: rule.id,
      name: rule.name,
      matched: matched.length,
      count: selected.length,
      operationCount: operations.length,
      samples: selected.slice(0, 20),
      operations,
    };
  }

  const batchResult = operations.length
    ? applyBatch(h, { label: `工作流：${s(rule.name)}`, origin: rule.origin_plugin ? 'plugin' : 'workflow', operations })
    : { batchId: '', results: [], count: 0 };

  const runId = uuid();
  const status = 'ok';
  const resultSummary = { batchId: batchResult.batchId || null, operationCount: operations.length, count: selected.length };
  h.transaction(() => {
    h.run(
      `INSERT INTO workflow_runs(id, rule_id, status, dry_run, input_summary_json, result_json, created_at)
       VALUES(?,?,?,?,?,?,?)`,
      [
        runId, rule.id, status, 0,
        jsonText({ condition, limit, matched: matched.length }),
        jsonText(resultSummary), nowIso(),
      ],
    );
    h.audit({
      action: 'workflow.run', targetType: 'workflow', targetId: s(rule.id), batchId: batchResult.batchId,
      after: resultSummary,
    });
  });
  h.emit('workflow.ran', { workflowId: s(rule.id), runId, batchId: batchResult.batchId || null });

  return {
    dryRun: false,
    workflowId: s(rule.id),
    runId,
    batchId: batchResult.batchId || null,
    status,
    matched: matched.length,
    count: selected.length,
    operationCount: operations.length,
    results: batchResult.results,
  };
}

export function mapBatchRow(r: Row): Record<string, unknown> {
  return {
    id: s(r.id),
    label: s(r.label),
    origin: s(r.origin),
    status: s(r.status),
    summary: parseJson(r.summary_json, {}),
    createdAt: s(r.created_at),
    revertedAt: r.reverted_at ? s(r.reverted_at) : null,
    operationCount: r.operation_count !== undefined ? Number(r.operation_count) : undefined,
  };
}
