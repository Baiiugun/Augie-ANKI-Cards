import { verifyImportCards } from './card-presentation.js';
// 阅读词（高中试卷词库）：学生页、老师页和云端的通话。卡片内容存在 Supabase（10 号 SQL），不在 GitHub。
// 学生只调函数（凭学习码，只拿到布置给自己的词）；老师用登录令牌走表（RLS is_teacher()）+ 布置函数。
// 另有离线演示（?mock=1）：两页共用浏览器里的假数据（localStorage yuedu_mock_v1），不联网。
// 演示词库默认是几个自编的示例词；本机测试时加 &bank=local 会改读 /_yuedu/bank.json（本机测试服务器提供，不进 GitHub）。
import { SUPABASE_URL, ANON_KEY } from './config.js';
import { dayNumber } from './anki-sched.js';
import { mergeImport, verifyExamImportReadback } from './library-rules.js';
import { textbookImportTarget } from './textbook-reading.js';
import { examImportTarget, alignExamImport } from './exam-import.js';
import { MAP_SCHEMA, mapPreview, mapImport } from './map-api.js';
import { MANAGEMENT_SCHEMA, getManagedTeachingState, studentManagementActions, teacherManagementActions } from './teaching-management-api.js';
import { applyTeachingFieldEdits } from './teaching-card-data.js';
import { mockManagementState, mockManage, mockStudentManagement, mockTeacherManagement } from './teaching-management-mock.js';

// ---------- 学生 ----------
async function rpc(name, body, token) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + (token || ANON_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = ''; try { msg = (await res.json()).message || ''; } catch (e) { /* 忽略 */ }
    const err = new Error(msg || ('HTTP ' + res.status)); err.status = res.status; throw err;
  }
  const t = await res.text(); return t ? JSON.parse(t) : null;
}
const pick = (c) => ({ type: c.type, queue: c.queue, due: c.due, ivl: c.ivl, factor: c.factor, reps: c.reps, lapses: c.lapses, lft: c.lft });
export const stateOf = pick;
// 函数返回的一行：[card_key, paper_id, section_id, ord, data, type, queue, due, ivl, factor, reps, lapses, lft, suspended]
const rowToCard = (r) => ({ key: r[0], paper: r[1], sec: r[2], ord: r[3], d: applyTeachingFieldEdits(r[4] || {}), type: r[5], queue: r[6], due: Number(r[7]), ivl: r[8], factor: r[9], reps: r[10], lapses: r[11], lft: r[12], suspended: !!r[13], flag: r[14] || 0, deleted: !!r[15] });
const toState = (r) => ({ managed: r.management_schema === MANAGEMENT_SCHEMA, review: r.review || [], learner: r.learner, nowMs: r.now_ms, today: r.today, todayLog: r.today_log || [], papers: r.papers || [], cards: (r.cards || []).map(rowToCard) });

export function createStudentApi(code) {
  return {
    getState: async () => toState(await getManagedTeachingState(code)),
    answer: (key, state, log) => rpc('anki_test_student_answer', { p_code: code, p_card_key: key, p_state: pick(state), p_log: log }),
    undo: (key, prev, uid) => rpc('anki_test_student_undo', { p_code: code, p_card_key: key, p_prev: pick(prev), p_uid: uid }),
    ...studentManagementActions(code),
  };
}

import { checkAssignmentRecipient, forecastAssignment, prepareAssignment, reconcileAssignment, requireMatchingAssignment } from './teaching-assignment.js';
import { isReadingPaper } from './reading-paper.js';

