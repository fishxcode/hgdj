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

流程：
  1. 遍历 out/，逐个 upload_file（小文件原样传，大文件 gzip 后传）；
  2. 生成 vercel.json（给 gzip 过的路径加 Content-Encoding 头），一起上传；
  3. create_deployment，用 {file, sha, size} 引用已上传的文件；
  4. 轮询 get_deployment 直到 READY，打印预览地址。

用法：
  python3 deploy_vercel.py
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
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')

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

    # 生成 vercel.json：给 gzip 过的路径加 Content-Encoding 头
    headers = []
    for rel, _data, gzipped in jobs:
        if gzipped:
            headers.append({
                'source': '/' + rel,
                'headers': [{'key': 'Content-Encoding', 'value': 'gzip'}],
            })
    vercel_json = json.dumps({'headers': headers}, ensure_ascii=False).encode('utf-8')
    jobs.append(('vercel.json', vercel_json, False))

    # 播放代理函数（不在 out/ 里，单独加进来；部署后就是 /api/*）
    api_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'api')
    for fn in sorted(os.listdir(api_dir)):
        if fn.endswith('.js'):
            with open(os.path.join(api_dir, fn), 'rb') as f:
                jobs.append(('api/' + fn, f.read(), False))
    log('已加入 api/ 下的函数文件：%s'
        % ', '.join(fn for fn in sorted(os.listdir(api_dir))
                    if fn.endswith('.js')))

    # 逐个上传
    files = []
    for i, (rel, data, _gz) in enumerate(jobs, 1):
        s, size = upload_one(rel, data)
        files.append({'file': rel, 'sha': s, 'size': size})
        log('  [%d/%d] 已上传 %s (%d 字节)' % (i, len(jobs), rel, size))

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
        state = cur.get('readyState')
        log('  状态：%s' % state)
        if state == 'READY':
            u = cur.get('url') or url
            log('上线：https://%s' % u)
            print('PREVIEW_URL=https://%s' % u)
            return
        if state in ('ERROR', 'CANCELED'):
            log('部署失败：%s' % json.dumps(cur, ensure_ascii=False)[:1000])
            sys.exit(1)
    log('轮询超时，请到 Vercel 后台查看部署状态')
    sys.exit(1)


if __name__ == '__main__':
    main()
