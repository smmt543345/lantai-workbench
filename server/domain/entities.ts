import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, parseJson, uuid } from '../db.ts';
import {
  computeIndependence, getExcerpt, getSource, getTestimonies, getTestimony, listSources, mapClaimRow,
} from '../read-model.ts';
import type {
  ClaimDetail, EvidenceLink, SourceRelation, TestimonyRecord,
} from '../../src/shared/types.ts';
import { HttpError, getClaimWithMeta, mapEvidenceLink, s } from './common.ts';
import { findBrokenCiteMarkers } from './csl.ts';

type Row = Record<string, unknown>;

export function mapRelation(r: Row): SourceRelation {
  return {
    id: s(r.id),
    fromItemId: s(r.from_item_id),
    toItemId: s(r.to_item_id),
    relationType: s(r.relation_type, 'cites') as SourceRelation['relationType'],
    basisExcerptId: r.basis_excerpt_id ? s(r.basis_excerpt_id) : null,
    confidence: s(r.confidence, 'medium'),
    status: s(r.status, 'tentative'),
    note: s(r.note),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listRelations(h: ProjectHandle, query: Record<string, unknown>): SourceRelation[] {
  const clauses = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  if (query.itemId) { clauses.push('(from_item_id=? OR to_item_id=?)'); params.push(String(query.itemId), String(query.itemId)); }
  if (query.fromItemId) { clauses.push('from_item_id=?'); params.push(String(query.fromItemId)); }
  if (query.toItemId) { clauses.push('to_item_id=?'); params.push(String(query.toItemId)); }
  if (query.relationType) { clauses.push('relation_type=?'); params.push(String(query.relationType)); }
  if (query.status) { clauses.push('status=?'); params.push(String(query.status)); }
  return h.all(`SELECT * FROM source_relations WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`, params).map(mapRelation);
}

function assertRelationType(t: string) {
  if (!['cites', 'derives_from', 'common_source'].includes(t)) {
    throw new HttpError(400, `relationType 必须为 cites / derives_from / common_source，收到：${t}`);
  }
}

export function createRelation(h: ProjectHandle, body: Row): SourceRelation {
  const fromItemId = s(body.fromItemId || body.from_item_id);
  const toItemId = s(body.toItemId || body.to_item_id);
  const relationType = s(body.relationType || body.relation_type);
  assertRelationType(relationType);
  if (!h.get('SELECT id FROM items WHERE id=? AND deleted_at IS NULL', [fromItemId])) throw new HttpError(400, `fromItemId 材料不存在：${fromItemId}`);
  if (!h.get('SELECT id FROM items WHERE id=? AND deleted_at IS NULL', [toItemId])) throw new HttpError(400, `toItemId 材料不存在：${toItemId}`);
  if (body.basisExcerptId && !h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [body.basisExcerptId])) {
    throw new HttpError(400, `依据摘录不存在：${body.basisExcerptId}`);
  }
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run(
      `INSERT INTO source_relations(id, from_item_id, to_item_id, relation_type, basis_excerpt_id, confidence, status, note, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [id, fromItemId, toItemId, relationType, body.basisExcerptId || null, s(body.confidence, 'medium'), s(body.status, 'tentative'), s(body.note), now, now],
    );
    h.audit({ action: 'relation.create', targetType: 'source_relation', targetId: id, after: body });
  });
  h.emit('relation.created', { id, fromItemId, toItemId });
  return mapRelation(h.get('SELECT * FROM source_relations WHERE id=?', [id])!);
}

export function updateRelation(h: ProjectHandle, id: string, body: Row): SourceRelation {
  const old = h.get<Row>('SELECT * FROM source_relations WHERE id=? AND deleted_at IS NULL', [id]);
  if (!old) throw new HttpError(404, `关系不存在：${id}`);
  const before = mapRelation(old);
  h.transaction(() => {
    const cols: string[] = [];
    const vals: unknown[] = [];
    const set = (c: string, v: unknown) => { cols.push(`${c}=?`); vals.push(v); };
    if (body.relationType !== undefined) { assertRelationType(s(body.relationType)); set('relation_type', s(body.relationType)); }
    if (body.fromItemId !== undefined) set('from_item_id', s(body.fromItemId));
    if (body.toItemId !== undefined) set('to_item_id', s(body.toItemId));
    if (body.basisExcerptId !== undefined) set('basis_excerpt_id', body.basisExcerptId || null);
    if (body.confidence !== undefined) set('confidence', s(body.confidence));
    if (body.status !== undefined) set('status', s(body.status));
    if (body.note !== undefined) set('note', s(body.note));
    set('updated_at', nowIso());
    vals.push(id);
    h.run(`UPDATE source_relations SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'relation.update', targetType: 'source_relation', targetId: id, before, after: body });
  });
  h.emit('relation.updated', { id });
  return mapRelation(h.get('SELECT * FROM source_relations WHERE id=?', [id])!);
}

