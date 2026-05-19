# 节点订阅转换

Cloudflare Worker 订阅转换前端，基于 [subweb](https://github.com/stilleshan/subweb) 二次开发。

## 功能

- **订阅转换**: 支持 SS/SSR/VMess/Trojan/Hysteria/VLESS/TUIC 等协议
- **多后端切换**: 内置 `api.wcc.best`、`url.v1.mk` 等后端
- **远程配置**: ACL4SSR 系列配置（Online/Mini/Full/Full_NoAuto/Auto）
- **短链服务**: 一键生成短链接，支持自定义后端
- **前端动态拉取**: 运行时从 `sub.ops.ci` 拉取最新前端，失败自动回退内嵌版

## 部署

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com)
2. Workers & Pages → 创建 Worker
3. 粘贴 `订阅转换脚本.js` 代码
4. 设置 → 变量 → 绑定 KV Namespace（变量名 `SUB_BUCKET`）
5. 保存并部署

## 文件说明

| 文件 | 说明 |
|------|------|
| `订阅转换脚本.js` | 主 Worker 代码（22KB） |

## 技术栈

- Cloudflare Workers
- Cloudflare KV
- js-yaml（订阅解析）
