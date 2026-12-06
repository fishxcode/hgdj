# 黄果短剧 · Next.js 目录站

从 hgdj.bot 爬到的公开目录做的浏览站：分类、搜索、排序、分页、详情页。
纯静态导出（`output: 'export'`），`npm run build` 后 `out/` 可直接托管到
Vercel / Cloudflare Pages / Nginx。

## 数据

数据不在代码里，在 `public/data/`：

- `public/data/catalog.json` —— 全量目录（2096 部），由爬虫
  `~/workspace/hgdj-crawler/crawl.py` 生成（`out/all.json` 复制过来）。
- `public/data/details/<id>.json` —— 每部的详情（简介、年份、主演、分集），
  由爬虫 `--detail` 生成（`out/details/` 复制过来）。不是每部都有，
  没有的详情页会降级，只显示目录信息。

更新数据：重新跑爬虫 → 复制两个位置的文件 → 重新 `npm run build`。

```bash
# 爬虫那边
cd ~/workspace/hgdj-crawler
python3 crawl.py --out out --resume --detail   # 详情是增量缓存的，可断点续跑

# 同步到本站
cp out/all.json ~/workspace/hgdj-site/public/data/catalog.json
cp out/details/*.json ~/workspace/hgdj-site/public/data/details/
```

## 本地运行

```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # 静态导出到 out/
```

## 界面：Tailwind CSS v4 + shadcn/ui

样式走 Tailwind（`app/globals.css` 里 `@import "tailwindcss"`，PostCSS 插件
`@tailwindcss/postcss`），组件用 shadcn/ui（`components/ui/`，Radix  primitives +
`class-variance-authority`，图标 `lucide-react`）。主题是固定深色、金色主色
`#f5c518`，token 在 `globals.css` 的 `:root` 与 `@theme inline` 里定义；
`components.json` 是 shadcn 配置，`lib/utils.ts` 是 `cn()`。

用到的组件：Button（分类、翻页、选集、回到顶部）、Badge（类型、集数徽标）、
Input（搜索，带清空按钮）、Select（排序，移动端不跟分类一起滚走）、Skeleton
（目录骨架）、Progress（继续观看进度条）、Separator（详情页分隔）、Card
（备用）。新增组件优先用 `npx shadcn@latest add <名字>`，不要手写原生
class 拼样式。

## 在线播放（不下载、不存视频）

详情页点一集就直接播，播放器地址是本站同源的 `/api/stream?id=<id>&ep=<集号>`。

为什么必须经本站中转：官方 MP4 响应带 `Cross-Origin-Resource-Policy: same-site`，
浏览器会拦截跨站 `<video>` 加载（网络面板显示“已屏蔽：CORP 不是 same-site”），
直链放 `<video>` 里播不了；直接打开直链能播（顶级导航不受 CORP 限制），
curl 能下（不执行 CORP）。经本站同源转发后，CORP 不再拦截。

- `api/stream.js`：实时领票、取移动端详情、跟随 302 拿 MP4 直链，再按浏览器
  的 Range 请求分片（单次响应最多 1MB）流式转发；直链在同容器内按 e 参数缓存，
  避免每个分片都重新领票。全程实时转发，不下载、不存储视频文件。
  - 速度：官方对单连接限速（约 30~70KB/s），单线程转发跟不上码率会卡顿，
    所以一个分片内部再拆成 **4 路并行**取、按顺序写出（暖机后约 100KB/s）。
    注意：**8 路实测反而更差**（第二片 413 秒才断，疑似触发上游限速），
    别再往上加。
  - 尾部会更慢：实测视频尾部（28MB 之后）只有 2~18KB/s（头部约 103KB/s），
    长视频播到最后几分钟容易卡顿；单片被上游掐断时函数内重试一次，
    播放器端也有自动重试（见下）。
- `api/play.js`：同一套取链逻辑，只返回 JSON（调试、备用），播放器不用它。

## 使用体验（app/lib/history.ts，只存浏览器本地）

- **继续观看**：首页顶部一横排，点过哪部、看到第几集、进度条都在，点卡片
  直接回到那集接着看；右上角 × 可移除。记录只存本地（localStorage），
  不上传、不跨设备。
- **断点续播**：每集进度每 5 秒存一次；重开那集时回到上次看到的位置
  （开头 10 秒内或片尾 15 秒内不续），并提示“已从 M:SS 继续播放”。
- **播完自动下一集**：一集播完自动播下一集，播放器旁也有“下一集”按钮。
  另有兜底：播到离结尾 0.5 秒时也直接切下一集（拖到结尾、ended 事件
  没触发时生效）。
- **播断了自动重试**：播到一半断了（上游限速/连接被掐）时自动重试两次，
  回到出错前的位置继续播，两次都失败才显示报错；单片被上游掐断时
  函数内也会重试一次。
- **已看标记**：看过的集在选集按钮右上角有个金色小点。
- **翻页回顶部**：点上一页/下一页后自动滚回顶部；滚过一屏出现回到顶部按钮。

## 前端性能与展示

- 封面用 720 版小图（`/local/covers/<N>/720.webp`，约 90~190KB），直接拼
  地址省掉 `/cov/<N>.jpg` 那次慢 302；少数只有 1440 版的，加载失败时
  onError 回落到原图。原图是 1080x1440 约 250KB，卡片只显示约 150px 宽，
  用大图纯属浪费。
- 封面加载体验（`components/cover-image.tsx`）：加载时是脉冲占位而不是
  静止灰块，解码完淡入；首屏前 8 张优先加载（`fetchPriority: high`），
  其余懒加载；两版都失败才显示首字。
- 每页 24 张卡片（之前 60 张，一次要等 60 张慢图）；目录加载时先显示
  骨架占位；搜索输入防抖 150ms。
- 移动端（≤640px）：3 列卡片、搜索独占一行、分类横向滑动不换行、
  详情页海报缩成小图贴在标题旁、选集按钮不小于 44px。
- Next.js：`reactStrictMode` 开启；`lucide-react` 用
  `experimental.optimizePackageImports` 只打包用到的图标。
- Vercel 缓存（`deploy_vercel.py` 生成 vercel.json）：数据文件
  `/data/catalog.json` 与 `/data/details/*` 强缓存 1 小时、过期后后台
  刷新 1 天，重复访问不用每次重新下目录；`/_next/static/*` 是带哈希
  的文件，Vercel 自动给长期不可变缓存；HTML 不缓存，部署后立即生效。

注意：静态托管没有 `/drama` 这种干净路由，所以卡片链接写的是
`/drama.html?id=<id>`，不要改回 `/drama`（会 404）。

## 部署

```bash
python3 deploy_vercel.py   # 上传 out/ + api/ 下全部函数到 Vercel 项目 hgdj-site
```

项目在团队 `fishxcodes-projects` 下，`hgdj-site`，生产地址
https://hgdj-site-fishxcodes-projects.vercel.app/ 。
部署走 files 直传（不走 git）：大文件（目录数据、JS）先 gzip 再传，并在
`vercel.json` 里给对应路径加 `Content-Encoding: gzip`，浏览器自动解压；
项目的 Vercel 登录墙（SSO Protection）已关掉，否则外人打不开预览链接。
预览部署需再调一次 create_deployment（target=production + deploymentId）
才能提升为生产（request_promote 对 preview 部署会 422）。