export function softDelete(h: ProjectHandle, table: string, id: string, targetType: string, extraSql?: string, extraParams?: unknown[]): { ok: true; id: string } {
  const allowed = new Set(['excerpts', 'testimonies', 'questions', 'concepts', 'claims', 'evidence_links', 'alternatives', 'compare_boards', 'compare_rows', 'drafts', 'corpus_sets', 'source_relations', 'workflow_rules']);
  if (!allowed.has(table)) throw new HttpError(500, '非法表名');
  const row = h.get<Row>(`SELECT * FROM ${table} WHERE id=? AND deleted_at IS NULL`, [id]);
  if (!row) throw new HttpError(404, `记录不存在：${id}`);
  h.transaction(() => {
    const now = nowIso();
    if (table === 'corpus_sets') h.run('UPDATE corpus_sets SET deleted_at=? WHERE id=?', [now, id]);
    else h.run(`UPDATE ${table} SET deleted_at=?, updated_at=? WHERE id=?`, [now, now, id]);
    if (extraSql) h.run(extraSql, extraParams || []);
    h.audit({ action: `${targetType}.delete`, targetType, targetId: id, before: row });
  });
  h.emit(`${targetType}.deleted`, { id });
  return { ok: true, id };
}

// ---------- 证词 ----------

export function listTestimoniesService(h: ProjectHandle, q: Row): TestimonyRecord[] {
  let list = getTestimonies(h, {
    reviewState: q.reviewState ? String(q.reviewState) : undefined,
    query: q.query ? String(q.query) : undefined,
    limit: q.limit ? Number(q.limit) : 500,
  });
  if (q.excerptId) {
    const eid = String(q.excerptId);
    list = list.filter((t) => (t.excerptIds || []).includes(eid));
  }
  return list;
}

function validateExcerptIds(h: ProjectHandle, excerptIds: string[]): void {
  for (const eid of excerptIds) {
    if (!h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [eid])) {
      throw new HttpError(400, `关联的摘录不存在：${eid}`);
    }
  }
}

export function createTestimonyRecord(h: ProjectHandle, body: Row, opts: { batchId?: string } = {}): TestimonyRecord {
  const proposition = s(body.proposition).trim();
  if (!proposition) throw new HttpError(400, 'proposition 不能为空');
  const excerptIds = Array.isArray(body.excerptIds) ? [...new Set(body.excerptIds.map(String))] : [];
  validateExcerptIds(h, excerptIds);
  const origin = s(body.origin, 'human') || 'human';
  const reviewState = s(body.reviewState) || (origin === 'human' ? 'accepted' : 'unreviewed');
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run(
      `INSERT INTO testimonies(id, proposition, voice, speech_act, modality, polarity, time_raw, place_raw, review_state, origin, origin_plugin, batch_id, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id, proposition, s(body.voice), s(body.speechAct, '叙述') || '叙述',
        s(body.modality, '实然陈述') || '实然陈述', s(body.polarity, '肯定') || '肯定',
        s(body.timeRaw), s(body.placeRaw), reviewState, origin, s(body.originPlugin || body.origin_plugin),
        s(opts.batchId), now, now,
      ],
    );
    for (const eid of excerptIds) {
      h.run('INSERT INTO testimony_excerpts(testimony_id, excerpt_id) VALUES(?,?)', [id, eid]);
    }
    h.audit({ action: 'testimony.create', targetType: 'testimony', targetId: id, after: { ...body, reviewState } });
  });
  h.emit('testimony.created', { id, proposition });
  return getTestimony(h, id)!;
}

export function updateTestimonyRecord(h: ProjectHandle, id: string, body: Row): TestimonyRecord {
  const old = h.get<Row>('SELECT * FROM testimonies WHERE id=? AND deleted_at IS NULL', [id]);
  if (!old) throw new HttpError(404, `证词不存在：${id}`);
  const before = getTestimony(h, id);
  h.transaction(() => {
    const colMap: Record<string, string> = {
      proposition: 'proposition', voice: 'voice', speechAct: 'speech_act', modality: 'modality',
      polarity: 'polarity', timeRaw: 'time_raw', placeRaw: 'place_raw', reviewState: 'review_state', origin: 'origin',
    };
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(colMap)) {
      if (k in body) { cols.push(`${col}=?`); vals.push(s(body[k])); }
    }
    if (cols.length) {
      cols.push('updated_at=?');
      vals.push(nowIso(), id);
      h.run(`UPDATE testimonies SET ${cols.join(', ')} WHERE id=?`, vals);
    }
    if ('excerptIds' in body) {
      const excerptIds = Array.isArray(body.excerptIds) ? [...new Set(body.excerptIds.map(String))] : [];
      validateExcerptIds(h, excerptIds);
      h.run('DELETE FROM testimony_excerpts WHERE testimony_id=?', [id]);
      for (const eid of excerptIds) {
        h.run('INSERT INTO testimony_excerpts(testimony_id, excerpt_id) VALUES(?,?)', [id, eid]);
      }
    }
    h.audit({ action: 'testimony.update', targetType: 'testimony', targetId: id, before, after: body });
  });
  h.emit('testimony.updated', { id });
  return getTestimony(h, id)!;
}

// ---------- 问题与概念 ----------

function mapQuestion(r: Row) {
  return {
    id: s(r.id), parentId: r.parent_id ? s(r.parent_id) : null, title: s(r.title),
    description: s(r.description), scopeNote: s(r.scope_note),
    createdAt: s(r.created_at), updatedAt: s(r.updated_at),
  };
}

export function createQuestionRecord(h: ProjectHandle, body: Row) {
  const title = s(body.title).trim();
  if (!title) throw new HttpError(400, 'title 不能为空');
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run('INSERT INTO questions(id, parent_id, title, description, scope_note, created_at, updated_at) VALUES(?,?,?,?,?,?,?)', [
      id, body.parentId || null, title, s(body.description), s(body.scopeNote), now, now,
    ]);
    h.audit({ action: 'question.create', targetType: 'question', targetId: id, after: body });
  });
  h.emit('question.created', { id });
  return mapQuestion(h.get('SELECT * FROM questions WHERE id=?', [id])!);
}

export function updateQuestionRecord(h: ProjectHandle, id: string, body: Row) {
  if (!h.get('SELECT id FROM questions WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `问题不存在：${id}`);
  h.transaction(() => {
    const map: Record<string, string> = { title: 'title', parentId: 'parent_id', description: 'description', scopeNote: 'scope_note' };
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(map)) if (k in body) { cols.push(`${col}=?`); vals.push(body[k] === null ? null : s(body[k])); }
    cols.push('updated_at=?');
    vals.push(nowIso(), id);
    h.run(`UPDATE questions SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'question.update', targetType: 'question', targetId: id, after: body });
  });
  h.emit('question.updated', { id });
  return mapQuestion(h.get('SELECT * FROM questions WHERE id=?', [id])!);
}

