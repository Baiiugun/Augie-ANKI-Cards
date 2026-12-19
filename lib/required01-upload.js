import { unzipSync } from '../vendor/fflate.mjs';
import { alignExamImport } from './exam-import.js';
import { matches, mergeImport, verifyExamImportReadback } from './library-rules.js';
import { applyTeachingFieldEdits } from './teaching-card-data.js';
import { textbookCard, textbookImportTarget, textbookUnitCode } from './textbook-reading.js';

const book = '必修01';
const course = '高中英语';
const sourceType = '教材／书籍';
const approvedSize = 9559198;
const approvedSha = 'f0093f5c5c73bafb1e77097be6ba2206f051c0a3ede63d8b382c429d9b4581eb';

function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]));
}

function summarize(paper, cards) {
  const units = { u01: 0, welcome: 0, welcomeSupplement: 0, supplement: 0 };
  const board = new Map(paper.sections.map((section) => [section.id, section.board]));
  for (const card of cards) {
    const unit = textbookCard(card.data)?.unit || textbookUnitCode(board.get(card.section_id));
    const supplement = card.data.tags?.includes('补充');
    if (supplement) units.supplement++;
    if (unit === 'U01' && !supplement) units.u01++;
    if (unit === 'U00') units[supplement ? 'welcomeSupplement' : 'welcome']++;
  }
  return { ...units, total: cards.length };
}

async function prepare(plans, api) {
  if (plans.length !== 37 || plans.some((plan) => plan.paper.name !== book ||
      plan.paper.source?.textbookBook !== book || plan.paper.source.sourceType !== sourceType ||
      plan.paper.source.courses?.length !== 1 || plan.paper.source.courses[0] !== course ||
      !plan.file.startsWith('人教版高中英语-必修01__') ||
      plan.cards.some((card) => textbookCard(card.data)?.book !== book))) {
    throw new Error('本批卡包与必修01验收清单不一致。');
  }
  const papers = await api.listPapers();
  const target = textbookImportTarget(plans[0], papers);
  if (papers.some((paper) => paper.paper_id !== target && paper.bank === '阅读词' &&
      /^(?:人教版高中英语[\s-]*)?必修\s*0?1$/.test(paper.name.trim()))) {
    throw new Error('正式库有另一个必修01条目，请先核对对应 Deck。');
  }
  const existing = papers.find((paper) => paper.paper_id === target);
  const old = existing ? await api.getBankCards([target]) : [];
  const prior = new Map(old.map((card) => [card.card_key, card]));
  const cards = new Map(prior);
  const incoming = new Set();
  let paper = existing;
  for (const item of plans) {
    const aligned = await alignExamImport(structuredClone(item), paper, [...cards.values()]);
    for (const row of aligned.cards) {
      const edits = prior.get(row.card_key)?.data?.field_edits;
      if (edits && Object.keys(edits).length) row.data = applyTeachingFieldEdits(row.data, edits);
    }
    const merged = mergeImport(paper, [...cards.values()], aligned);
    paper = merged.paper;
    for (const row of merged.rows) {
      if (row.paper_id !== target) throw new Error('目标 Deck 发生变化。');
      cards.set(row.card_key, row);
      incoming.add(row.card_key);
    }
  }
  if (incoming.size !== 1172 || paper.paper_id !== target) throw new Error('入库清单的卡号数与试导不一致。');
  const allRows = [...incoming].map((key) => cards.get(key));
  const writeRows = allRows.filter((row) => {
    const previous = prior.get(row.card_key);
    return !previous || previous.section_id !== row.section_id || previous.ord !== row.ord || !sameData(previous.data, row.data);
  });
  const added = writeRows.filter((row) => !prior.has(row.card_key)).length;
  const changed = writeRows.length - added;
  const signature = JSON.stringify([target, existing?.source, existing?.sections,
    [...old].sort((a, b) => a.card_key.localeCompare(b.card_key))]);
  return { paper, allRows, writeRows, added, changed, signature, stats: summarize(paper, [...cards.values()]) };
}

