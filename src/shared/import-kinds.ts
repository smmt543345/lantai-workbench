export type ImportFileCategory =
  | 'pdf'
  | 'image'
  | 'text'
  | 'html'
  | 'office'
  | 'epub'
  | 'table'
  | 'biblio'
  | 'zip'
  | 'attachment';

export type QueueImportAction =
  | 'source'
  | 'attachment'
  | 'zip-batch'
  | 'table-preview'
  | 'biblio-preview';

export interface ImportKindInfo {
  category: ImportFileCategory;
  badge: string;
  hint: string;
  defaultAction: QueueImportAction;
}

const extOf = (fileName: string) => {
  const m = String(fileName || '').toLowerCase().match(/\.([^./\\]+)$/);
  return m ? m[1] : '';
};

export function classifyImportFile(fileName: string, mimeType = ''): ImportKindInfo {
  const ext = extOf(fileName);
  const mime = mimeType.toLowerCase();
  if (ext === 'pdf' || mime === 'application/pdf') {
    return { category: 'pdf', badge: 'PDF', hint: '自动抽取逐页文本；扫描件可框图或后续 OCR', defaultAction: 'source' };
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'svg'].includes(ext) || mime.startsWith('image/')) {
    return { category: 'image', badge: '图像', hint: '原图保存，可在阅读器框选图版区域', defaultAction: 'source' };
  }
  if (['epub'].includes(ext) || mime === 'application/epub+zip') {
    return { category: 'epub', badge: 'EPUB', hint: '自动按章节拆分正文，章节标题作定位标签', defaultAction: 'source' };
  }
  if (['docx', 'doc', 'wps', 'odt', 'rtf'].includes(ext)) {
    return { category: 'office', badge: ext.toUpperCase(), hint: '有 LibreOffice 时本地转成分页 PDF 阅读版（不改原件）', defaultAction: 'source' };
  }
  if (['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) {
    return { category: 'table', badge: ext.toUpperCase(), hint: '推荐打开表格向导：列映射批量建材料，也可整份当文本', defaultAction: 'table-preview' };
  }
  if (['bib', 'ris'].includes(ext)) {
    return { category: 'biblio', badge: ext.toUpperCase(), hint: '识别为书目文件，预览解析后批量建材料卡', defaultAction: 'biblio-preview' };
  }
  if (ext === 'zip' || mime === 'application/zip') {
    return { category: 'zip', badge: 'ZIP', hint: '默认安全拆包把内部文件逐个导入；也可整包存档', defaultAction: 'zip-batch' };
  }
  if (['html', 'htm', 'xml', 'tei', 'xhtml'].includes(ext) || mime.includes('html')) {
    return { category: 'html', badge: ext.toUpperCase() || '网页', hint: '原文件保留，自动提取可读正文供检索与摘录', defaultAction: 'source' };
  }
  if (
    ['txt', 'md', 'markdown', 'text', 'log', 'json', 'jsonl', 'yaml', 'yml', 'ini', 'cfg', 'sql'].includes(ext)
    || mime.startsWith('text/')
  ) {
    return { category: 'text', badge: (ext || '文本').toUpperCase(), hint: '自动识别 UTF-8 / UTF-16 / GB18030(GBK) 编码', defaultAction: 'source' };
  }
  return {
    category: 'attachment',
    badge: ext ? ext.toUpperCase() : '附件',
    hint: '不拦截：作为原件完整入库，可下载或用系统程序打开',
    defaultAction: 'source',
  };
}