// ---------- 老师 ----------
async function call(token, method, path, body, extra = {}) {
  const res = await fetch(SUPABASE_URL + path, { method, headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + (token || ANON_KEY), 'Content-Type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) { let m = ''; try { m = (await res.json()).message; } catch (e) { /* 忽略 */ } const err = new Error(m || ('HTTP ' + res.status)); err.status = res.status; throw err; }
  const t = await res.text(); return t ? JSON.parse(t) : null;
}
async function getAll(token, path) {   // PostgREST 一次最多 1000 行，分页取
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = await call(token, 'GET', path, undefined, { Range: `${from}-${from + 999}`, 'Range-Unit': 'items' });
    out.push(...rows); if (rows.length < 1000) break;
  }
  return out;
}

async function importTeachingMedia(token, media, onProgress, preserveExisting) {
  const storage = `${SUPABASE_URL}/storage/v1/object/`;
  async function upload({ name, blob }) {
    if (preserveExisting && !/^[a-f0-9]+\.[a-z0-9]+$/.test(name)) throw new Error('读音文件名与验收包不符。');
    const path = 'anki-test-media/yuedu/' + name;
    const response = await fetch(storage + path, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + token,
        'Content-Type': blob.type || 'audio/mpeg', 'x-upsert': preserveExisting ? 'false' : 'true' },
      body: blob,
    });
    if (response.ok) return;
    const error = preserveExisting ? await response.json().catch(() => ({})) : {};
    if (!preserveExisting || (response.status !== 409 && String(error.statusCode) !== '409' && error.error !== 'Duplicate')) {
      throw new Error(`读音上传失败（${response.status}），可以重新导入重试`);
    }
    const existing = await fetch(storage + 'public/' + path, { cache: 'no-store' });
    if (!existing.ok) throw new Error('已有读音读取失败（' + existing.status + '）。');
    const checksum = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', await data.arrayBuffer()));
    const [stored, expected] = await Promise.all([checksum(existing), checksum(blob)]);
    if (stored.some((byte, i) => byte !== expected[i])) throw new Error('已有同名读音的内容与导入包不一致。');
  }
  if (!preserveExisting) {
    for (let i = 0; i < media.length; i++) {
      onProgress(`上传读音 ${i + 1}/${media.length}`);
      await upload(media[i]);
    }
    return;
  }
  let next = 0, done = 0, error;
  if (media.length) onProgress(`上传读音 0/${media.length}`);
  async function worker() {
    while (!error && next < media.length) {
      try {
        await upload(media[next++]);
        if (++done % 20 === 0 || done === media.length) onProgress(`上传读音 ${done}/${media.length}`);
      } catch (err) { error ||= err; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, media.length) }, worker));
  if (error) throw error;
}