function mapConcept(r: Row) {
  return {
    id: s(r.id), name: s(r.name), definition: s(r.definition), scopeNote: s(r.scope_note),
    indicators: s(r.indicators), exclusions: s(r.exclusions),
    createdAt: s(r.created_at), updatedAt: s(r.updated_at),
  };
}

export function createConceptRecord(h: ProjectHandle, body: Row) {
  const name = s(body.name).trim();
  if (!name) throw new HttpError(400, 'name 不能为空');
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run('INSERT INTO concepts(id, name, definition, scope_note, indicators, exclusions, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)', [
      id, name, s(body.definition), s(body.scopeNote), s(body.indicators), s(body.exclusions), now, now,
    ]);
    h.audit({ action: 'concept.create', targetType: 'concept', targetId: id, after: body });
  });
  h.emit('concept.created', { id });
  return mapConcept(h.get('SELECT * FROM concepts WHERE id=?', [id])!);
}

export function updateConceptRecord(h: ProjectHandle, id: string, body: Row) {
  if (!h.get('SELECT id FROM concepts WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `概念不存在：${id}`);
  h.transaction(() => {
    const map: Record<string, string> = { name: 'name', definition: 'definition', scopeNote: 'scope_note', indicators: 'indicators', exclusions: 'exclusions' };
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(map)) if (k in body) { cols.push(`${col}=?`); vals.push(s(body[k])); }
    cols.push('updated_at=?');
    vals.push(nowIso(), id);
    h.run(`UPDATE concepts SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'concept.update', targetType: 'concept', targetId: id, after: body });
  });
  h.emit('concept.updated', { id });
  return mapConcept(h.get('SELECT * FROM concepts WHERE id=?', [id])!);
}

// ---------- 论点、证据与替代解释 ----------

export function createClaimRecord(h: ProjectHandle, body: Row, opts: { batchId?: string } = {}) {
  const statement = s(body.statement).trim();
  if (!statement) throw new HttpError(400, 'statement 不能为空');
  if (body.questionId && !h.get('SELECT id FROM questions WHERE id=? AND deleted_at IS NULL', [body.questionId])) {
    throw new HttpError(400, `问题不存在：${body.questionId}`);
  }
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run('INSERT INTO claims(id, question_id, statement, scope_note, status, confidence, origin, batch_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', [
      id, body.questionId || null, statement, s(body.scopeNote), s(body.status, 'open') || 'open',
      s(body.confidence, 'medium') || 'medium', s(body.origin, 'human'), s(opts.batchId), now, now,
    ]);
    h.audit({ action: 'claim.create', targetType: 'claim', targetId: id, after: body });
  });
  h.emit('claim.created', { id });
  return getClaimWithMeta(h, id);
}

export function updateClaimRecord(h: ProjectHandle, id: string, body: Row) {
  if (!h.get('SELECT id FROM claims WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `论点不存在：${id}`);
  h.transaction(() => {
    const map: Record<string, string> = { statement: 'statement', scopeNote: 'scope_note', status: 'status', confidence: 'confidence', questionId: 'question_id', origin: 'origin' };
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(map)) {
      if (k in body) { cols.push(`${col}=?`); vals.push(k === 'questionId' ? (body[k] || null) : s(body[k])); }
    }
    cols.push('updated_at=?');
    vals.push(nowIso(), id);
    h.run(`UPDATE claims SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'claim.update', targetType: 'claim', targetId: id, after: body });
  });
  h.emit('claim.updated', { id });
  return getClaimWithMeta(h, id);
}

