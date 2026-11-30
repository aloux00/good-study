'use strict';
/**
 * TVBox / 影视仓 苹果 CMS V10 兼容接口（零依赖）
 *
 * 挂载在 server.js 的 /tvbox/* 路径下。电视端只需在配置文件里填
 *   api: http://<主机>:8080/tvbox/api.php
 * 即可看到全部课程，点播时由 /tvbox/play 实时解析出 B 站 mp4 直链。
 *
 * 接口约定（苹果 CMS V10 常用格式）：
 *   GET /tvbox/api.php?ac=list           分类列表（学科）
 *   GET /tvbox/api.php?ac=list&id=math   某分类课程列表（支持 pg 分页）
 *   GET /tvbox/api.php?ac=detail&ids=math-01  课程详情（含分集播放地址）
 *   GET /tvbox/api.php?ac=search&wd=不等式     搜索
 *   GET /tvbox/play?bvid=xxx&cid=yyy     302 到 B 站 mp4 直链（核心）
 *
 * B 站取流要点（实测 2026-11-30）：
 *   - playurl 必须带 platform=html5，返回的 mp4 流不需要 Referer，TVBox 可直接播
 *   - 不带该参数时直链强制校验 Referer，电视端会 403
 *   - 直链签名 2 小时过期，所以必须播放时现取，不能静态缓存
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const PUBLIC_DIR = path.join(__dirname, 'public');
const COURSES_FILE = path.join(PUBLIC_DIR, 'data', 'courses.json');
const CIDS_FILE = path.join(PUBLIC_DIR, 'data', 'cids.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const TIMEOUT = 10000;

let cache = null;      // { courses, cids, at }
const PAGE_SIZE = 40;

function log(...a) { console.log(new Date().toISOString(), '[tvbox]', ...a); }

function loadData() {
  const cStat = fs.statSync(COURSES_FILE).mtimeMs;
  const iStat = fs.existsSync(CIDS_FILE) ? fs.statSync(CIDS_FILE).mtimeMs : 0;
  if (cache && cache.cStat === cStat && cache.iStat === iStat) return cache.data;
  const courses = JSON.parse(fs.readFileSync(COURSES_FILE, 'utf8')).courses || [];
  const cids = fs.existsSync(CIDS_FILE) ? JSON.parse(fs.readFileSync(CIDS_FILE, 'utf8')).map || {} : {};
  const data = { courses, cids };
  cache = { data, cStat, iStat };
  return data;
}

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function txt(res, status, s) {
  const body = Buffer.from(String(s));
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function origin(req) {
  const host = req.headers.host || 'localhost:8080';
  return 'http://' + host;
}

// ---------- 学段 ----------
// 与前端 app.js 的 PRIMARY_GRADES 保持一致：有小学年级的算小学，其余算高中。
// 电视端分类按「学段 + 学科」拆开，避免小学数学和高中数学混在同一个分类里。
const PRIMARY_GRADES = new Set(['一年级', '二年级', '三年级', '四年级', '五年级', '六年级', '小学通用']);
function stageOf(c) { return PRIMARY_GRADES.has(c.grade) ? 'primary' : 'senior'; }
function stageName(c) { return stageOf(c) === 'primary' ? '小学' : '高中'; }
function catKey(c) { return stageOf(c) + '-' + (c.subject || 'other'); }
function catName(c) { return stageName(c) + (c.subjectName || c.subject || 'other'); }

// ---------- 苹果 CMS 数据格式 ----------

function vodBrief(c, base) {
  return {
    vod_id: c.id,
    vod_name: c.title,
    vod_sub: (c.creator || '') + ' · ' + (c.topic || ''),
    vod_class: catName(c),
    vod_tag: (c.tags || []).join(','),
    vod_actor: c.creator || '',
    vod_remarks: c.partCount > 1 ? (c.partCount + ' 集') : '单集',
    vod_pic: c.cover || '',
    vod_time: c.verifiedAt || '',
    vod_play_from: '课栈',
    vod_play_url: base + '/tvbox/api.php?ac=detail&ids=' + encodeURIComponent(c.id),
    vod_score: String(c.score == null ? '' : c.score),
    vod_description: c.reason || '',
  };
}

function vodDetail(c, base) {
  const { cids } = loadData();
  const list = cids[c.bvid] || (c.parts || []).map(p => ({ cid: '', t: p.t, d: p.d }));
  const play = list.map((p, i) => {
    const name = '第' + (i + 1) + '集';
    const url = p.cid
      ? base + '/tvbox/play?bvid=' + encodeURIComponent(c.bvid) + '&cid=' + encodeURIComponent(p.cid)
      : '';
    return name + '$' + url;
  }).join('#');
  return {
    vod_id: c.id,
    vod_name: c.title,
    vod_pic: c.cover || '',
    vod_remarks: c.partCount > 1 ? (c.partCount + ' 集') : '单集',
    vod_content: (c.reason || '') + '｜' + catName(c) + ' · ' + (c.creator || '') + ' · ' + (c.topic || '') + ' · ' + (c.grade || ''),
    vod_play_from: '课栈',
    vod_play_url: play,
    vod_play_note: '',
  };
}

function subjects() {
  const { courses } = loadData();
  const m = {};
  courses.forEach(c => {
    const k = catKey(c);
    if (!m[k]) m[k] = { key: k, name: catName(c), count: 0 };
    m[k].count++;
  });
  // 小学在前、高中在后；学段内按名称排序，保证影视仓菜单顺序稳定
  return Object.values(m).sort((a, b) => {
    const sa = a.key.startsWith('primary-') ? 0 : 1;
    const sb = b.key.startsWith('primary-') ? 0 : 1;
    return sa - sb || a.name.localeCompare(b.name, 'zh');
  });
}

// 影视仓各版本回传分类 id 的形态不一：可能是新 id(primary-math)、中文名(小学数学)、
// 带数量的 type_name(小学数学（10）)、class 数字序号，或旧版裸学科 id(math/数学)。
// 这里统一归一；旧 id 仍返回该学科全部学段，避免影视仓旧缓存点进去空白。
function matchCategory(courses, id) {
  if (!id) return courses;
  const raw = String(id).trim();
  const clean = raw.replace(/[（(]\s*\d+\s*[）)]/g, '').trim();

  // 1. 新分类 id 与「学段+学科」中文名
  let all = courses.filter(c => catKey(c) === raw || c.id === raw);
  if (all.length) return all;
  all = courses.filter(c => catKey(c) === clean || catName(c) === clean || catName(c) === raw);
  if (all.length) return all;

  // 2. 数字序号（影视仓可能把 class 顺序当 id 回传）
  if (/^\d+$/.test(raw)) {
    const s = subjects()[parseInt(raw, 10) - 1];
    if (s) return courses.filter(c => catKey(c) === s.key);
  }

  // 3. 旧版裸学科 id：返回两个学段的该学科，兼容旧缓存
  all = courses.filter(c => (c.subject || 'other') === clean || (c.subjectName || '') === clean);
  if (all.length) return all;

  // 4. 兜底模糊匹配
  return courses.filter(c => catName(c).includes(raw) || (c.subjectName || '').includes(raw));
}

// ---------- B 站取流 ----------

function playurl(bvid, cid) {
  return new Promise(resolve => {
    const q = '/x/player/playurl?bvid=' + encodeURIComponent(bvid) +
      '&cid=' + encodeURIComponent(cid) + '&qn=64&fnval=0&fnver=0&fourk=0&platform=html5';
    const req = https.get({
      host: 'api.bilibili.com',
      path: q,
      headers: { 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' },
    }, r => {
      let s = '';
      r.on('data', c => s += c);
      r.on('end', () => {
        try { resolve({ status: r.statusCode, json: JSON.parse(s) }); }
        catch (e) { resolve({ status: r.statusCode, json: null }); }
      });
    });
    req.on('error', e => resolve({ status: 0, json: null, err: e.code }));
    req.setTimeout(TIMEOUT, () => { req.destroy(); resolve({ status: -1, json: null, err: 'timeout' }); });
  });
}

// ---------- 路由 ----------

async function handle(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;
  const base = origin(req);
  log('REQ', p + (q.toString() ? '?' + q.toString() : ''));

  // 苹果 CMS 接口路径常见变体：/tvbox/api.php、/tvbox/api.php/provide/vod、
  // /tvbox/api.php/provide/vod/ 都归到同一个处理器
  if (p === '/tvbox/api.php' || p.startsWith('/tvbox/api.php/')) {
    // 影视仓 / TVBox 的苹果 CMS V10 蜘蛛统一用 ac=videolist 处理首页/分类/详情/搜索，
    // 老版本用 ac=list / ac=detail / ac=search。这里都兼容。
    const ac = q.get('ac') || 'videolist';
    const { courses } = loadData();
    const ids = (q.get('ids') || '').trim();
    const wd = (q.get('wd') || '').trim();
    // 分类 id 参数名各版本不同：t / id / type / type_id / cat / class / tid
    let typeId = '';
    for (const k of ['t', 'id', 'type', 'type_id', 'typeId', 'cat', 'class', 'tid']) {
      const v = q.get(k);
      if (v && v.trim()) { typeId = v.trim(); break; }
    }
    const catList = subjects().map(s => ({
      type_id: s.key, type_name: s.name + '（' + s.count + '）', type_en: s.key,
    }));

    // 详情：必须带 ids。影视仓点分类时发的是 ac=detail&t=<分类>&pg=1&f=（没有 ids），
    // 若把 ac=detail 一律当详情会返回空数组，导致「分类菜单有、点进去空白」。
    // 所以这里只认 ids，无 ids 的 ac=detail 继续往下走到分类列表逻辑。
    if (ids) {
      const list = ids.split(',').filter(Boolean)
        .map(id => courses.find(c => c.id === id))
        .filter(Boolean).map(c => vodDetail(c, base));
      return json(res, 200, { code: 1, msg: 'ok', list });
    }

    // 搜索
    if (wd || ac === 'search') {
      const pg = Math.max(1, parseInt(q.get('pg') || '1', 10) || 1);
      const all = !wd ? [] : courses.filter(c =>
        [c.title, c.creator, c.topic, c.subjectName, c.subject, (c.tags || []).join(' ')]
          .join(' ').toLowerCase().includes(wd.toLowerCase())
      );
      const start = (pg - 1) * PAGE_SIZE;
      const list = all.slice(start, start + PAGE_SIZE).map(c => vodBrief(c, base));
      return json(res, 200, {
        code: 1, msg: 'ok', page: pg, pagecount: Math.ceil(all.length / PAGE_SIZE),
        limit: PAGE_SIZE, total: all.length, list,
      });
    }

    // 首页：影视仓请求 ac=videolist&pg=1，必须同时给分类和视频列表，否则首页空白
    if (!typeId) {
      const pg = Math.max(1, parseInt(q.get('pg') || '1', 10) || 1);
      const start = (pg - 1) * PAGE_SIZE;
      const list = courses.slice(start, start + PAGE_SIZE).map(c => vodBrief(c, base));
      return json(res, 200, {
        code: 1, msg: 'ok', page: pg, pagecount: Math.ceil(courses.length / PAGE_SIZE),
        limit: PAGE_SIZE, total: courses.length,
        class: catList, types: catList, list,
      });
    }

    // 分类列表：ac=list&id=math 或 ac=videolist&t=math，兼容中英文/数字序号分类 id
    const pg = Math.max(1, parseInt(q.get('pg') || '1', 10) || 1);
    const all = matchCategory(courses, typeId);
    log('CATEGORY', JSON.stringify(typeId), '->', all.length, 'courses');
    const start = (pg - 1) * PAGE_SIZE;
    const list = all.slice(start, start + PAGE_SIZE).map(c => vodBrief(c, base));
    return json(res, 200, {
      code: 1, msg: 'ok', page: pg, pagecount: Math.ceil(all.length / PAGE_SIZE),
      limit: PAGE_SIZE, total: all.length, class: catList, types: catList, list,
    });
  }

  if (p === '/tvbox/play') {
    const bvid = q.get('bvid') || '';
    const cid = q.get('cid') || '';
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid) || !/^\d+$/.test(cid)) {
      return txt(res, 400, 'bad bvid/cid');
    }
    const r = await playurl(bvid, cid);
    const d = r.json && r.json.code === 0 ? r.json.data : null;
    const item = d && d.durl && d.durl[0];
    if (!item || !item.url) {
      log('playurl failed', bvid, cid, r.status, r.json && r.json.code, r.json && r.json.message);
      return txt(res, 502, '无法取得播放地址：' + ((r.json && r.json.message) || ('HTTP ' + r.status)));
    }
    // html5 平台的直链无需 Referer，302 交给电视端直接播，服务端不代理流量
    res.writeHead(302, {
      Location: item.url,
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
    });
    return res.end('redirecting');
  }

  if (p === '/tvbox/ping') {
    const { courses, cids } = loadData();
    return json(res, 200, {
      ok: true, courses: courses.length,
      cids: Object.keys(cids).length,
      episodes: Object.values(cids).reduce((s, a) => s + (a.length || 0), 0),
    });
  }

  return json(res, 404, { code: 0, msg: 'not found' });
}

module.exports = { handle };
