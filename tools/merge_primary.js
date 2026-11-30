#!/usr/bin/env node
/**
 * 合并小学精选资源到课程库（零依赖）
 *
 * 从 tools/primary_selection.json 读取人工挑选的 bvid，
 * 用 B 站 view 接口补全封面、UP 主、分集 cid、真实播放量，
 * 追加到 public/data/courses.json 并同步更新 public/data/cids.json。
 * 已存在的 bvid 自动跳过，可重复运行。
 *
 * 用法：
 *   node tools/merge_primary.js --check   只检查能否取到数据，不写文件
 *   node tools/merge_primary.js           写入课程库与 cid 映射
 */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const SELECTION = path.join(__dirname, 'primary_selection.json');
const CANDIDATES = path.join(__dirname, 'primary_candidates.json');
const COURSES = path.join(ROOT, 'public', 'data', 'courses.json');
const CIDS = path.join(ROOT, 'public', 'data', 'cids.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const PAUSE = 500;
const TIMEOUT = 12000;
const CDN_SUFFIX = '@672w_378h_1c.webp';
const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes('--check');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function view(bvid) {
  return new Promise((resolve) => {
    const req = https.get({
      host: 'api.bilibili.com',
      path: '/x/web-interface/view?bvid=' + encodeURIComponent(bvid),
      headers: { 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); }
        catch (e) { resolve({ status: res.statusCode, json: null }); }
      });
    });
    req.on('error', (e) => resolve({ status: 0, json: null, err: e.code }));
    req.setTimeout(TIMEOUT, () => { req.destroy(); resolve({ status: -1, json: null, err: 'timeout' }); });
  });
}

async function viewRetry(bvid) {
  let r = await view(bvid);
  if (!r.json || r.json.code !== 0) { await sleep(1500); r = await view(bvid); }
  return r;
}

function coverUrl(pic) {
  if (!pic) return '';
  if (pic.startsWith('//')) pic = 'https:' + pic;
  if (pic.startsWith('http://')) pic = 'https://' + pic.slice(7);
  try {
    const u = new URL(pic);
    if (!/(^|\.)(hdslb|biliimg)\.com$/.test(u.hostname)) return '';
    return u.origin + u.pathname + CDN_SUFFIX;
  } catch (_) { return ''; }
}

function playText(n) {
  if (n >= 100000000) return (n / 100000000).toFixed(2) + ' 亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + ' 万';
  return String(n);
}

function makeReason(c) {
  const bits = [];
  if (c.creator) bits.push(c.creator + '主讲');
  if (c.topic) bits.push(c.topic);
  if (c.partCount > 1) bits.push(c.partCount + ' 集');
  let s = bits.join(' · ');
  if (c.tags && c.tags.length) s += '；覆盖' + c.tags.slice(0, 3).join('、');
  if (c.score) s += '；口碑 ' + c.score + ' 分';
  return s;
}

// 按课程实际内容重建前端筛选用的 subjects / grades，保留原有顺序，新学科追加在后
function rebuildMeta(data) {
  const subjectOrder = ['math', 'physics', 'chemistry', 'english', 'chinese', 'olympiad', 'documentary'];
  const gradeOrder = ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级', '小学通用',
    '高一', '高二', '高三', '高中通用'];
  const subj = new Map();
  const grades = new Set();
  (data.courses || []).forEach((c) => {
    const k = c.subject || 'other';
    if (!subj.has(k)) subj.set(k, { key: k, name: c.subjectName || k, count: 0 });
    subj.get(k).count++;
    if (c.grade) grades.add(c.grade);
  });
  const rank = (k) => { const i = subjectOrder.indexOf(k); return i < 0 ? 99 : i; };
  const grank = (g) => { const i = gradeOrder.indexOf(g); return i < 0 ? 99 : i; };
  data.subjects = Array.from(subj.values()).sort((a, b) => rank(a.key) - rank(b.key));
  data.grades = Array.from(grades).sort((a, b) => grank(a) - grank(b));
  return { subjects: data.subjects.length, grades: data.grades.length };
}

function scoreMap() {
  const m = {};
  if (!fs.existsSync(CANDIDATES)) return m;
  const d = JSON.parse(fs.readFileSync(CANDIDATES, 'utf8'));
  (d.groups || []).forEach((g) => (g.candidates || []).forEach((c) => { m[c.bvid] = c; }));
  return m;
}

