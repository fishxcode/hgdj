# hgdj

黄果短剧在线版：目录 + 在线播放（直连官方资源，不下载、不存储视频）。

生产站：https://hgdj-site-fishxcodes-projects.vercel.app/

## 目录

- `site/` — Next.js 15 + React 19 静态站点（分类、搜索、排序、分页、详情页、在线播放）。
  - 界面：Tailwind CSS v4 + shadcn/ui（`site/components/ui/`），固定深色、金色主色。
  - 数据在 `site/public/data/`：`catalog.json`（全量 2096 部）与 `details/<id>.json`（详情：简介、年份、主演、分集名）。
  - 播放走本站同源中转 `site/api/stream.js`：官方 MP4 响应带 `Cross-Origin-Resource-Policy: same-site`，直链放 `<video>` 里会被浏览器拦截，必须经本站转发；分片 4 路并行取。
  - 本地运行：`cd site && npm install && npm run dev`；构建：`npm run build`；部署见 `site/README.md` 与 `site/deploy_vercel.py`（断点续传，`deploy_state.json` 记上传进度）。
- `crawler/` — Python 爬虫（标准库，无依赖）：领票 → 全量清单 → 详情。
  - 运行：`cd crawler && python3 crawl.py --out out --resume --detail`。
  - 输出 `out/all.json`、`out/details/`，同步到 `site/public/data/` 后重新构建。
  - 详见 `crawler/README.md`。
