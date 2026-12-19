import { COURSES, SOURCE_TYPES, parseTeachingFilename, requiredTags, canonical, wordCefr, wordTiers, mapOfficialVocabulary } from './library-rules.js';
import { matchManifestPart } from './exam-import.js';
import { textbookUnitCode } from './textbook-reading.js';
import { escapeHtml as e } from './teaching-library.js';
import { mountOriginalCard } from './card-view.js';
import { verifyImportCards } from './card-presentation.js';
import { mountRequired01Upload } from './required01-upload.js';
export function mountUpload(root, { api, papers, onImported, onViewBook }) {
  const local = location.hostname === '127.0.0.1' && location.port === '8767';
  if (!local) {
    root.innerHTML = `<div id="required01-root"></div><div class="card"><h2>导入教学词库</h2><p>所有课程词库统一在本页的“词库 · 选词布置”中使用。MAP APKG也可使用本机导入窗口或本次PowerShell上传命令。</p><p>其他教学词库：在这台电脑上双击项目里的 <b>启动学生版词库导入.cmd</b>。在随后打开的窗口登录老师账号，就能选择 APKG、校验和导入。</p><p><a href="http://127.0.0.1:8767/阅读词-老师登录版本.html?import=1" target="_blank" rel="noopener">已启动，打开导入窗口 →</a></p><p class="faint">导入完成后刷新此页，再勾选词库布置给学生。</p><p>文件名示例：</p><code>Spectrum-Reading-6__P004-Yakyuu__阅读词__B001__v01.apkg</code></div>`;
    mountRequired01Upload(root.querySelector('#required01-root'), { api, onImported, onViewBook });
    return;
  }
  let current = null;
  root.innerHTML = `<div class="card"><h2>导入教学词库</h2><p>① 选择 APKG → ② 确认课程和来源 → ③ 校验并预览 → ④ 确认导入。完成后再去“词库”给学生布置。</p>
    <p class="faint">文件名：材料简称__篇章标识__阅读词__B001__v01.apkg。分档词库在末尾加 __A2 或 __B1+，例如：2018-全国2卷__阅读理解B篇__阅读词__B001__v01__B1+.apkg。B002 表示补一批新词；B001 的 v02 表示修订第一批。词库档位与单词 CEFR 分别保存；缺少 CEFR 可以导入，显示“未标注”。</p><p><label>选择 APKG <input type="file" id="upload-file" accept=".apkg"></label></p><p><label>同版配套清单（旧四段高中卷必选） <input type="file" id="upload-manifest" accept=".json,application/json"></label></p><div id="file-info" class="sub"></div>
    <h3>适用课程（可多选）</h3><div class="row">${COURSES.map((c) => `<label><input type="checkbox" name="upload-course" value="${e(c)}"> ${e(c)}</label>`).join('')}</div>
    <p><label>来源类型 <select id="upload-type"><option value="">请选择</option>${SOURCE_TYPES.map((x) => `<option>${e(x)}</option>`).join('')}</select></label></p>
    <p><label>教材版本／试卷补充说明 <input type="text" id="upload-edition" placeholder="同一本书各批次保持一致"></label></p>
    <p><label>并入材料 <select id="upload-target"><option value="">按材料名称自动识别／新建</option>${papers.map((p) => `<option value="${e(p.paper_id)}">${e(p.name)}</option>`).join('')}</select></label></p>
    <p><label>并入篇章 <select id="upload-section"><option value="">按篇章编号自动识别／新建</option></select></label></p>
    <p><label><input type="checkbox" id="upload-supplement"> 原包缺少分类标签时，确认给本包所有词补齐本次课程、用途、材料和篇章标签</label></p>
    <p class="faint">默认逐词检查原包标签。勾选补齐后，缺失分类会补入教学词库，原 APKG 保持原样；“补充阅读”等额外标签保留并提示，已知课程或材料、篇章的真实冲突仍会拦截。</p>
    <div id="expected-tags" class="faint"></div><p><button class="pri" id="upload-check">校验并预览</button></p>
    <div class="msg" id="upload-message" aria-live="polite" style="white-space:pre-wrap"></div><div id="upload-preview"></div></div>`;
  const q = (s) => root.querySelector(s);
  let description = 0;
  async function readManifest(file, name) {
    if (!file) return undefined;
    if (file.size > 10 * 1024 * 1024) throw new Error('配套清单超过 10 MB，请检查所选文件');
    const manifest = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    return { manifest, part: matchManifestPart(manifest, name) };
  }
  async function invalidate() {
    const version = ++description;
    current = null; q('#upload-preview').innerHTML = ''; q('#upload-message').textContent = '';
    const name = q('#upload-file').files[0]?.name;
    try {
      const manifest = await readManifest(q('#upload-manifest').files[0], name);
      if (version !== description) return;
      const meta = parseTeachingFilename(name, manifest);
      if (meta.materialId || meta.textbook) {
        root.querySelectorAll('[name=upload-course]').forEach((input) => { input.checked = meta.courses.includes(input.value); });
        q('#upload-type').value = meta.sourceType; q('#upload-edition').value = meta.edition;
      }
      q('#file-info').textContent = meta.textbook
        ? `教材 ${meta.textbook.book} · 单元 ${textbookUnitCode(meta.textbook.unit)} · 按册归并`
        : `材料：${meta.material}；篇章：${meta.locator} ${meta.title}；用途：${meta.use}；${meta.batch} ${meta.version}；词库档位：${meta.tier || '未在文件名标注（有原包档位标签时保留）'}`;
      const map = /^MAP-(Reading|LanguageUse)-G/.test(meta.material);
      const official = mapOfficialVocabulary(meta);
      if (map) {
        root.querySelectorAll('[name=upload-course]').forEach((c) => { c.checked = c.value === COURSES[1]; });
        q('#upload-type').value = '教材／书籍'; q('#upload-target').value = ''; q('#upload-section').value = ''; q('#upload-supplement').checked = false;
      }
      if (official) {
        root.querySelectorAll('[name=upload-course]').forEach((c) => { c.checked = official.courses.includes(c.value); });
        q('#upload-type').value = official.sourceType; q('#upload-target').value = ''; q('#upload-section').value = ''; q('#upload-supplement').checked = true;
      }
      q('#expected-tags').textContent = official ? '官方词汇按科目独立收录，保留原有 RIT 标签；课程为 MAP 阅读和语言运用，来源为教材／书籍，按整套选词。' : map ? 'MAP 包按清单自动识别课程、书册与页码；只核对 8 项标签：课程、用途、材料、MAP协议、MAP科目、材料年级、原书层级、档位。无需补篇章标签。' : '需要的标签：' + requiredTags({ ...meta, courses: [...root.querySelectorAll('[name=upload-course]:checked')].map((c) => c.value) }).join('、');
    } catch (err) { if (version === description) { q('#file-info').textContent = name ? err.message : ''; q('#expected-tags').textContent = ''; } }
  }
  root.querySelectorAll('input,select').forEach((x) => x.addEventListener('change', invalidate));
  q('#upload-target').addEventListener('change', () => {
    const target = papers.find((p) => p.paper_id === q('#upload-target').value);
    q('#upload-section').innerHTML = `<option value="">按篇章编号自动识别／新建</option>${(target?.sections || []).map((s) => `<option value="${e(s.id)}">${e(s.label || s.board)}</option>`).join('')}`;
  });
  q('#upload-check').onclick = async () => {
    current = null; q('#upload-preview').innerHTML = '';
    const file = q('#upload-file').files[0]; if (!file) { q('#upload-message').textContent = '请先选择 APKG 文件'; return; }
    const options = { courses: [...root.querySelectorAll('[name=upload-course]:checked')].map((c) => c.value), sourceType: q('#upload-type').value, edition: q('#upload-edition').value.trim(), supplement: q('#upload-supplement').checked };
    root.inert = true; q('#upload-message').textContent = '正在逐词校验…';
    try {
      const manifestFile = q('#upload-manifest').files[0];
      const manifest = await readManifest(manifestFile, file.name);
      const meta = parseTeachingFilename(file.name, manifest);
      const targetId = q('#upload-target').value, target = papers.find((p) => p.paper_id === targetId);
      const headers = { 'Content-Type': 'application/octet-stream', 'X-Import-Options': encodeURIComponent(JSON.stringify(options)) };
      if (manifestFile) headers['X-Import-Manifest-Length'] = String(manifestFile.size);
      const body = manifestFile ? new Blob([manifestFile, file]) : file;
      const r = await fetch('/_import/check?filename=' + encodeURIComponent(file.name), { method: 'POST', headers, body });
      const result = await r.json(); if (!r.ok) throw new Error(result.error);
      if (!result.plan.paper.source?.examPaper && !meta.textbook && target && canonical(target.name) !== canonical(meta.material)) {
        throw new Error('文件名中的材料名称与选定材料不一致，请核对');
      }
      verifyImportCards(result.plan.cards);
      const targetSectionId = q('#upload-section').value;
      const preview = await api.previewImport(result.plan, targetId, targetSectionId);
      current = { ...result, preview, targetSectionId };
      const levels = new Map();
      for (const c of result.plan.cards) { const level = wordCefr(c) || '未标注'; levels.set(level, (levels.get(level) || 0) + 1); }
      const levelSummary = [...levels].map(([level, count]) => `${level}：${count} 词`).join('；');
      q('#upload-message').textContent = `校验通过：${result.plan.cards.length} 词，${result.plan.media.length} 段读音。${options.supplement ? '已按你的确认补齐分类标签。' : ''}`;
      if (result.plan.warnings?.length) q('#upload-message').textContent += '\n' + result.plan.warnings.join('\n');
      q('#upload-preview').innerHTML = `<div class="card"><h3>请核对后导入</h3><p>${e(preview.paper.name)} · ${e(result.plan.paper.sections[0].label)}</p><p>${e((result.plan.paper.source.courses || options.courses).join('、'))} · ${e(result.plan.paper.source.sourceType || options.sourceType)} · ${e(result.plan.paper.bank)}</p><p>词库档位：${e(result.plan.paper.source.tiers.join('、') || '未标档位')}；单词 CEFR：${e(levelSummary)}</p><p><b>新增 ${preview.changes.added} 词 · 修正 ${preview.changes.changed} 词 · 不变 ${preview.changes.same} 词</b></p><div class="tbl-wrap"><table><thead><tr><th>单词</th><th>释义</th><th>词库档位</th><th>CEFR</th><th>标签</th></tr></thead><tbody>${result.plan.cards.slice(0, 12).map((c) => `<tr><td>${e(c.data.w)}</td><td>${e(c.data.mean)}</td><td>${e(wordTiers(c, result.plan.paper).join('、') || '未标档位')}</td><td>${e(wordCefr(c) || '未标注')}</td><td class="faint">${e(c.data.tags.join(' · '))}</td></tr>`).join('')}</tbody></table></div><p class="faint">预览前 12 词。本次保存词库内容；学生已有的答题进度保留。导入后由你勾选布置。</p><button class="pri" id="upload-confirm">确认导入词库</button></div>`;
      q('#upload-confirm').onclick = commit;
      const previewHost = document.createElement('div');
      const title = document.createElement('h3'); title.textContent = '原卡显示预览'; previewHost.append(title);
      const select = document.createElement('select');
      result.plan.cards.forEach((c, i) => { const option = document.createElement('option'); option.value = i; option.textContent = c.data.w; select.append(option); });
      const flip = document.createElement('button'); flip.textContent = '切换正反面';
      const view = document.createElement('div'); previewHost.append(select, flip, view); q('#upload-preview').append(previewHost);
      let side = 'q', dispose = () => {}, answers = {};
      const show = () => { dispose(); dispose = mountOriginalCard(view, result.plan.cards[+select.value].data.presentation, { side, answers, mediaBase: `/_import/media/${result.id}/` }); };
      select.onchange = () => { answers = {}; side = 'q'; show(); }; flip.onclick = () => { side = side === 'q' ? 'a' : 'q'; show(); }; show();
    } catch (err) { q('#upload-message').textContent = err.message; }
    finally { root.inert = false; }
  };
  async function commit() {
    if (!current) return; root.inert = true;
    try {
      const media = [];
      for (const name of current.plan.media) {
        q('#upload-message').textContent = `准备读音 ${media.length + 1}/${current.plan.media.length}…`;
        const r = await fetch(`/_import/media/${current.id}/${name}`); if (!r.ok) throw new Error('读音预览已失效，请重新校验'); media.push({ name, blob: await r.blob() });
      }
      // Re-read cloud content just before writing; never merge against a stale preview.
      const fresh = await api.previewImport(current.plan, current.preview.paper.paper_id, current.targetSectionId);
      if ((current.plan.paper.source?.examPaper || current.plan.paper.source?.textbookBook) && (fresh.paper.paper_id !== current.preview.paper.paper_id ||
          fresh.rows.map((row) => row.card_key).join(' ') !== current.preview.rows.map((row) => row.card_key).join(' ') ||
          ['added', 'changed', 'same'].some((key) => fresh.changes[key] !== current.preview.changes[key]))) {
        throw new Error('核对期间材料或词卡有变化，请重新校验范围后确认');
      }
      await api.importPrepared(fresh, media, (msg) => { q('#upload-message').textContent = msg; });
      const map = fresh.map;
      q('#upload-preview').innerHTML = '';
      q('#upload-message').textContent = map ? 'MAP 词库导入完成，8 标签保持，尚未布置学生。请在本页“词库 · 选词布置”中选择Quiz。' : '词库导入完成。请去“词库”选词并布置给学生。'; current = null; await onImported?.();
    } catch (err) { q('#upload-message').textContent = `导入未完成：${err.message}。已完成的部分可安全重试，重复卡片不会再次增加。`; }
    finally { root.inert = false; }
  }
}