(async () => {
  const selection = JSON.parse(fs.readFileSync(SELECTION, 'utf8'));
  const data = JSON.parse(fs.readFileSync(COURSES, 'utf8'));
  const courses = data.courses || [];
  const known = new Set(courses.map((c) => c.bvid));
  let cidsFile = { generatedAt: null, drift: [], map: {} };
  if (fs.existsSync(CIDS)) {
    try { cidsFile = JSON.parse(fs.readFileSync(CIDS, 'utf8')); } catch (e) { /* 损坏则重建 */ }
  }
  const cmap = Object.assign({}, cidsFile.map || {});
  const cand = scoreMap();

  const pending = [];
  for (const g of selection.groups) {
    for (const it of g.items) {
      if (known.has(it.bvid)) continue;
      pending.push({ g, it });
    }
  }
  console.log('精选 ' + selection.groups.reduce((s, g) => s + g.items.length, 0) +
    ' 门 | 已存在 ' + (selection.groups.reduce((s, g) => s + g.items.length, 0) - pending.length) +
    ' 门 | 待处理 ' + pending.length + ' 门' + (CHECK_ONLY ? '（只检查）' : ''));

  const added = [];
  const failed = [];
  const today = new Date().toISOString().slice(0, 10);

  for (let i = 0; i < pending.length; i++) {
    const { g, it } = pending[i];
    process.stdout.write('\r  [' + (i + 1) + '/' + pending.length + '] ' + it.bvid + '        ');
    const r = await viewRetry(it.bvid);
    const d = r.json && r.json.code === 0 ? r.json.data : null;
    if (!d || !Array.isArray(d.pages) || !d.pages.length) {
      failed.push(it.bvid + ' ' + it.title);
      console.log('\r  失败 ' + it.bvid + ' code=' + (r.json && r.json.code) + '        ');
      await sleep(PAUSE);
      continue;
    }

    const pages = d.pages.map((p) => ({ cid: String(p.cid), t: p.part, d: p.duration || 0 }));
    const partCount = pages.length;
    const totalDuration = pages.reduce((s, p) => s + p.d, 0);
    const play = Number(d.stat && d.stat.view) || cand[it.bvid] && cand[it.bvid].play || 0;
    const c = {
      id: 'primary-' + g.subject + '-' + String(added.length + 1).padStart(2, '0'),
      subject: g.subject,
      subjectName: g.subjectName,
      grade: it.grade,
      topic: it.topic,
      title: it.title,
      creator: (d.owner && d.owner.name) || '',
      platform: 'bilibili',
      platformName: 'B 站',
      bvid: it.bvid,
      url: 'https://www.bilibili.com/video/' + it.bvid + '/',
      embed: 'https://player.bilibili.com/player.html?bvid=' + it.bvid + '&page=1&high_quality=1&danmaku=0&autoplay=0',
      play,
      playText: playText(play),
      kind: g.subject === 'documentary' ? '纪录片' : '系列课',
      tags: it.tags || [],
      score: (cand[it.bvid] && cand[it.bvid].score) || 9.0,
      verifiedAt: today,
      verifiedFrom: 'B 站搜索结果 + view 接口核对（播放量/分集/封面）',
      titleAtSource: d.title || '',
      partCount,
      totalDuration,
      episodeDuration: Math.round(totalDuration / partCount),
      parts: pages.map((p) => ({ t: p.t, d: p.d })),
      cover: coverUrl(d.pic),
    };
    c.reason = makeReason(c);
    added.push(c);
    cmap[it.bvid] = pages;
    await sleep(PAUSE);
  }
  console.log('');

  if (failed.length) {
    console.log('失败 ' + failed.length + ' 门：' + failed.join(' | '));
    if (!CHECK_ONLY) {
      console.log('有失败项，未写文件（避免写入不完整数据），重跑即可补缺');
      process.exitCode = 1;
      return;
    }
  }
  console.log('成功 ' + added.length + ' 门，累计分集 ' +
    added.reduce((s, c) => s + c.partCount, 0));

  if (CHECK_ONLY) return;

  const meta = rebuildMeta(data);
  data.courses = courses.concat(added);
  data.generatedAt = today;
  fs.writeFileSync(COURSES, JSON.stringify(data) + '\n', 'utf8');
  cidsFile.generatedAt = new Date().toISOString();
  cidsFile.map = cmap;
  fs.writeFileSync(CIDS, JSON.stringify(cidsFile) + '\n', 'utf8');
  console.log('筛选元数据：' + meta.subjects + ' 个学科 / ' + meta.grades + ' 个年级');

  const bySubject = {};
  added.forEach((c) => { bySubject[c.subjectName] = (bySubject[c.subjectName] || 0) + 1; });
  console.log('已写入 courses.json（' + data.courses.length + ' 门）与 cids.json（' +
    Object.keys(cmap).length + ' 门 / ' +
    Object.values(cmap).reduce((s, a) => s + a.length, 0) + ' 集）');
  console.log('本次新增：' + JSON.stringify(bySubject));
})().catch((e) => { console.error(e); process.exit(1); });
