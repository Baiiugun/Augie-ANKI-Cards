import { parseTextbookPackage, textbookTags } from './textbook-reading.js';
import { examChapter, examPackageName, examTags, isExamScope } from './exam-import.js';

// Both the local APKG validator and the teacher page use this catalogue.
export const COURSES = ['高中英语', 'MAP 阅读和语言运用', '考研英语一', '考研英语二', 'CET-4', 'CET-6'];
export const USES = ['阅读词', '写作词', '听力词', '语法词'];
export const SOURCE_TYPES = ['真题', '模拟卷', '教材／书籍', '自编专题'];
export const VOCAB_TIERS = ['A2', 'B1+'];
export const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
export const UNMARKED = '__unmarked__';
export const courseTag = (s) => `课程::${s === COURSES[1] ? 'MAP' : s}`;
export const canonical = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s_－—-]+/g, '');
// These two registered reference lists are ordinary BOOK packages, not graded Quiz exports.
export function mapOfficialVocabulary(meta) {
  const match = /^MAP-(Reading|LanguageUse)-官方词汇$/.exec(meta.material || '');
  if (!match || meta.use !== '阅读词' || meta.locator !== 'BOOK' || meta.tier) return null;
  return { subject: match[1], courses: [COURSES[1]], sourceType: '教材／书籍' };
}
export function normalizeTier(value) {
  const s = String(value || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  return s === 'A2' ? 'A2' : ['B1+', 'B1PLUS', 'B1P'].includes(s) ? 'B1+' : '';
}
export function tiersFromTags(tags = []) {
  return [...new Set(tags.filter((t) => /^(?:档位::|词库档位::|难度_)/.test(t)).map((t) => normalizeTier(t.replace(/^(?:档位::|词库档位::|难度_)/, ''))).filter(Boolean))];
}
export function wordCefr(card) {
  // A package's B1+ tier is never evidence for the CEFR of an individual word.
  const raw = String(card.data?.cefr ?? '').normalize('NFKC').replace(/^CEFR\s*[:：]\s*/i, '').trim();
  if (!raw || /^(?:未标注|未提供|无|N\/?A|unknown|none|null|[-—–])$/i.test(raw)) return '';
  return /^(?:[ABC][12])\+?$/i.test(raw) ? raw.toUpperCase() : raw;
}
export function wordTiers(card, paper, section) {
  const own = [...new Set([...(card.data?.tiers || []).map(normalizeTier), ...tiersFromTags(card.data?.tags)].filter(Boolean))];
  if (own.length || Array.isArray(card.data?.tiers)) return own;
  const s = section || paper?.sections?.find((x) => x.id === card.section_id);
  // Old yuedu sections had a single explicit level. New aggregate tiers do not
  // prove the membership of an otherwise unmarked individual word.
  const legacy = normalizeTier(s?.level);
  return legacy ? [legacy] : [];
}
export function matchesWord(card, paper, section, filters = {}) {
  const tiers = wordTiers(card, paper, section);
  return (!filters.tiers?.length || filters.tiers.some((t) => t === UNMARKED ? !tiers.length : tiers.includes(t))) &&
    (!filters.cefrs?.length || filters.cefrs.includes(wordCefr(card) || UNMARKED));
}
export function parseFilename(filename) {
  if (![5, 6].includes(String(filename).split('__').length) || /[\x00-\x1f]/.test(String(filename))) throw new Error('文件名使用五段；分档词库可在末尾加第六段 A2 或 B1+，各段用 __ 分隔');
  const m = String(filename).match(/^([^\\/:*?"<>|]+?)__([^\\/:*?"<>|]+?)__(阅读词|写作词|听力词|语法词)__B(\d{3})__v(\d{2})(?:__(A2|B1\+))?\.apkg$/i);
  if (!m || +m[4] < 1 || +m[5] < 1) throw new Error('文件名应为：材料简称__篇章标识__阅读词__B001__v01[__A2 或 __B1+].apkg（无档位可省略末段；批次、版本从 1 开始）');
  const [locator, ...title] = m[2].split('-');
  if (!locator.trim() || !m[1].trim()) throw new Error('文件名中的材料和篇章不能为空');
  return { material: m[1].trim(), locator: locator.trim(), title: title.join('-').trim(), use: m[3], batch: `B${m[4]}`, version: `v${m[5]}`, tier: normalizeTier(m[6]) };
}
export function parseTeachingFilename(filename, context) {
  return parseTextbookPackage(filename) || examPackageName(filename, context, parseFilename) || parseFilename(filename);
}
export function requiredTags(meta) {
  if (meta.textbook) return ['课程::高中英语', '来源::教材-书籍', '用途::阅读词', `教材::人教版高中英语::${meta.textbook.book}::${meta.textbook.unit}`, `板块::${meta.textbook.block}`];
  return [...(meta.courses || []).map(courseTag), `用途::${meta.use}`, `材料::${meta.material}`, `篇章::${meta.locator}`, ...(meta.use === '语法词' && meta.topic ? [`专题::${meta.topic}`] : [])];
}
function courseOfTag(tag) {
  const value = canonical(String(tag).slice('课程::'.length));
  return COURSES.find((course) => canonical(course) === value || canonical(courseTag(course).slice('课程::'.length)) === value);
}
export function checkTags(tags, meta, supplement = false) {
  if (meta.textbook) return textbookTags(tags, meta.textbook);
  const out = [...new Set(tags)];
  const errors = [], warnings = [];
  if (meta.use === '语法词') {
    const topics = out.filter((t) => t.startsWith('专题::'));
    if (topics.length !== 1 || !topics[0].slice(4).trim()) errors.push('语法词每条笔记必须有且仅有一个非空专题标签，不能猜测补齐');
    if (meta.topic && topics.some((t) => canonical(t.slice(4)) !== canonical(meta.topic))) errors.push('专题标签与本包专题冲突');
  }
  // MAP compact-v1 keeps the page in the material tag and has no separate chapter tag.
  const compactMAP = out.includes('MAP协议::v1') && out.some((t) => /^MAP科目::[^:]+-.+$/.test(t));
  if (compactMAP) {
    const keys = ['课程', '用途', '材料', 'MAP协议', 'MAP科目', '材料年级', '原书层级', '档位'];
    const values = new Map(out.map((tag) => { const at = tag.indexOf('::'); return [tag.slice(0, at), tag.slice(at + 2)]; }));
    if (out.length !== 8 || values.size !== 8 || keys.some((key) => !values.has(key))) errors.push('MAP 精简词库必须恰好使用约定的 8 项标签');
    if (values.get('课程') !== 'MAP' || meta.courses.length !== 1 || meta.courses[0] !== COURSES[1]) errors.push('MAP 精简词库的适用课程应只选择 MAP 阅读和语言运用');
    if (values.get('用途') !== meta.use) errors.push('用途标签与本次分类冲突');
    if (values.get('材料') !== `${meta.material}-${meta.locator}`) errors.push('材料标签中的书册或 PDF 页码与文件名冲突');
    if (values.get('MAP协议') !== 'v1') errors.push('MAP 协议版本不支持');
    const book = String(meta.material).match(/^MAP-(Reading|LanguageUse)-(G\d{2}(?:to\d{2})?)$/);
    if (!book || !String(values.get('MAP科目') || '').startsWith(book[1] + '-') || !String(values.get('MAP科目') || '').slice((book?.[1]?.length || 0) + 1)) errors.push('MAP科目标签须对应文件名中的科目并包含板块');
    const grade = values.get('材料年级');
    if (book && !(grade === book[2] || (book[2] === 'G09to12' && ['G09','G10','G11','G12'].includes(grade)))) errors.push('材料年级与来源书册不符');
    if (!['Basic','Proficient','Advanced','未标注','综合'].includes(values.get('原书层级'))) errors.push('原书层级标签无效');
    if (meta.tier ? normalizeTier(values.get('档位')) !== meta.tier : !['全量','未标注'].includes(values.get('档位'))) errors.push('档位标签与文件名不符');
    return { tags: out, errors, warnings };
  }
  if (meta.tier && tiersFromTags(out).some((tier) => tier !== meta.tier)) errors.push('原包档位标签与文件名中的 A2／B1+ 档位冲突');
  const exam = isExamScope(meta);
  if (exam) {
    const normalized = examTags(out, meta);
    errors.push(...normalized.errors);
    for (const tag of normalized.tags) if (!out.includes(tag)) out.push(tag);
  }
  for (const t of out.filter((t) => t.startsWith('课程::'))) {
    const course = courseOfTag(t);
    if (course && !meta.courses.includes(course)) errors.push(`原包含未选择的课程标签 ${t}，请核对课程选择`);
    else if (!course) {
      if (supplement) warnings.push(`额外标签 ${t} 已保留；适用课程以本次勾选为准。`);
      else errors.push(`额外课程标签 ${t} 未列入系统课程；请核对并明确勾选“补齐本次分类标签”后保留。`);
    }
  }
  for (const [prefix, value] of [['用途::', meta.use], ['材料::', meta.material], ['篇章::', meta.locator]]) {
    const equivalent = exam && prefix === '篇章::' ? examChapter : canonical;
    if (out.some((t) => t.startsWith(prefix) && equivalent(t.slice(prefix.length)) !== equivalent(value))) errors.push(`标签 ${prefix} 与本次分类冲突`);
  }
  for (const tag of requiredTags(meta)) {
    const present = tag.startsWith('课程::') ? out.some((t) => t.startsWith('课程::') && courseOfTag(t) === courseOfTag(tag)) : out.some((t) => canonical(t) === canonical(tag));
    if (!present) {
      if (supplement) out.push(tag); else errors.push(`缺少标签 ${tag}`);
    }
  }
  return { tags: out, errors, warnings };
}
export function metadataOf(p) {
  return { courses: p.source?.courses || [], sourceType: p.source?.sourceType || '', material: p.name, use: p.bank || '阅读词', edition: p.source?.edition || '' };
}
export function matches(p, s, f = {}) {
  const m = metadataOf(p);
  if (f.course && !m.courses.includes(f.course)) return false;
  if (f.use && m.use !== f.use) return false;
  if (f.sourceType && m.sourceType !== f.sourceType) return false;
  const hay = canonical([p.name, ...m.courses, m.sourceType, m.edition, m.use, p.source?.topic, s?.label, s?.board, s?.piece, ...(s?.tags || [])].join(' '));
  return !f.query || canonical(f.query).split(/[，,]+/).filter(Boolean).every((q) => hay.includes(q));
}
// PostgreSQL jsonb can return keys in a different order after a successful import.
function equalImportData(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equalImportData(left[key], right[key]));
}

