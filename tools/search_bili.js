#!/usr/bin/env node
/**
 * B 站搜索（WBI 签名，零依赖）
 *
 * 用法：
 *   node tools/search_bili.js "小学数学"          # 输出搜索结果摘要
 *   node tools/search_bili.js "小学数学" --json   # 输出完整 JSON
 *
 * 只读取公开搜索接口，不登录、不抓流。搜索接口现在强制 WBI 签名，
 * 直接用老办法请求会返回风控 HTML。
 */
'use strict';

const https = require('https');
const crypto = require('crypto');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const TIMEOUT = 12000;

// B 站官方 mixin key 重排表（2024 起沿用）
const MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

function get(host, requestPath, headers) {
  return new Promise((resolve) => {
    const req = https.get({
      host,
      path: requestPath,
      headers: Object.assign({ 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' }, headers || {}),
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(buf), raw: buf }); }
        catch (e) { resolve({ status: res.statusCode, json: null, raw: buf }); }
      });
    });
    req.on('error', (e) => resolve({ status: 0, json: null, raw: '', err: e.message }));
    req.setTimeout(TIMEOUT, () => { req.destroy(); resolve({ status: -1, json: null, raw: '', err: 'timeout' }); });
  });
}

async function wbiMixin() {
  const nav = await get('api.bilibili.com', '/x/web-interface/nav');
  const wbi = (nav.json && nav.json.data && nav.json.data.wbi_img) || {};
  const img = String(wbi.img_url || '').split('/').pop().split('.')[0];
  const sub = String(wbi.sub_url || '').split('/').pop().split('.')[0];
  if (!img || !sub) throw new Error('取不到 WBI 密钥');
  const raw = img + sub;
  return MIXIN_TAB.map((i) => raw[i] || '').join('').slice(0, 32);
}

function signedQuery(params, mixin) {
  const p = Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) });
  const query = Object.keys(p).sort().map((k) => {
    const v = String(p[k]).replace(/[!'()*]/g, '');
    return k + '=' + encodeURIComponent(v);
  }).join('&');
  const wRid = crypto.createHash('md5').update(query + mixin).digest('hex');
  return query + '&w_rid=' + wRid;
}

async function search(keyword, page, order) {
  const mixin = await wbiMixin();
  const fp = await get('api.bilibili.com', '/x/frontend/finger/spi');
  const bd = (fp.json && fp.json.data) || {};
  const cookie = 'buvid3=' + encodeURIComponent(bd.b_3 || '') +
    '; buvid4=' + encodeURIComponent(bd.b_4 || '') + '; b_nut=100';
  const query = signedQuery({
    search_type: 'video',
    keyword: String(keyword),
    page: page || 1,
    page_size: 30,
    order: order || 'totalrank',
  }, mixin);
  const r = await get('api.bilibili.com', '/x/web-interface/wbi/search/type?' + query, {
    'Referer': 'https://search.bilibili.com/',
    'Origin': 'https://search.bilibili.com',
    'Cookie': cookie,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  });
  if (!r.json) return { ok: false, err: '响应不是 JSON：' + r.raw.slice(0, 100) };
  if (r.json.code !== 0) return { ok: false, err: 'code=' + r.json.code + ' ' + (r.json.message || '') };
  return { ok: true, data: r.json.data };
}

module.exports = { search, signedQuery, wbiMixin };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const kw = argv[0] || '小学数学';
  const asJson = argv.includes('--json');
  search(kw, 1).then((r) => {
    if (!r.ok) { console.error('失败：' + r.err); process.exit(1); }
    const list = r.data.result || [];
    console.error('关键词「' + kw + '」结果 ' + list.length + ' 条，总数 ' + r.data.numResults);
    if (asJson) {
      console.log(JSON.stringify(list, null, 2));
    } else {
      list.slice(0, 12).forEach((x, i) => {
        console.log(`${i + 1}. [${x.bvid}] ${String(x.title).replace(/<[^>]+>/g, '')}`);
        console.log(`   UP:${x.author} 播放:${x.play} 弹幕:${x.video_review} 时长:${x.duration}`);
      });
    }
  }).catch((e) => { console.error(e); process.exit(1); });
}
