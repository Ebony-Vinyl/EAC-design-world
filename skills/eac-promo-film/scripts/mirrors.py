#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""镜像源配置：每个资源多条下载路径，按顺序自动回退。

实测日期 2026-12-08，可用性以当次实测为准。

设计原则：
    1. 每个资源类型给 2–4 条路径，主源失败自动切下一条
    2. 不把已知失效的地址写进默认链（但保留在注释里备查）
    3. 支持 --mirror-set 切换策略：cn（国内优先）/ global（官方优先）/ auto
"""
import sys

sys.stdout.reconfigure(encoding='utf-8')

# ─────────────────────────────────────────────────────────────
# npm registry
#   实测：npmmirror 200 / npmjs 200 / 华为云 200 / 腾讯 404（失效）
# ─────────────────────────────────────────────────────────────
NPM = {
    'cn': [
        'https://registry.npmmirror.com',
        'https://mirrors.huaweicloud.com/repository/npm/',
    ],
    'global': [
        'https://registry.npmjs.org',
        'https://registry.npmmirror.com',
    ],
}

# ─────────────────────────────────────────────────────────────
# PyPI index
#   实测：清华/阿里/腾讯/中科大 均 301 重定向（正常，跟随即可）
# ─────────────────────────────────────────────────────────────
PYPI = {
    'cn': [
        'https://pypi.tuna.tsinghua.edu.cn/simple',
        'https://mirrors.aliyun.com/pypi/simple',
        'https://mirrors.ustc.edu.cn/pypi/simple',
    ],
    'global': [
        'https://pypi.org/simple',
        'https://pypi.tuna.tsinghua.edu.cn/simple',
    ],
}

# ─────────────────────────────────────────────────────────────
# Playwright 浏览器二进制
#   实测：npmmirror 的 /-/binary/playwright 200（正确路径）
#         cdn.npmmirror.com/binaries/ 404（旧路径，已失效）
# ─────────────────────────────────────────────────────────────
PLAYWRIGHT_HOST = {
    'cn': [
        'https://registry.npmmirror.com/-/binary/playwright',
    ],
    'global': [
        'https://playwright.azureedge.net',
        'https://registry.npmmirror.com/-/binary/playwright',
    ],
}

# ─────────────────────────────────────────────────────────────
# GitHub 仓库 / Release 代理
#   实测：gh-proxy.com 200 / ghfast.top 200
#         ghproxy.net、mirror.ghproxy.com 000（不可用）
# ─────────────────────────────────────────────────────────────
GITHUB_PROXY = {
    'cn': [
        'https://gh-proxy.com/',
        'https://ghfast.top/',
    ],
    'global': [
        '',                       # 空串表示直连
        'https://gh-proxy.com/',
        'https://ghfast.top/',
    ],
}

# ─────────────────────────────────────────────────────────────
# 通用文件（字体 / 纹理 / raw 文件）
#   实测：raw.githubusercontent 200 / jsDelivr 200 / gh-proxy 包装 200
# ─────────────────────────────────────────────────────────────
RAW_HOSTS = {
    'cn': [
        'https://gh-proxy.com/{}',
        'https://ghfast.top/{}',
        '{}',                                        # 直连兜底
    ],
    'global': [
        '{}',                                        # 直连优先
        'https://gh-proxy.com/{}',
        'https://ghfast.top/{}',
    ],
}

# jsDelivr 作为独立候选（CDN，国内一般可达）
JSDELIVR = 'https://cdn.jsdelivr.net/gh/{user}/{repo}@{ref}/{path}'


def pick(kind, mode='cn'):
    """按策略取某类资源的候选列表。"""
    table = {
        'npm': NPM,
        'pypi': PYPI,
        'playwright': PLAYWRIGHT_HOST,
        'github_proxy': GITHUB_PROXY,
        'raw': RAW_HOSTS,
    }[kind]
    return list(table.get(mode) or table['cn'])


def raw_candidates(url, mode='cn'):
    """把 raw.githubusercontent URL 展开成多候选。

    输入: https://raw.githubusercontent.com/google/fonts/main/ofl/x/y.ttf
    输出: [gh-proxy 包装, ghfast 包装, 直连, jsDelivr]
    """
    prefix = 'https://raw.githubusercontent.com/'
    out = []
    if url.startswith(prefix):
        for tpl in RAW_HOSTS.get(mode, RAW_HOSTS['cn']):
            out.append(tpl.format(url))
        # jsDelivr：raw.githubusercontent.com/{user}/{repo}/{ref}/{path}
        rest = url[len(prefix):]
        parts = rest.split('/', 3)
        if len(parts) == 4:
            user, repo, ref, path = parts
            out.append(JSDELIVR.format(user=user, repo=repo, ref=ref, path=path))
    else:
        out.append(url)
    # 去重保序
    seen, uniq = set(), []
    for u in out:
        if u not in seen:
            seen.add(u)
            uniq.append(u)
    return uniq


def test_all():
    """实测所有候选，打印可用性。"""
    import urllib.request
    print('实测各镜像（2026-12-08）\n' + '=' * 60)

    def probe(url, timeout=10):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'dsh'})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception:
            return 0

    for kind, table in [('npm', NPM), ('pypi', PYPI),
                        ('playwright', PLAYWRIGHT_HOST),
                        ('github_proxy', GITHUB_PROXY)]:
        print(f'\n{kind}:')
        for mode, urls in table.items():
            print(f'  [{mode}]')
            for u in urls:
                if not u:
                    print(f'      --  （直连）')
                    continue
                print(f'      {probe(u):>4}  {u}')

    sample = 'https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-Black.ttf'
    print('\nraw 候选（示例字体）:')
    for u in raw_candidates(sample, 'cn'):
        print(f'      {probe(u, 20):>4}  {u[:88]}')


if __name__ == '__main__':
    if '--test' in sys.argv:
        test_all()
    else:
        print('用法: python scripts/mirrors.py --test')
        print('\n各资源候选数:')
        for k in ('npm', 'pypi', 'playwright', 'github_proxy'):
            for m in ('cn', 'global'):
                print(f'  {k:<14} {m:<7} {len(pick(k, m))} 条')
