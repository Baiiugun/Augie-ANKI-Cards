const normalized = (value) => String(value || '').normalize('NFKC');
const nameKey = (value) => normalized(value).toLowerCase().replace(/[\s_－—-]+/g, '');
const examCourses = ['高中英语', '高考英语', '高考', '高中'];
const examSources = ['真题', '模拟卷'];
const idPattern = /^[a-z0-9_-]{1,160}$/i;
const tierOf = (value) => {
  const text = normalized(value).replace(/\s+/g, '').toUpperCase();
  if (text === 'A2') return 'A2';
  return ['B1', 'B1+', 'B1PLUS', 'B1P'].includes(text) ? 'B1+' : '';
};

export function isExamScope(meta) {
  return meta.use === '阅读词' && examSources.includes(meta.sourceType) &&
    Array.isArray(meta.courses) && meta.courses.some((course) => examCourses.includes(course));
}

export function examMaterialSlug(value, sourceType) {
  const name = normalized(value).trim();
  if (sourceType === '真题') {
    const match = /^(?:高考(?:英语)?(?:真题)?[- ]*)?(\d{4})(?:年|[- ])*全国([123一二三])卷$/.exec(name);
    if (match) return `${match[1]}-全国${({ 一: 1, 二: 2, 三: 3 })[match[2]] || match[2]}卷`;
  }
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[\s_-]+/g, '-').replace(/^[ .-]+|[ .-]+$/g, '');
}

export function examChapter(value, board = '') {
  const text = normalized(value).replace(/[\s_－—-]+/g, '');
  const reading = /^(?:阅读(?:理解)?)?([a-z])篇?$/i.exec(text);
  if (reading && (!board || /^(?:阅读(?:理解)?|阅读(?:理解)?[A-Z]篇)$/i.test(normalized(board).replace(/\s+/g, '')))) {
    return '阅读理解' + reading[1].toUpperCase() + '篇';
  }
  if (/^(?:完形|完形填空)$/.test(text)) return '完形填空';
  if (/^(?:七选五|阅读七选五|阅读理解七选五)$/.test(text)) return '七选五';
  return text;
}

export function matchManifestPart(manifest, filename, relativeFile = '') {
  if (!manifest || !Array.isArray(manifest.parts)) throw new Error('配套清单缺少可核对的篇章文件表；请选择正确版本的清单');
  const paths = manifest.parts.filter((part) => {
    const relative = part?.files?.apkg;
    return typeof relative === 'string' && relative.split('/').at(-1) === filename &&
      (!relativeFile || relative === relativeFile);
  });
  if (paths.length !== 1) throw new Error(paths.length ? '配套清单有多条同名 APKG，请按版本或完整目录选择' : '配套清单未登记此 APKG，请选择该包对应版本的清单');
  if (!paths[0].files.apkg.split('/').every((segment) => segment && !/[\\:\x00-\x1f]/.test(segment) && segment !== '.' && segment !== '..')) {
    throw new Error('配套清单的 APKG 路径无效');
  }
  return paths[0];
}

export function examFilenameChapter(filename, fallback, parsedTitle = '') {
  const match = /^阅读(?:理解)?[- ]?([a-z]篇?)(?:-|$)/i.exec(String(filename).split('__')[1] || '');
  if (match) {
    const chapter = '阅读理解' + match[1][0].toUpperCase() + '篇';
    const remainder = String(filename).split('__')[1].slice(match[0].length).trim();
    return { chapter, title: remainder };
  }
  return { chapter: examChapter(fallback), title: parsedTitle };
}

