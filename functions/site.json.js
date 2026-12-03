/**
 * 动态生成影视仓站点配置，接口地址与 /tvbox.json 完全一致。
 */
function apiBase(request, env) {
  const configured = String(env.TVBOX_API_BASE || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  return new URL(request.url).origin + '/tvbox/api.php';
}

export async function onRequest({ request, env }) {
  const config = {
    sites: [
      {
        key: 'kezhan',
        name: '课栈·小学与高中课程',
        type: 1,
        api: apiBase(request, env),
        searchable: 1,
        quickSearch: 1,
        filterable: 0,
        changeable: 1,
      },
    ],
    flags: { search: 1, quickSearch: 1, filter: 0 },
  };
  return new Response(JSON.stringify(config), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
