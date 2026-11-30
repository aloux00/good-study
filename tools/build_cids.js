#!/usr/bin/env node
/**
 * 生成 B 站分集 cid 映射（零依赖，只用 Node 内置模块）
 *
 * courses.json 里每门课只有 bvid 和分集标题，没有 cid；而 TVBox 播放必须
 * 用 cid 调 playurl。cid 是稳定的（一个分集一个 cid，不会变），所以可以
 * 预先抓一次存成 JSON，播放时就不必每次都请求 view 接口，省一半请求、
 * 也降低触发 B 站 412 风控的概率。
 *
 * 用法（在仓库根目录运行）：
 *   node tools/build_cids.js            抓取并写入 public/data/cids.json
 *   node tools/build_cids.js --check    只检查缺口，不写文件
 *   node tools/build_cids.js --force    忽略已有缓存，全部重抓
 *
 * 行为约定：
 *   - 输出结构 { generatedAt, map: { "<bvid>": [{cid, t, d}, ...] } }
 *   - 分集以 B 站当前实际为准（本地 courses.json 的集数可能已过期）
 *   - drift 记录与本地快照的集数差异，供人工核对
 *   - 已缓存的课程默认跳过；--force 强制重抓
 *   - 每个请求间隔 400ms，失败重试一次
 */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const COURSES = path.join(ROOT, 'public', 'data', 'courses.json');
const CIDS = path.join(ROOT, 'public', 'data', 'cids.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const PAUSE = 400;
const TIMEOUT = 12000;

const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes('--check');
const FORCE = argv.includes('--force');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function view(bvid) {
  return new Promise(resolve => {
    const req = https.get({
      host: 'api.bilibili.com',
      path: '/x/web-interface/view?bvid=' + encodeURIComponent(bvid),
      headers: { 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' }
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

async function viewRetry(bvid) {
  let r = await view(bvid);
  if (r.status !== 200 || !r.json || r.json.code !== 0) {
    await sleep(PAUSE * 2);
    r = await view(bvid);
  }
  return r;
}

(async () => {
  const courses = JSON.parse(fs.readFileSync(COURSES, 'utf8')).courses;
  let existing = { generatedAt: null, map: {} };
  if (fs.existsSync(CIDS)) {
    try { existing = JSON.parse(fs.readFileSync(CIDS, 'utf8')); } catch (e) { /* 损坏则重建 */ }
  }
  const map = Object.assign({}, existing.map || {});

  let need = 0, done = 0, skipped = 0, failed = 0;
  const drift = [];
  for (const c of courses) {
    const cached = map[c.bvid];
    if (!FORCE && Array.isArray(cached) && cached.length) {
      skipped++;
      continue;
    }
    need++;
    process.stdout.write(`  [${need}] ${c.id} ${c.bvid} ... `);
    const r = await viewRetry(c.bvid);
    const d = r.json && r.json.code === 0 ? r.json.data : null;
    if (!d || !Array.isArray(d.pages) || !d.pages.length) {
      const why = !d ? (`code=${r.json && r.json.code} http=${r.status}`) : '无分集';
      console.log('失败（' + why + '）');
      failed++;
    } else if (CHECK_ONLY) {
      console.log('可取 ' + d.pages.length + ' 集（仅检查）');
      done++;
    } else {
      map[c.bvid] = d.pages.map(p => ({ cid: String(p.cid), t: p.part, d: p.duration || 0 }));
      const local = c.partCount || 1;
      if (map[c.bvid].length !== local) {
        drift.push({ id: c.id, bvid: c.bvid, local, remote: map[c.bvid].length });
        console.log('OK ' + map[c.bvid].length + ' 集（本地快照 ' + local + ' 集，有差异）');
      } else {
        console.log('OK ' + map[c.bvid].length + ' 集');
      }
      done++;
    }
    await sleep(PAUSE);
  }

  console.log('');
  console.log(`课程 ${courses.length} | 需抓 ${need} | 成功 ${done} | 跳过(已缓存) ${skipped} | 失败 ${failed}`);
  if (drift.length) {
    console.log('与本地快照集数不同的课程（以 B 站实际为准）：');
    drift.forEach(x => console.log(`  ${x.id} ${x.bvid}: 本地 ${x.local} → 实际 ${x.remote}`));
  }

  if (CHECK_ONLY) {
    const missing = courses.filter(c => !Array.isArray(map[c.bvid]) || !map[c.bvid].length);
    console.log(missing.length ? `缺口 ${missing.length} 门：${missing.map(c => c.id).join(', ')}` : 'cid 映射完整');
    process.exit(failed || missing.length ? 1 : 0);
  }

  if (failed) {
    console.error('有失败项，未写文件（避免写入不完整数据）');
    process.exit(1);
  }
  const out = { generatedAt: new Date().toISOString(), drift, map };
  fs.writeFileSync(CIDS, JSON.stringify(out) + '\n');
  const total = Object.values(map).reduce((s, a) => s + a.length, 0);
  console.log(`已写入 ${path.relative(ROOT, CIDS)}：${Object.keys(map).length} 门 / ${total} 个 cid`);
})().catch(e => { console.error(e); process.exit(1); });
