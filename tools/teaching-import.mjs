import fs from 'node:fs';
import crypto from 'node:crypto';
import { textbookDeckName, textbookUnitCode, verifyTextbookOptions } from '../lib/textbook-reading.js';
import { readApkg } from './apkg.js';
import { prepareMapImport } from './map-import.mjs';
import { COURSES, SOURCE_TYPES, parseTeachingFilename, checkTags, tiersFromTags, mapOfficialVocabulary } from '../lib/library-rules.js';
import { examFilenameChapter, examMaterialSlug, examOptions, examTagIdentity, isExamScope } from '../lib/exam-import.js';
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
export { readTeachingNote } from '../lib/teaching-note.js';
import { readTeachingNote } from '../lib/teaching-note.js';
import { makePresentation } from '../lib/card-presentation.js';
export async function prepareTeachingImport(file, filename, options, workDir, context) {
  const parsed = parseTeachingFilename(filename, context);
  if (parsed.textbook) verifyTextbookOptions(parsed, options);
  const bytes = fs.readFileSync(file);
  if (parsed.declared && (parsed.declared.bytes !== bytes.length ||
      parsed.declared.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex'))) {
    throw new Error('APKG 内容与配套清单中的文件摘要或大小不符');
  }
  // A verified manifest or the actual filename supplies identity, never form overrides.
  const meta = { ...examOptions(parsed, options), ...parsed };
  const official = mapOfficialVocabulary(meta);
  if (official) {
    if (meta.courses != null && !Array.isArray(meta.courses)) throw new Error('适用课程必须是课程名称列表');
    if (meta.courses?.some((course) => !official.courses.includes(course))) throw new Error('官方词汇的课程应为 MAP 阅读和语言运用，请取消冲突的课程选择');
    if (meta.sourceType && meta.sourceType !== official.sourceType) throw new Error('官方词汇的来源应为教材／书籍，请取消冲突的来源选择');
    if (meta.vocabularyType && String(meta.vocabularyType).trim() !== meta.use) throw new Error('官方词汇的用途应为阅读词，请取消冲突的词汇类型选择');
    Object.assign(meta, { courses: official.courses, sourceType: official.sourceType, supplement: true });
  }
  const r = await readApkg(file, workDir + '/media', workDir);
  try {
    if (r.mapManifest || r.notes.some((n) => n.tags.includes('MAP协议::v1') && n.tags.some((t) => t.startsWith('MAP科目::')))) {
      return await prepareMapImport(r, filename, file, workDir + '/media', readTeachingNote);
    }
    const grammar = meta.use === '语法词';
    meta.courses ||= [];
    if ((!grammar && !meta.courses.length) || meta.courses.some((c) => !COURSES.includes(c))) throw new Error('请选择有效的适用课程');
    if (!SOURCE_TYPES.includes(meta.sourceType)) throw new Error('请选择来源类型');
    if (!['阅读词', '语法词'].includes(meta.use)) throw new Error('当前接入阅读词和语法词；写作词、听力词的训练方式尚未开通，请保留正确用途，待对应功能接入后再导入');
    let decks = r.decks;
    if (meta.textbook) {
      const bookDeck = textbookDeckName(meta.textbook.book);
      for (const card of r.cards) {
        const name = r.decks.get(card.did);
        if (name !== bookDeck && name !== bookDeck + '::' + meta.locator) {
          throw new Error('APKG 的 Anki Deck 与教材册名或单元不符');
        }
      }
      decks = new Map(r.cards.map((card) => [card.did, bookDeck]));
    }
    if (!r.cards.length || !r.notes.length) throw new Error('包内没有卡片');
    if (r.revlog.length || r.cards.some((c) => c.sched.reps || c.sched.type || c.sched.queue > 0)) throw new Error('请导出不含学习进度的新词库包，不能把个人答题记录导入教学词库');
    const activeNotes = new Set(r.cards.map((c) => c.nid));
    const notes = r.notes.filter((note) => activeNotes.has(note.id));
    const exam = isExamScope(meta);
    if (exam) {
      const identity = examTagIdentity(notes);
      if (meta.materialId && identity.materialId && identity.materialId !== meta.materialId ||
          meta.edition && identity.edition && identity.edition !== meta.edition.trim().replace(/\s+/g, '_')) {
        throw new Error('配套清单或所填版次与原包材料编号、版次不一致');
      }
      meta.materialId ||= identity.materialId;
      meta.edition ||= identity.edition;
      meta.material = examMaterialSlug(meta.material, meta.sourceType);
      if (!parsed.materialId) {
        const { chapter, title } = examFilenameChapter(filename, meta.locator, meta.title);
        meta.locator = chapter;
        meta.title = title;
      }
      if (!meta.locator) throw new Error('高中试卷必须提供可核对的篇章标识');
    }
    const registeredIdentity = exam && meta.materialId && ['exam', meta.materialId, meta.sourceType, (meta.edition || '').replace(/\s+/g, '_'), meta.use].join('|');
    const paperId = 'teach:' + hash(registeredIdentity || meta.material.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '') + '|' + (meta.edition || '') + '|' + meta.use).slice(0, 24);
    const sectionId = 'part:' + hash(meta.locator).slice(0, 20);
    const textbookUnit = meta.textbook && textbookUnitCode(meta.textbook.unit);
    const errors = [], cards = [], media = new Set(), guids = new Set(), warnings = new Set(), ritRanges = new Set();
    if (grammar) {
      const topics = [...new Set(r.notes.filter((n) => activeNotes.has(n.id)).flatMap((n) => n.tags.filter((t) => t.startsWith('专题::')).map((t) => t.slice(4))))];
      if (topics.length !== 1 || !topics[0].trim()) throw new Error('一个语法词包必须有一个明确且一致的专题标签，不会根据文件名猜测');
      meta.topic = topics[0];
    }
    for (const n of notes) {
      const model = r.models.get(n.mid);
      const { sound, ...d } = readTeachingNote(n, model, { use: meta.use });
      const result = checkTags(n.tags, meta, !!meta.supplement);
      d.presentation = makePresentation(meta.textbook ? { ...n, tags: result.tags } : n, model, r.cards.filter((c) => c.nid === n.id), r.mediaMap, decks);
      d.presentation.media.forEach((name) => media.add(name));
      if (official) {
        const subjectTag = official.subject === 'Reading' ? 'Reading' : 'Language_Usage';
        const otherTag = official.subject === 'Reading' ? 'Language_Usage' : 'Reading';
        const bands = n.tags.filter((tag) => tag.startsWith(subjectTag + '::RIT_'));
        if (!n.tags.includes(subjectTag) || n.tags.some((tag) => tag === otherTag || tag.startsWith(otherTag + '::'))) errors.push(`${d.w || n.id}：官方词汇的科目标签与材料名称不符`);
        const band = bands.length === 1 && /^.+::RIT_(\d{3}-\d{3})$/.exec(bands[0]);
        if (!band) errors.push(`${d.w || n.id}：官方词汇须保留一个明确的原始 RIT 分段`);
        else ritRanges.add(band[1]);
      }
      result.warnings.forEach((warning) => warnings.add(warning));
      if (!n.guid || guids.has(n.guid)) errors.push(`笔记 ${n.id}：缺少或重复的固定编号`);
      guids.add(n.guid);
      if (!d.w || !d.mean) errors.push(`笔记 ${n.id}：缺少单词或释义（支持 Word/Meaning、Term/Concept 词汇及现有阅读词 Front/Back 模板）`);
      if (result.errors.length) errors.push(`${d.w || n.id}：${result.errors.join('；')}`);
      const snd = sound;
      if (snd) {
        d.audio = r.mediaMap.get(snd) || '';
        if (!d.audio) errors.push(`${d.w}：缺少音频 ${snd}`); else media.add(d.audio);
      }
      d.tags = result.tags;
      if (exam) d.exam_paper = true;
      if (meta.textbook) d.textbook = { ...meta.textbook, unit: textbookUnit, article: meta.articleLocator };
      d.tiers = meta.tier ? [meta.tier] : tiersFromTags(n.tags);
      // File tiers describe a vocabulary selection, never fill or replace a missing word CEFR.
      if (meta.tier && !d.tags.includes(`档位::${meta.tier}`)) d.tags.push(`档位::${meta.tier}`);
      if (Buffer.byteLength(JSON.stringify(d)) > 19000) errors.push(`${d.w}：内容过长`);
      cards.push({ card_key: 'yd:' + hash(paperId + '|' + sectionId + '|' + n.guid).slice(0, 24), section_id: sectionId, ord: cards.length, data: d });
    }
    if (errors.length) { const e = new Error(`校验未通过（${errors.length} 项）：\n${errors.slice(0, 40).join('\n')}${errors.length > 40 ? '\n……请按同样规则检查其余卡片' : ''}`); e.validation = true; throw e; }
    if (meta.expectedCount !== undefined && cards.length !== meta.expectedCount) throw new Error('APKG 实际词数与配套清单不符');
    const tiers = [...new Set(cards.flatMap((c) => c.data.tiers))];
    return {
      file: filename, fingerprint: hash(bytes), cards, media: [...media], warnings: [...warnings],
      paper: { paper_id: paperId, bank: meta.use, name: meta.textbook?.book || meta.material.replace(/-/g, ' '), sort: 0,
        sections: [{ id: sectionId, label: textbookUnit || [meta.locator, meta.title].filter(Boolean).join(' · '), board: meta.locator, piece: meta.title, level: '', tiers, sort: meta.sectionSort || 0, count: cards.length, ...(exam && meta.manifestSection ? { examPartId: meta.manifestSection } : {}), tags: [meta.material.replace(/-/g, ' '), meta.locator, ...[...ritRanges].sort().map((range) => 'RIT_' + range)] }],
        source: { schema: 1, courses: meta.courses, sourceType: meta.sourceType, edition: String(meta.edition || '').trim(), materialSlug: meta.material, filename, batch: meta.batch, version: meta.version, tiers, ...(meta.textbook ? { textbookBook: meta.textbook.book } : {}), ...(exam ? { examPaper: true, ...(meta.legacyManifest ? { legacyExamManifest: true } : {}), ...(meta.materialId ? { originalMaterialId: meta.materialId } : {}) } : {}), tagsSupplemented: !!meta.supplement, ...(official ? { officialVocabulary: { schema: 'map-official-vocab-v1', subject: official.subject, ritRanges: [...ritRanges].sort() } } : {}), ...(grammar ? { grammar_schema: 'grammar-bank-v1', topic: meta.topic } : {}) } },
    };
  } finally { r.cleanup(); }
}