function historicalExamPackage(filename, manifest, part, parseStandard) {
  const { material } = manifest;
  if (material?.kind !== 'exam' || !examCourses.includes(material.exam_stage)) return null;
  const sourceType = ({
    高考真题: '真题', 真题: '真题', 模拟卷: '模拟卷', 高考模拟卷: '模拟卷',
  })[material.exam_type];
  const parsed = parseStandard(filename);
  if (!sourceType || parsed.use !== '阅读词') return null;
  const match = matchManifestPart(manifest, filename, part.files.apkg);
  const materialId = manifest.material_id;
  const sections = manifest.sections?.filter((section) => section.id === match.source_id) || [];
  const declared = manifest.files?.[match.files.apkg];
  const tier = tierOf(match.tier);
  if (manifest.schema !== 'echoo.reading.bundle.v2' || !/^[a-f0-9]{24}$/.test(materialId || '') ||
      material.scope_id !== materialId ||
      (Array.isArray(material.legacy_scope_ids) && !material.legacy_scope_ids.includes(materialId))) {
    throw new Error('旧配套清单的材料编号与登记编号或卷标识冲突');
  }
  if (!declared || !/^[a-f0-9]{64}$/.test(declared.sha256) || !Number.isSafeInteger(declared.bytes) ||
      declared.bytes < 1 || !Number.isSafeInteger(match.count) || match.count < 0) {
    throw new Error('旧配套清单的文件摘要、字节数或词卡数无效');
  }
  const fileMaterial = examMaterialSlug(parsed.material, sourceType);
  const names = [material.display_name, material.name].filter(Boolean).map((name) => nameKey(examMaterialSlug(name, sourceType)));
  const { chapter, title } = examFilenameChapter(filename, parsed.locator, parsed.title);
  if (!names.includes(nameKey(fileMaterial)) || sections.length !== 1 || examChapter(sections[0].label) !== chapter ||
      !tier || (parsed.tier && tier !== parsed.tier)) {
    throw new Error('旧配套清单的卷名、已登记篇章或档位与 APKG 文件名冲突');
  }
  return { ...parsed, courses: [examCourses[0]], sourceType, materialId, material: fileMaterial, locator: chapter, title,
    tier, edition: String(material.edition || '').trim(), legacyManifest: true,
    manifestSection: match.source_id, sectionSort: Number(sections[0].order) || 0,
    declared, expectedCount: match.count };
}

export function examPackageName(filename, { manifest, part } = {}, parseStandard) {
  const four = typeof filename === 'string' && filename.split('__').length === 4;
  const data = part?.vocabulary_naming;
  const scope = data && { use: data.purpose, courses: data.courses, sourceType: data.source_type };
  if (!scope || !isExamScope(scope)) {
    if (four) throw new Error('旧四段高中试卷包需要同版配套清单，才能核对材料、篇章和档位');
    return manifest && part?.files?.apkg && !data ? historicalExamPackage(filename, manifest, part, parseStandard) : null;
  }
  const materialId = manifest?.material_id;
  const material = examMaterialSlug(data.source_name, scope.sourceType);
  const locator = examChapter(data.location);
  const tier = tierOf(data.level);
  const edition = String(data.edition || '').trim();
  const declared = manifest?.files?.[part.files.apkg];
  if (data.schema !== 'vocabulary.naming.v1' || !idPattern.test(materialId || '') ||
      !material || !locator || !tier || tier !== tierOf(part.tier) ||
      !/^B(?!000)\d{3}$/.test(data.batch) || !/^v(?!00)\d{2}$/.test(data.revision) ||
      !Array.isArray(manifest.sections) || manifest.sections.filter((section) => section.id === part.source_id).length !== 1 ||
      !declared || !/^[a-f0-9]{64}$/.test(declared.sha256) || !Number.isSafeInteger(declared.bytes) || declared.bytes < 1 ||
      (data.paper_id && data.paper_id !== materialId) ||
      (manifest.material?.scope_id && manifest.material.scope_id !== materialId) ||
      (manifest.material?.kind && manifest.material.kind !== 'exam')) {
    throw new Error('配套清单中的材料编号、篇章、批次、档位或文件摘要不完整或互相冲突');
  }
  const standard = [material, locator, scope.use, data.batch, data.revision, tier].join('__') + '.apkg';
  const legacy = [data.display_name, scope.use, data.batch, data.revision].join('__') + '.apkg';
  let nameMatches = filename === (four ? legacy : standard);
  if (!nameMatches && !four && !data.paper_id) {
    const parsed = parseStandard(filename);
    nameMatches = examMaterialSlug(parsed.material, scope.sourceType) === material &&
      examFilenameChapter(filename, parsed.locator).chapter === locator && parsed.use === scope.use &&
      parsed.batch === data.batch && parsed.version === data.revision && (!parsed.tier || parsed.tier === tier);
  }
  if (!nameMatches || (data.material_slug && data.material_slug !== material) ||
      (data.chapter_label && examChapter(data.chapter_label) !== locator) ||
      (four && (!data.paper_name || data.display_name !== [data.paper_name, data.board, data.piece, tier].filter(Boolean).join('-') ||
        examChapter([data.board, data.piece].filter(Boolean).join('-')) !== locator))) {
    throw new Error('APKG 文件名与配套清单的卷名、篇章、批次、版本或档位冲突');
  }
  const section = manifest.sections.find((item) => item.id === part.source_id);
  return { ...scope, material, locator, edition, materialId, tier, batch: data.batch, version: data.revision,
    title: String(data.title || ''), manifestSection: part.source_id, sectionSort: Number(section.order) || 0,
    paperName: data.paper_name, legacyExam: four, declared, expectedCount: part.count };
}