async function readBatch(file) {
  const badFile = '请选择已验收的「必修01-高中英语教材-导入包.zip」。';
  if (file.size !== approvedSize) throw new Error(badFile);
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  if (Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') !== approvedSha) {
    throw new Error(badFile);
  }
  const files = unzipSync(new Uint8Array(bytes));
  const plans = JSON.parse(new TextDecoder().decode(files['payload.json']));
  const names = [...new Set(plans.flatMap((plan) => plan.media))];
  if (names.length !== 901 || names.some((name) => !files['media/' + name])) {
    throw new Error('导入包的读音文件与验收清单不一致。');
  }
  const media = names.map((name) => ({ name, blob: new Blob([files['media/' + name]], { type: 'audio/mpeg' }) }));
  return { plans, media };
}

function showPreview(preview) {
  const { total, u01, welcome, welcomeSupplement } = preview.stats;
  return `高中英语 → 教材／书籍 → 必修01\n新增 ${preview.added} 张，更新 ${preview.changed} 张，导入后共 ${total} 张。\nU01 有 ${u01} 张普通卡。U00 有 ${welcome} 张普通卡和 ${welcomeSupplement} 张补充卡。`;
}

export function mountRequired01Upload(root, { api, onImported, onViewBook }) {
  root.innerHTML = `<section class="card">
    <h2>必修01批量导入</h2>
    <p>高中英语 → 教材／书籍。已核对 37 份卡包，共 1,172 张卡，含 22 张补充卡。</p>
    <p><label>选择必修01导入包 <input id="required01-file" type="file" accept=".zip,application/zip"></label></p>
    <div id="required01-status" role="status" aria-live="polite" style="white-space:pre-wrap"></div>
    <p><button type="button" class="pri" id="required01-confirm" hidden>确认导入必修01</button>
       <button type="button" class="pri" id="required01-view" hidden>在高中英语教材里查看</button></p>
  </section>`;
  const file = root.querySelector('#required01-file');
  const status = root.querySelector('#required01-status');
  const confirm = root.querySelector('#required01-confirm');
  const view = root.querySelector('#required01-view');
  let batch, preview, verified;

  function show(message, error = false) {
    status.textContent = message;
    status.classList.toggle('err', error);
  }

  file.addEventListener('change', async () => {
    confirm.hidden = view.hidden = true;
    batch = preview = verified = null;
    const selection = file.files[0];
    if (!selection) return show('');
    file.disabled = true;
    show('正在校验导入包和正式词库…');
    try {
      batch = await readBatch(selection);
      preview = await prepare(batch.plans, api);
      show(showPreview(preview));
      confirm.hidden = false;
    } catch (err) {
      show(err.message, true);
    } finally {
      file.disabled = false;
    }
  });

  confirm.addEventListener('click', async () => {
    if (!preview || confirm.disabled) return;
    confirm.disabled = file.disabled = true;
    show('正在核对正式词库…');
    const keepPage = (event) => event.preventDefault();
    addEventListener('beforeunload', keepPage);
    try {
      const fresh = await prepare(batch.plans, api);
      if (fresh.signature !== preview.signature) {
        preview = fresh;
        return show('正式词库有变化，请核对新的范围。\n' + showPreview(fresh));
      }
      await api.importPrepared({ paper: fresh.paper, rows: fresh.writeRows, preserveMedia: true }, batch.media, show);
      const [papers, cards] = await Promise.all([api.listPapers(), api.getBankCards([fresh.paper.paper_id])]);
      const paper = papers.find((item) => item.paper_id === fresh.paper.paper_id);
      verifyExamImportReadback({ paper: fresh.paper, rows: fresh.allRows }, paper, cards);
      const applied = summarize(paper, fresh.allRows);
      if (!matches(paper, paper.sections[0], { course, sourceType, query: book }) ||
          applied.total !== 1172 || applied.u01 !== 202 || applied.welcomeSupplement !== 22) {
        throw new Error('必修01正式回读的分类或卡数与验收清单不一致。');
      }
      verified = paper;
      preview = null;
      confirm.hidden = true;
      show('必修01已入正式词库并通过回读。\n' + showPreview({ ...fresh, stats: summarize(paper, cards) }));
      await onImported?.(papers);
      view.hidden = false;
    } catch (err) {
      show(err.message, true);
    } finally {
      removeEventListener('beforeunload', keepPage);
      confirm.disabled = file.disabled = false;
    }
  });

  view.addEventListener('click', () => { if (verified) onViewBook?.(verified); });
}