export function createTeacherApi(token) {
  // UNIFIED-TEACHING-LIBRARY-V1: all teaching materials share one teacher page.
  let papersLoaded = false; const mapPaperIds = new Set();
  const api = {
    ...teacherManagementActions(token, toState),
    listLearners: () => getAll(token, '/rest/v1/anki_test_learners?select=*&order=created_at'),
    // 教学学生默认开放 Augie 卡片管理；老师可在学习管理中单独关闭。
    addLearner: (name, code) => call(token, 'POST', '/rest/v1/anki_test_learners', { name, code, kind: 'yuedu', self_manage: true }, { Prefer: 'return=minimal' }),
    updateLearner: (id, patch) => call(token, 'PATCH', `/rest/v1/anki_test_learners?id=eq.${id}`, patch, { Prefer: 'return=minimal' }),
    // 有没有答题记录（有的学生只能“停用”，不能“删除”）
    hasRecords: async (id) => (await call(token, 'GET', `/rest/v1/anki_test_revlog?learner_id=eq.${id}&select=uid&limit=1`)).length > 0,
    // 永久删除学生（数据库连带删掉进度、答题记录、布置）。页面只对“没有答题记录”的学生开放
    async deleteLearner(id) { const rows = await call(token, 'DELETE', `/rest/v1/anki_test_learners?id=eq.${id}`, undefined, { Prefer: 'return=representation' }); return rows.length; },
    async listPapers() {
      const papers = await getAll(token, '/rest/v1/anki_test_bank_papers?select=paper_id,bank,name,sort,sections,source,updated_at&order=sort,name');
      mapPaperIds.clear(); papers.filter((p) => p.source?.map_schema === MAP_SCHEMA).forEach((p) => mapPaperIds.add(p.paper_id)); papersLoaded = true; return papers;
    },
    async listAssignments(id) {
      const rows = await getAll(token, '/rest/v1/anki_test_assignments?select=learner_id,paper_id,section_id,assigned_at' + (id ? '&learner_id=eq.' + id : ''));
      if (!papersLoaded && rows.length) await api.listPapers();
      if (!rows.some((r) => mapPaperIds.has(r.paper_id))) return rows;
      const links = await getAll(token, '/rest/v1/anki_test_map_assignment_words?select=learner_id,paper_id,section_id,card_key' + (id ? '&learner_id=eq.' + id : ''));
      return rows.map((r) => mapPaperIds.has(r.paper_id) ? { ...r, card_keys: links.filter((x) => x.learner_id === r.learner_id && x.paper_id === r.paper_id && x.section_id === r.section_id).map((x) => x.card_key) } : r);
    },
    assign: (id, paper, secs) => rpc('anki_test_teacher_assign', { p_learner: id, p_paper: paper, p_sections: secs }, token),
    async unassign(id, paper, secs) {
      if (!papersLoaded) await api.listPapers();
      return rpc(mapPaperIds.has(paper) ? 'anki_test_map_unassign' : 'anki_test_teacher_unassign', { p_learner: id, p_paper: paper, p_sections: secs }, token);
    },
    getCards: (id) => getAll(token, `/rest/v1/anki_test_card_state?learner_id=eq.${id}&card_key=like.yd:*&select=card_key,type,queue,due,ivl,factor,reps,lapses,lft,suspended,flag,deleted,updated_at`),
    getBankCards: (paperIds) => (paperIds.length ? getAll(token, `/rest/v1/anki_test_bank_cards?paper_id=in.(${paperIds.map(encodeURIComponent).join(',')})&select=card_key,paper_id,section_id,ord,data&order=ord`) : Promise.resolve([])),
    getMapSources: (ids) => ids.length ? getAll(token, '/rest/v1/anki_test_map_word_sources?paper_id=in.(' + ids.map(encodeURIComponent).join(',') + ')&select=paper_id,section_id,card_key') : Promise.resolve([]),
    async getLibraryCards(ids) {
      const rows = await api.getBankCards(ids), mapIds = [...new Set(rows.filter((c) => c.data?.map_schema === MAP_SCHEMA).map((c) => c.paper_id))];
      if (!mapIds.length) return rows;
      const sources = await api.getMapSources(mapIds);
      return rows.map((c) => c.data?.map_schema === MAP_SCHEMA ? { ...c, source_sections: [...new Set(sources.filter((s) => s.paper_id === c.paper_id && s.card_key === c.card_key).map((s) => s.section_id))] } : c);
    },
    async getBankCardsByKeys(keys) {
      const ids = [...new Set(keys)], rows = [];
      for (let i = 0; i < ids.length; i += 100) rows.push(...await getAll(token, `/rest/v1/anki_test_bank_cards?card_key=in.(${ids.slice(i, i + 100).map(encodeURIComponent).join(',')})&select=card_key,paper_id,section_id,ord,data&order=ord`));
      return rows;
    },
    async setSuspended(id, keys, flag) {
      for (let i = 0; i < keys.length; i += 100) await call(token, 'PATCH', `/rest/v1/anki_test_card_state?learner_id=eq.${id}&card_key=in.(${keys.slice(i, i + 100).join(',')})`, { suspended: !!flag, updated_at: new Date().toISOString() }, { Prefer: 'return=minimal' });
      return keys.length;
    },
    dailyStats: (id, days = 14) => call(token, 'POST', '/rest/v1/rpc/anki_test_teacher_daily_stats', { p_learner: id, p_days: days }),
    saveMetadata: (paper, source) => call(token, 'PATCH', `/rest/v1/anki_test_bank_papers?paper_id=eq.${encodeURIComponent(paper)}`, { source, updated_at: new Date().toISOString() }, { Prefer: 'return=minimal' }),
    async previewImport(plan, targetId, targetSectionId) {
      verifyImportCards(plan.cards);
      if (plan.paper.source?.map_schema === MAP_SCHEMA) return mapPreview(token, api, plan, targetId, targetSectionId);
      const papers = await api.listPapers();
      const exam = plan.paper.source?.examPaper === true;
      const textbook = !!plan.paper.source?.textbookBook;
      const identity = exam ? examImportTarget(plan, papers, targetId) : textbook ? textbookImportTarget(plan, papers, targetId) : targetId || plan.paper.paper_id;
      const existing = papers.find((p) => p.paper_id === identity);
      const old = existing ? await api.getBankCards([existing.paper_id]) : [];
      if (exam || textbook) return mergeImport(existing, old, await alignExamImport(plan, existing, old, targetSectionId));
      if (existing) {
        plan = structuredClone(plan); plan.paper.paper_id = existing.paper_id;
        const guids = new Map(old.filter((c) => c.data.guid).map((c) => [c.data.guid, c]));
        for (const c of plan.cards) {
          const prev = guids.get(c.data.guid);
          if (prev) { c.card_key = prev.card_key; c.section_id = prev.section_id; }
        }
        // An explicit legacy target may have older section IDs. Reuse a matching label only.
        const incoming = plan.paper.sections[0];
        if (targetSectionId && !existing.sections.some((s) => s.id === targetSectionId)) throw new Error('选定的篇章已变化，请重新校验');
        const previous = existing.sections.find((s) => s.id === incoming.id || s.label === incoming.label || s.board === incoming.board && s.piece === incoming.piece);
        const reused = new Set(plan.cards.filter((c) => guids.has(c.data.guid)).map((c) => c.section_id));
        if (reused.size > 1) throw new Error('此包跨越多个已有篇章，请按篇章分别导入');
        const sid = targetSectionId || previous?.id || [...reused][0] || incoming.id;
        if (reused.size && !reused.has(sid)) throw new Error('选定篇章与原有词卡的来源不一致，不会移动已有卡片');
        plan.paper.sections[0].id = sid; plan.cards.forEach((c) => { c.section_id = sid; });
      }
      return mergeImport(existing, old, plan);
    },
    async importPrepared(preview, media, onProgress = () => {}) {
      verifyImportCards(preview.rows);
      if (preview.map) return mapImport(token, preview, media, onProgress);
      await importTeachingMedia(token, media, onProgress, preview.preserveMedia === true);
      const { paper, rows } = preview, now = new Date().toISOString();
      // Upserts only. No student progress or assignment table is touched during import.
      await call(token, 'POST', '/rest/v1/anki_test_bank_papers?on_conflict=paper_id', { ...paper, updated_at: now }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      for (let i = 0; i < rows.length; i += 100) {
        onProgress(`保存词卡 ${Math.min(rows.length, i + 100)}/${rows.length}`);
        await call(token, 'POST', '/rest/v1/anki_test_bank_cards?on_conflict=card_key', rows.slice(i, i + 100).map((c) => ({ ...c, updated_at: now })), { Prefer: 'resolution=merge-duplicates,return=minimal' });
      }
      if (paper.source?.examPaper || paper.source?.textbookBook) {
        const [papers, cards] = await Promise.all([api.listPapers(), api.getBankCards([paper.paper_id])]);
        verifyExamImportReadback(preview, papers.find((item) => item.paper_id === paper.paper_id), cards);
      }
    },
    async previewAssignment(id, selected) {
      return (await prepareAssignment(api, id, selected)).report;
    },
    async assignSelection(id, selected, expected) {
      if (!selected.length) throw new Error('请先选择词卡');
      let prepared, bank;
      if (expected) {
        prepared = await prepareAssignment(api, id, selected);
      } else {
        checkAssignmentRecipient((await api.listLearners()).find((l) => l.id === id));
        bank = await api.getBankCards([...new Set(selected.map((c) => c.paper_id))]);
        if (bank.some((c) => isReadingPaper({ paper_id: c.paper_id, bank: '阅读词' }, [c]) ||
            c.data?.textbook?.book === '必修01')) {
          prepared = await prepareAssignment(api, id, selected, bank);
        }
      }
      if (prepared) requireMatchingAssignment(prepared.report, expected);
      const allowed = new Map((prepared?.bank || bank).map((c) => [c.card_key, c]));
      if (selected.some((c) => !allowed.has(c.card_key) || allowed.get(c.card_key).paper_id !== c.paper_id)) throw new Error('词库已变化，请重新选择');
      const mapRows = selected.filter((c) => allowed.get(c.card_key).data?.map_schema === MAP_SCHEMA);
      const normalRows = selected.filter((c) => allowed.get(c.card_key).data?.map_schema !== MAP_SCHEMA);
      const mapGroups = new Map(), sources = prepared?.sources || await api.getMapSources([...new Set(mapRows.map((c) => c.paper_id))]);
      const sourceKeys = new Set(sources.map((s) => s.paper_id + '|' + s.section_id + '|' + s.card_key));
      for (const c of mapRows) {
        if (!Array.isArray(c.selected_sections) || !c.selected_sections.length) throw new Error('请按MAP练习重新选词，缺少Quiz出处');
        const group = mapGroups.get(c.paper_id) || new Map();
        for (const section_id of new Set(c.selected_sections)) {
          if (!sourceKeys.has(c.paper_id + '|' + section_id + '|' + c.card_key)) throw new Error('MAP出处已变化，请重新选词');
          group.set(section_id + '|' + c.card_key, { section_id, card_key: c.card_key });
        }
        mapGroups.set(c.paper_id, group);
      }
      const old = prepared?.states || await api.getCards(id), keys = new Set(old.map((c) => c.card_key));
      const addedCount = new Set(selected.filter((c) => !keys.has(c.card_key)).map((c) => c.card_key)).size;
      try {
        for (const [paper, links] of mapGroups) await rpc('anki_test_map_assign', { p_learner: id, p_paper: paper, p_selection: [...links.values()] }, token);
        if (normalRows.length) {
          const current = mapGroups.size ? await api.getCards(id) : old;
          let base = current.reduce((max, c) => c.queue === 0 ? Math.max(max, c.due) : max, -1);
          const added = [...new Set(normalRows.map((c) => c.card_key))].filter((k) => !keys.has(k)).map((k) => ({ learner_id: id, card_key: k, type: 0, queue: 0, due: ++base, ivl: 0, factor: 0, reps: 0, lapses: 0, lft: 0, suspended: false }));
          for (let i = 0; i < added.length; i += 100) await call(token, 'POST', '/rest/v1/anki_test_card_state?on_conflict=learner_id,card_key', added.slice(i, i + 100), { Prefer: 'resolution=ignore-duplicates,return=minimal' });
          const pairs = new Map(normalRows.map((c) => { const b = allowed.get(c.card_key); return [b.paper_id + '|' + b.section_id, { learner_id: id, paper_id: b.paper_id, section_id: b.section_id }]; }));
          if (prepared && prepared.papers.some((p) => isReadingPaper(p, normalRows.filter((c) => c.paper_id === p.paper_id)))) {
            // Preparing card states and opening legacy sections are separate REST writes.
            // Recheck dormant cards just before opening the sections.
            const [assignments, states] = await Promise.all([api.listAssignments(id), api.getCards(id)]);
            requireMatchingAssignment(forecastAssignment({ learnerId: id, selected, ...prepared, assignments, states }));
          }
          await call(token, 'POST', '/rest/v1/anki_test_assignments?on_conflict=learner_id,paper_id,section_id', [...pairs.values()], { Prefer: 'resolution=ignore-duplicates,return=minimal' });
        }
      } catch (err) {
        throw new Error('布置可能已处理部分批次，请重新打开预览核对后再重试。' + err.message);
      }
      if (prepared) await reconcileAssignment(api, id, selected, prepared.report);
      return addedCount;
    },
  };
  return api;
}

// ======================================================================================
// 离线演示（?mock=1）
const MKEY = 'yuedu_mock_v1';
const SAMPLE = (() => {   // 自编的示例词（不是任何试卷的原文）
  const P = 'mock-paper-1';
  const secs = [
    { id: 'mockA-B1p', label: '阅读A篇', board: '阅读', piece: 'A篇', level: 'B1+', sort: 0 },
    { id: 'mockB-B1p', label: '阅读B篇', board: '阅读', piece: 'B篇', level: 'B1+', sort: 1 },
    { id: 'mockQ-B1p', label: '七选五', board: '七选五', piece: '', level: 'B1+', sort: 4 },
  ];
  const W = [
    ['mockA-B1p', 'habit', 'n.', 'ˈhæbɪt', '习惯', 'B1', 'Reading every night is a good <b>habit</b>.', '每晚读书是个好<b>习惯</b>。'],
    ['mockA-B1p', 'improve', 'v.', 'ɪmˈpruːv', '提高', 'B1', 'Practice will <b>improve</b> your English.', '练习会<b>提高</b>你的英语。'],
    ['mockA-B1p', 'take part in', 'phr. v.', 'teɪk pɑːt ɪn', '参加', 'B1', 'She will <b>take part in</b> the race.', '她将<b>参加</b>比赛。'],
    ['mockA-B1p', 'confident', 'adj.', 'ˈkɒnfɪdənt', '自信的', 'B1', 'He felt <b>confident</b> before the test.', '考试前他感到很<b>自信</b>。'],
    ['mockB-B1p', 'protect', 'v.', 'prəˈtekt', '保护', 'B1', 'We must <b>protect</b> the forest.', '我们必须<b>保护</b>森林。'],
    ['mockB-B1p', 'species', 'n.', 'ˈspiːʃiːz', '物种', 'B2', 'Many <b>species</b> live in the river.', '许多<b>物种</b>生活在这条河里。'],
    ['mockB-B1p', 'reduce', 'v.', 'rɪˈdjuːs', '减少', 'B1', 'We should <b>reduce</b> waste.', '我们应该<b>减少</b>浪费。'],
    ['mockQ-B1p', 'in other words', 'phr.', 'ɪn ˈʌðə wɜːdz', '换句话说', 'B1', '<b>In other words</b>, practice makes perfect.', '<b>换句话说</b>，熟能生巧。'],
    ['mockQ-B1p', 'therefore', 'adv.', 'ˈðeəfɔː', '因此', 'B1', 'It rained; <b>therefore</b>, we stayed home.', '下雨了，<b>因此</b>我们待在家里。'],
  ];
  const cnt = {}; W.forEach((w) => { cnt[w[0]] = (cnt[w[0]] || 0) + 1; });
  return {
    papers: [{ paper_id: P, bank: '阅读词', name: '示例试卷（离线演示）', sort: 0, sections: secs.map((s) => ({ ...s, count: cnt[s.id] || 0 })), source: { pack: '离线演示' } }],
    bank: W.map((w, i) => ({ card_key: 'yd:mock' + String(i).padStart(4, '0'), paper_id: P, section_id: w[0], ord: secs.find((s) => s.id === w[0]).sort * 1000 + i, data: { w: w[1], pos: w[2], ipa: w[3], mean: w[4], cefr: w[5], en: w[6], cn: w[7], audio: '' } })),
  };
})();
async function loadBank() {
  if (new URLSearchParams(location.search).get('bank') === 'local') {
    const plan = await (await fetch('/_yuedu/bank.json')).json();   // import-work/yuedu/<试卷>.json（本机测试服务器提供）
    return { papers: [plan.paper], bank: plan.cards.map((c) => ({ ...c, paper_id: plan.paper.paper_id })), local: true };
  }
  return SAMPLE;
}
async function mockStore() {
  let st = null;
  try { st = JSON.parse(localStorage.getItem(MKEY)); } catch (e) { /* 忽略 */ }
  const bank = await loadBank();
  if (!st || st.bankName !== bank.papers[0].name) {
    st = { bankName: bank.papers[0].name, learners: [
      { id: 'mock-augie', name: 'Augie', code: 'AUGIEAUGIEAUGIE2', kind: 'anki', new_per_day: 20, rev_per_day: 200, created_at: '2026-10-09T00:00:00Z', last_active: null },
      { id: 'mock-yd-1', name: '示例学生', code: 'MOCKMOCKMOCKMOCK', kind: 'yuedu', new_per_day: 20, rev_per_day: 200, created_at: new Date().toISOString(), last_active: null },
    ], assignments: [], state: {}, revlog: [] };
  }
  st.papers ||= structuredClone(bank.papers);
  const seedCards = bank.local && new Map(bank.bank.map((card) => [card.card_key, JSON.stringify(card)]));
  if (bank.local) {
    const cards = new Map(structuredClone(bank.bank).map((card) => [card.card_key, card]));
    for (const card of st.bank || []) cards.set(card.card_key, card);
    st.bank = [...cards.values()];
  } else st.bank ||= structuredClone(bank.bank);
  st.save = () => {
    const { save, ...rest } = st;
    // The local fixture can exceed localStorage's quota. Store edits and imported cards; reload the seed.
    if (seedCards) rest.bank = st.bank.filter((card) => seedCards.get(card.card_key) !== JSON.stringify(card));
    localStorage.setItem(MKEY, JSON.stringify(rest));
  };
  return st;
}
export function resetMock() { try { localStorage.removeItem(MKEY); } catch (e) { /* 忽略 */ } }
const bankMap = (st) => new Map(st.bank.map((b) => [b.card_key, b]));
const assigned = (st, lid) => st.assignments.filter((a) => a.learner_id === lid);

export async function createMockStudentApi(code) {
  const st = await mockStore();
  const me = () => st.learners.find((l) => l.code === code);
  const states = () => (st.state[me().id] ||= {});
  return {
    ...mockStudentManagement(st, () => me()?.id),
    async getState() {
      const l = me(); if (!l || (l.status && l.status !== 'active')) throw new Error('invalid code');
      if (l.kind !== 'yuedu') throw new Error('not yuedu learner');
      l.last_active = new Date().toISOString(); st.save();
      return toState(mockManagementState(st, l.id));
    },
    async answer(key, state, log) { const c = states()[key]; if (!c || c.suspended || c.deleted) { const e = new Error('card not found or suspended'); e.status = 400; throw e; } Object.assign(c, pick(state)); if (!st.revlog.some((r) => r.uid === log.uid)) st.revlog.push({ ...log, learner_id: me().id, card_key: key }); st.save(); },
    async undo(key, prev, uid) { const c = states()[key]; if (c && !c.suspended && !c.deleted) Object.assign(c, pick(prev)); st.revlog = st.revlog.filter((r) => r.uid !== uid); st.save(); },
    async setSuspended(keys, flag) { return mockManage(st, me().id, 'suspend', keys, { value: !!flag }); },
    reset: resetMock,
  };
}

export async function createMockTeacherApi() {
  const st = await mockStore();
  const states = (id) => (st.state[id] ||= {});
  const api = {
    ...mockTeacherManagement(st, toState),
    async listLearners() { return st.learners.map((l) => ({ ...l })); },
    async addLearner(name, code) { st.learners.push({ id: 'mock-' + Date.now().toString(36), name, code, kind: 'yuedu', self_manage: true, new_per_day: 20, rev_per_day: 200, created_at: new Date().toISOString(), last_active: null }); st.save(); },
    async updateLearner(id, patch) { Object.assign(st.learners.find((l) => l.id === id), patch); st.save(); },
    async hasRecords(id) { return st.revlog.some((r) => r.learner_id === id); },
    async deleteLearner(id) {
      const n = st.learners.length; st.learners = st.learners.filter((l) => l.id !== id);
      delete st.state[id]; st.revlog = st.revlog.filter((r) => r.learner_id !== id); st.assignments = st.assignments.filter((a) => a.learner_id !== id);
      st.save(); return n - st.learners.length;
    },
    async listPapers() { return JSON.parse(JSON.stringify(st.papers)); },
    async listAssignments(id) { return st.assignments.filter((a) => !id || a.learner_id === id).map((a) => ({ ...a })); },
    async assign(id, paper, secs) {
      const p = st.papers.find((x) => x.paper_id === paper);
      for (const s of secs) if (p.sections.some((x) => x.id === s) && !st.assignments.some((a) => a.learner_id === id && a.paper_id === paper && a.section_id === s)) st.assignments.push({ learner_id: id, paper_id: paper, section_id: s, assigned_at: new Date().toISOString() });
      const ss = states(id); let base = Math.max(-1, ...Object.entries(ss).filter(([, c]) => c.queue === 0).map(([, c]) => c.due)), n = 0;
      for (const b of st.bank.filter((x) => x.paper_id === paper && secs.includes(x.section_id)).sort((a, b2) => a.ord - b2.ord)) if (!ss[b.card_key]) { ss[b.card_key] = { type: 0, queue: 0, due: ++base, ivl: 0, factor: 0, reps: 0, lapses: 0, lft: 0, suspended: false, updated_at: new Date().toISOString() }; n++; }
      st.save(); return n;
    },
    async unassign(id, paper, secs) { const before = st.assignments.length; st.assignments = st.assignments.filter((a) => !(a.learner_id === id && a.paper_id === paper && secs.includes(a.section_id))); st.save(); return before - st.assignments.length; },
    async getCards(id) { return Object.entries(states(id)).map(([k, c]) => ({ card_key: k, type: c.type, queue: c.queue, due: c.due, ivl: c.ivl, reps: c.reps, lapses: c.lapses, suspended: c.suspended, flag: c.flag || 0, deleted: !!c.deleted, updated_at: c.updated_at || null })); },
    async getBankCards(paperIds) { return st.bank.filter((b) => paperIds.includes(b.paper_id)).map((b) => ({ ...b })); },
    async getBankCardsByKeys(keys) { const ids = new Set(keys); return st.bank.filter((b) => ids.has(b.card_key)).map((b) => ({ ...b })); },
    async setSuspended(id, keys, flag) { for (const k of keys) { const c = states(id)[k]; if (c) { c.suspended = !!flag; c.updated_at = new Date().toISOString(); } } st.save(); return keys.length; },
    async dailyStats(id) {
      const by = {};
      for (const r of st.revlog.filter((x) => x.learner_id === id)) { const d = dayNumber(r.ts); const b = (by[d] ??= { day_no: d, n: new Set(), v: new Set(), answers: 0 }); (r.prev_type === 0 ? b.n : b.v).add(r.card_key); b.answers++; }
      return Object.values(by).sort((a, b) => b.day_no - a.day_no).map((b) => ({ day_no: b.day_no, day_date: new Date((1716148800 + b.day_no * 86400) * 1000 + 8 * 3600000).toISOString().slice(0, 10), new_cards: b.n.size, review_cards: b.v.size, answers: b.answers, from_import: false }));
    },
    async saveMetadata(id, source) { st.papers.find((p) => p.paper_id === id).source = structuredClone(source); st.save(); },
    async previewImport(plan, targetId, targetSectionId) {
      const exam = plan.paper.source?.examPaper === true;
      const textbook = !!plan.paper.source?.textbookBook;
      const identity = exam ? examImportTarget(plan, st.papers, targetId) : textbook ? textbookImportTarget(plan, st.papers, targetId) : targetId || plan.paper.paper_id;
      const p = st.papers.find((x) => x.paper_id === identity);
      if (exam || textbook) {
        const old = st.bank.filter((card) => card.paper_id === p?.paper_id);
        return mergeImport(p, old, await alignExamImport(plan, p, old, targetSectionId));
      }
      if (p) plan.paper.paper_id = p.paper_id;
      return mergeImport(p, st.bank.filter((b) => b.paper_id === p?.paper_id), structuredClone(plan));
    },
    async importPrepared(preview) {
      st.papers = st.papers.filter((p) => p.paper_id !== preview.paper.paper_id).concat(structuredClone(preview.paper));
      const incoming = new Map(preview.rows.map((c) => [c.card_key, c]));
      st.bank = st.bank.filter((c) => !incoming.has(c.card_key)).concat(structuredClone(preview.rows)); st.save();
    },
    async getMapSources(ids) {
      return [
        ...(st.mapSources || []),
        ...st.bank.filter((c) => c.data?.map_schema === MAP_SCHEMA).flatMap((c) =>
          (c.source_sections || c.data.source_sections || []).map((section_id) => ({ card_key: c.card_key, paper_id: c.paper_id, section_id }))),
      ].filter((s) => ids.includes(s.paper_id));
    },
    async getLibraryCards(ids) {
      const [rows, sources] = await Promise.all([api.getBankCards(ids), api.getMapSources(ids)]);
      return rows.map((c) => c.data?.map_schema === MAP_SCHEMA ? { ...c, source_sections: [...new Set(sources.filter((s) => s.paper_id === c.paper_id && s.card_key === c.card_key).map((s) => s.section_id))] } : c);
    },
    async previewAssignment(id, selected) {
      return (await prepareAssignment(api, id, selected)).report;
    },
    async assignSelection(id, selected, expected) {
      const prepared = await prepareAssignment(api, id, selected);
      requireMatchingAssignment(prepared.report, expected);
      const bank = new Map(prepared.bank.map((c) => [c.card_key, c]));
      const ss = states(id);
      let base = Object.values(ss).reduce((max, c) => c.queue === 0 ? Math.max(max, c.due) : max, -1), n = 0;
      for (const row of selected) {
        const card = bank.get(row.card_key), isMap = card.data?.map_schema === MAP_SCHEMA;
        for (const section_id of isMap ? new Set(row.selected_sections) : [card.section_id]) {
          let assignment = st.assignments.find((a) => a.learner_id === id && a.paper_id === card.paper_id && a.section_id === section_id);
          if (!assignment) {
            assignment = { learner_id: id, paper_id: card.paper_id, section_id, assigned_at: new Date().toISOString() };
            st.assignments.push(assignment);
          }
          if (isMap) assignment.card_keys = [...new Set([...(assignment.card_keys || []), row.card_key])];
        }
        if (!ss[row.card_key]) { ss[row.card_key] = { type: 0, queue: 0, due: ++base, ivl: 0, factor: 0, reps: 0, lapses: 0, lft: 0, suspended: false }; n++; }
      }
      st.save(); return n;
    },
    reset: resetMock,
  };
  return api;
}