export interface ImportTargetField {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

export const IMPORT_TARGET_FIELDS: ImportTargetField[] = [
  { key: 'title', label: '题名 / 篇名（必填）', required: true, aliases: ['题名', '标题', '书名', '篇名', '文献题名', '档案题名', '名称', '题名或书名', 'title', 'booktitle', 'document title'] },
  { key: 'author', label: '作者 / 责任者', aliases: ['作者', '著者', '撰者', '编者', '责任者', '作者/编者', '著者责任者', 'author', 'authors', 'creator', 'au', 't1'] },
  { key: 'genre', label: '文类 / 体裁', aliases: ['文类', '体裁', '文献类型', '资料类型', '材料类型', '档案类型', 'genre', 'document type', 'type'] },
  { key: 'editionTitle', label: '版本 / 刊名', aliases: ['版本', '刊名', '刊物名称', '来源期刊', '集刊名', '出处', 'source', 'journal', 'publication'] },
  { key: 'publisher', label: '出版社 / 出版机构', aliases: ['出版社', '出版者', '出版机构', '发行者', '出版社名称', 'publisher', 'pub'] },
  { key: 'publishPlace', label: '出版地', aliases: ['出版地', '出版城市', '发行地', 'place', 'city', 'cy'] },
  { key: 'publishYear', label: '出版年 / 年代', aliases: ['出版年', '出版年份', '年份', '年代', '出版时间', '出版日期', '刊期', 'year', 'py', 'date', 'issued'] },
  { key: 'editionNote', label: '版本/卷期页说明', aliases: ['卷期页', '卷期', '页码', '卷数', '册数', '版次', '版本说明', '版本备注', 'edition', 'volume', 'issue', 'pages'] },
  { key: 'archiveNo', label: '索书号 / 档号', aliases: ['索书号', '档号', '馆藏号', '全宗号', '档案件号', '馆藏编号', '档案号', '登录号', 'call number', 'callnumber', 'archive', 'callno'] },
  { key: 'sourceUrl', label: '来源网址', aliases: ['网址', '链接', '来源链接', 'url', 'uri', 'link', 'doi'] },
  { key: 'compositionDateRaw', label: '成文时间原文', aliases: ['成文时间', '形成时间', '写作时间', '起草时间', '原始日期'] },
  { key: 'eventDateRaw', label: '记事时间原文', aliases: ['记事时间', '所述时间', '事件时间', '所述年代'] },
  { key: 'tags', label: '标签 / 主题词', aliases: ['标签', '主题词', '关键词', '关键字', '分类标签', 'tags', 'keywords', 'kw'] },
  { key: 'sourceNote', label: '史料备注 / 摘要', aliases: ['备注', '摘要', '内容提要', '史料备注', '提要', '附注', 'note', 'abstract', 'notes', 'memo'] },
  { key: 'filePath', label: '原件文件路径（可选）', aliases: ['文件路径', '本地路径', 'pdf路径', '附件路径', '原件路径', '原文路径', '文件位置', 'filepath', 'file path', 'path', 'filename'] },
];

const normHeader = (s: string) => String(s || '').trim().toLowerCase().replace(/[\s_\-—–·（）()【】\[\]：:./]/g, '');

export function autoMapImportColumns(headers: string[]): Record<string, number> {
  const result: Record<string, number> = {};
  const used = new Set<number>();
  const normalizedHeaders = headers.map(normHeader);

  for (const field of IMPORT_TARGET_FIELDS) {
    let found = -1;
    for (const alias of field.aliases) {
      const target = normHeader(alias);
      const idx = normalizedHeaders.findIndex((h, i) => !used.has(i) && h === target);
      if (idx >= 0) { found = idx; break; }
    }
    result[field.key] = found;
    if (found >= 0) used.add(found);
  }

  // 二次宽松包含匹配（如“作者姓名”“出版年份(公元)”），排除已被占用的列
  for (const field of IMPORT_TARGET_FIELDS) {
    if (result[field.key] >= 0) continue;
    for (const alias of field.aliases.slice(0, 4)) {
      const target = normHeader(alias);
      if (target.length < 2) continue;
      const idx = normalizedHeaders.findIndex((h, i) => !used.has(i) && h.includes(target));
      if (idx >= 0) { result[field.key] = idx; used.add(idx); break; }
    }
  }
  return result;
}
