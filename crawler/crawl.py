#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
黄果短剧（hgdj.bot）分门别类爬取脚本

原理（从站内前端 pc.7b2eb98a.js 逆向，跟站方自己的加载流程一致）：
  1. 先到 /h5sign.php 领票（一页一票、一票一用，60 秒过期）；
  2. 拿票换清单：/h5index.php?action=index&page=N&size=60&ts&nonce&sig，
     返回 { data: { total, items } }；
  3. 清单条目是数组 [id, name, pic, remark, type_id, ep_count, type_name]，
     分类直接从条目里的 type_id / type_name 归纳，不用猜分类接口；
  4. 可选 --detail：再按 id 领票调 /pch5api.php?action=detail&id=...
     拿简介、年份、地区、题材、主演、导演和分集列表。

注意：
  - 门票接口会校验同源（没 Referer/Origin 会报 CROSS_SITE），脚本已按
    浏览器同源请求的方式带上 Referer + Origin + 含 Telegram 的 UA。
  - 站方有限流：/h5index.php 约 6rps / burst 60，/pch5api.php 约 5rps 且
    Cloudflare 有 30 请求 / 10 秒规则。脚本默认 index 6 路并发、详情
    串行 + 0.6 秒间隔，别把并发调太高，否则会被 429 / 1015 挡住。
  - 只爬目录元数据。播放地址 /pc-media/ 挂了登录闸门，不登录拿不到，
    本脚本不碰视频下载。

依赖：Python 3.8+，只用标准库，不用装任何包。

用法：
  python3 crawl.py                        # 只爬全量目录，按分类落盘
  python3 crawl.py --detail --max-detail 50   # 再给前 50 部补详情
  python3 crawl.py --category 短剧 --detail   # 只给“短剧”分类补详情
  python3 crawl.py --resume               # 断点续爬（复用 out/pages/ 里已拉到的页）

输出（默认 ./out）：
  all.json              全量目录
  summary.md            各分类数量汇总
  by_category/<分类>.json / <分类>.csv   每个分类一份
  pages/page-NN.json    每页原始响应（断点续爬用）