export function deleteClaimRecord(h: ProjectHandle, id: string) {
  if (!h.get('SELECT id FROM claims WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `论点不存在：${id}`);
  h.transaction(() => {
    const now = nowIso();
    h.run('UPDATE claims SET deleted_at=?, updated_at=? WHERE id=?', [now, now, id]);
    h.run('UPDATE evidence_links SET deleted_at=?, updated_at=? WHERE claim_id=? AND deleted_at IS NULL', [now, now, id]);
    h.run('UPDATE alternatives SET deleted_at=?, updated_at=? WHERE claim_id=? AND deleted_at IS NULL', [now, now, id]);
    h.audit({ action: 'claim.delete', targetType: 'claim', targetId: id });
  });
  h.emit('claim.deleted', { id });
  return { ok: true, id };
}

export function getClaimDetail(h: ProjectHandle, id: string): ClaimDetail {
  const claim = getClaimWithMeta(h, id);
  if (!claim) throw new HttpError(404, `论点不存在：${id}`);
  const links = h.all<Row>('SELECT * FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC', [id]).map((r) => mapEvidenceLink(h, r));
  const groups: ClaimDetail['groups'] = { support: [], contradict: [], qualify: [], context: [] };
  for (const link of links) {
    if (link.stance in groups) groups[link.stance].push(link);
  }
  const alternatives = h.all<Row>('SELECT * FROM alternatives WHERE claim_id=? AND deleted_at IS NULL ORDER BY created_at ASC', [id]).map((r) => ({
    id: s(r.id), explanation: s(r.explanation), distinguishingEvidence: s(r.distinguishing_evidence),
  }));
  const supportItemIds: string[] = [];
  for (const link of groups.support) {
    if (link.targetType === 'excerpt' && link.excerpt?.itemId) supportItemIds.push(link.excerpt.itemId);
    if (link.targetType === 'testimony' && link.testimony) {
      for (const ex of link.testimony.excerpts || []) if (ex?.itemId) supportItemIds.push(ex.itemId);
    }
  }
  const ind = computeIndependence(h, supportItemIds, true);
  return {
    ...claim,
    groups,
    alternatives,
    independence: {
      supportClusterCount: ind.clusterCount,
      supportItemCount: ind.itemCount,
      clusters: ind.clusters.map((c) => ({ itemIds: c.itemIds })),
    },
  };
}

function assertEvidenceLinkBody(h: ProjectHandle, targetType: string, targetId: string, stance: string) {
  if (!['excerpt', 'testimony'].includes(targetType)) throw new HttpError(400, `targetType 必须为 excerpt 或 testimony：${targetType}`);
  if (!['support', 'contradict', 'qualify', 'context'].includes(stance)) throw new HttpError(400, `stance 非法：${stance}`);
  if (targetType === 'excerpt') {
    if (!h.get('SELECT id FROM excerpts WHERE id=? AND deleted_at IS NULL', [targetId])) throw new HttpError(400, `摘录不存在：${targetId}`);
  } else if (!h.get('SELECT id FROM testimonies WHERE id=? AND deleted_at IS NULL', [targetId])) {
    throw new HttpError(400, `证词不存在：${targetId}`);
  }
}

export function createEvidenceLink(h: ProjectHandle, claimId: string, body: Row, opts: { batchId?: string } = {}): EvidenceLink {
  if (!h.get('SELECT id FROM claims WHERE id=? AND deleted_at IS NULL', [claimId])) throw new HttpError(404, `论点不存在：${claimId}`);
  const targetType = s(body.targetType);
  const targetId = s(body.targetId);
  const stance = s(body.stance);
  assertEvidenceLinkBody(h, targetType, targetId, stance);
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run(
      `INSERT INTO evidence_links(id, claim_id, target_type, target_id, stance, warrant, inference_type, scope_fit, silence_note, origin, batch_id, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id, claimId, targetType, targetId, stance, s(body.warrant), s(body.inferenceType, 'direct') || 'direct',
        s(body.scopeFit), s(body.silenceNote), s(body.origin, 'human'), s(opts.batchId), now, now,
      ],
    );
    h.audit({ action: 'evidence.create', targetType: 'evidence_link', targetId: id, after: { claimId, ...body } });
  });
  h.emit('evidence.created', { id, claimId });
  return mapEvidenceLink(h, h.get('SELECT * FROM evidence_links WHERE id=?', [id])!);
}

export function updateEvidenceLink(h: ProjectHandle, linkId: string, body: Row): EvidenceLink {
  const old = h.get<Row>('SELECT * FROM evidence_links WHERE id=? AND deleted_at IS NULL', [linkId]);
  if (!old) throw new HttpError(404, `证据链接不存在：${linkId}`);
  const targetType = body.targetType !== undefined ? s(body.targetType) : s(old.target_type);
  const targetId = body.targetId !== undefined ? s(body.targetId) : s(old.target_id);
  const stance = body.stance !== undefined ? s(body.stance) : s(old.stance);
  assertEvidenceLinkBody(h, targetType, targetId, stance);
  h.transaction(() => {
    const map: Record<string, string> = {
      stance: 'stance', warrant: 'warrant', inferenceType: 'inference_type', scopeFit: 'scope_fit',
      silenceNote: 'silence_note', targetType: 'target_type', targetId: 'target_id',
    };
    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, col] of Object.entries(map)) if (k in body) { cols.push(`${col}=?`); vals.push(s(body[k])); }
    cols.push('updated_at=?');
    vals.push(nowIso(), linkId);
    h.run(`UPDATE evidence_links SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'evidence.update', targetType: 'evidence_link', targetId: linkId, before: old, after: body });
  });
  h.emit('evidence.updated', { id: linkId });
  return mapEvidenceLink(h, h.get('SELECT * FROM evidence_links WHERE id=?', [linkId])!);
}

