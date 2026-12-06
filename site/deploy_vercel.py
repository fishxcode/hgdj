#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 ~/workspace/hgdj-site/out/ 静态导出部署到 Vercel（files 方式，不走 git）。

为什么需要这个脚本：
  - 连接器传参走命令行，单个参数不能超过约 128KB，所以大文件不能直接
    以 base64  inline 传，只能先用 upload_file 逐个上传、再用 SHA1 引用。
  - 超过约 96KB 的文件先 gzip 再传，并在 vercel.json 里给对应路径加
    Content-Encoding: gzip，浏览器拿到后自动解压，内容完全一致。
    （实测：catalog.json 401KB -> gzip 51KB；最大的 JS 219KB -> gzip 约 65KB）

断点续传（2026-12-06 加）：
  - 上传进度记在同目录的 deploy_state.json（{路径: {sha, size}}）。
  - 每传完一个文件就更新一次，内容不变的文件下次直接跳过（按 sha/size
    比对），只传新增/改动过的文件；中途断了重跑即可续上。
  - 传完后按当前文件清单组装 files 列表再建部署，已删的文件不会残留。
  - 想全量重传：python3 deploy_vercel.py --fresh

流程：
  1. 遍历 out/，逐个 upload_file（小文件原样传，大文件 gzip 后传）；
  2. 生成 vercel.json（给 gzip 过的路径加 Content-Encoding 头），一起上传；
  3. create_deployment，用 {file, sha, size} 引用已上传的文件；
  4. 轮询 get_deployment 直到 READY，打印预览地址。

用法：
  python3 deploy_vercel.py [--fresh]
