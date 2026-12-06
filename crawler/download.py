#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
黄果短剧（hgdj.bot）视频下载脚本

原理：
  移动端详情接口直接给带签名的 MP4 地址（15 分钟过期）：
    1. GET /h5sign.php?id=<vid> 领票；
    2. GET /h5api.php?action=detail&id=<vid>&ts&nonce&sig，拿到每集的
       /m/<vid>/<ep>.m3u8?e=...&s=...；
    3. 该地址 302 跳到 /m/file/<vid>/ep<ep>.mp4?e=...&s=...，就是直链 MP4，
       用 curl -L 下载即可（不用 ffmpeg、不拼分片）。
  PC 端的 /pc-media/ 要登录，走不通，所以只走移动端。

注意：
  - 签名只有约 15 分钟有效期：拿到链接就要马上下载，存链接以后再下会过期。
    单集下载失败（403/超时）时脚本会自动重新领票拿新链接再试一次。
  - 站方对单连接限速约 70KB/s 左右（实测），想快只能多路并行。
    但别把并行数调太高，接口层还有 30 请求 / 10 秒之类的规则。
  - 全库 10955 集、实测平均约 70MB/集，总量约 750GB，远超一般磁盘。
    请先用 --category / --limit-titles 限定范围，别直接全量。

用法：
  python3 download.py --category 漫剧              # 下整个漫剧分类（约 30GB）
  python3 download.py --category 黄果原创          # 约 84GB
  python3 download.py --limit-titles 20            # 只下前 20 部（按目录顺序）
  python3 download.py --workers 6                  # 6 路并行下载（默认 4）
  python3 download.py --resume                     # 断点续下（默认开启，已有文件跳过）
  python3 download.py --out /data/videos           # 换输出目录

输出：
  videos/<分类>/<id>_<剧名>/第01集.mp4 ...
  videos/manifest.json   每集一条记录（文件、大小、状态、时间），增量更新

依赖：Python 3.8+（标准库）+ curl。断点续传靠 curl -C -。
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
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
CATALOG = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       'out', 'all.json')


def log(msg):
    print(msg, flush=True)


def http_json(url, timeout=15):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def fetch_tickets(query):
    body = http_json(BASE + '/h5sign.php' + query)
    d = (body or {}).get('data') or {}
    tks = d.get('tickets') or []
    if not tks:
        raise RuntimeError('取票失败: %s' % json.dumps(body, ensure_ascii=False)[:200])
    return tks


def fetch_mobile_detail(video_id):
    """移动端详情：返回 (video, episodes)，episodes 每项含 name 和带签名的 url。"""
    tks = fetch_tickets('?id=%d' % video_id)
    tk = tks[0]
    url = (BASE + '/h5api.php?action=detail&id=%d&ts=%s&nonce=%s&sig=%s'
           % (video_id, tk['ts'],
              urllib.parse.quote(str(tk['nonce'])),
              urllib.parse.quote(str(tk['sig']))))
    body = http_json(url, timeout=20)
    d = (body or {}).get('data') or {}
    return d.get('video') or {}, d.get('episodes') or []


def safe_name(s):
    s = re.sub(r'[\\/:*?"<>|\s]+', '_', str(s)).strip('_')
    return s[:60] or 'untitled'


def download_one(url, dest, timeout=1800):
    """curl 跟随 302 下载 MP4，断点续传。返回 (ok, bytes)。"""
    tmp = dest + '.part'
    cmd = ['curl', '-sL', '--max-time', str(timeout), '-C', '-', '-A', UA,
           '-H', 'Referer: ' + BASE + '/pc/index.t429.html',
           '-o', tmp, url]
    r = subprocess.run(cmd, capture_output=True, timeout=timeout + 60)
    if r.returncode != 0:
        return False, (os.path.getsize(tmp) if os.path.exists(tmp) else 0)
    if os.path.exists(tmp) and os.path.getsize(tmp) > 0:
        os.replace(tmp, dest)
        return True, os.path.getsize(dest)
    return False, 0