export function createAlternative(h: ProjectHandle, claimId: string, body: Row) {
  if (!h.get('SELECT id FROM claims WHERE id=? AND deleted_at IS NULL', [claimId])) throw new HttpError(404, `论点不存在：${claimId}`);
  const explanation = s(body.explanation || body.alternative || body.text).trim();
  if (!explanation) throw new HttpError(400, 'explanation 不能为空');
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run('INSERT INTO alternatives(id, claim_id, explanation, distinguishing_evidence, created_at, updated_at) VALUES(?,?,?,?,?,?)', [
      id, claimId, explanation, s(body.distinguishingEvidence), now, now,
    ]);
    h.audit({ action: 'alternative.create', targetType: 'alternative', targetId: id, after: { claimId, explanation } });
  });
  h.emit('alternative.created', { id, claimId });
  return { id, explanation, distinguishingEvidence: s(body.distinguishingEvidence) };
}

// ---------- 对读台 ----------

function normalizeColumnRef(c: Row, index: number): { id: string; kind: 'excerpt' | 'testimony' | 'item'; refId: string } | null {
  const refId = s(c.refId || c.ref_id || c.excerptId || c.testimonyId || c.itemId);
  if (!refId) return null;
  const rawKind = s(c.kind);
  let kind: 'excerpt' | 'testimony' | 'item' = 'excerpt';
  if (rawKind === 'excerpt' || rawKind === 'testimony' || rawKind === 'item') kind = rawKind;
  else if (!rawKind) {
    if (c.testimonyId) kind = 'testimony';
    else if (c.itemId) kind = 'item';
  }
  return { id: s(c.id) || `col_${index + 1}_${refId.slice(0, 6)}`, kind, refId };
}

export function normalizeColumns(input: unknown): Array<{ id: string; kind: 'excerpt' | 'testimony' | 'item'; refId: string }> {
  let arr: unknown = input;
  if (typeof input === 'string') {
    try { arr = JSON.parse(input); } catch { arr = []; }
  }
  if (!Array.isArray(arr)) return [];
  return arr.map((c, i) => (c && typeof c === 'object' ? normalizeColumnRef(c as Row, i) : null)).filter((x): x is { id: string; kind: 'excerpt' | 'testimony' | 'item'; refId: string } => Boolean(x));
}

export function mapBoard(r: Row) {
  const columns = parseJson<Array<{ id: string; kind: string; refId: string }>>(r.columns_json, []);
  return {
    id: s(r.id), title: s(r.title), notes: s(r.notes), columns,
    createdAt: s(r.created_at), updatedAt: s(r.updated_at),
  };
}

function mapBoardRow(r: Row) {
  return {
    id: s(r.id), boardId: s(r.board_id), position: Number(r.position ?? 0), label: s(r.label),
    cells: parseJson<Record<string, string>>(r.cells_json, {}),
    createdAt: s(r.created_at), updatedAt: s(r.updated_at),
  };
}