export function examOptions(meta, options) {
  if (!meta.materialId) return options;
  if (options.sourceType && options.sourceType !== meta.sourceType ||
      options.edition && options.edition !== meta.edition ||
      options.courses?.some((course) => !meta.courses.includes(course))) {
    throw new Error('窗口所选课程、来源或版次与已确认的高中试卷清单冲突');
  }
  return { ...options, courses: meta.courses, sourceType: meta.sourceType, edition: meta.edition };
}

export function examTags(tags, meta) {
  const out = [...tags], errors = [];
  const board = tags.find((tag) => tag.startsWith('板块::'))?.slice(4);
  const chapters = out.filter((tag) => tag.startsWith('篇章::') || tag.startsWith('部分_'));
  for (const tag of chapters) {
    const value = tag.slice(tag.startsWith('篇章::') ? 4 : 3);
    if (examChapter(value, board) !== examChapter(meta.locator)) errors.push(`篇章标签“${tag}”与 ${meta.locator} 冲突`);
  }
  if (chapters.length && !errors.length) out.push('篇章::' + meta.locator);
  const sources = tags.filter((tag) => /^来源(?:类型)?::/.test(tag));
  if (sources.some((tag) => tag.split('::')[1] !== meta.sourceType)) errors.push('原包来源标签与本次分类冲突');
  const stableIds = tags.filter((tag) => tag.startsWith('材料编号::')).map((tag) => tag.slice(6));
  if (stableIds.some((id) => id !== meta.materialId)) errors.push('原包材料编号与本次材料冲突');
  // Only the verified old exporter omitted 材料::. Each note still has to agree with its declared paper.
  if (meta.legacyExam) {
    if (!tags.includes('试卷::' + meta.paperName)) errors.push('原包缺少与旧配套清单一致的试卷标签');
    else if (!tags.some((tag) => tag.startsWith('材料::'))) out.push('材料::' + meta.material);
  }
  return { tags: out, errors };
}

export function examTagIdentity(notes) {
  function value(prefix) {
    const values = notes.map((note) => [...new Set(note.tags.filter((tag) => tag.startsWith(prefix)).map((tag) => tag.slice(prefix.length)))]);
    const present = new Set(values.flat());
    if (!present.size) return '';
    if (present.size !== 1 || present.has('') || values.some((ids) => ids.length !== 1)) throw new Error(`每条词卡的 ${prefix} 标签必须一致且不能为空`);
    return [...present][0];
  }
  const materialId = value('材料编号::'), edition = value('版次::');
  if (materialId && !idPattern.test(materialId)) throw new Error('原包材料编号标签无效');
  return { materialId, edition };
}

const editionKey = (edition) => normalized(edition).trim().replace(/[\s_]+/g, '_');
const materialKey = (name, source) => nameKey(examMaterialSlug(name, source));

export function examImportTarget(plan, papers, selectedId = '') {
  const { paper } = plan, source = paper.source, materialId = source.originalMaterialId;
  const exact = papers.find((candidate) => candidate.paper_id === paper.paper_id);
  const compatible = (candidate) => candidate.bank === paper.bank && !candidate.source?.map_schema &&
    editionKey(candidate.source?.edition) === editionKey(source.edition) &&
    (!candidate.source?.sourceType || candidate.source.sourceType === source.sourceType) &&
    (!materialId || !candidate.source?.originalMaterialId || candidate.source.originalMaterialId === materialId);
  if (exact && !compatible(exact)) throw new Error('相同材料编号已使用其他来源、版次或训练用途，请先核对');
  const chosen = selectedId && papers.find((candidate) => candidate.paper_id === selectedId);
  const registered = (candidate) => materialId && (candidate.paper_id === materialId || candidate.source?.originalMaterialId === materialId);
  const sameName = (candidate) => materialKey(candidate.source?.materialSlug || candidate.name, source.sourceType) ===
    materialKey(source.materialSlug, source.sourceType);
  const aliases = (candidate) => {
    const actualName = materialKey(candidate.source?.materialSlug || candidate.name, source.sourceType);
    if (!sameName(candidate)) return false;
    if (isExamScope({ use: candidate.bank, sourceType: candidate.source?.sourceType, courses: candidate.source?.courses })) return true;
    // Early exam imports may lack classification. Require a specific historical source, never a generic “卷”.
    return !candidate.source?.sourceType && !candidate.source?.courses?.length &&
      (candidate.source?.pack || source.sourceType === '真题' && /^\d{4}全国[123]卷$/.test(actualName));
  };
  const matches = papers.filter((candidate) => compatible(candidate) && (candidate === exact || registered(candidate) || aliases(candidate)));
  const strong = matches.filter((candidate) => registered(candidate) || materialId && candidate === exact);
  if (!strong.length && !chosen && source.legacyExamManifest && papers.some((candidate) => candidate.bank === paper.bank &&
      !candidate.source?.map_schema && sameName(candidate) &&
      editionKey(candidate.source?.edition) === editionKey(source.edition) &&
      (!candidate.source?.sourceType || candidate.source.sourceType === source.sourceType) &&
      candidate.source?.originalMaterialId && candidate.source.originalMaterialId !== materialId)) {
    throw new Error('旧配套清单的材料编号与同名已登记试卷冲突，请先核对原卷');
  }
  if (selectedId) {
    if (selectedId === paper.paper_id && !chosen && !matches.length) return selectedId;
    if (!chosen || !matches.includes(chosen)) throw new Error('选定材料的卷名、材料编号、版次、来源或用途不符；请核对原卷');
    return selectedId;
  }
  const candidates = strong.length ? strong : matches;
  if (candidates.length > 1) throw new Error('有多个同名或同编号的候选卷，请在网页导入窗口明确选择并入的那套卷');
  return candidates[0]?.paper_id || paper.paper_id;
}

