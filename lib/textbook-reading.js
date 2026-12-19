const corpus = '人教版高中英语';
const sourceType = '教材／书籍';
const bookPattern = /^(?:必修0[1-3]|选修0[1-4])$/;
const blockKey = (value) => String(value).normalize('NFKC').replace(/[\s_-]+/g, '-');
const tagged = (tags, key) => tags.filter((tag) => tag.startsWith(key + '::')).map((tag) => tag.slice(key.length + 2));

export function textbookUnitCode(unit) {
  const value = String(unit ?? '').trim();
  if (/^Welcome[\s_-]+Unit$/i.test(value)) return 'U00';
  return /^U\d{2}$/i.test(value) ? value.toUpperCase() : '';
}

export function parseTextbookPackage(filename) {
  const [material, location, use, batch, rev, suffix, extra] = String(filename).split('__');
  const book = material.startsWith(corpus + '-') ? material.slice(corpus.length + 1) : '';
  if (!bookPattern.test(book) || use !== '阅读词') return null;
  const locationMatch = /^(U\d{2}|Welcome-Unit)-(P\d{3})-([a-z\d]+(?:-[a-z\d]+)*?)(?:-(\d{2}))?$/i.exec(location);
  const revision = suffix !== undefined ? rev : rev?.replace(/\.apkg$/i, '');
  if (!locationMatch || extra !== undefined || !/^B(?!000)\d{3}$/.test(batch) || !/^v(?!00)\d{2}$/.test(revision) ||
      (suffix !== undefined ? suffix !== 'A2+.apkg' : !/\.apkg$/i.test(rev))) {
    throw new Error('教材包请保留原文件名中的册名、单元、起始页、板块和修订编号');
  }
  const code = textbookUnitCode(locationMatch[1]);
  const unit = code === 'U00' ? 'Welcome_Unit' : code;
  return { textbook: { book, unit, block: locationMatch[3].replace(/-/g, '_') },
    use, material, articleLocator: location, locator: unit === 'Welcome_Unit' ? 'Welcome Unit' : unit, title: '',
    courses: ['高中英语'], sourceType, edition: '', batch, version: revision };
}

export function verifyTextbookOptions(meta, options) {
  if ((options.courses?.length && (options.courses.length !== 1 || options.courses[0] !== '高中英语')) ||
      (options.sourceType && options.sourceType !== sourceType) || options.edition?.trim() ||
      (options.vocabularyType && options.vocabularyType !== meta.use)) {
    throw new Error('人教版教材包的课程、来源和用途已由文件确定，请清除冲突选项');
  }
}

export function textbookTags(tags, { book, unit, block }) {
  const errors = [];
  const code = textbookUnitCode(unit);
  const expected = {
    课程: '高中英语', 来源: '教材-书籍', 用途: '阅读词',
    板块: block,
  };
  for (const [key, value] of Object.entries(expected)) {
    const actual = tagged(tags, key);
    if (actual.length !== 1 || (key === '板块' ? blockKey(actual[0]) !== blockKey(value) :
      actual[0] !== value && !(key === '来源' && actual[0] === sourceType))) errors.push('教材包的' + key + '标签与原文件名不符');
  }
  const materials = tagged(tags, '教材');
  const [series, volume, location, ...extra] = (materials[0] || '').split('::');
  if (materials.length !== 1 || series !== corpus || volume !== book || textbookUnitCode(location) !== code || extra.length) {
    errors.push('教材包的教材标签与原文件名不符');
  }
  const units = tagged(tags, '单元');
  if (units.length > 1 || units.length === 1 && textbookUnitCode(units[0]) !== code) {
    errors.push('教材包的单元标签与原文件名不符');
  }
  const forbidden = tags.some((tag) => /^(?:页码|页段|难度|等级|档位|CEFR|level|tier|page)(?:::|$)/i.test(tag) ||
    /(?:^|[:_\-/\s])(?:P\d{2,4}|[ABC][12]\+?)(?:$|[:_\-/\s])/i.test(tag));
  if (forbidden) errors.push('教材包的标签中不能含页码或难度');
  return { errors, warnings: [], tags: [...new Set([...tags.filter((tag) => !tag.startsWith('单元::')), '单元::' + code])].sort() };
}

export function textbookDeckName(book) {
  return ['阅读词', corpus, book].join('::');
}

export function textbookCard(data) {
  if (!data) return null;
  const meta = data.textbook;
  const code = textbookUnitCode(meta?.unit);
  if (meta && bookPattern.test(meta.book) && code) {
    return { book: meta.book, unit: code };
  }
  const tags = data.tags || [];
  const [identity] = tagged(tags, '教材');
  const [name, book, unit] = String(identity || '').split('::');
  const [block] = tagged(tags, '板块');
  const unitCode = textbookUnitCode(unit);
  if (name !== corpus || !bookPattern.test(book) || !unitCode || !block ||
    !tags.includes('课程::高中英语') || !tags.includes('用途::阅读词') ||
    !tags.some((tag) => ['来源::教材-书籍', '来源::教材／书籍'].includes(tag))) return null;
  return { book, unit: unitCode };
}

function bookOf(paper) {
  if (!paper) return '';
  if (paper.bank !== '阅读词') return '';
  const m = String(paper.source?.materialSlug || paper.name).match(/^人教版高中英语[\s-]+(.+)$/);
  return m && bookPattern.test(m[1]) ? m[1] : '';
}

export function isTextbookReading(paper) {
  // Only the registered 必修01 Deck uses the unit view in this release.
  return bookOf(paper) === '必修01' && paper.source?.textbookBook === '必修01';
}

export function textbookImportTarget(plan, papers, selectedId) {
  const book = plan.paper.source.textbookBook;
  const matching = papers.filter((paper) => bookOf(paper) === book && !paper.source?.edition &&
    (!paper.source?.sourceType || paper.source.sourceType === sourceType));
  if (matching.length > 1) throw new Error('同一册教材有多个历史材料编号，请确认原词库后再导入');
  const target = matching[0]?.paper_id || plan.paper.paper_id;
  if (selectedId && selectedId !== target) throw new Error('选定的材料与 APKG 的教材册名不同');
  const collision = papers.find((p) => p.paper_id === target);
  if (collision && !matching.includes(collision)) throw new Error('教材材料编号已用于其他来源或版次');
  return target;
}
