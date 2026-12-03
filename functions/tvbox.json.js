/**
 * 动态生成影视仓 / TVBox 配置。
 *
 * 目的：tvbox.json 不再写死内网 IP。接口地址按优先级取：
 *   1) Cloudflare Pages 环境变量 TVBOX_API_BASE（推荐，例：https://skytv.xlphp.net/kezhan/tvbox.php）
 *   2) 当前站点 origin + /tvbox/api.php（由 functions/tvbox/[[path]].js 再转发）
 *
 * 这样换域名、换 PHP 主机只需改一个环境变量，不需要改文件、不需要重新上传。
 */
function apiBase(request, env) {
  const configured = String(env.TVBOX_API_BASE || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return new URL(request.url).origin + '/tvbox/api.php';
}

function siteEntry(request, env) {
  return {
    key: 'kezhan',
    name: '课栈·小学与高中课程',
    type: 1,
    api: apiBase(request, env),
    searchable: 1,
    quickSearch: 1,
    filterable: 0,
    changeable: 1,
  };
}

export async function onRequest({ request, env }) {
  const origin = new URL(request.url).origin;
  const config = {
    name: '课栈·小学与高中课程',
    url: origin + '/tvbox.json',
    type: 1,
    urls: [
      { name: '课栈·小学与高中课程', url: origin + '/site.json', type: 1 },
    ],
    sites: [siteEntry(request, env)],
    flags: { search: 1, quickSearch: 1, filter: 0 },
  };
  return new Response(JSON.stringify(config), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
