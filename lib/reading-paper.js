import { textbookCard, isTextbookReading } from './textbook-reading.js';
import { UNMARKED, wordCefr, wordTiers } from './library-rules.js';

// Confirmed material IDs from the national-paper and Fuzhou/Shaanxi upload
// receipts, the 2018 national paper 2 read-back and the original Taiyuan import.
const LEGACY_READING_PAPERS = new Set([
  'teach:4870bcc511b03daa193d4246', // 2014 全国 1
  'teach:fadae1573c378e37aba6f336', // 2014 全国 2
  'teach:3f7bf40e24de1db397c50b11', // 2015 全国 1
  'teach:c69a6e8db2a45e01b2e33f46', // 2015 全国 2
  'teach:aa31e7818087d7bab4c9a1d5', // 2016 全国 1
  'teach:56c4b6e2ed6c46a9153cff9d', // 2016 全国 2
  'teach:a1f815fde72bbcb6d17ca9bf', // 2016 全国 3
  'teach:10dd33dd94f7c941e33fa88c', // 2017 全国 1
  'teach:6f28781f37e43de6b9a1a69b', // 2017 全国 2
  'teach:b081fc1036cec4792bf4d73f', // 2017 全国 3
  'teach:bc954ae9c4bde9ce38a297cd', // 2018 全国 1
  'teach:d637fa3de65e76db646cb471', // 2018 全国 2
  'teach:6b182be542d6e5e3ef179ace', // 2018 全国 3
  'teach:541aac54e5e6408ae195b771', // 2026 金考卷 福州
  'teach:2e4753f5c187856783b44947', // 2026 金考卷 陕西
  '2538f48e0e34f898c9e66c26', // 2026 金考卷 太原
]);

export const isReadingPaper = (paper, cards = []) =>
  paper.bank === '阅读词' && (LEGACY_READING_PAPERS.has(paper.paper_id) ||
    cards.some((card) => (card.d || card.data)?.exam_paper === true));

function sectionAlias(value, board = '') {
  const text = String(value || '').normalize('NFKC').trim().replace(/\s+/g, '');
  const reading = /^(?:阅读(?:理解)?)([A-Z])篇?$/i.exec(text) ||
    (/^阅读(?:理解)?$/.test(board) && /^([A-Z])篇?$/i.exec(text));
  if (reading) return '阅读理解' + reading[1].toUpperCase() + '篇';
  if (/^(?:(?:阅读(?:理解)?|阅读理解第二节)[-_：:]?)?(?:七选五|7选5)$/.test(text)) return '七选五';
  if (/^完形(?:填空)?$/.test(text)) return '完形填空';
  if (/^语(?:法|篇)(?:填空)$/.test(text)) return '语法填空';
  return '';
}

export function readingSectionName(section, tags = []) {
  const board = String(section.board || '').trim();
  const label = String(section.label || '').trim();
  const piece = String(section.piece || '').trim();
  const locator = String(section.exam_locator || '').trim();
  // Prefer the section actually assigned. Copied tags cannot move a card
  // from one section or paper into another.
  const metadata = sectionAlias(locator, board) || sectionAlias(label, board) || sectionAlias(piece, board) ||
    (board && piece ? sectionAlias(board + piece) : '') || sectionAlias(board);
  if (metadata) return metadata;
  if (!label || label === piece || /^P\d+$/i.test(label)) {
    for (const tag of tags) {
      const match = /^(?:篇章::|部分_)(.+)$/.exec(tag);
      const alias = match && sectionAlias(match[1], board);
      if (alias) return alias;
    }
  }
  return label || [board, piece].filter(Boolean).join(' ') || section.id;
}

export const isReadingSourceTag = (tag) => /^(?:课程::|用途::|来源::|来源类型::|材料编号::|版次::|试卷::|板块::|单元::|教材::|篇目::|材料::|篇章::|档位::|词库档位::|试卷_|部分_|难度_|CEFR::)/i.test(tag);

export function readingCardFacets(data, sections, isTextbook = false) {
  if (isTextbook) {
    const textbook = textbookCard(data);
    return { textbookUnit: textbook ? [textbook.unit] : [] };
  }
  const tags = data.tags || [];
  const tiers = wordTiers({ data }, null, sections[0]);
  return {
    readingSection: [...new Set(sections.map((section) => readingSectionName(section, tags)))],
    readingTier: tiers.length ? tiers : [UNMARKED],
    readingCefr: [wordCefr({ data }) || UNMARKED],
  };
}

export function readingStudyRows(papers, cards) {
  const rows = [];
  const indexed = new Map();
  for (const card of cards) {
    if (!indexed.has(card.paper)) indexed.set(card.paper, []);
    indexed.get(card.paper).push(card);
  }
  for (const paper of papers) {
    const paperCards = indexed.get(paper.paper_id) || [];
    const textbook = isTextbookReading(paper);
    if (!textbook && !isReadingPaper(paper, paperCards)) continue;
    const sections = new Map(paper.sections.map((s) => [s.id, s]));
    for (const card of paperCards) {
      if (card.deleted) continue;
      const ids = card.d.source_sections || [card.sec];
      const owned = ids.map((id) => sections.get(id)).filter(Boolean);
      if (!owned.length) continue;
      const facets = readingCardFacets(card.d, owned, textbook);
      rows.push({
        key: card.key, paperId: paper.paper_id, paperName: paper.name,
        units: owned.map((s) => paper.paper_id + '|' + s.id),
        passages: facets.readingSection || [], tiers: facets.readingTier || [],
        textbooks: textbook, chapters: facets.textbookUnit || [],
      });
    }
  }
  return rows;
}
