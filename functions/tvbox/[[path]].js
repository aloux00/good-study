/**
 * /tvbox/* 转发到真正的苹果 CMS 接口（通常是国内 PHP 主机）。
 *
 * 为什么需要它：Cloudflare Pages 是静态站，没有 tvbox.php；而海外 Worker 直接
 * 请求 B 站 playurl 容易被 412 风控。让国内 PHP 主机解析 B 站直链最稳，
 * Pages 这里只负责把请求原样转过去。
 *
 * 需要在 Cloudflare Pages 设置环境变量：
 *   TVBOX_API_BASE = https://skytv.xlphp.net/kezhan/tvbox.php
 *
 * 未设置时返回明确错误，避免偷偷指向不可用的地址。
 */
function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequest({ request, env }) {
  const base = String(env.TVBOX_API_BASE || '').trim().replace(/\/+$/, '');
  if (!base) {
    return json(500, {
      error: 'TVBOX_API_BASE_NOT_SET',
      message: '请在 Cloudflare Pages → Settings → Variables 设置 TVBOX_API_BASE，例如 https://skytv.xlphp.net/kezhan/tvbox.php',
    });
  }

  const url = new URL(request.url);
  let target = base;
  // /tvbox/play.php 对应 play.php；其余请求（api.php / detail / search）都走 tvbox.php
  if (/\/play\.php$/i.test(url.pathname)) {
    target = base.replace(/tvbox\.php$/i, 'play.php');
  }
  if (url.search) target += url.search;

  return Response.redirect(target, 302);
}
