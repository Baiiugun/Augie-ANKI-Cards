import { isTextbookReading, textbookCard, textbookUnitCode } from './textbook-reading.js';
import { isReadingPaper, readingSectionName } from './reading-paper.js';

const identity = (...parts) => JSON.stringify(parts);
const mapCard = (card) => card.data?.map_schema === 'echoo.map.vocab.v1';

export function forecastAssignment({ learnerId, selected, bank, papers, assignments, states, sources }) {
  const paperById = new Map(papers.map((p) => [p.paper_id, p]));
  const byKey = new Map(bank.map((c) => [c.card_key, c]));
  const old = new Map(states.map((c) => [c.card_key, c]));
  const activeSections = new Map(assignments.map((a) => [identity(a.paper_id, a.section_id), a]));
  const mapSources = new Set(sources.map((s) => identity(s.paper_id, s.section_id, s.card_key)));
  const examPapers = new Set(), textbookPapers = new Set();
  for (const paper of papers) {
    const cards = bank.filter((card) => card.paper_id === paper.paper_id);
    if (isTextbookReading(paper)) textbookPapers.add(paper.paper_id);
    else if (isReadingPaper(paper, cards)) examPapers.add(paper.paper_id);
  }
  const selectedKeys = new Set(), normalSections = new Set(), selectedLinks = new Set();
  const ranges = new Map(), issues = [], extras = [];
  const counts = { added: 0, existing: 0, restored: 0, deleted: 0 };
  function sectionInfo(card, id) {
    const paper = paperById.get(card.paper_id);
    const section = paper?.sections.find((s) => s.id === id);
    let title = section?.label || id;
    if (section && textbookPapers.has(card.paper_id)) title = textbookUnitCode(section.board) || textbookCard(card.data)?.unit || title;
    else if (section && examPapers.has(card.paper_id)) title = readingSectionName(section, card.data?.tags);
    return { paperId: card.paper_id, paper: paper?.name || card.paper_id, sectionId: id,
      title };
  }
  function record(card, section) {
    const info = sectionInfo(card, section), key = identity(info.paperId, info.title);
    if (!ranges.has(key)) ranges.set(key, { ...info, keys: new Set() });
    ranges.get(key).keys.add(card.card_key);
  }
  for (const item of selected) {
    const card = byKey.get(item.card_key);
    if (!card || card.paper_id !== item.paper_id || (!mapCard(card) && card.section_id !== item.section_id)) {
      issues.push(`词库已变化：${item.data?.w || item.card_key}，请重新选择。`);
      continue;
    }
    const refs = mapCard(card) ? [...new Set(Array.isArray(item.selected_sections) ? item.selected_sections : [])] : [card.section_id];
    if (!refs.length || (mapCard(card) && refs.some((s) => !mapSources.has(identity(card.paper_id, s, card.card_key))))) {
      issues.push(`MAP 出处已变化：${item.data?.w || item.card_key}，请按练习重新选择。`);
      continue;
    }
    for (const section of refs) {
      selectedLinks.add(identity(card.paper_id, section, card.card_key));
      if (!mapCard(card)) normalSections.add(identity(card.paper_id, section));
      record(card, section);
    }
    if (selectedKeys.has(card.card_key)) continue;
    selectedKeys.add(card.card_key);
    const progress = old.get(card.card_key);
    const already = progress && (mapCard(card)
      ? assignments.some((a) => a.paper_id === card.paper_id && a.card_keys?.includes(card.card_key))
      : activeSections.has(identity(card.paper_id, card.section_id)));
    counts[!progress ? 'added' : already ? 'existing' : 'restored']++;
    if (progress?.deleted) counts.deleted++;
  }
  for (const card of bank) {
    if (mapCard(card) || selectedKeys.has(card.card_key) || !old.has(card.card_key)) continue;
    const section = identity(card.paper_id, card.section_id);
    if (normalSections.has(section) && !activeSections.has(section)) {
      extras.push({ ...sectionInfo(card, card.section_id), key: card.card_key, word: card.data?.w || card.card_key,
        blocked: examPapers.has(card.paper_id) || textbookPapers.has(card.paper_id) });
    }
  }
  const touched = [...new Set([...selectedLinks].map((link) => identity(...JSON.parse(link).slice(0, 2))))];
  const previous = assignmentLinks({ bank, assignments, states, touched });
  const expectedLinks = [...new Set([...previous, ...selectedLinks,
    ...extras.map((c) => identity(c.paperId, c.sectionId, c.key))])].sort();
  const blocked = extras.some((card) => card.blocked);
  return { counts, issues, extras, blocked, total: selectedKeys.size, touched, expectedLinks,
    ranges: [...ranges.values()].map(({ keys, ...info }) => ({ ...info, count: keys.size })),
    signature: JSON.stringify({
      learnerId,
      selected: [...selectedLinks].sort(),
      states: [...selectedKeys].sort().map((key) => [key, old.has(key), !!old.get(key)?.deleted]),
      assignments: [...selectedLinks].sort().map((link) => {
        const [paper, section, card] = JSON.parse(link), active = activeSections.get(identity(paper, section));
        return [link, !!active && (!active.card_keys || active.card_keys.includes(card))];
      }),
      expectedLinks,
    }),
  };
}