"""
import argparse
import csv
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

BASE = 'https://www.hgdj.bot'
UA = ('Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 '
      'Telegram-Android/11.2.0')
HEADERS = {
    'User-Agent': UA,
    'Accept': 'application/json',
    'Referer': BASE + '/pc/index.t429.html',
    'Origin': BASE,
}
PAGE_SIZE = 60          # 与服务端 size 硬上限一致
MAX_PAGE = 40           # 40 页 * 60 = 2400 部，站内前端同款上限
INDEX_CONCURRENCY = 6   # 站内前端就是 6 路并发
TYPE_ORDER = {6: 0, 2: 1, 3: 2, 7: 3}  # 黄果原创、短剧、漫剧、专题

# 清单条目字段下标（与站内前端 F_ID/F_NAME/... 严格一致）
F_ID, F_NAME, F_PIC, F_REMARK, F_TYPE, F_EP, F_TYPE_NAME = range(7)


def log(msg):
    print(msg, flush=True)


def http_json(url, timeout=20):
    """带同源头的 GET，返回解析后的 JSON；HTTP 错误直接抛 HTTPError。"""
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def fetch_tickets(query):
    """到 /h5sign.php 领票。query 如 '?page=1' / '?from=2&count=34' / '?id=3856'。"""
    body = http_json(BASE + '/h5sign.php' + query)
    d = (body or {}).get('data') or {}
    tks = d.get('tickets') or []
    if not tks:
        raise RuntimeError('取票失败: %s' % json.dumps(body, ensure_ascii=False)[:300])
    return tks


def index_url(tk):
    return (BASE + '/h5index.php?action=index&page=%s&size=%d&ts=%s&nonce=%s&sig=%s'
            % (tk['page'], PAGE_SIZE, tk['ts'],
               urllib.parse.quote(str(tk['nonce'])),
               urllib.parse.quote(str(tk['sig']))))


def fetch_index_page(page, retried=False):
    """领一张 page 页的票并立刻用掉。403 只可能是一种原因：票被用过/过期，
    重领一张再试一次（跟站内前端 fetchIndexPage 的重试逻辑一致）。"""
    tks = fetch_tickets('?page=%d' % page)
    try:
        body = http_json(index_url(tks[0]))
    except urllib.error.HTTPError as e:
        if e.code == 403 and not retried:
            return fetch_index_page(page, True)
        raise
    d = (body or {}).get('data') or {}
    return d.get('items') or [], d.get('total') or 0


def fetch_detail(item_id, retried=False):
    """给一部剧拿详情：先按 id 领票，再调 /pch5api.php?action=detail。"""
    tks = fetch_tickets('?id=%d' % item_id)
    tk = tks[0]
    url = (BASE + '/pch5api.php?action=detail&id=%d&ts=%s&nonce=%s&sig=%s'
           % (item_id, tk['ts'],
              urllib.parse.quote(str(tk['nonce'])),
              urllib.parse.quote(str(tk['sig']))))
    try:
        body = http_json(url, timeout=15)
    except urllib.error.HTTPError as e:
        if e.code == 403 and not retried:
            return fetch_detail(item_id, True)
        raise
    return (body or {}).get('data') or {}


def flatten(item):
    """清单条目数组 -> 字典。"""
    return {
        'id': item[F_ID],
        'name': item[F_NAME],
        'pic': item[F_PIC],
        'remark': item[F_REMARK],
        'type_id': item[F_TYPE],
        'episodes': item[F_EP],
        'type_name': item[F_TYPE_NAME],
    }


def type_sort_key(t):
    """站内前端的分类排序：黄果原创、短剧、漫剧、专题在前，其余按数量倒序。"""
    return (TYPE_ORDER.get(t['id'], 9), -t['n'])


def crawl_index(outdir, concurrency=INDEX_CONCURRENCY, resume=False):
    pages_dir = os.path.join(outdir, 'pages')
    os.makedirs(pages_dir, exist_ok=True)

    items1, total = fetch_index_page(1)
    pages = min(MAX_PAGE, math.ceil(total / PAGE_SIZE)) if total else 1
    log('全库共 %d 部，%d 页（每页 %d 条）' % (total, pages, PAGE_SIZE))

    results = {1: items1}
    save_page(pages_dir, 1, items1)

    if pages >= 2:
        # 第 2..N 页的票一次领完（一批最多 40 张，35 页以内一批够）
        tickets = {}
        tks = fetch_tickets('?from=2&count=%d' % (pages - 1))
        for tk in tks:
            tickets[tk['page']] = tk
        failed = []

        def worker(p):
            if resume:
                cached = load_page(pages_dir, p)
                if cached is not None:
                    results[p] = cached
                    return
            tk = tickets.get(p)
            try:
                if tk is None:
                    items, _ = fetch_index_page(p)
                else:
                    body = http_json(index_url(tk))
                    items = ((body or {}).get('data') or {}).get('items') or []
                results[p] = items
                save_page(pages_dir, p, items)
            except urllib.error.HTTPError as e:
                if e.code == 403:
                    # 票过期/被用过：重领一张再试一次
                    try:
                        items, _ = fetch_index_page(p)
                        results[p] = items
                        save_page(pages_dir, p, items)
                        return
                    except Exception:
                        pass
                failed.append(p)
                log('  第 %d 页失败（HTTP %s），先跳过' % (p, getattr(e, 'code', '?')))
            except Exception as e:
                failed.append(p)
                log('  第 %d 页失败（%s），先跳过' % (p, e))

        with ThreadPoolExecutor(max_workers=concurrency) as ex:
            list(ex.map(worker, range(2, pages + 1)))
        if failed:
            log('失败 %d 页：%s（可加 --resume 重跑补齐）'
                % (len(failed), ','.join(map(str, failed))))

    all_items = []
    for p in range(1, pages + 1):
        all_items.extend(results.get(p) or [])
    log('拉到 %d 部' % len(all_items))
    return [flatten(it) for it in all_items]


def save_page(pages_dir, page, items):
    with open(os.path.join(pages_dir, 'page-%02d.json' % page), 'w',
              encoding='utf-8') as f:
        json.dump({'page': page, 'items': items}, f, ensure_ascii=False)


def load_page(pages_dir, page):
    path = os.path.join(pages_dir, 'page-%02d.json' % page)
    if not os.path.exists(path):
        return None
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f).get('items') or []
    except Exception:
        return None


def enrich_details(items, max_detail, delay, only_category=None, outdir='out',
                   workers=1):
    """可选：给条目补详情。串行 + 间隔，避开 /pch5api.php 的限流。
    每部详情立刻写入 outdir/details/<id>.json，断点可续跑。"""
    import threading
    cache_dir = os.path.join(outdir, 'details')
    os.makedirs(cache_dir, exist_ok=True)
    todo = [it for it in items
            if (only_category is None or it['type_name'] == only_category)]
    if max_detail and max_detail > 0:
        todo = todo[:max_detail]
    log('补详情：%d 部，%d 路并发，每路间隔 %.1f 秒'
        % (len(todo), workers, delay))
    lock = threading.Lock()
    state = {'ok': 0, 'fail': 0, 'cached': 0, 'done': 0}

    def cache_path(item_id):
        return os.path.join(cache_dir, '%d.json' % item_id)

    def load_cached(item_id):
        p = cache_path(item_id)
        if not os.path.exists(p):
            return None
        try:
            with open(p, encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            return None

    def save_cached(item_id, detail):
        with open(cache_path(item_id), 'w', encoding='utf-8') as f:
            json.dump(detail, f, ensure_ascii=False)

    def flatten_detail(d):
        v = d.get('video') or {}
        eps = d.get('episodes') or []
        return {
            'synopsis': v.get('synopsis') or '',
            'year': v.get('year') or '',
            'area': v.get('area') or '',
            'class': v.get('class') or '',
            'actor': v.get('actor') or '',
            'director': v.get('director') or '',
            'episode_count': len(eps),
            'episode_names': [e.get('name') or '' for e in eps],
        }

    def work(it):
        cached = load_cached(it['id'])
        if cached is not None:
            it['detail'] = cached
            with lock:
                state['cached'] += 1
                state['done'] += 1
            return
        try:
            d = fetch_detail(it['id'])
            det = flatten_detail(d)
            save_cached(it['id'], det)
            it['detail'] = det
            with lock:
                state['ok'] += 1
        except Exception as e:
            with lock:
                state['fail'] += 1
            log('  详情失败 id=%s（%s）' % (it['id'], e))
        with lock:
            state['done'] += 1
            done = state['done']
        if done % 100 == 0:
            log('  已补 %d/%d（新取 %d，缓存 %d，失败 %d）'
                % (done, len(todo), state['ok'], state['cached'], state['fail']))
        time.sleep(delay)

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, todo))
    log('详情补完：新取 %d，缓存 %d，失败 %d'
        % (state['ok'], state['cached'], state['fail']))


def write_outputs(items, outdir):
    os.makedirs(os.path.join(outdir, 'by_category'), exist_ok=True)

    with open(os.path.join(outdir, 'all.json'), 'w', encoding='utf-8') as f:
        json.dump(items, f, ensure_ascii=False, indent=2)

    # 分门别类：按 (type_id, type_name) 归组
    groups = {}
    for it in items:
        groups.setdefault((it['type_id'], it['type_name']), []).append(it)
    cats = [{'id': tid, 'name': name, 'n': len(v)}
            for (tid, name), v in groups.items()]
    cats.sort(key=type_sort_key)

    for c in cats:
        lst = groups[(c['id'], c['name'])]
        base = os.path.join(outdir, 'by_category', c['name'])
        with open(base + '.json', 'w', encoding='utf-8') as f:
            json.dump(lst, f, ensure_ascii=False, indent=2)
        with open(base + '.csv', 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f)
            w.writerow(['id', 'name', 'type_name', 'remark', 'episodes', 'pic'])
            for it in lst:
                w.writerow([it['id'], it['name'], it['type_name'],
                            it['remark'], it['episodes'], it['pic']])

    lines = ['# 黄果短剧目录汇总', '',
             '共 %d 部，分 %d 类。' % (len(items), len(cats)), '',
             '| 分类 | 数量 |', '| --- | ---: |']
    for c in cats:
        lines.append('| %s | %d |' % (c['name'], c['n']))
    lines += ['', '明细见 `by_category/<分类>.json`（或 `.csv`），全量见 `all.json`。']
    with open(os.path.join(outdir, 'summary.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')

    for c in cats:
        log('  %-8s %d 部' % (c['name'], c['n']))
    return cats


def main():
    ap = argparse.ArgumentParser(description='黄果短剧 hgdj.bot 分门别类爬取')
    ap.add_argument('--out', default='out', help='输出目录（默认 ./out）')
    ap.add_argument('--concurrency', type=int, default=INDEX_CONCURRENCY,
                    help='index 并发数（默认 6，别调太高）')
    ap.add_argument('--detail', action='store_true', help='给条目补详情（默认不补）')
    ap.add_argument('--max-detail', type=int, default=0,
                    help='最多补多少部的详情（0 = 不限，默认 0；配合 --detail 用）')
    ap.add_argument('--category', default=None,
                    help='只给指定分类补详情，如 --category 短剧')
    ap.add_argument('--detail-delay', type=float, default=0.6,
                    help='详情请求间隔秒数（默认 0.6）')
    ap.add_argument('--detail-workers', type=int, default=1,
                    help='详情并发路数（默认 1；全量时可用 2，别再高）')
    ap.add_argument('--resume', action='store_true',
                    help='断点续爬：复用 out/pages/ 里已拉到的页')
    args = ap.parse_args()

    t0 = time.time()
    items = crawl_index(args.out, args.concurrency, args.resume)
    if args.detail:
        enrich_details(items, args.max_detail, args.detail_delay,
                       args.category, args.out, args.detail_workers)
    write_outputs(items, args.out)
    log('完成，用时 %.1fs，输出在 %s/' % (time.time() - t0, args.out))


if __name__ == '__main__':
    main()