export function createBoardRecord(h: ProjectHandle, body: Row) {
  const title = s(body.title || body.name).trim();
  if (!title) throw new HttpError(400, '对读台 title 不能为空');
  const cols = body.columns !== undefined ? normalizeColumns(body.columns) : normalizeColumns(body.columnsJson ?? body.columns_json);
  const id = uuid();
  const now = nowIso();
  h.transaction(() => {
    h.run('INSERT INTO compare_boards(id, title, columns_json, notes, created_at, updated_at) VALUES(?,?,?,?,?,?)', [
      id, title, jsonText(cols), s(body.notes), now, now,
    ]);
    h.audit({ action: 'board.create', targetType: 'compare_board', targetId: id, after: { ...body, columns: cols } });
  });
  h.emit('board.created', { id });
  return mapBoard(h.get('SELECT * FROM compare_boards WHERE id=?', [id])!);
}

export function updateBoardRecord(h: ProjectHandle, id: string, body: Row) {
  if (!h.get('SELECT id FROM compare_boards WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `对读台不存在：${id}`);
  h.transaction(() => {
    const cols: string[] = [];
    const vals: unknown[] = [];
    if ('title' in body) { cols.push('title=?'); vals.push(s(body.title)); }
    if ('notes' in body) { cols.push('notes=?'); vals.push(s(body.notes)); }
    if ('columns' in body || 'columnsJson' in body) { cols.push('columns_json=?'); vals.push(jsonText(normalizeColumns(body.columns ?? body.columnsJson))); }
    cols.push('updated_at=?');
    vals.push(nowIso(), id);
    h.run(`UPDATE compare_boards SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'board.update', targetType: 'compare_board', targetId: id, after: body });
  });
  h.emit('board.updated', { id });
  return mapBoard(h.get('SELECT * FROM compare_boards WHERE id=?', [id])!);
}

export function boardDetail(h: ProjectHandle, id: string) {
  const row = h.get<Row>('SELECT * FROM compare_boards WHERE id=? AND deleted_at IS NULL', [id]);
  if (!row) throw new HttpError(404, `对读台不存在：${id}`);
  const board = mapBoard(row);
  const columns = board.columns.map((col) => {
    let excerpt = null as ReturnType<typeof getExcerpt>;
    let testimony = null as ReturnType<typeof getTestimony>;
    let source = null as ReturnType<typeof getSource>;
    if (col.kind === 'excerpt') {
      excerpt = getExcerpt(h, col.refId);
      if (excerpt) source = getSource(h, excerpt.itemId, false);
    } else if (col.kind === 'testimony') {
      testimony = getTestimony(h, col.refId);
      const firstEx = testimony?.excerpts?.[0];
      if (firstEx) source = getSource(h, firstEx.itemId, false);
    } else if (col.kind === 'item') {
      source = getSource(h, col.refId, false);
    }
    return { column: col, excerpt, testimony, source };
  });
  const rows = h.all<Row>('SELECT * FROM compare_rows WHERE board_id=? AND deleted_at IS NULL ORDER BY position ASC, created_at ASC', [id]).map(mapBoardRow);
  return { board, columns, rows };
}

export function createBoardRow(h: ProjectHandle, boardId: string, body: Row) {
  if (!h.get('SELECT id FROM compare_boards WHERE id=? AND deleted_at IS NULL', [boardId])) throw new HttpError(404, `对读台不存在：${boardId}`);
  const id = uuid();
  const now = nowIso();
  const maxPos = h.get<{ m: number }>('SELECT COALESCE(MAX(position),0) m FROM compare_rows WHERE board_id=? AND deleted_at IS NULL', [boardId])?.m ?? 0;
  const position = body.position !== undefined ? Number(body.position) : maxPos + 1;
  h.transaction(() => {
    h.run('INSERT INTO compare_rows(id, board_id, position, label, cells_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?)', [
      id, boardId, position, s(body.label), jsonText(body.cells && typeof body.cells === 'object' ? body.cells : {}), now, now,
    ]);
    h.audit({ action: 'boardRow.create', targetType: 'compare_row', targetId: id, after: { boardId, ...body } });
  });
  h.emit('boardRow.created', { id, boardId });
  return mapBoardRow(h.get('SELECT * FROM compare_rows WHERE id=?', [id])!);
}

export function updateBoardRow(h: ProjectHandle, boardId: string, rowId: string, body: Row) {
  if (!h.get('SELECT id FROM compare_rows WHERE id=? AND board_id=? AND deleted_at IS NULL', [rowId, boardId])) {
    throw new HttpError(404, `对读行不存在：${rowId}`);
  }
  h.transaction(() => {
    const cols: string[] = [];
    const vals: unknown[] = [];
    if ('label' in body) { cols.push('label=?'); vals.push(s(body.label)); }
    if ('position' in body) { cols.push('position=?'); vals.push(Number(body.position)); }
    if ('cells' in body) { cols.push('cells_json=?'); vals.push(jsonText(body.cells && typeof body.cells === 'object' ? body.cells : {})); }
    cols.push('updated_at=?');
    vals.push(nowIso(), rowId);
    h.run(`UPDATE compare_rows SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'boardRow.update', targetType: 'compare_row', targetId: rowId, after: body });
  });
  h.emit('boardRow.updated', { id: rowId, boardId });
  return mapBoardRow(h.get('SELECT * FROM compare_rows WHERE id=?', [rowId])!);
}

// ---------- 语料快照与草稿 ----------

export function createCorpusSet(h: ProjectHandle, body: Row) {
  const name = s(body.name).trim();
  if (!name) throw new HttpError(400, '语料集 name 不能为空');
  const query = body.query && typeof body.query === 'object' ? body.query as Row : (typeof body.query === 'string' ? { query: body.query } : {});
  let itemIds: string[];
  if (Array.isArray(body.itemIds)) {
    itemIds = body.itemIds.map(String).filter((id) => Boolean(h.get('SELECT id FROM items WHERE id=? AND deleted_at IS NULL', [id])));
  } else {
    itemIds = listSources(h, {
      query: s(query.query || query.q) || undefined,
      genre: s(query.genre) || undefined,
      tag: s(query.tag) || undefined,
    }).map((s) => s.id);
  }
  const id = uuid();
  h.transaction(() => {
    h.run('INSERT INTO corpus_sets(id, name, query_json, item_ids_json, criteria_note, method_note, created_at) VALUES(?,?,?,?,?,?,?)', [
      id, name, jsonText(query), jsonText(itemIds), s(body.criteriaNote), s(body.methodNote), nowIso(),
    ]);
    h.audit({ action: 'corpusSet.create', targetType: 'corpus_set', targetId: id, after: { name, itemIds } });
  });
  h.emit('corpusSet.created', { id });
  return mapCorpusSet(h.get('SELECT * FROM corpus_sets WHERE id=?', [id])!);
}

export function mapCorpusSet(r: Row) {
  return {
    id: s(r.id), name: s(r.name), query: parseJson(r.query_json, {}),
    itemIds: parseJson<string[]>(r.item_ids_json, []),
    criteriaNote: s(r.criteria_note), methodNote: s(r.method_note), createdAt: s(r.created_at),
  };
}

export function mapDraft(r: Row) {
  return {
    id: s(r.id), title: s(r.title), contentMd: s(r.content_md), styleId: s(r.style_id) || 'china-national-standard-gb-t-7714-2015-note',
    createdAt: s(r.created_at), updatedAt: s(r.updated_at),
  };
}

export function createDraftRecord(h: ProjectHandle, body: Row) {
  const title = s(body.title).trim() || '未命名草稿';
  const id = uuid();
  const now = nowIso();
  const contentMd = body.contentMd !== undefined ? s(body.contentMd) : s(body.content_md);
  h.transaction(() => {
    h.run('INSERT INTO drafts(id, title, content_md, style_id, created_at, updated_at) VALUES(?,?,?,?,?,?)', [
      id, title, contentMd, s(body.styleId) || 'china-national-standard-gb-t-7714-2015-note', now, now,
    ]);
    h.audit({ action: 'draft.create', targetType: 'draft', targetId: id, after: { title } });
  });
  h.emit('draft.created', { id });
  return mapDraft(h.get('SELECT * FROM drafts WHERE id=?', [id])!);
}

export function updateDraftRecord(h: ProjectHandle, id: string, body: Row) {
  if (!h.get('SELECT id FROM drafts WHERE id=? AND deleted_at IS NULL', [id])) throw new HttpError(404, `草稿不存在：${id}`);
  h.transaction(() => {
    const cols: string[] = [];
    const vals: unknown[] = [];
    if ('title' in body) { cols.push('title=?'); vals.push(s(body.title)); }
    if ('contentMd' in body || 'content_md' in body) { cols.push('content_md=?'); vals.push(s(body.contentMd ?? body.content_md)); }
    if ('styleId' in body) { cols.push('style_id=?'); vals.push(s(body.styleId)); }
    cols.push('updated_at=?');
    vals.push(nowIso(), id);
    h.run(`UPDATE drafts SET ${cols.join(', ')} WHERE id=?`, vals);
    h.audit({ action: 'draft.update', targetType: 'draft', targetId: id, after: { title: body.title } });
  });
  h.emit('draft.updated', { id });
  return mapDraft(h.get('SELECT * FROM drafts WHERE id=?', [id])!);
}

export function mapClaimListItem(row: Row) {
  return mapClaimRow(row);
}

// ---------- Preflight ----------

export function buildPreflight(h: ProjectHandle) {
  const checks: Array<{ key: string; label: string; status: 'ok' | 'warn' | 'error'; count: number; detail?: string }> = [];
  const push = (key: string, label: string, count: number, level: 'warn' | 'error', detail?: string) => {
    checks.push({ key, label, status: count > 0 ? level : 'ok', count, detail });
  };

  const brokenAnchorCount = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM anchors a JOIN items i ON i.id=a.item_id
     WHERE i.deleted_at IS NULL AND a.status='broken'`,
  )?.n ?? 0;
  const orphanExcerptAnchors = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM excerpts e LEFT JOIN anchors a ON a.id=e.anchor_id
     WHERE e.deleted_at IS NULL AND a.id IS NULL`,
  )?.n ?? 0;
  push('broken_anchors', '失效锚点', brokenAnchorCount + orphanExcerptAnchors, 'error', '状态为 broken 或引用的锚点记录不存在，建议执行锚点修复');

  const needsReviewAnchors = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM anchors a JOIN items i ON i.id=a.item_id
     WHERE i.deleted_at IS NULL AND a.status='needs_review'`,
  )?.n ?? 0;
  push('needs_review_anchors', '待复核锚点', needsReviewAnchors, 'warn', '锚点状态为 needs_review（如兜底页锚点），建议确认定位');

  const unreviewedExcerpts = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM excerpts WHERE deleted_at IS NULL AND review_state='unreviewed'`,
  )?.n ?? 0;
  const totalExcerpts = h.get<{ n: number }>('SELECT COUNT(*) n FROM excerpts WHERE deleted_at IS NULL')?.n ?? 0;
  push('unreviewed_excerpts', '未核验摘录（含 AI/插件摘录）', unreviewedExcerpts, 'warn', `共 ${totalExcerpts} 条摘录，其中 ${unreviewedExcerpts} 条尚未人工核验`);

  const unreviewedTestimonies = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM testimonies WHERE deleted_at IS NULL AND review_state='unreviewed'`,
  )?.n ?? 0;
  push('unreviewed_testimonies', '未核验证词', unreviewedTestimonies, 'warn', '证词 review_state 为 unreviewed，建议人工核验后再用于正式论证');

  const brokenMarkers = findBrokenCiteMarkers(h);
  push('invalid_cite_markers', '失效引用标记（cite/excerpt/quote）', brokenMarkers.length, 'error', brokenMarkers.slice(0, 5).map((b) => `草稿《${b.draftTitle}》中的 [[${b.kind}:${b.refId}]] 指向不存在记录`).join('；') || undefined);

  const claims = h.all<{ id: string }>('SELECT id FROM claims WHERE deleted_at IS NULL');
  let singleClusterClaims = 0;
  for (const c of claims) {
    const indIds: string[] = [];
    const links = h.all<Row>("SELECT target_type, target_id FROM evidence_links WHERE claim_id=? AND deleted_at IS NULL AND stance='support'", [c.id]);
    for (const l of links) {
      if (s(l.target_type) === 'excerpt') {
        const ex = getExcerpt(h, s(l.target_id));
        if (ex) indIds.push(ex.itemId);
      } else {
        const t = getTestimony(h, s(l.target_id));
        for (const ex of t?.excerpts || []) if (ex) indIds.push(ex.itemId);
      }
    }
    if (!indIds.length) continue;
    const ind = computeIndependence(h, indIds, true);
    if (ind.clusterCount <= 1) singleClusterClaims++;
  }
  push('single_cluster_claims', '支持证据只有 1 个独立来源簇的论点', singleClusterClaims, 'warn', '多条支持材料可能同源（如方志抄撮奏议），不能视为相互独立的印证');

  const missingWarrant = h.get<{ n: number }>(
    "SELECT COUNT(*) n FROM evidence_links WHERE deleted_at IS NULL AND trim(warrant)=''",
  )?.n ?? 0;
  push('missing_warrant', '未填写推理担保（warrant）的证据数', missingWarrant, 'warn', '证据链接缺少从材料到论点为何成立的推理说明');

  const unhandledContradict = h.get<{ n: number }>(
    `SELECT COUNT(*) n FROM evidence_links el JOIN claims c ON c.id=el.claim_id
     WHERE el.deleted_at IS NULL AND c.deleted_at IS NULL AND el.stance='contradict'
     AND (c.status='supported' OR (c.status='supported_qualified' AND NOT EXISTS (
       SELECT 1 FROM evidence_links q WHERE q.claim_id=c.id AND q.deleted_at IS NULL AND q.stance='qualify'
     )))`,
  )?.n ?? 0;
  push('unhandled_contradictions', '缺少限定或回应的反对证据', unhandledContradict, 'warn', '论点标为成立但未加限定，或标为有限定却未关联限定证据，而存在未回应的反对材料');

  const scopelessConcepts = h.get<{ n: number }>(
    "SELECT COUNT(*) n FROM concepts WHERE deleted_at IS NULL AND trim(scope_note)=''",
  )?.n ?? 0;
  push('concept_scope_missing', '未填写适用范围的定义概念提示', scopelessConcepts, 'warn', '概念缺少 scope_note，跨文本比较时易混淆语义边界');

  const ok = checks.filter((c) => c.status === 'ok').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  const error = checks.filter((c) => c.status === 'error').length;
  return {
    checks,
    summary: { ok, warn, error, total: checks.length, passed: error === 0 },
  };
}