export function checkAssignmentRecipient(learner) {
  if (learner?.kind !== 'yuedu' || (learner.status || 'active') !== 'active') throw new Error('只能给启用中的学生版学习者布置');
  if (learner.expires_at && !(Date.parse(learner.expires_at) > Date.now())) throw new Error('该学生的学习链接已过期，暂不能布置');
}

export async function prepareAssignment(api, id, selected, knownBank) {
  if (!selected.length) throw new Error('请先选择词卡');
  const learner = (await api.listLearners()).find((l) => l.id === id);
  checkAssignmentRecipient(learner);
  const ids = [...new Set(selected.map((c) => c.paper_id))];
  const [papers, bank, states] = await Promise.all([api.listPapers(), knownBank || api.getBankCards(ids), api.getCards(id)]);
  const mapIds = [...new Set(bank.filter(mapCard).map((c) => c.paper_id))];
  const [assignments, sources] = await Promise.all([api.listAssignments(id), api.getMapSources(mapIds)]);
  const report = forecastAssignment({ learnerId: id, selected, bank, papers, assignments, states, sources });
  checkAssignmentRecipient(learner);
  return { report, bank, states, sources, papers };
}

export function requireMatchingAssignment(report, expected) {
  if (report.issues.length) throw new Error(report.issues.join(' '));
  if (report.blocked) throw new Error(`原布置会额外恢复 ${report.extras.filter((c) => c.blocked).length} 张旧卡片，已停止布置。请重新预览恢复范围。`);
  if (expected && expected !== report.signature) throw new Error('布置范围已变化，请重新预览确认。');
}

// Same scope as anki_test_teaching_scope, restricted to the sections touched
// by this request. Paused and personally hidden cards retain their grants.
function assignmentLinks({ bank, assignments, states, touched }) {
  const sectionKeys = new Set(touched), hasState = new Set(states.map((row) => row.card_key));
  const byKey = new Map(bank.filter((row) => hasState.has(row.card_key)).map((row) => [row.card_key, row]));
  const normalBySection = new Map();
  for (const card of byKey.values()) {
    if (mapCard(card)) continue;
    const scope = identity(card.paper_id, card.section_id);
    if (!normalBySection.has(scope)) normalBySection.set(scope, []);
    normalBySection.get(scope).push(card.card_key);
  }
  const links = new Set();
  for (const grant of assignments) {
    const scope = identity(grant.paper_id, grant.section_id);
    if (!sectionKeys.has(scope)) continue;
    const mapKeys = (grant.card_keys || []).filter((key) => {
      const card = byKey.get(key);
      return card?.paper_id === grant.paper_id && mapCard(card);
    });
    for (const key of [...(normalBySection.get(scope) || []), ...mapKeys]) links.add(identity(grant.paper_id, grant.section_id, key));
  }
  return links;
}

export class AssignmentReadbackError extends Error {}

export async function reconcileAssignment(api, id, selected, report) {
  const ids = [...new Set(selected.map((c) => c.paper_id))];
  let bank, assignments, states;
  try {
    [bank, assignments, states] = await Promise.all([api.getBankCards(ids), api.listAssignments(id), api.getCards(id)]);
  } catch (cause) {
    throw new AssignmentReadbackError('写入已提交，但回读失败。请核对学生的已布置范围。', { cause });
  }
  const seen = assignmentLinks({ bank, assignments, states, touched: report.touched });
  const expected = new Set(report.expectedLinks);
  const added = [...seen].filter((link) => !expected.has(link)), missing = [...expected].filter((link) => !seen.has(link));
  if (!added.length && !missing.length) return;
  const uniqueWords = (links) => [...new Set(links.map((link) => JSON.parse(link)[2]))];
  const words = new Map(bank.map((c) => [c.card_key, c.data?.w || c.card_key]));
  const describe = (links) => uniqueWords(links).map((key) => words.get(key) || key).join('、');
  const actualCounts = [added.length && `多出 ${uniqueWords(added).length} 张（${describe(added)}）`,
    missing.length && `少了 ${uniqueWords(missing).length} 张（${describe(missing)}）`].filter(Boolean);
  throw new AssignmentReadbackError('写入已提交，回读与预览不符：' + actualCounts.join('；') + '。实际范围已回读，请查看该生的「已布置与进度」核对。');
}