export function alignExamSections(plan, existing, oldCards, targetSectionId) {
  if (!existing) {
    if (targetSectionId) throw new Error('所选材料或篇章已不存在，请重新校验');
    return plan;
  }
  const next = structuredClone(plan);
  next.paper.paper_id = existing.paper_id;
  const incoming = next.paper.sections[0], label = examChapter(incoming.board);
  const related = existing.sections.filter((section) =>
    section.id === incoming.id || section.examPartId && section.examPartId === incoming.examPartId ||
    [section.board, section.label].some((value) => examChapter(value) === label) ||
    section.piece && examChapter(section.piece, section.board) === label);
  const byGuid = new Map();
  for (const card of oldCards) if (card.data?.guid) {
    if (byGuid.has(card.data.guid)) throw new Error('同一材料内存在重复的旧固定编号，请先核对');
    byGuid.set(card.data.guid, card);
  }
  const reused = new Set(next.cards.map((card) => byGuid.get(card.data.guid)?.section_id).filter(Boolean));
  if (reused.size > 1) throw new Error('旧卡跨越多个已有篇章，请核对原包后分别导入');
  const fromGuid = [...reused][0];
  if (targetSectionId && !related.some((section) => section.id === targetSectionId) && fromGuid !== targetSectionId) {
    throw new Error('所选篇章和 APKG 的篇章身份不一致');
  }
  const incomingTier = incoming.tiers?.length === 1 ? tierOf(incoming.tiers[0]) : '';
  const tierMatched = incomingTier ? related.filter((section) =>
    (tierOf(section.level) || (section.tiers?.length === 1 && tierOf(section.tiers[0]))) === incomingTier) : [];
  if (!targetSectionId && !fromGuid && related.length > 1 && tierMatched.length !== 1) {
    throw new Error('有多个历史篇章对应，请在网页导入窗口明确选择');
  }
  if (fromGuid && ((targetSectionId && fromGuid !== targetSectionId) || !related.some((section) => section.id === fromGuid))) {
    throw new Error('原有词卡属于其他篇章，请核对；本次不会移动词卡');
  }
  const selected = targetSectionId || fromGuid || (tierMatched.length === 1 ? tierMatched[0] : related[0])?.id || incoming.id;
  incoming.id = selected;
  for (const card of next.cards) {
    card.card_key = byGuid.get(card.data.guid)?.card_key || card.card_key;
    card.section_id = selected;
  }
  return next;
}

export async function alignExamImport(plan, existing, oldCards, targetSectionId) {
  const aligned = alignExamSections(plan, existing, oldCards, targetSectionId);
  if (!existing) return aligned;
  const accepted = new Set(oldCards.map((card) => card.data?.guid));
  const encoder = new TextEncoder();
  await Promise.all(aligned.cards.map(async (card, i) => {
    if (accepted.has(card.data.guid)) return;
    if (existing.paper_id === plan.paper.paper_id && card.section_id === plan.cards[i].section_id) return;
    // The destination owns any new identity. An approved transfer to a legacy paper or
    // old section must not reuse the default key of another same-named paper.
    const identity = [existing.paper_id, card.section_id, card.data.guid].join('|');
    const bytes = await crypto.subtle.digest('SHA-1', encoder.encode(identity));
    const hex = [...new Uint8Array(bytes).slice(0, 12)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    card.card_key = 'yd:' + hex;
  }));
  return aligned;
}
