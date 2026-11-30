#!/usr/bin/env node
/**
 * 小学资源候选采集（零依赖）
 *
 * 按语文 / 数学 / 英语 / 奥数思维 / 纪录片五类搜索 B 站，
 * 按播放量与互动量筛出高分候选，输出 tools/primary_candidates.json 供人工挑选。
 * 只生成候选清单，不直接改 courses.json。
 *
 * 用法：
 *   node tools/collect_primary.js            搜索并写入候选清单
 *   node tools/collect_primary.js --check    只搜索并打印，不写文件
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { search } = require('./search_bili');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'primary_candidates.json');
const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes('--check');
const PAUSE = 700;

const GROUPS = [
  { subject: 'chinese', subjectName: '语文', keywords: ['小学语文', '小学语文一年级', '小学语文三年级', '小学语文六年级'] },
  { subject: 'math', subjectName: '数学', keywords: ['小学数学', '小学数学一年级', '小学数学三年级', '小学数学六年级'] },
  { subject: 'english', subjectName: '英语', keywords: ['小学英语', '小学英语人教版', '小学英语三年级'] },
  { subject: 'olympiad', subjectName: '奥数思维', keywords: ['小学奥数', '奥数思维训练', '小学数学思维训练'] },
  { subject: 'documentary', subjectName: '纪录片', keywords: ['小学生纪录片', '儿童科普纪录片', '适合小学生看的纪录片'] },
];

// 教师培训、课件广告之类不是给学生看的
const BLACK = /试讲|说课|招教|教师招聘|课件|教案|面试|直播回放|招聘|考编|公开课|老师好|优质课/;
// 明显是剪辑片段、混剪、单知识点的短平快内容
const SHORT_HINT = /片段|混剪|剪辑|合集预览|预告|花絮/;

function cleanTitle(s) { return String(s || '').replace(/<[^>]+>/g, '').trim(); }
function durationSec(s) {
  const p = String(s || '').split(':').map(Number);
  if (p.some((n) => !Number.isFinite(n))) return 0;
  if (p.length === 2) return p[0] * 60 + p[1];
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  return 0;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function score(play, review, dur) {
  // 可解释的口碑估算：播放量为主，弹幕互动为辅，长视频（系统课）加分
  const v = Math.log10(Math.max(play, 1)) / 9;            // 0 ~ 1
  const r = Math.log10(Math.max(review, 1)) / 5;           // 0 ~ 1
  const d = dur > 3600 ? 0.06 : (dur > 600 ? 0.03 : 0);
  return Math.min(9.9, Math.round((7.8 + v * 1.3 + r * 0.5 + d) * 10) / 10);
}

(async () => {
  const out = { generatedAt: new Date().toISOString(), groups: [] };

  for (const g of GROUPS) {
    const found = new Map();
    for (const kw of g.keywords) {
      process.stdout.write('\r  搜索 ' + g.subjectName + ' · ' + kw + '          ');
      let r = await search(kw, 1, 'click');
      if (!r.ok) { await sleep(1500); r = await search(kw, 1, 'click'); }
      if (!r.ok) { console.log('\n    失败：' + r.err); await sleep(PAUSE); continue; }
      (r.data.result || []).forEach((x) => {
        const title = cleanTitle(x.title);
        const bvid = x.bvid || '';
        if (!bvid || BLACK.test(title) || SHORT_HINT.test(title)) return;
        const play = Number(x.play) || 0;
        if (play < 30000) return;                        // 低于 3 万播放不收
        const dur = durationSec(x.duration);
        if (dur > 0 && dur < 180) return;                // 短于 3 分钟不收
        if (!found.has(bvid)) {
          found.set(bvid, {
            id: '', subject: g.subject, subjectName: g.subjectName,
            bvid, title, creator: x.author || '',
            play, playText: String(x.playText || ''),
            review: Number(x.video_review) || 0,
            durationText: x.duration || '', durationSec: dur,
            pic: x.pic || '',
            score: score(play, Number(x.video_review) || 0, dur),
            keywords: [kw],
          });
        } else {
          found.get(bvid).keywords.push(kw);
        }
      });
      await sleep(PAUSE);
    }
    const list = Array.from(found.values()).sort((a, b) => b.score - a.score || b.play - a.play);
    console.log('\r  ' + g.subjectName + '：候选 ' + list.length + ' 门                  ');
    out.groups.push({ subject: g.subject, subjectName: g.subjectName, candidates: list });
  }

  console.log('');
  for (const g of out.groups) {
    console.log('\n【' + g.subjectName + '】前 10 候选：');
    g.candidates.slice(0, 10).forEach((c, i) => {
      console.log(`  ${i + 1}. [${c.bvid}] ${c.title.slice(0, 58)}`);
      console.log(`     播放 ${c.play} · 弹幕 ${c.review} · 评分 ${c.score} · ${c.durationText}`);
    });
  }

  if (!CHECK_ONLY) {
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
    console.log('\n候选清单已写入 ' + path.relative(ROOT, OUT));
  }
})().catch((e) => { console.error(e); process.exit(1); });
