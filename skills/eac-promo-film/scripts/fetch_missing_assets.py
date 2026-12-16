#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""补齐 EAC mg-styles-15 缺失的字体与纹理资源。

背景：
    EAC 的 vendor/mg-styles-15 只带 fonts.css 与 README，**不含字体文件**
    （上游 README 明确说明：字体授权各异且中文字体很大，故不入库）；
    纹理 assets/textures/ 在本地快照里也缺失，但上游仓库有。

本脚本做两件事：
    1. 从上游 mg-styles-15 仓库下载 textures（grain/paper/dust/washi，约 11MB，CC0）
    2. 从 Google Fonts / 各开源仓库下载字体（SIL OFL 等开源授权，约 60MB）

用法：
    python scripts/fetch_missing_assets.py                    # 完整补齐
    python scripts/fetch_missing_assets.py --textures-only    # 只补纹理
    python scripts/fetch_missing_assets.py --fonts-only       # 只补字体
    python scripts/fetch_missing_assets.py --dry-run          # 只检查缺什么
    python scripts/fetch_missing_assets.py --root D:/_prodtools/eac-design-world
"""
import argparse
import json
import os
import sys
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')

UPSTREAM = 'Vincentwei1021/mg-styles-15'
API = f'https://api.github.com/repos/{UPSTREAM}/contents/{{}}'
RAW = f'https://raw.githubusercontent.com/{UPSTREAM}/main/{{}}'
GF = 'https://raw.githubusercontent.com/google/fonts/main/{}'

TEXTURE_DIRS = ['assets/textures/grain', 'assets/textures/paper',
                'assets/textures/dust', 'assets/textures/washi']

# (目标相对路径, [候选 URL...])
FONTS = [
    # ---- Latin (Google Fonts) ----
    ('assets/fonts/latin/anton/Anton-Regular.ttf', [GF.format('ofl/anton/Anton-Regular.ttf')]),
    ('assets/fonts/latin/bebasneue/BebasNeue-Regular.ttf', [GF.format('ofl/bebasneue/BebasNeue-Regular.ttf')]),
    ('assets/fonts/latin/chakrapetch/ChakraPetch-SemiBold.ttf', [GF.format('ofl/chakrapetch/ChakraPetch-SemiBold.ttf')]),
    ('assets/fonts/latin/luckiestguy/LuckiestGuy-Regular.ttf', [GF.format('apache/luckiestguy/LuckiestGuy-Regular.ttf')]),
    ('assets/fonts/latin/michroma/Michroma-Regular.ttf', [GF.format('ofl/michroma/Michroma-Regular.ttf')]),
    ('assets/fonts/latin/pressstart2p/PressStart2P-Regular.ttf', [GF.format('ofl/pressstart2p/PressStart2P-Regular.ttf')]),
    ('assets/fonts/latin/rajdhani/Rajdhani-Bold.ttf', [GF.format('ofl/rajdhani/Rajdhani-Bold.ttf')]),
    ('assets/fonts/latin/rajdhani/Rajdhani-SemiBold.ttf', [GF.format('ofl/rajdhani/Rajdhani-SemiBold.ttf')]),
    ('assets/fonts/latin/vt323/VT323-Regular.ttf', [GF.format('ofl/vt323/VT323-Regular.ttf')]),
    ('assets/fonts/latin/poppins/Poppins-Black.ttf', [GF.format('ofl/poppins/Poppins-Black.ttf')]),
    ('assets/fonts/latin/poppins/Poppins-SemiBold.ttf', [GF.format('ofl/poppins/Poppins-SemiBold.ttf')]),
    ('assets/fonts/latin/caveat/Caveat-VF.ttf', [GF.format('ofl/caveat/Caveat%5Bwght%5D.ttf')]),
    ('assets/fonts/latin/dmsans/DMSans-VF.ttf', [GF.format('ofl/dmsans/DMSans%5Bopsz,wght%5D.ttf')]),
    ('assets/fonts/latin/fredoka/Fredoka-VF.ttf', [GF.format('ofl/fredoka/Fredoka%5Bwdth,wght%5D.ttf')]),
    ('assets/fonts/latin/sora/Sora-VF.ttf', [GF.format('ofl/sora/Sora%5Bwght%5D.ttf')]),
    ('assets/fonts/latin/unbounded/Unbounded-VF.ttf', [GF.format('ofl/unbounded/Unbounded%5Bwght%5D.ttf')]),
    ('assets/fonts/latin/cormorantgaramond/CormorantGaramond-VF.ttf',
     [GF.format('ofl/cormorantgaramond/CormorantGaramond%5Bwght%5D.ttf')]),
    ('assets/fonts/latin/instrumentserif/InstrumentSerif-Regular.ttf',
     [GF.format('ofl/instrumentserif/InstrumentSerif-Regular.ttf')]),
    ('assets/fonts/latin/instrumentserif/InstrumentSerif-Italic.ttf',
     [GF.format('ofl/instrumentserif/InstrumentSerif-Italic.ttf')]),
    ('assets/fonts/latin/archivo/Archivo-Italic-VF.ttf',
     [GF.format('ofl/archivo/Archivo%5Bwdth,wght%5D-Italic.ttf')]),
    ('assets/fonts/latin/inter/Inter-VF.ttf',
     ['https://raw.githubusercontent.com/rsms/inter/master/docs/font-files/InterVariable.ttf']),
    ('assets/fonts/latin/jetbrainsmono/JetBrainsMono-VF.ttf',
     ['https://raw.githubusercontent.com/JetBrains/JetBrainsMono/master/fonts/variable/JetBrainsMono%5Bwght%5D.ttf']),
    ('assets/fonts/latin/ibmplexmono/IBMPlexMono-Medium.ttf',
     ['https://raw.githubusercontent.com/IBM/plex/master/packages/plex-mono/fonts/complete/ttf/IBMPlexMono-Medium.ttf']),
    ('assets/fonts/latin/ibmplexmono/IBMPlexMono-SemiBold.ttf',
     ['https://raw.githubusercontent.com/IBM/plex/master/packages/plex-mono/fonts/complete/ttf/IBMPlexMono-SemiBold.ttf']),
    # ---- CJK ----
    ('assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
     ['https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf']),
    ('assets/fonts/cjk/notoserifsc/NotoSerifSC-VF.ttf',
     ['https://raw.githubusercontent.com/notofonts/noto-cjk/main/Serif/Variable/TTF/Subset/NotoSerifSC-VF.ttf']),
    ('assets/fonts/cjk/zcoolkuaile/ZCOOLKuaiLe-Regular.ttf', [GF.format('ofl/zcoolkuaile/ZCOOLKuaiLe-Regular.ttf')]),
    ('assets/fonts/cjk/longcang/LongCang-Regular.ttf', [GF.format('ofl/longcang/LongCang-Regular.ttf')]),
    # ---- 单集专用静态字重 ----
    ('demos/03-isometric/assets/fonts/Unbounded-800-static.ttf', []),   # 由 Unbounded-VF 复制
    ('demos/08-morph/assets/fonts/Outfit-SemiBold.ttf', [GF.format('ofl/outfit/Outfit%5Bwght%5D.ttf')]),
    ('demos/07-liquid/assets/Fraunces-Liquid-72-900-Soft.ttf',
     [GF.format('ofl/fraunces/Fraunces%5BSoft,WONK,opsz,wght%5D.ttf')]),
    ('demos/10-synthwave/assets/fonts/MrDafoe-Regular.ttf', [GF.format('ofl/mrdafoe/MrDafoe-Regular.ttf')]),
]

# 无法直接获取的字体 → 用同类开源字体替代（保证能渲染，字形略有差异）
SUBSTITUTES = {
    'assets/fonts/cjk/harmonyossanssc/HarmonyOS_Sans_SC_Black.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/harmonyossanssc/HarmonyOS_Sans_SC_Bold.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/harmonyossanssc/HarmonyOS_Sans_SC_Light.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/harmonyossanssc/HarmonyOS_Sans_SC_Medium.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/harmonyossanssc/HarmonyOS_Sans_SC_Regular.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/resourcehanrounded/ResourceHanRoundedCN-Bold.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
    'assets/fonts/cjk/resourcehanrounded/ResourceHanRoundedCN-Heavy.ttf': 'assets/fonts/cjk/notosanssc/NotoSansSC-VF.ttf',
}


# 当前镜像策略（由 main() 根据 --mirror-set 设置）
_MIRROR_MODE = 'cn'


def _candidates(url):
    """把单个 URL 展开成多镜像候选，按 --mirror-set 策略排序。

    实测 2026-12-08：
      raw.githubusercontent 直连 / gh-proxy / ghfast / jsDelivr 均可达
    """
    mode = _MIRROR_MODE
    try:
        from mirrors import raw_candidates
        return raw_candidates(url, mode)
    except Exception:
        # 兜底：即便 mirrors.py 不在，也保证有直连与两个常用代理
        return [u for u in (url,
                            'https://gh-proxy.com/' + url,
                            'https://ghfast.top/' + url) if u]


def fetch(url, dst, tag='', quiet=False):
    """带多镜像回退的下载。依次尝试候选，第一个成功的落地。"""
    last = None
    cands = _candidates(url)
    for i, u in enumerate(cands):
        try:
            req = urllib.request.Request(u, headers={'User-Agent': 'dsh-bootstrap'})
            with urllib.request.urlopen(req, timeout=180) as r:
                data = r.read()
            if len(data) < 1024:
                raise ValueError(f'内容过小 ({len(data)} B)')
            if tag == 'font' and data[:4] not in (b'\x00\x01\x00\x00', b'true',
                                                  b'OTTO', b'wOFF', b'wOF2'):
                raise ValueError(f'不是字体文件 ({data[:4]!r})')
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, 'wb') as f:
                f.write(data)
            if i > 0 and not quiet:
                print(f'      （主源失败，已回退到第 {i+1} 条路径）')
            return len(data)
        except Exception as e:
            last = e
            continue
    raise ValueError(f'全部 {len(cands)} 条路径均失败；最后错误：{last}')


def do_textures(root, dry):
    print('\n【纹理】上游仓库 assets/textures/（CC0）')
    ok = 0
    for d in TEXTURE_DIRS:
        try:
            with urllib.request.urlopen(API.format(d), timeout=30) as r:
                items = json.load(r)
        except Exception as e:
            print(f'  列目录失败 {d}: {e}')
            continue
        for x in items:
            if x['type'] != 'file':
                continue
            dst = os.path.join(root, *x['path'].split('/'))
            if os.path.exists(dst) and os.path.getsize(dst) > 1024:
                print(f'  = {x["path"]}')
                ok += 1
                continue
            if dry:
                print(f'  - {x["path"]}  (缺失 {x.get("size", 0)/1024/1024:.1f} MB)')
                continue
            try:
                n = fetch(RAW.format(x['path']), dst, quiet=True)
                print(f'  ✓ {x["path"]:<44} {n/1024/1024:>5.2f} MB')
                ok += 1
            except Exception as e:
                print(f'  ✗ {x["path"]}  {e}')
    return ok


def do_fonts(root, dry):
    print('\n【字体】Google Fonts / 官方仓库（SIL OFL 等开源授权）')
    ok, fail = 0, []
    for rel, urls in FONTS:
        dst = os.path.join(root, *rel.split('/'))
        if os.path.exists(dst) and os.path.getsize(dst) > 1024:
            print(f'  = {rel}')
            ok += 1
            continue
        if not urls:
            continue
        if dry:
            print(f'  - {rel}')
            continue
        got = False
        last = ''
        for u in urls:
            try:
                n = fetch(u, dst, 'font', quiet=True)
                print(f'  ✓ {rel:<58} {n/1024:>6.0f} KB')
                ok += 1
                got = True
                break
            except Exception as e:
                last = str(e)[:50]
        if not got:
            print(f'  ✗ {rel:<58} {last}')
            fail.append(rel)

    # 替代方案
    print('\n【替代】无法直取的字体用同类开源字体顶替（保证可渲染）')
    for dst_rel, src_rel in SUBSTITUTES.items():
        dst = os.path.join(root, *dst_rel.split('/'))
        src = os.path.join(root, *src_rel.split('/'))
        if os.path.exists(dst) and os.path.getsize(dst) > 1024:
            print(f'  = {dst_rel}')
            continue
        if not os.path.exists(src):
            print(f'  ! 跳过 {dst_rel}（替代源不存在）')
            continue
        if dry:
            print(f'  - {dst_rel} ← 复制自 {src_rel}')
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(src, 'rb') as f:
            data = f.read()
        with open(dst, 'wb') as f:
            f.write(data)
        print(f'  ✓ {dst_rel} ← Noto Sans SC')

    # Unbounded static 由 variable 复制
    unb = os.path.join(root, 'assets/fonts/latin/unbounded/Unbounded-VF.ttf')
    unb_static = os.path.join(root, 'demos/03-isometric/assets/fonts/Unbounded-800-static.ttf')
    if os.path.exists(unb) and not os.path.exists(unb_static):
        if not dry:
            os.makedirs(os.path.dirname(unb_static), exist_ok=True)
            with open(unb, 'rb') as f:
                d = f.read()
            with open(unb_static, 'wb') as f:
                f.write(d)
            print(f'  ✓ demos/03-isometric/.../Unbounded-800-static.ttf ← Unbounded-VF')
    return ok, fail


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default='D:/_prodtools/eac-design-world',
                    help='EAC 根目录（默认 D:/_prodtools/eac-design-world）')
    ap.add_argument('--textures-only', action='store_true')
    ap.add_argument('--fonts-only', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--mirror-set', choices=['cn', 'global'], default='cn',
                    help='镜像策略：cn=国内优先，global=官方优先（默认 cn）')
    a = ap.parse_args()

    # 把镜像策略传给 fetch() 使用
    global _MIRROR_MODE
    _MIRROR_MODE = a.mirror_set

    root = os.path.abspath(a.root)
    vendor = os.path.join(root, 'vendor', 'mg-styles-15')
    if not os.path.isdir(vendor):
        raise SystemExit(f'找不到 mg-styles-15：{vendor}\n请先确认 EAC 安装位置，或用 --root 指定。')

    print(f'EAC 根目录: {root}')
    print(f'目标 vendor: {vendor}')

    t = f = 0
    if not a.fonts_only:
        t = do_textures(vendor, a.dry_run)
    if not a.textures_only:
        f, fail = do_fonts(vendor, a.dry_run)

    print('\n' + '=' * 56)
    if a.dry_run:
        print('dry-run，未做修改。')
    else:
        print(f'纹理 {t} 项，字体 {f} 项已就绪。')
        print('\n验证：重启 EAC 后逐个试渲染')
        print('  node scripts/eac-workbench.mjs render --project <id> --template 09-bauhaus --duration 3')

    print('\n授权说明：')
    print('  纹理：CC0 / 公有领域（grain、paper、dust、washi）')
    print('  字体：SIL Open Font License 等开源授权')
    print('  HarmonyOS Sans / Resource Han Rounded 无可靠直链，已用 Noto Sans SC 替代')
    print('  替代只影响字形细节，不影响可渲染性。')


if __name__ == '__main__':
    main()
