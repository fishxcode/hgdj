# 黄果短剧（hgdj.bot）分门别类爬取

只用 Python 标准库，不用装任何包。

## 快速开始

```bash
python3 crawl.py
```

25 秒左右拉完全库（实测 2096 部），输出到 `./out/`：

```
out/
  all.json                  全量目录
  summary.md                各分类数量汇总
  by_category/黄果原创.json / .csv
  by_category/短剧.json / .csv
  by_category/漫剧.json / .csv
  by_category/专题.json / .csv
  pages/page-NN.json        每页原始响应（断点续爬用）
```

每条记录：`id`、`name`、`pic`（封面）、`remark`（如“更新至第8集”）、
`type_id`、`episodes`（集数）、`type_name`（分类名）。

## 常用参数

```bash
# 补详情（简介、年份、地区、题材、主演、导演、分集列表）
python3 crawl.py --detail --max-detail 50

# 只给某一个分类补详情
python3 crawl.py --category 短剧 --detail

# 断点续爬（复用 out/pages/ 里已拉到的页）
python3 crawl.py --resume

# 换输出目录
python3 crawl.py --out ./data-20261206
```

## 原理

跟站内前端自己的加载流程一致（逆向自 `pc.7b2eb98a.js`）：

1. `GET /h5sign.php?page=1` 领票（一页一票、一票一用，60 秒过期）；
2. `GET /h5index.php?action=index&page=N&size=60&ts&nonce&sig` 换清单，
   返回 `{ data: { total, items } }`，共 35 页；
3. 第 2..N 页的票用 `GET /h5sign.php?from=2&count=N-1` 一次领完，
   再 6 路并发拉清单，按页序拼回全量；
4. 清单条目是数组 `[id, name, pic, remark, type_id, ep_count, type_name]`，
   分类直接按 `type_id / type_name` 归组：黄果原创（6）、短剧（2）、
   漫剧（3）、专题（7），顺序与站内前端一致。

详情走另一条线：先 `GET /h5sign.php?id=<id>` 领票，再
`GET /pch5api.php?action=detail&id=<id>&ts&nonce&sig`。

## 两个坑（脚本里已处理）

- **门票接口校验同源**：不带 `Referer` / `Origin` 会直接报
  `{"error":{"code":"CROSS_SITE"}}`。脚本按浏览器同源请求带上
  `Referer`、`Origin` 和含 `Telegram` 的 UA。
- **限流**：`/h5index.php` 约 6rps / burst 60，`/pch5api.php` 约 5rps，
  且 Cloudflare 有 30 请求 / 10 秒规则。index 默认 6 路并发、详情
  串行 + 0.6 秒间隔，别调太高，否则会被 429 / 1015 挡住。
  票过期或被用过会返回 403，脚本会自动重领一张再试一次。

## 边界

- 只爬目录元数据。播放地址 `/pc-media/play/<vid>/<ep>.m3u8` 挂了
  登录闸门，不登录拿不到，本脚本不碰视频下载。
- 网址后面的 `#tgWebAppPlatform=web` 只是骗过浏览器里那段前端门，
  脚本直接调接口，用不上它。
