import type { ProjectHandle } from '../db.ts';
import { createExcerptRecord } from './common.ts';
import { createSourceFromJson } from './sources.ts';
import {
  createAlternative, createBoardRecord, createBoardRow, createClaimRecord, createDraftRecord,
  createEvidenceLink, createRelation, createTestimonyRecord,
} from './entities.ts';

const BANNER = '【教学演示用虚构文献（非史实引文）；教学演示用虚构文献，不作为史实引文】';

export function seedDemoProject(h: ProjectHandle) {
  const textA = [
    BANNER,
    '篇名：青溪县的赋役奏议（演示文本）',
    '青溪县知县王守拙谨奏：为康熙十九年冬青溪县水灾赈济事。',
    '康熙十九年冬，青溪县连日大雨，河水漫溢，淹没禾田约三千亩，灾民约八千口。',
    '本县于十一月开仓放赈，实发常平仓米一千二百石，赈济灾民六千四百余人。',
    '所有赈米均按户给票，逐日登簿，事后由户房核对造册存档。',
    '谨将放赈数目与灾民户口另造清册，恭呈御览。',
  ].join('\n\n');

  const textB = [
    BANNER,
    '篇名：某朝青溪县志·食货志（演示文本，明载抄撮前朝奏议）',
    '本卷食货志赈恤门，多抄撮前朝王守拙奏议原文，兼采旧档编成。',
    '康熙十九年冬，青溪县连日大雨，河水漫溢，淹没禾田约三千亩，灾民约八千口。',
    '志书旧案称：是冬放赈常平仓米一千五百石，全活灾民逾万人，比王守拙原奏数目略有增益。',
    '按：王守拙原奏放米一千二百石，此志所载一千五百石，盖后任知县增报之数，仍沿其旧文而未改。',
  ].join('\n\n');

  const textC = [
    BANNER,
    '篇名：邻郡公文汇编（演示文本，异说记载）',
    '宁阳府移文青溪县事：查康熙十九年冬季赈务，邻境传闻与各县申报互有异同。',
    '有司访闻称：青溪县当年所放赈米不过八百石，灾民赖赈者不足五千人，与前奏迥不相符。',
    '又闻青溪河水未为大灾，所谓淹没三千亩者，或系地方官浮报以邀赈恤，存此一说以备稽考。',
    '宁阳府本府当年仅拨协济米四百石至青溪，其余米石来历不明。',
  ].join('\n\n');

  const srcA = createSourceFromJson(h, {
    title: '青溪县的赋役奏议（演示文本）',
    author: '王守拙（虚构人物）',
    workType: 'manuscript',
    genre: '奏议',
    sourceRole: '一手奏报（演示）',
    publishPlace: '青溪县（虚构）',
    publishYear: '康熙二十年',
    compositionDateRaw: '康熙二十年春',
    eventDateRaw: '康熙十九年冬',
    archiveNo: 'DEMO-A-001',
    label: '一',
    fileName: '青溪县奏议-教学演示.txt',
    tags: ['教学演示', '奏议', '赈济'],
    sourceNote: '教学演示用虚构文献（非史实引文），不作为史实引文。',
    text: textA,
  });

  const srcB = createSourceFromJson(h, {
    title: '某朝青溪县志·食货志（演示文本，明载抄撮前朝奏议）',
    author: '青溪县志修纂局（虚构机构）',
    workType: 'monograph',
    genre: '方志',
    sourceRole: '后出方志（明载取材奏议）',
    publisher: '青溪官书局（虚构）',
    publishYear: '雍正五年',
    compositionDateRaw: '雍正五年',
    eventDateRaw: '康熙十九年冬（追记）',
    archiveNo: 'DEMO-B-002',
    label: '食货志三',
    fileName: '青溪县志食货志-教学演示.txt',
    tags: ['教学演示', '方志', '取材奏议'],
    sourceNote: '教学演示用虚构文献（非史实引文），不作为史实引文。',
    text: textB,
  });

  const srcC = createSourceFromJson(h, {
    title: '邻郡公文汇编（演示文本，异说记载）',
    author: '宁阳府同知（虚构人物）',
    workType: 'monograph',
    genre: '公文汇编',
    sourceRole: '邻郡访闻记录（异说）',
    publisher: '宁阳府衙（虚构）',
    publishYear: '康熙二十一年',
    compositionDateRaw: '康熙二十一年',
    eventDateRaw: '康熙十九年冬（异说追述）',
    archiveNo: 'DEMO-C-003',
    label: '卷四',
    fileName: '邻郡公文汇编-教学演示.txt',
    tags: ['教学演示', '公文', '异说'],
    sourceNote: '教学演示用虚构文献（非史实引文），不作为史实引文。',
    text: textC,
  });

  const makeEx = (itemId: string, text: string, quote: string, extra: { note?: string; tags: string[] }) => {
    if (!text.includes(quote)) throw new Error(`演示摘录与原文不匹配：${quote}`);
    return createExcerptRecord(h, {
      itemId,
      quoteText: quote,
      note: extra.note || '',
      tags: extra.tags,
      origin: 'human',
      reviewState: 'accepted',
      anchor: { kind: 'text', pdfPage: null, pageLabel: '1', quote },
    });
  };

  const e1 = makeEx(srcA.id, textA, '本县于十一月开仓放赈，实发常平仓米一千二百石，赈济灾民六千四百余人。', {
    note: '原奏明记放米一千二百石与受赈人数。', tags: ['赈济数目', '原奏数字'],
  });
  const e2 = makeEx(srcA.id, textA, '康熙十九年冬，青溪县连日大雨，河水漫溢，淹没禾田约三千亩，灾民约八千口。', {
    note: '灾伤规模背景记载。', tags: ['灾伤程度', '背景'],
  });
  const e3 = makeEx(srcB.id, textB, '本卷食货志赈恤门，多抄撮前朝王守拙奏议原文，兼采旧档编成。', {
    note: '方志明言抄撮奏议，直接证明来源依赖。', tags: ['来源依赖', '抄撮自证'],
  });
  const e4 = makeEx(srcB.id, textB, '志书旧案称：是冬放赈常平仓米一千五百石，全活灾民逾万人，比王守拙原奏数目略有增益。', {
    note: '方志载数与原奏不同。', tags: ['异说', '赈济数目'],
  });
  const e5 = makeEx(srcC.id, textC, '有司访闻称：青溪县当年所放赈米不过八百石，灾民赖赈者不足五千人，与前奏迥不相符。', {
    note: '邻郡访闻异说，与原奏严重冲突。', tags: ['异说', '赈济数目', '反对证据'],
  });
  makeEx(srcC.id, textC, '宁阳府本府当年仅拨协济米四百石至青溪，其余米石来历不明。', {
    note: '协济米与仓米需区分。', tags: ['协济'],
  });

  const rel1 = createRelation(h, {
    fromItemId: srcB.id, toItemId: srcA.id, relationType: 'derives_from',
    basisExcerptId: e3.id, confidence: 'high', status: 'confirmed',
    note: '方志食货志自明抄撮王守拙奏议，故方志相应段落不构成独立于奏议的新来源簇。',
  });


  const t1 = createTestimonyRecord(h, {
    proposition: '康熙十九年十一月青溪县实放常平仓米一千二百石，赈济灾民六千四百余人。',
    voice: '青溪县知县王守拙（经办人自述）',
    speechAct: '奏报',
    modality: '实然陈述',
    polarity: '肯定',
    timeRaw: '康熙十九年十一月',
    placeRaw: '青溪县',
    reviewState: 'accepted',
    origin: 'human',
    excerptIds: [e1.id],
  });
  const t2 = createTestimonyRecord(h, {
    proposition: '县志旧案记载当年放赈一千五百石、全活逾万人，数字高于知县原奏。',
    voice: '方志编者追述',
    speechAct: '追述',
    modality: '实然陈述',
    polarity: '肯定',
    timeRaw: '雍正五年修志时追记',
    placeRaw: '青溪县',
    reviewState: 'accepted',
    origin: 'human',
    excerptIds: [e4.id],
  });

  const claim = createClaimRecord(h, {
    statement: '康熙十九年冬青溪县赈灾实放常平仓米为一千二百石',
    scopeNote: '仅指康熙十九年冬青溪县首次常平仓放赈，不含后任增报、补赈及邻郡协济米。',
    status: 'supported_qualified',
    confidence: 'medium',
  });

  const links = [
    createEvidenceLink(h, claim!.id, {
      targetType: 'excerpt', targetId: e1.id, stance: 'support',
      warrant: '知县为放赈直接经办人，所奏放米数对应按户给票、逐日登簿的清册，属一手经办记录，可直接支持一千二百石之说。',
      inferenceType: 'direct',
    }),
    createEvidenceLink(h, claim!.id, {
      targetType: 'testimony', targetId: t1.id, stance: 'support',
      warrant: '该证词从原奏析出，明确限定时间（十一月）与仓粮种类（常平仓米），与论点范围一致。',
      inferenceType: 'direct',
    }),
    createEvidenceLink(h, claim!.id, {
      targetType: 'excerpt', targetId: e5.id, stance: 'contradict',
      warrant: '邻郡访闻称放米仅八百石，与原奏相差四百石；虽属间接传闻且未附访闻者名册，但足以构成需要回应的反对证据。',
      inferenceType: 'corroborative',
    }),
    createEvidenceLink(h, claim!.id, {
      targetType: 'excerpt', targetId: e4.id, stance: 'qualify',
      warrant: '方志所载一千五百石或含后任增报，提示结论应严格限定在首次放赈额度，而不排斥后续追加赈米。',
      inferenceType: 'qualification',
    }),
    createEvidenceLink(h, claim!.id, {
      targetType: 'excerpt', targetId: e3.id, stance: 'context',
      warrant: '方志抄撮原奏意味着方志中相同文句不能当作独立印证，界定各文本间的来源关系。',
      inferenceType: 'contextual',
    }),
  ];

  const alt = createAlternative(h, claim!.id, {
    explanation: '一种替代解释：一千二百石只是首次开仓数，八百石是扣除虚报后的实发数，一千五百石则包含后任续拨。',
    distinguishingEvidence: '若能找到户房逐日给票存根或灾民领赈联票，可核对实发总数并区分批次。',
  });

  const colA = { id: 'col_zouyi', kind: 'excerpt' as const, refId: e1.id };
  const colB = { id: 'col_gongwen', kind: 'excerpt' as const, refId: e5.id };
  const board = createBoardRecord(h, {
    title: '康熙十九年赈米数目三源对读（教学演示）',
    notes: '左列为奏议原数，右列为邻郡异说；下方两行对齐比较数字差异与来源性质。',
    columns: [colA, colB],
  });
  createBoardRow(h, board.id, {
    label: '对齐说明一：放赈数目比对',
    position: 1,
    cells: {
      col_zouyi: '原奏：常平仓米一千二百石，受赈六千四百余人。',
      col_gongwen: '访闻异说：放米不过八百石，受赈不足五千人，二者相差四百石。',
    },
  });
  createBoardRow(h, board.id, {
    label: '对齐说明二：来源性质与旁证关系',
    position: 2,
    cells: {
      col_zouyi: '一手经办奏报，孤证待核；方志 B 抄撮此奏并增报为一千五百石，非独立来源。',
      col_gongwen: '邻郡间接访闻，无具名证人；与 A 无抄写关系，属独立来源簇但证明力较弱。',
    },
  });

  const draftContent = [
    '# 康熙十九年青溪赈米数目考（教学演示草稿）',
    '',
    '> 本演示项目全部为教学演示用虚构文献（非史实引文），不作为史实引文。',
    '',
    `青溪县知县王守拙在奏议中报告当年十一月开仓放赈 [[cite:${srcA.id}|康熙十九年十一月条]]。原奏记放赈数字云：`,
    '',
    `[[quote:${e1.id}]]`,
    '',
    `然而，邻郡公文汇编所收访闻却称“放米不过八百石” [[excerpt:${e5.id}]]；而晚出的方志食货志又记作一千五百石 [[cite:${srcB.id}|食货志赈恤门]]。方志明言抄撮奏议（B 取材自 A），故 B 的复述不能算作独立印证，A 与 C 的分歧才构成本案真正的证据张力。`,
    '',
  ].join('\n');

  const draft = createDraftRecord(h, {
    title: '康熙十九年青溪赈米数目考（演示草稿）',
    contentMd: draftContent,
    styleId: 'china-national-standard-gb-t-7714-2015-note',
  });

  void rel1;
  void e2;
  void alt;
  void links;
  void t2;
  return {
    itemIds: [srcA.id, srcB.id, srcC.id],
    excerptIds: [e1.id, e3.id, e4.id, e5.id],
    claimIds: [claim!.id],
    draftIds: [draft.id],
    boardIds: [board.id],
    relationIds: [rel1.id],
  };
}