export function verifyExamImportReadback(preview, paper, cards) {
  const read = new Map(cards.map((card) => [card.card_key, card]));
  if (!paper || paper.bank !== preview.paper.bank || !(paper.source?.examPaper || paper.source?.textbookBook) ||
      !equalImportData(paper.source, preview.paper.source) ||
      !equalImportData(paper.sections, preview.paper.sections) ||
      preview.rows.some((want) => {
        const have = read.get(want.card_key);
        return !have || have.paper_id !== preview.paper.paper_id || have.section_id !== want.section_id ||
          have.ord !== want.ord || !equalImportData(have.data, want.data);
      })) throw new Error('材料、篇章或词卡逐项回读不符，请核对后重试原包');
}

// Incremental batches merge with existing cards and sections; a missing old card is never a deletion.
export function mergeImport(existing, oldCards, plan) {
  if (existing && existing.bank !== plan.paper.bank) throw new Error('同一材料不同训练用途应分别登记，不能覆盖已有用途');
  const incoming = new Map(plan.cards.map((c) => [c.card_key, c]));
  const old = new Map(oldCards.map((c) => [c.card_key, c]));
  const all = new Map(old);
  const changes = { added: 0, changed: 0, same: 0 };
  for (const c of incoming.values()) {
    const prev = old.get(c.card_key);
    if (prev && prev.section_id !== c.section_id) throw new Error('同一张卡的篇章编号发生变化，请先核对来源；不会自动移动旧卡');
    // Old exam packages can store the only tier on the section. Carry that
    // membership forward when an existing GUID is re-exported with explicit tiers.
    const prior = prev && plan.paper.source?.examPaper ? wordTiers(prev, existing) : prev?.data?.tiers || [];
    const tiers = [...new Set([...prior, ...(c.data?.tiers || [])])];
    if (tiers.length) c.data = { ...c.data, tiers };
    if (prev) c.ord = prev.ord;
    else c.ord = Math.max(-1, ...[...all.values()].map((x) => x.ord)) + 1;
    const same = prev && equalImportData(prev.data, c.data);
    changes[!prev ? 'added' : same ? 'same' : 'changed']++;
    all.set(c.card_key, c);
  }
  const sections = new Map((existing?.sections || []).map((s) => [s.id, { ...s }]));
  for (const s of plan.paper.sections) {
    const previous = sections.get(s.id);
    // Keep the fallback for untouched legacy words. A new word with tiers: []
    // stays unmarked, even when its section has a legacy level.
    const fallback = plan.paper.source?.examPaper && normalizeTier(previous?.level) ? { level: previous.level } : {};
    sections.set(s.id, { ...previous, ...s, ...fallback, tiers: [...new Set([...(previous?.tiers || []), normalizeTier(previous?.level), ...(s.tiers || []), normalizeTier(s.level)].filter(Boolean))] });
  }
  for (const s of sections.values()) s.count = [...all.values()].filter((c) => c.section_id === s.id).length;
  const imports = [...(existing?.source?.imports || []).filter((x) => !(x.file === plan.file && x.fingerprint === plan.fingerprint)), { file: plan.file, fingerprint: plan.fingerprint, at: new Date().toISOString() }];
  const paper = { ...existing, ...plan.paper, sections: [...sections.values()], source: { ...existing?.source, ...plan.paper.source, courses: [...new Set([...(existing?.source?.courses || []), ...(plan.paper.source.courses || [])])], tiers: [...new Set([...(existing?.source?.tiers || []), ...(plan.paper.source.tiers || [])])], imports } };
  return { paper, rows: [...incoming.values()].map((c) => ({ ...c, paper_id: paper.paper_id })), changes };
}
