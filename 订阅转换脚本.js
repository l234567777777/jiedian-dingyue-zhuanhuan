// Cloudflare Worker - 订阅转换前端 (基于 subweb)
// 功能: 前端页面 + 后端选项注入 + 远程配置 + 短链服务

const SUBWEB_DEMO = 'https://sub.ops.ci';

// 后端 API 地址列表
const BACKEND_URLS = [
  'https://api.wcc.best',
  'https://url.v1.mk',
];
const DEFAULT_BACKEND = BACKEND_URLS[0];

// 远程配置列表
const REMOTE_CONFIGS = [
  { value: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online.ini', text: 'ACL4SSR Online' },
  { value: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Mini.ini', text: 'ACL4SSR Online Mini' },
  { value: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Full.ini', text: 'ACL4SSR Online Full' },
  { value: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Full_NoAuto.ini', text: 'ACL4SSR Online Full NoAuto' },
  { value: 'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/config/ACL4SSR_Online_Auto.ini', text: 'ACL4SSR Online Auto' },
];

// 缓存
let htmlCache = null;
let htmlCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000;

// ===== 工具函数 =====

async function fetchWithTimeout(url, options = {}, timeout = 10000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(id);
    return response;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

function getSelfUrl(request) {
  // 获取 Worker 自身的访问地址
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (host) {
    const proto = request.headers.get('x-forwarded-proto') || 'https';
    return `${proto}://${host}`;
  }
  return new URL(request.url).origin;
}

// ===== 配置生成 =====

function generateConfigJs(selfOrigin) {
  // subweb 前端读取:
  //   - apiUrl -> 后端 API 地址（显示在后端下拉框）
  //   - shortUrl -> 短链服务地址（用于拼接短链接前缀）
  //   - remoteConfigOptions -> 远程配置下拉列表
  return `window.config = {
  siteName: '订阅转换',
  apiUrl: '${DEFAULT_BACKEND}',
  shortUrl: '${selfOrigin || ''}',
  menuItem: [
    { title: '首页', link: '/', target: '' },
    { title: 'GitHub', link: 'https://github.com/stilleshan/subweb', target: '_blank' },
  ],
  remoteConfigOptions: ${JSON.stringify(REMOTE_CONFIGS)},
};`;
}

// ===== 注入脚本：修补 subweb 前端行为 =====

function getInjectScript(selfOrigin) {
  const urls = BACKEND_URLS.map(u => JSON.stringify(u)).join(',');
  const origin = selfOrigin || '';

  return `<script>
(function(){
  var ORIGIN = '${origin}';

  // ========== 1. 补丁后端选择器 ==========
  function patchBackendSelect() {
    var sel = document.getElementById('api');
    if (!sel) { setTimeout(patchBackendSelect, 200); return; }
    if (sel.dataset.patched) return;
    sel.dataset.patched = '1';
    
    var currentVal = sel.value || '${DEFAULT_BACKEND}';
    
    // 移除原有选项（保留 manual）
    Array.from(sel.options).forEach(function(o){
      if (o.value !== 'manual') o.remove();
    });
    
    // 插入后端选项
    var urls = [${urls}];
    var manualOpt = sel.querySelector('option[value="manual"]');
    urls.forEach(function(url){
      var opt = document.createElement('option');
      opt.value = url;
      opt.textContent = url.replace(/^https?:\\/\\//, '');
      if (url === currentVal) opt.selected = true;
      if (manualOpt) sel.insertBefore(opt, manualOpt);
      else sel.appendChild(opt);
    });
    
    if (!sel.value || sel.value === 'manual') sel.selectedIndex = 0;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ========== 2. 补丁短链功能 ==========
  function patchShortUrl() {
    // 劫持 XMLHttpRequest，拦截发往 s.ops.ci 的短链请求
    var _open = XMLHttpRequest.prototype.open;
    var _send = XMLHttpRequest.prototype.send;
    
    XMLHttpRequest.prototype.open = function(method, url) {
      this._url = url;
      this._method = method;
      return _open.apply(this, arguments);
    };
    
    XMLHttpRequest.prototype.send = function(body) {
      var urlStr = this._url || '';
      if (typeof urlStr === 'string' && urlStr.indexOf('/short') !== -1 && urlStr.indexOf(ORIGIN) === -1) {
        // 把短链请求重定向到我们的 /short 端点
        this._originalUrl = urlStr;
        _open.call(this, this._method, ORIGIN + '/short');
      }
      return _send.apply(this, arguments);
    };
    
    // 同时劫持 fetch
    var _origFetch = window.fetch;
    window.fetch = function(input, init) {
      var urlStr = typeof input === 'string' ? input : (input instanceof Request ? input.url : '');
      if (urlStr && urlStr.indexOf('/short') !== -1 && urlStr.indexOf(ORIGIN) === -1) {
        input = ORIGIN + '/short';
        if (init && init.body) {
          // 保持 body 不变
        }
      }
      return _origFetch.call(window, input, init);
    };
  }

  setTimeout(patchBackendSelect, 500);
  setTimeout(patchShortUrl, 800);
})();
</script>`;
}

// ===== 前端 HTML =====

async function getFrontendHtml(request) {
  const now = Date.now();
  
  // 缓存命中时替换 origin 占位符
  if (htmlCache && (now - htmlCacheTime) < CACHE_TTL) {
    return htmlCache.replace(/__SELF_ORIGIN__/g, getSelfUrl(request));
  }

  // 从 demo 站点拉取构建好的前端
  try {
    const resp = await fetchWithTimeout(SUBWEB_DEMO);
    if (resp.ok) {
      let html = await resp.text();
      // 资源路径改为绝对路径指向 sub.ops.ci
      html = html.replace(/href="\//g, 'href="https://sub.ops.ci/');
      html = html.replace(/src="\//g, 'src="https://sub.ops.ci/');
      // config.js 改为我们的动态端点
      html = html.replace(/src="[^"]*\/conf\/config\.js"/g, 'src="/conf/config.js"');
      // 注入修补脚本（使用占位符，运行时替换为真实 origin）
      html = html.replace('</body>', getInjectScript('__SELF_ORIGIN__') + '\n</body>');
      htmlCache = html;
      htmlCacheTime = now;
      return html.replace(/__SELF_ORIGIN__/g, getSelfUrl(request));
    }
  } catch (e) {
    console.log('[subweb] Failed to fetch from demo:', e.message);
  }

  // 回退到内嵌简化版前端
  return getFallbackHtml();
}

// 内嵌简化版前端（当 sub.ops.ci 不可用时使用）
function getFallbackHtml() {
  const backendOptions = BACKEND_URLS.map(u =>
    '<option value="' + u + '">' + u.replace(/^https?:\/\//, '') + '</option>'
  ).join('\n    ');
  
  const remoteOptions = REMOTE_CONFIGS.map(c =>
    '<option value="' + c.value + '">' + c.text + '</option>'
  ).join('\n    ');

  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1.0">\n<title>订阅转换</title>\n<style>\n*{box-sizing:border-box;margin:0;padding:0}\nbody{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f5f7fa;min-height:100vh;padding:20px}\n.container{max-width:800px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.1);padding:30px}\nh1{text-align:center;color:#333;margin-bottom:30px;font-size:24px}\n.form-group{margin-bottom:20px}\nlabel{display:block;margin-bottom:8px;color:#555;font-weight:500;font-size:14px}\ninput,select,textarea{width:100%;padding:12px 15px;border:1px solid #ddd;border-radius:8px;font-size:14px;transition:border-color .2s}\ninput:focus,select:focus,textarea:focus{outline:none;border-color:#409eff}\ntextarea{min-height:120px;resize:vertical;font-family:monospace}\n.btn{width:100%;padding:14px;background:#409eff;color:#fff;border:none;border-radius:8px;font-size:16px;cursor:pointer;transition:background .2s}\n.btn:hover{background:#66b1ff}\n.btn:active{background:#3a8ee6}\n.result{margin-top:20px;padding:15px;background:#f0f9ff;border-radius:8px;border:1px solid #c6e2ff;display:none}\n.result.show{display:block}\n.result pre{white-space:pre-wrap;word-break:break-all;font-size:13px;color:#333}\n.footer{text-align:center;margin-top:30px;color:#999;font-size:12px}\n</style>\n</head>\n<body>\n<div class="container">\n<h1>🚀 订阅转换</h1>\n<div class="form-group">\n  <label>订阅链接</label>\n  <textarea id="url" placeholder="支持 SS/SSR/Vmess/Trojan/Hysteria 等协议&#10;多个链接用换行分隔"></textarea>\n</div>\n<div class="form-group">\n  <label>目标客户端</label>\n  <select id="target">\n    <option value="clash">Clash</option>\n    <option value="clashr">ClashR</option>\n    <option value="surge">Surge</option>\n    <option value="quan">Quantumult</option>\n    <option value="quanx">Quantumult X</option>\n    <option value="loon">Loon</option>\n    <option value="mellow">Mellow</option>\n    <option value="surfboard">Surfboard</option>\n    <option value="ss">SS</option>\n    <option value="ssr">SSR</option>\n    <option value="v2ray">V2Ray</option>\n    <option value="trojan">Trojan</option>\n  </select>\n</div>\n<div class="form-group">\n  <label>后端服务</label>\n  <select id="backend">\n' + backendOptions + '\n    <option value="custom">自定义后端地址</option>\n  </select>\n</div>\n<div class="form-group" id="customGroup" style="display:none">\n  <label>自定义后端地址</label>\n  <input type="text" id="customUrl" placeholder="https://your-backend.com">\n</div>\n<div class="form-group">\n  <label>远程配置</label>\n  <select id="config">\n    <option value="">默认配置</option>\n' + remoteOptions + '\n  </select>\n</div>\n<button class="btn" onclick="convert()">生成订阅链接</button>\n<div class="result" id="result">\n  <pre id="resultText"></pre>\n</div>\n<div class="footer">Powered by Cloudflare Worker</div>\n</div>\n<script>\ndocument.getElementById("backend").addEventListener("change",function(){\n  document.getElementById("customGroup").style.display=this.value==="custom"?"":"none";\n});\nfunction convert(){\n  var url=document.getElementById("url").value.trim();\n  if(!url){alert("请输入订阅链接");return;}\n  var target=document.getElementById("target").value;\n  var backendSel=document.getElementById("backend").value;\n  var backend=backendSel==="custom"?document.getElementById("customUrl").value.trim():backendSel;\n  if(backendSel==="custom"&&!backend){alert("请输入自定义后端地址");return;}\n  var config=document.getElementById("config").value;\n  var p=new URLSearchParams();\n  p.set("target",target);\n  p.set("url",url.split("\\\\n").map(function(s){return s.trim();}).filter(Boolean).join("|"));\n  if(config)p.set("config",config);\n  document.getElementById("resultText").textContent=backend+"/sub?"+p.toString();\n  document.getElementById("result").classList.add("show");\n}\n</script>\n</body>\n</html>';
}

// ===== 订阅协议解析与转换 =====

function parseSubscription(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l);
  const nodes = [];
  for (const line of lines) {
    try {
      if (line.startsWith('ss://')) nodes.push(parseSS(line));
      else if (line.startsWith('ssr://')) nodes.push(parseSSR(line));
      else if (line.startsWith('vmess://')) nodes.push(parseVmess(line));
      else if (line.startsWith('trojan://')) nodes.push(parseTrojan(line));
      else if (/^hysteria[2]?:\/\//.test(line)) nodes.push(parseHysteria(line));
      else if (line.startsWith('vless://')) nodes.push(parseVless(line));
      else if (line.startsWith('tuic://')) nodes.push(parseTuic(line));
      else if (/^https?:\/\//.test(line)) nodes.push({ type: 'url', url: line });
    } catch (e) {}
  }
  return nodes;
}

function parseSS(url) {
  try {
    const u = new URL(url);
    const auth = atob(decodeURIComponent(u.username));
    const [method, password] = auth.split(':');
    return { type: 'ss', name: decodeURIComponent(u.hash?.slice(1) || 'SS'), server: u.hostname, port: parseInt(u.port), cipher: method, password };
  } catch (e) {
    const body = atob(url.slice(5).split('#')[0]);
    const [auth, srv] = body.split('@');
    const [method, password] = auth.split(':');
    const [server, portStr] = srv.split(':');
    return { type: 'ss', name: 'SS', server, port: parseInt(portStr), cipher: method, password };
  }
}

function parseSSR(url) {
  const decoded = atob(url.slice(6));
  const [server, port, protocol, method, obfs, password, ...rest] = decoded.split(':');
  const params = new URLSearchParams(rest.join(':'));
  return {
    type: 'ssr', name: decodeURIComponent(params.get('remarks') || 'SSR'),
    server, port: parseInt(port), protocol, cipher: method, obfs,
    password: atob(password),
    protocolParam: params.get('protoparam') ? atob(params.get('protoparam')) : '',
    obfsParam: params.get('obfsparam') ? atob(params.get('obfsparam')) : '',
  };
}

function parseVmess(url) {
  const obj = JSON.parse(atob(url.slice(8)));
  return {
    type: 'vmess', name: obj.ps || 'VMess', server: obj.add, port: parseInt(obj.port),
    uuid: obj.id, alterId: parseInt(obj.aid || 0), cipher: obj.scy || 'auto',
    tls: obj.tls === 'tls', network: obj.net || 'tcp',
    wsOpts: obj.net === 'ws' ? { path: obj.path || '/', headers: { Host: obj.host || obj.add } } : undefined,
  };
}

function parseTrojan(url) {
  const u = new URL(url);
  return {
    type: 'trojan', name: decodeURIComponent(u.hash?.slice(1) || 'Trojan'),
    server: u.hostname, port: parseInt(u.port) || 443, password: u.username,
    sni: u.searchParams.get('sni') || u.hostname,
    skipCertVerify: u.searchParams.get('allowInsecure') === '1',
  };
}

function parseHysteria(url) {
  const u = new URL(url);
  const isV2 = /^hysteria2?:\/\//.test(url) && !url.startsWith('hysteria://');
  return {
    type: isV2 ? 'hysteria2' : 'hysteria',
    name: decodeURIComponent(u.hash?.slice(1) || 'Hysteria'),
    server: u.hostname, port: parseInt(u.port),
    password: u.username || u.searchParams.get('auth') || '',
    sni: u.searchParams.get('peer') || u.searchParams.get('sni') || '',
    skipCertVerify: u.searchParams.get('insecure') === '1',
  };
}

function parseVless(url) {
  const u = new URL(url);
  return {
    type: 'vless', name: decodeURIComponent(u.hash?.slice(1) || 'VLESS'),
    server: u.hostname, port: parseInt(u.port) || 443, uuid: u.username,
    flow: u.searchParams.get('flow') || '',
    tls: ['tls','xtls'].includes(u.searchParams.get('security')),
    network: u.searchParams.get('type') || 'tcp', sni: u.searchParams.get('sni') || '',
  };
}

function parseTuic(url) {
  const u = new URL(url);
  return {
    type: 'tuic', name: decodeURIComponent(u.hash?.slice(1) || 'TUIC'),
    server: u.hostname, port: parseInt(u.port) || 443, uuid: u.username,
    password: u.searchParams.get('password') || '',
    congestionController: u.searchParams.get('congestion_control') || 'bbr',
    sni: u.searchParams.get('sni') || '', skipCertVerify: u.searchParams.get('allow_insecure') === '1',
  };
}

function nodesToClash(nodes) {
  const proxies = nodes.filter(n => n.type !== 'url').map(node => {
    const base = { name: node.name, server: node.server, port: node.port, type: node.type };
    switch (node.type) {
      case 'ss': return { ...base, cipher: node.cipher, password: node.password };
      case 'ssr': return { ...base, cipher: node.cipher, password: node.password, protocol: node.protocol, 'obfs': node.obfs, 'protocol-param': node.protocolParam, 'obfs-param': node.obfsParam };
      case 'vmess': return { ...base, uuid: node.uuid, alterId: node.alterId, cipher: node.cipher, tls: node.tls, network: node.network, 'ws-opts': node.wsOpts };
      case 'trojan': return { ...base, password: node.password, sni: node.sni, 'skip-cert-verify': node.skipCertVerify };
      case 'hysteria': return { ...base, auth: node.password, 'skip-cert-verify': node.skipCertVerify, sni: node.sni, up: '100', down: '100' };
      case 'hysteria2': return { ...base, password: node.password, 'skip-cert-verify': node.skipCertVerify, sni: node.sni };
      case 'vless': return { ...base, uuid: node.uuid, flow: node.flow, tls: node.tls, network: node.network, 'client-fingerprint': 'chrome' };
      case 'tuic': return { ...base, uuid: node.uuid, password: node.password, 'congestion-controller': node.congestionController, 'skip-cert-verify': node.skipCertVerify, sni: node.sni };
      default: return base;
    }
  });

  return {
    'mixed-port': 7890, 'allow-lan': false, mode: 'rule', 'log-level': 'info',
    'external-controller': '127.0.0.1:9090', proxies,
    'proxy-groups': [
      { name: 'Auto', type: 'url-test', proxies: proxies.map(p => p.name), url: 'http://www.gstatic.com/generate_204', interval: 300 },
      { name: 'Proxy', type: 'select', proxies: ['Auto', ...proxies.map(p => p.name), 'DIRECT'] },
    ],
    rules: ['MATCH,Proxy'],
  };
}

async function handleSubscription(request) {
  const url = new URL(request.url);
  const target = url.searchParams.get('target') || 'clash';
  const subUrl = url.searchParams.get('url');
  if (!subUrl) return new Response('Missing url parameter', { status: 400 });

  try {
    const resp = await fetchWithTimeout(subUrl, {
      headers: { 'User-Agent': request.headers.get('User-Agent') || 'Clash/1.0' },
    }, 30000);

    const text = await resp.text();
    let nodes;
    if (/^[A-Za-z0-9+/=\s]+$/.test(text.trim()) && text.length > 100) {
      try { nodes = parseSubscription(atob(text.trim())); } catch (e) { nodes = parseSubscription(text); }
    } else {
      nodes = parseSubscription(text);
    }

    let result, contentType = 'text/plain';
    switch (target.toLowerCase()) {
      case 'clash':
      case 'clashr':
        result = JSON.stringify(nodesToClash(nodes), null, 2);
        contentType = 'application/json';
        break;
      default:
        // 其他格式代理到选定的后端
        const backend = url.searchParams.get('_backend') || DEFAULT_BACKEND;
        const proxyResp = await fetchWithTimeout(backend + '/sub' + url.search, { headers: request.headers }, 30000);
        return new Response(await proxyResp.arrayBuffer(), {
          status: proxyResp.status,
          headers: { 'Content-Type': proxyResp.headers.get('Content-Type') || 'text/plain' },
        });
    }

    return new Response(result, {
      headers: { 'Content-Type': contentType, 'Access-Control-Allow-Origin': '*' },
    });
  } catch (e) {
    return new Response('Error: ' + e.message, { status: 500 });
  }
}

// ===== 短链服务 =====

function generateCode(length = 6) {
  // 生成随机短码（去除易混淆字符：0Oo1lI）
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let result = '';
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  for (let i = 0; i < length; i++) {
    result += chars[arr[i] % chars.length];
  }
  return result;
}

// POST /short — 创建短链
async function handleShortCreate(request, env) {
  let longUrl;

  // 解析请求体（支持 FormData 和 JSON）
  // subweb 前端发送的是 FormData，longUrl 是 base64 编码的订阅链接
  try {
    const body = await request.formData();
    longUrl = body.get('longUrl');
  } catch (e) {
    try {
      const json = await request.json();
      longUrl = json.longUrl;
    } catch (e2) {
      // subweb 前端期望返回格式：{ Code: 0/1, ShortUrl: '' }
      return new Response(JSON.stringify({ Code: 0, ShortUrl: '', msg: 'Invalid request body' }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  if (!longUrl) {
    return new Response(JSON.stringify({ Code: 0, ShortUrl: '' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // subweb 前端会对 longUrl 做 btoa() 编码，需要解码
  try {
    const decoded = atob(longUrl);
    if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
      longUrl = decoded;
    }
  } catch (e) {
    // 不是 base64，直接使用原始值
  }

  // 使用 KV 存储（兼容 SHORT_LINKS 和 SUB_BUCKET）

  // 使用 KV 存储（兼容 SHORT_LINKS 和 SUB_BUCKET）
  const kv = env.SHORT_LINKS || env.SUB_BUCKET;
  if (!kv) {
    return new Response(JSON.stringify({
      Code: -1, ShortUrl: '',
      msg: '⚠️ 请在 Worker 设置中绑定 KV Namespace (变量名: SHORT_LINKS 或 SUB_BUCKET)'
    }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // 生成唯一短码
  let code;
  let attempts = 0;
  do {
    code = generateCode(6);
    attempts++;
  } while (await kv.get(code) && attempts < 10);

  if (attempts >= 10) {
    code = generateCode(8); // 冲突时加长
  }

  // 存储到 KV（永不过期）
  await kv.put(code, longUrl);

  const selfOrigin = getSelfUrl(request);
  const shortUrl = selfOrigin + '/s/' + code;

  return new Response(JSON.stringify({ Code: 1, ShortUrl: shortUrl }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

// GET /s/:code — 短链跳转
async function handleShortRedirect(code, env) {
  const kv = env.SHORT_LINKS || env.SUB_BUCKET;
  if (!kv) {
    return new Response('KV not configured', { status: 503 });
  }

  const longUrl = await kv.get(code);
  if (!longUrl) {
    return new Response('短链不存在或已过期', { status: 404 });
  }

  return new Response(null, {
    status: 302,
    headers: { 'Location': longUrl },
  });
}

// ===== 主入口 =====

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const selfOrigin = getSelfUrl(request);

    // CORS 预检
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    // 动态配置文件（包含当前 Worker 的真实 URL）
    if (path === '/conf/config.js') {
      return new Response(generateConfigJs(selfOrigin), {
        headers: { 'Content-Type': 'application/javascript', 'Access-Control-Allow-Origin': '*' },
      });
    }

    // 创建短链
    if (path === '/short') {
      return handleShortCreate(request, env);
    }

    // 访问短链 /s/{code}
    const shortMatch = path.match(/^\/s\/([A-Za-z0-9]+)$/);
    if (shortMatch) {
      return handleShortRedirect(shortMatch[1], env);
    }

    // 订阅转换 API
    if (path === '/sub') {
      return handleSubscription(request);
    }

    // 前端页面
    if (path === '/' || path === '/index.html') {
      const html = await getFrontendHtml(request);
      return new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
      });
    }

    // 其他静态资源：代理到 sub.ops.ci
    try {
      const proxyUrl = SUBWEB_DEMO + path + url.search;
      const resp = await fetchWithTimeout(proxyUrl, { method: request.method });
      const body = await resp.arrayBuffer();
      return new Response(body, {
        status: resp.status,
        headers: {
          'Content-Type': resp.headers.get('Content-Type') || 'application/octet-stream',
          'Access-Control-Allow-Origin': '*',
        },
      });
    } catch (e) {
      return new Response('Not Found', { status: 404 });
    }
  },
};