class Downloader:
    def __init__(self, outdir, workers=4):
        self.outdir = outdir
        self.workers = workers
        self.manifest_path = os.path.join(outdir, 'manifest.json')
        self.manifest = self._load_manifest()
        self.lock = threading.Lock()
        self.done = 0
        self.failed = []
        self.bytes_total = 0

    def _load_manifest(self):
        if os.path.exists(self.manifest_path):
            try:
                with open(self.manifest_path, encoding='utf-8') as f:
                    return json.load(f)
            except Exception:
                return {}
        return {}

    def _save_manifest(self):
        tmp = self.manifest_path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(self.manifest, f, ensure_ascii=False)
        os.replace(tmp, self.manifest_path)

    def key(self, video_id, ep_no):
        return '%d_%d' % (video_id, ep_no)

    def download_title(self, item):
        """下一整部剧：先领移动端详情拿签名链接，马上开多路并行下。"""
        vid = item['id']
        name = item['name']
        title_dir = os.path.join(self.outdir, safe_name(item['type_name']),
                                 '%d_%s' % (vid, safe_name(name)))
        os.makedirs(title_dir, exist_ok=True)
        try:
            _, episodes = fetch_mobile_detail(vid)
        except Exception as e:
            log('  [领链接失败] %s（id=%d）：%s' % (name, vid, e))
            self.failed.append((vid, 0, 'detail: %s' % e))
            return 0
        if not episodes:
            log('  [无分集] %s（id=%d）' % (name, vid))
            return 0

        jobs = []
        for i, ep in enumerate(episodes, 1):
            ep_no = ep.get('ep') or i
            dest = os.path.join(title_dir, '第%02d集.mp4' % ep_no)
            k = self.key(vid, ep_no)
            rec = self.manifest.get(k)
            if rec and rec.get('status') == 'done' and os.path.exists(dest) \
                    and os.path.getsize(dest) == rec.get('bytes', 0) \
                    and rec.get('bytes', 0) > 0:
                continue  # 断点续下：已完成就跳过
            jobs.append((vid, ep_no, ep.get('name') or ('第%d集' % ep_no),
                         BASE + ep['url'], dest, k))
        if not jobs:
            return 0

        def work(job):
            vid_, ep_no, ep_name, url, dest, k = job
            ok, size = download_one(url, dest)
            if not ok:
                # 签名可能过期（15 分钟）：重新领票拿新链接再试一次
                try:
                    _, eps2 = fetch_mobile_detail(vid_)
                    for e2 in eps2:
                        if (e2.get('ep') or 0) == ep_no and e2.get('url'):
                            ok, size = download_one(BASE + e2['url'], dest)
                            break
                except Exception:
                    pass
            with self.lock:
                if ok:
                    self.manifest[k] = {
                        'video_id': vid_, 'ep': ep_no, 'name': ep_name,
                        'file': os.path.relpath(dest, self.outdir),
                        'bytes': size, 'status': 'done',
                        'at': time.strftime('%Y-%m-%d %H:%M:%S'),
                    }
                    self.done += 1
                    self.bytes_total += size
                else:
                    self.manifest[k] = {
                        'video_id': vid_, 'ep': ep_no, 'name': ep_name,
                        'file': os.path.relpath(dest, self.outdir),
                        'bytes': size, 'status': 'failed',
                        'at': time.strftime('%Y-%m-%d %H:%M:%S'),
                    }
                    self.failed.append((vid_, ep_no, 'download failed'))
                if (self.done + len(self.failed)) % 20 == 0:
                    self._save_manifest()

        with ThreadPoolExecutor(max_workers=self.workers) as ex:
            list(ex.map(work, jobs))
        self._save_manifest()
        return len(jobs)

    def run(self, items, detail_delay=0.5):
        t0 = time.time()
        log('待下载 %d 部，共 %d 集，输出 %s'
            % (len(items), sum(it['episodes'] for it in items), self.outdir))
        for idx, item in enumerate(items, 1):
            log('[%d/%d] %s（%s，%d 集）'
                % (idx, len(items), item['name'], item['type_name'],
                   item['episodes']))
            self.download_title(item)
            el = time.time() - t0
            log('  进度：已完成 %d 集，失败 %d 集，%.1f GB，用时 %.0f 分钟'
                % (self.done, len(self.failed),
                   self.bytes_total / 1024 ** 3, el / 60))
            time.sleep(detail_delay)
        self._save_manifest()
        log('完成：成功 %d 集，失败 %d 集，共 %.1f GB，用时 %.1f 分钟'
            % (self.done, len(self.failed), self.bytes_total / 1024 ** 3,
               (time.time() - t0) / 60))
        if self.failed:
            log('失败清单（前 20 条）：%s' % self.failed[:20])


def main():
    ap = argparse.ArgumentParser(description='黄果短剧视频下载（移动端 MP4 直链）')
    ap.add_argument('--catalog', default=CATALOG, help='目录 all.json 路径')
    ap.add_argument('--out', default='videos', help='输出目录（默认 ./videos）')
    ap.add_argument('--category', default=None,
                    help='只下指定分类，如 --category 漫剧')
    ap.add_argument('--limit-titles', type=int, default=0,
                    help='只下前 N 部（0 = 不限）')
    ap.add_argument('--workers', type=int, default=4, help='并行下载路数（默认 4）')
    ap.add_argument('--detail-delay', type=float, default=0.5,
                    help='每部剧之间领链接的间隔秒数（默认 0.5）')
    args = ap.parse_args()

    with open(args.catalog, encoding='utf-8') as f:
        items = json.load(f)
    if args.category:
        items = [it for it in items if it['type_name'] == args.category]
    if args.limit_titles and args.limit_titles > 0:
        items = items[:args.limit_titles]
    if not items:
        log('没有匹配的剧，请检查 --category / --catalog')
        sys.exit(1)

    dl = Downloader(args.out, args.workers)
    dl.run(items, args.detail_delay)


if __name__ == '__main__':
    main()