"""
import base64
import gzip
import hashlib
import json
import os
import subprocess
import sys
import time

VERCEL = '/opt/hatch/bin/vercel'
TEAM_SLUG = 'fishxcodes-projects'
PROJECT_ID = 'prj_R8F2noCt8h4Zj5ZB8FnZ8kBDXCry'
PROJECT_NAME = 'hgdj-site'
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(BASE_DIR, 'out')
STATE_PATH = os.path.join(BASE_DIR, 'deploy_state.json')

# base64 超过这个值就改走 gzip（留余量，单参数上限约 128KB）
B64_LIMIT = 110000


def log(msg):
    print(msg, flush=True)


def call_tool(name, args):
    """调一次连接器工具，返回 result dict（解析 content[0].text 里的 JSON）。"""
    cmd = [VERCEL, 'call-tool', '--name', name,
           '--arguments-json', json.dumps(args, ensure_ascii=False)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError('call-tool %s 失败：%s' % (name, r.stderr[:500]))
    d = json.loads(r.stdout)
    txt = d['content'][0]['text']
    try:
        parsed = json.loads(txt)
        res = parsed.get('result', parsed)
        # get_deployment / create_deployment 把部署包在 result.deployment 里
        if isinstance(res, dict) and isinstance(res.get('deployment'), dict):
            return res['deployment']
        return res
    except Exception:
        return txt


def sha1(b):
    return hashlib.sha1(b).hexdigest()


def load_state():
    try:
        with open(STATE_PATH, 'r', encoding='utf-8') as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except Exception:
        return {}


def save_state(state):
    tmp = STATE_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, sort_keys=True)
    os.replace(tmp, STATE_PATH)


def upload_one(rel_path, data):
    """上传一个文件，返回 (sha1, size)。"""
    b64 = base64.b64encode(data).decode('ascii')
    args = {
        'contentLength': len(data),
        'requestBody': b64,
        'xVercelDigest': sha1(data),
        'slug': TEAM_SLUG,
    }
    call_tool('upload_file', args)
    return sha1(data), len(data)


def main():
    fresh = '--fresh' in sys.argv
    state = {} if fresh else load_state()
    if fresh:
        log('全量重传（--fresh），忽略旧的上传记录')
    elif state:
        log('断点续传：已有 %d 个文件的上传记录' % len(state))

    # 收集文件：跳过测量用的 .gz 产物，catalog.json 用 gzip 后的字节部署
    jobs = []  # (rel_path, data_bytes, gzipped?)
    for root, _dirs, files in os.walk(OUT_DIR):
        for fn in sorted(files):
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, OUT_DIR)
            if rel == 'data/catalog.json.gz':
                continue
            with open(full, 'rb') as f:
                raw = f.read()
            if rel == 'data/catalog.json':
                gz = gzip.compress(raw, compresslevel=9, mtime=0)
                jobs.append((rel, gz, True))
                log('  %s：%d -> gzip %d 字节' % (rel, len(raw), len(gz)))
                continue
            b64_len = (len(raw) + 2) // 3 * 4
            if b64_len > B64_LIMIT:
                gz = gzip.compress(raw, compresslevel=9, mtime=0)
                if (len(gz) + 2) // 3 * 4 > B64_LIMIT:
                    log('  !! %s gzip 后仍超限，跳过' % rel)
                    continue
                jobs.append((rel, gz, True))
                log('  %s：%d -> gzip %d 字节' % (rel, len(raw), len(gz)))
            else:
                jobs.append((rel, raw, False))

    # 生成 vercel.json：
    #  - gzip 过的路径加 Content-Encoding 头（浏览器自动解压）；
    #  - 数据文件（目录/详情）加缓存头：1 小时强缓存，过期后后台刷新 1 天，
    #    重复访问不用每次重新下 400KB 的目录。HTML 不缓存，部署后立即生效。
    headers = []
    for rel, _data, gzipped in jobs:
        if gzipped:
            headers.append({
                'source': '/' + rel,
                'headers': [{'key': 'Content-Encoding', 'value': 'gzip'}],
            })
    headers.append({
        'source': '/data/catalog.json',
        'headers': [{'key': 'Cache-Control',
                     'value': 'public, max-age=3600, stale-while-revalidate=86400'}],
    })
    headers.append({
        'source': '/data/details/:path*',
        'headers': [{'key': 'Cache-Control',
                     'value': 'public, max-age=3600, stale-while-revalidate=86400'}],
    })
    vercel_json = json.dumps({'headers': headers}, ensure_ascii=False).encode('utf-8')
    jobs.append(('vercel.json', vercel_json, False))

    # 播放代理函数（不在 out/ 里，单独加进来；部署后就是 /api/*）
    api_dir = os.path.join(BASE_DIR, 'api')
    for fn in sorted(os.listdir(api_dir)):
        if fn.endswith('.js'):
            with open(os.path.join(api_dir, fn), 'rb') as f:
                jobs.append(('api/' + fn, f.read(), False))
    log('已加入 api/ 下的函数文件：%s'
        % ', '.join(fn for fn in sorted(os.listdir(api_dir))
                    if fn.endswith('.js')))

    # 逐个上传（内容没变的直接用旧记录，跳过）
    files = []
    skipped = 0
    for i, (rel, data, _gz) in enumerate(jobs, 1):
        s, size = sha1(data), len(data)
        old = state.get(rel)
        if old and old.get('sha') == s and old.get('size') == size:
            files.append({'file': rel, 'sha': s, 'size': size})
            skipped += 1
            continue
        s, size = upload_one(rel, data)
        files.append({'file': rel, 'sha': s, 'size': size})
        state[rel] = {'sha': s, 'size': size}
        save_state(state)
        log('  [%d/%d] 已上传 %s (%d 字节)' % (i, len(jobs), rel, size))
    if skipped:
        log('跳过未改动的 %d 个文件（用旧的上传记录）' % skipped)

    # 创建部署（不写 target，默认就是 preview）
    body = {'name': PROJECT_NAME, 'project': PROJECT_ID, 'files': files}
    dep = call_tool('create_deployment',
                    {'requestBody': body, 'slug': TEAM_SLUG})
    log('create_deployment 原始返回：%s'
        % json.dumps(dep, ensure_ascii=False)[:800])
    if isinstance(dep, dict) and isinstance(dep.get('deployment'), dict):
        dep = dep['deployment']
    dep_id = dep.get('id') or dep.get('uid') if isinstance(dep, dict) else None
    url = dep.get('url') if isinstance(dep, dict) else None
    if not dep_id:
        # 兜底：从项目最新部署里取
        lst = call_tool('list_deployments',
                        {'projectId': PROJECT_ID, 'slug': TEAM_SLUG})
        ds = (lst.get('deployments') or {}).get('deployments') or []
        if ds:
            dep_id, url = ds[0].get('id'), ds[0].get('url')
    log('部署已创建：id=%s url=%s' % (dep_id, url))
    if not dep_id:
        log('拿不到部署 id，请到 Vercel 后台查看')
        sys.exit(1)

    # 轮询状态
    for _ in range(60):
        time.sleep(5)
        cur = call_tool('get_deployment',
                        {'idOrUrl': dep_id, 'slug': TEAM_SLUG})
        if not isinstance(cur, dict):
            log('  状态查询返回：%s' % str(cur)[:300])
            continue
        state_name = cur.get('readyState')
        log('  状态：%s' % state_name)
        if state_name == 'READY':
            u = cur.get('url') or url
            log('上线：https://%s' % u)
            print('PREVIEW_URL=https://%s' % u)
            return
        if state_name in ('ERROR', 'CANCELED'):
            log('部署失败：%s' % json.dumps(cur, ensure_ascii=False)[:1000])
            sys.exit(1)
    log('轮询超时，请到 Vercel 后台查看部署状态')
    sys.exit(1)


if __name__ == '__main__':
    main()
