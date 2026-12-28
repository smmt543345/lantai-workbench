import type { ProjectHandle } from '../db.ts';
import { jsonText, nowIso, parseJson, sha256, uuid } from '../db.ts';
import { getSource } from '../read-model.ts';
import { findItemByExternalIds, type NormalizedEntry } from './import-helper.ts';
import { HttpError, errorMessage } from './util.ts';

export interface ZoteroSyncResult {
  imported: number;
  updated: number;
  unchanged: number;
  conflicts: Array<{ itemId: string; field: string; localValue: string; remoteValue: string }>;
  sourceIds: string[];
}

const ZOTERO_ITEM_TYPE_MAP: Record<string, string> = {
  journalArticle: 'journal-article',
  book: 'monograph',
  bookSection: 'chapter',
  conferencePaper: 'chapter',
  thesis: 'thesis',
  report: 'report',
  manuscript: 'manuscript',
  document: 'monograph',
};

export function mapZoteroItem(raw: Record<string, any>): { entry: NormalizedEntry; zoteroKey: string } | null {
  const data: Record<string, any> = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw;
  if (!data || typeof data !== 'object') return null;
  const key = String(raw.key || data.key || data.zotero_key || '').trim();
  if (!key && !data.title) return null;

  let author = '';
  if (Array.isArray(data.creators)) {
    const named = data.creators.map((c: any) => {
      if (!c || typeof c !== 'object') return '';
      if (c.name) return String(c.name).trim();
      const last = c.lastName ? String(c.lastName).trim() : '';
      const first = c.firstName ? String(c.firstName).trim() : '';
      return [last, first].filter(Boolean).join(' ');
    });
    const authors = data.creators
      .map((c: any, idx: number) => (c?.creatorType && c.creatorType !== 'author' ? '' : named[idx]))
      .filter(Boolean);
    const list = authors.length ? authors : named.filter(Boolean);
    author = [...new Set(list)].join('；');
  } else if (Array.isArray(data.author)) {
    author = data.author.map((a: any) => (a && typeof a === 'object' ? (a.literal || [a.family, a.given].filter(Boolean).join(' ')) : String(a))).filter(Boolean).join('；');
  } else if (data.author) {
    author = String(data.author);
  }

  const itemType = String(data.itemType || data.workType || 'book');
  const workType = ZOTERO_ITEM_TYPE_MAP[itemType] || (itemType === 'journal-article' ? 'journal-article' : itemType);
  const rawDate = data.date ? String(data.date).trim() : '';
  const yearMatch = rawDate.match(/\d{4}/);
  const publishYear = yearMatch ? yearMatch[0] : rawDate;

  const pubTitle = data.publicationTitle ? String(data.publicationTitle) : '';
  const publisher = data.publisher ? String(data.publisher) : (workType === 'journal-article' ? pubTitle : '');
  const noteParts: string[] = [];
  if (pubTitle) noteParts.push(`刊名/来源：${pubTitle}`);
  if (data.volume) noteParts.push(`卷 ${data.volume}`);
  if (data.issue) noteParts.push(`期 ${data.issue}`);
  if (data.pages) noteParts.push(`页码 ${String(data.pages).replace(/---/g, '--')}`);
  if (data.edition) noteParts.push(`版次 ${data.edition}`);
  if (data.extra) noteParts.push(String(data.extra));

  const externalIds: Record<string, string> = {};
  if (key) externalIds.zotero_key = key;
  if (data.DOI) externalIds.doi = String(data.DOI);

  return {
    zoteroKey: key,
    entry: {
      title: String(data.title || '未题名文献').trim(),
      author,
      workType,
      language: data.language ? String(data.language) : 'zh',
      editionTitle: data.edition && Number.isNaN(Number(data.edition)) ? String(data.edition) : '',
      publisher,
      publishPlace: data.place ? String(data.place) : '',
      publishYear,
      editionNote: noteParts.join('；'),
      sourceUrl: data.url ? String(data.url) : '',
      archiveNo: data.callNumber ? String(data.callNumber) : (data.archiveLocation ? String(data.archiveLocation) : ''),
      externalIds,
    },
  };
}

function extractNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (m) return m[1];
  }
  return null;
}

function buildCandidateUrls(baseUrl: string, userId: string, collectionKey: string | undefined, query: string): string[] {
  const base = baseUrl.replace(/\/+$/, '');
  const uid = encodeURIComponent(userId || '0');
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(base);
  const sub = collectionKey
    ? `/collections/${encodeURIComponent(collectionKey)}/items/top`
    : '/items/top';
  const urls: string[] = [];
  if (isLocal && String(userId || '0') === '0' && !collectionKey) {
    urls.push(`${base}/users/0${sub}?${query}`);
    urls.push(`${base}${sub}?${query}`);
    if (!base.endsWith('/api')) {
      urls.push(`${base}/api/users/0${sub}?${query}`);
      urls.push(`${base}/api/items${sub.slice(6)}?${query}`);
    }
  } else {
    urls.push(`${base}/users/${uid}${sub}?${query}`);
  }
  return [...new Set(urls)];
}

export async function syncZotero(
  h: ProjectHandle,
  kernel: { assertNetworkAllowed(projectId: string | undefined, url: string, dataClass?: 'metadata' | 'fulltext' | 'original' | 'note'): void },
  body: Record<string, unknown>,
): Promise<ZoteroSyncResult & { sources: unknown[] }> {
  const baseUrl = String(body.baseUrl || 'http://127.0.0.1:23119/api');
  const userId = String(body.userId ?? '0');
  const apiKey = body.apiKey ? String(body.apiKey) : '';
  const collectionKey = body.collectionKey ? String(body.collectionKey) : undefined;
  const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 500);
  const forceRemote = body.forceRemote === true;

  const assertAllowed = (url: string) => {
    try {
      kernel.assertNetworkAllowed(h.id, url, 'metadata');
    } catch (err) {
      throw new HttpError(403, `Zotero 请求被网络政策拒绝：${errorMessage(err)}`);
    }
  };

  const headers: Record<string, string> = { 'Zotero-API-Version': '3' };
  if (apiKey) headers['Zotero-API-Key'] = apiKey;

  const query = `format=json&include=data&limit=${limit}`;
  const candidates = buildCandidateUrls(baseUrl, userId, collectionKey, query);

  let rawItems: Record<string, any>[] = [];
  let lastError = '';
  let lastRawError = '';
  let succeeded = false;

  for (const startUrl of candidates) {
    assertAllowed(startUrl);
    try {
      let nextUrl: string | null = startUrl;
      const collected: Record<string, any>[] = [];
      let page = 0;
      let candidateFailed = false;
      while (nextUrl && page < 3) {
        assertAllowed(nextUrl);
        const res = await fetch(nextUrl, { headers, signal: AbortSignal.timeout(15000) });
        if (res.status === 404) {
          lastError = `Zotero 路径不存在（HTTP 404）：${nextUrl}`;
          lastRawError = lastError;
          candidateFailed = true;
          break;
        }
        if (!res.ok) {
          const bodyText = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
          throw new Error(`Zotero 返回 HTTP ${res.status}${bodyText ? `：${bodyText}` : ''}`);
        }
        const payload = await res.json() as unknown;
        if (Array.isArray(payload)) collected.push(...payload);
        else if (payload && typeof payload === 'object' && Array.isArray((payload as any).items)) {
          collected.push(...((payload as any).items as Record<string, any>[]));
        }
        nextUrl = extractNextLink(res.headers.get('link'));
        page++;
      }
      if (!candidateFailed) {
        rawItems = collected;
        lastError = '';
        succeeded = true;
        break;
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastError = `无法连接 Zotero：${errorMessage(err)}`;
      lastRawError = errorMessage(err);
    }
  }

  if (!succeeded) {
    throw new HttpError(
      502,
      `无法连接 Zotero（${lastError}）。请确认 Zotero 已启动并开启本地 API，或检查网络政策/白名单。原始错误：${lastRawError || lastError}`,
    );
  }

  const result: ZoteroSyncResult = { imported: 0, updated: 0, unchanged: 0, conflicts: [], sourceIds: [] };

  for (const raw of rawItems) {
    const mapped = mapZoteroItem(raw);
    if (!mapped) continue;
    const { entry, zoteroKey } = mapped;
    if (!zoteroKey) {
      result.conflicts.push({ itemId: '', field: 'zotero_key', localValue: '', remoteValue: entry.title });
      continue;
    }

    const outcome = h.transaction(() => {
      const now = nowIso();
      const remoteFields = {
        title: entry.title,
        author: entry.author || '',
        publisher: entry.publisher || '',
        publishYear: entry.publishYear || '',
      };
      const existingId = findItemByExternalIds(h, { zotero_key: zoteroKey }, { matchSha: false });

      if (!existingId) {
        const workId = uuid();
        const editionId = uuid();
        const itemId = uuid();
        const meta = { zoteroSyncedAt: now, zoteroRemote: remoteFields };
        h.run(
          `INSERT INTO works(id, title, author, work_type, genre, language, source_role, meta_json, created_at, updated_at)
           VALUES(?,?,?,?, '', 'zh', '', '{}', ?, ?)`,
          [workId, remoteFields.title, remoteFields.author, entry.workType || 'monograph', now, now],
        );
        h.run(
          `INSERT INTO editions(id, work_id, title, editor, publisher, publish_place, publish_year, edition_note, version_kind, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?, 'edition', ?, ?)`,
          [editionId, workId, entry.editionTitle || '', entry.editor || '', remoteFields.publisher, entry.publishPlace || '', remoteFields.publishYear, entry.editionNote || '', now, now],
        );
        const sha = sha256(`zotero:${zoteroKey}`);
        h.run(
          `INSERT INTO items(id, edition_id, label, file_name, relative_path, sha256, mime_type, size, page_count, source_url,
            external_ids_json, text_content, text_status, archive_no, source_note, tags_json, meta_json, created_at, updated_at)
           VALUES(?,?, '', '', '', ?, 'application/x-zotero-item', 0, 0, ?, ?, '', 'none', ?, '', '[]', ?, ?, ?)`,
          [itemId, editionId, sha, entry.sourceUrl || '', jsonText(entry.externalIds || { zotero_key: zoteroKey }), entry.archiveNo || '', jsonText(meta), now, now],
        );
        h.audit({
          action: 'integration/zotero-sync',
          targetType: 'item',
          targetId: itemId,
          after: { zotero_key: zoteroKey, ...remoteFields },
        });
        h.emit('source.created', { itemId, source: 'zotero' });
        return { id: itemId, status: 'imported' as const };
      }

      const row = h.get<{
        edition_id: string;
        external_ids_json: string;
        source_url: string;
        meta_json: string;
        updated_at: string;
        w_id: string;
        w_title: string;
        w_author: string;
        w_updated_at: string;
        e_title: string;
        e_publisher: string;
        e_publish_year: string;
        e_updated_at: string;
      }>(
        `SELECT i.edition_id, i.external_ids_json, i.source_url, i.meta_json, i.updated_at,
          w.id AS w_id, w.title AS w_title, w.author AS w_author, w.updated_at AS w_updated_at,
          e.title AS e_title, e.publisher AS e_publisher, e.publish_year AS e_publish_year, e.updated_at AS e_updated_at
         FROM items i JOIN editions e ON e.id=i.edition_id JOIN works w ON w.id=e.work_id
         WHERE i.id=?`,
        [existingId],
      )!;

      const meta = parseJson<Record<string, unknown>>(row.meta_json, {});
      const lastSyncedAt = meta.zoteroSyncedAt ? String(meta.zoteroSyncedAt) : '';
      const prevRemote = (meta.zoteroRemote && typeof meta.zoteroRemote === 'object')
        ? (meta.zoteroRemote as Record<string, string>)
        : undefined;

      const localVals: Record<string, string> = {
        title: row.w_title || '',
        author: row.w_author || '',
        publisher: row.e_publisher || '',
        publishYear: row.e_publish_year || '',
      };

      const itemLocalModified = lastSyncedAt ? row.updated_at > lastSyncedAt : false;
      const nextRemote = { ...localVals };
      const acceptedUpdates: Record<string, string> = {};
      const itemConflicts: Array<{ itemId: string; field: string; localValue: string; remoteValue: string }> = [];

      for (const field of Object.keys(remoteFields) as Array<keyof typeof remoteFields>) {
        const localVal = localVals[field];
        const remoteVal = remoteFields[field];
        if (localVal === remoteVal) {
          nextRemote[field] = remoteVal;
          continue;
        }
        const localModified = prevRemote && prevRemote[field] !== undefined
          ? localVal !== prevRemote[field]
          : lastSyncedAt
            ? itemLocalModified
            : true;
        if (localModified && !forceRemote) {
          itemConflicts.push({ itemId: existingId, field, localValue: localVal, remoteValue: remoteVal });
          if (prevRemote && prevRemote[field] !== undefined) nextRemote[field] = prevRemote[field];
        } else {
          acceptedUpdates[field] = remoteVal;
          nextRemote[field] = remoteVal;
        }
      }

      result.conflicts.push(...itemConflicts);

      const itemChanged = Object.keys(acceptedUpdates).length > 0
        || (entry.sourceUrl && entry.sourceUrl !== row.source_url);

      if (itemChanged) {
        const wSets: string[] = [];
        const wParams: unknown[] = [];
        if ('title' in acceptedUpdates) { wSets.push('title=?'); wParams.push(acceptedUpdates.title); }
        if ('author' in acceptedUpdates) { wSets.push('author=?'); wParams.push(acceptedUpdates.author); }
        if (wSets.length) {
          wParams.push(now, row.w_id);
          h.run(`UPDATE works SET ${wSets.join(', ')}, updated_at=? WHERE id=?`, wParams);
        }
        const eSets: string[] = [];
        const eParams: unknown[] = [];
        if ('publisher' in acceptedUpdates) { eSets.push('publisher=?'); eParams.push(acceptedUpdates.publisher); }
        if ('publishYear' in acceptedUpdates) { eSets.push('publish_year=?'); eParams.push(acceptedUpdates.publishYear); }
        if (eSets.length) {
          eParams.push(now, row.edition_id);
          h.run(`UPDATE editions SET ${eSets.join(', ')}, updated_at=? WHERE id=?`, eParams);
        }

        const ext = { ...parseJson<Record<string, string>>(row.external_ids_json, {}), ...(entry.externalIds || {}), zotero_key: zoteroKey };
        const nextMeta = { ...meta, zoteroSyncedAt: now, zoteroRemote: nextRemote };
        h.run(
          'UPDATE items SET source_url=?, external_ids_json=?, meta_json=?, updated_at=? WHERE id=?',
          [entry.sourceUrl || row.source_url || '', jsonText(ext), jsonText(nextMeta), now, existingId],
        );
        h.audit({
          action: 'integration/zotero-sync',
          targetType: 'item',
          targetId: existingId,
          before: localVals,
          after: { applied: acceptedUpdates, conflictsKeptLocal: itemConflicts },
        });
        h.emit('source.updated', { itemId: existingId, source: 'zotero' });
        return { id: existingId, status: 'updated' as const };
      }

      const nextMeta = { ...meta, zoteroSyncedAt: now, zoteroRemote: nextRemote };
      h.run('UPDATE items SET meta_json=? WHERE id=?', [jsonText(nextMeta), existingId]);
      return { id: existingId, status: 'unchanged' as const };
    });

    if (outcome.status === 'imported') result.imported++;
    else if (outcome.status === 'updated') result.updated++;
    else result.unchanged++;
    if (!result.sourceIds.includes(outcome.id)) result.sourceIds.push(outcome.id);
  }

  return {
    ...result,
    sources: result.sourceIds.map((id) => getSource(h, id)).filter(Boolean),
  };
}
