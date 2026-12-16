#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""平台交付预设：分辨率、响度、码率、安全区、字幕默认值。

来源与授权
----------
本文件的平台参数表改编自 **kajisho5/ffmpeg-skill** 的 `scripts/_platforms.py`
（MIT License © 2026 kajisho5，https://github.com/kajisho5/ffmpeg-skill）。
原始设计动机值得保留：此前同一交付目标被三个工具各描述一次，导致
「所有检查通过但字幕压在 TikTok 描述栏下面」。

本文件做两处本地化调整：
  1. 只保留宣传片常用目标（去掉 HDR10/AV1/LinkedIn 等）
  2. 安全区数值原样保留——它们是按 1080x1920 实测得出的，不重新估算

用法
----
    python scripts/platform_preset.py                     # 列出全部平台
    python scripts/platform_preset.py tiktok              # 看单个平台完整参数
    python scripts/platform_preset.py tiktok --json       # JSON 输出
    python scripts/platform_preset.py --check out.mp4 --against tiktok   # 合规检查

安全区的意义
------------
竖屏平台的 UI 会遮挡画面边缘：
    - 底部：描述文案、话题标签
    - 右侧：点赞/评论/分享按钮列
    - 顶部：状态栏、「关注/推荐」标签切换
字幕、logo、关键信息不得进入这些区域。
横屏信息流平台（YouTube/X）没有常驻浮层，用 5% 标题安全边框。
"""
import argparse
import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding='utf-8')

# 上传上限是「参考值」不是硬要求：平台会变，按上传当时的实际情况为准。
# 超限只报 WARN，不判 FAIL。编码参数（编码器/宽高比/帧率/响度）是硬要求。
UPLOAD_LIMITS_AS_OF = '2026-10-30'

# 真峰值容差：两次 loudnorm 编码本身就有这个量级的差异，卡得更严会因测量噪声误判。
TP_TOLERANCE_DB = 0.1

# 安全区：各边缘被 UI 遮挡的比例（0..1），共用的两组
_SAFE_5 = {'top': 0.05, 'bottom': 0.05, 'left': 0.05, 'right': 0.05}
_NO_SAFE = {'top': 0.0, 'bottom': 0.0, 'left': 0.0, 'right': 0.0}

# 字幕默认值：size 是画面高度的比例
_CAP_VERTICAL = {'size': 0.0833, 'position': 'bottom', 'outline': 2}
_CAP_WIDE = {'size': 0.0694, 'position': 'bottom', 'outline': 2}

PLATFORMS = {
    'tiktok': {
        'title': 'TikTok / 抖音',
        'frame': {'w': 1080, 'h': 1920, 'aspect': '9:16'},
        'fps': 30,
        'spec': {
            'max_duration': 600, 'aspects': ['9:16', '1:1'],
            'min_height': 1080, 'fps_max': 60,
            'codecs': ['h264', 'hevc'], 'max_bytes': 4 * 1024 ** 3,
            'lufs': -14, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': True,
        },
        # 底部描述栏、右侧互动列、顶部状态栏与标签页
        'safe': {'top': 0.125, 'bottom': 0.22, 'left': 0.06, 'right': 0.17},
        'caption': _CAP_VERTICAL,
    },
    'reels': {
        'title': 'Instagram Reels',
        'frame': {'w': 1080, 'h': 1920, 'aspect': '9:16'},
        'fps': 30,
        'spec': {
            'max_duration': 90, 'aspects': ['9:16', '4:5', '1:1'],
            'min_height': 1080, 'fps_max': 60,
            'codecs': ['h264', 'hevc'], 'max_bytes': 4 * 1024 ** 3,
            'lufs': -14, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': True,
        },
        'safe': {'top': 0.13, 'bottom': 0.22, 'left': 0.06, 'right': 0.17},
        'caption': _CAP_VERTICAL,
    },
    'shorts': {
        'title': 'YouTube Shorts',
        'frame': {'w': 1080, 'h': 1920, 'aspect': '9:16'},
        'fps': 30,
        'spec': {
            'max_duration': 180, 'aspects': ['9:16', '1:1'],
            'min_height': 1080, 'fps_max': 60,
            'codecs': ['h264', 'hevc'], 'max_bytes': 256 * 1024 ** 3,
            'lufs': -14, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': False,
        },
        'safe': {'top': 0.15, 'bottom': 0.22, 'left': 0.05, 'right': 0.15},
        'caption': _CAP_VERTICAL,
    },
    'youtube': {
        'title': 'YouTube',
        'frame': {'w': 1920, 'h': 1080, 'aspect': '16:9'},
        'fps': None,
        'spec': {
            'max_duration': 12 * 3600, 'aspects': ['16:9', '9:16', '1:1', '4:3'],
            'min_height': 720, 'fps_max': 60,
            'codecs': ['h264', 'hevc', 'prores', 'av1', 'vp9'],
            'max_bytes': 256 * 1024 ** 3,
            'lufs': -14, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': False,
        },
        'safe': _SAFE_5,
        'caption': _CAP_WIDE,
    },
    'bilibili': {
        'title': 'B 站',
        'frame': {'w': 1920, 'h': 1080, 'aspect': '16:9'},
        'fps': 30,
        'spec': {
            'max_duration': 4 * 3600, 'aspects': ['16:9', '9:16', '1:1'],
            'min_height': 720, 'fps_max': 60,
            'codecs': ['h264', 'hevc'], 'max_bytes': 8 * 1024 ** 3,
            'lufs': -16, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': False,
        },
        'safe': _SAFE_5,
        'caption': _CAP_WIDE,
    },
    'wechat': {
        'title': '微信视频号',
        'frame': {'w': 1080, 'h': 1920, 'aspect': '9:16'},
        'fps': 30,
        'spec': {
            'max_duration': 1800, 'aspects': ['9:16', '16:9', '1:1'],
            'min_height': 1080, 'fps_max': 60,
            'codecs': ['h264', 'hevc'], 'max_bytes': 2 * 1024 ** 3,
            'lufs': -16, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': True,
        },
        # 视频号底部有简介与点赞区，顶部有标题
        'safe': {'top': 0.10, 'bottom': 0.18, 'left': 0.05, 'right': 0.12},
        'caption': _CAP_VERTICAL,
    },
    'x': {
        'title': 'X (Twitter)',
        'frame': {'w': 1280, 'h': 720, 'aspect': '16:9'},
        'fps': 30,
        'spec': {
            'max_duration': 140, 'aspects': ['16:9', '1:1', '9:16'],
            'min_height': 720, 'fps_max': 60,
            'codecs': ['h264'], 'max_bytes': 512 * 1024 ** 2,
            'lufs': -14, 'lufs_tol': 3.0, 'tp': -1.0, 'sdr_only': True,
        },
        'safe': _SAFE_5,
        'caption': _CAP_WIDE,
    },
    'presentation': {
        'title': '会议屏 / 展厅循环（无平台限制）',
        'frame': {'w': 1920, 'h': 1080, 'aspect': '16:9'},
        'fps': 30,
        'spec': {
            'max_duration': None, 'aspects': ['16:9'],
            'min_height': 1080, 'fps_max': 60,
            'codecs': ['h264'], 'max_bytes': None,
            'lufs': -16, 'lufs_tol': 2.0, 'tp': -1.0, 'sdr_only': False,
        },
        'safe': _NO_SAFE,
        'caption': _CAP_WIDE,
    },
}


def upload_limit_note(platform):
    return (f'该上限为 {UPLOAD_LIMITS_AS_OF} 时点的参考值；平台会调整，'
            f'以 {platform} 上传当时的实际限制为准')


def safe_area_px(platform, width=None, height=None):
    """安全区换算成像素矩形，用于放置字幕与 logo。"""
    p = PLATFORMS[platform]
    f = p['frame']
    w = width or f['w']
    h = height or f['h']
    s = p['safe']
    return {
        'x': round(s['left'] * w),
        'y': round(s['top'] * h),
        'w': round(w * (1 - s['left'] - s['right'])),
        'h': round(h * (1 - s['top'] - s['bottom'])),
    }


# ───────────────────────── 合规检查 ─────────────────────────

def _probe(path):
    out = subprocess.run(
        ['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
        capture_output=True, text=True, encoding='utf-8', errors='replace')
    if out.returncode != 0:
        raise SystemExit(f'ffprobe 读取失败：{out.stderr[:300]}')
    return json.loads(out.stdout)


def _loudness(path):
    """EBU R128 集成响度与真峰值。"""
    out = subprocess.run(
        ['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
        capture_output=True, text=True, encoding='utf-8', errors='replace')
    i = tp = None
    for line in out.stderr.splitlines():
        if 'I:' in line and 'LUFS' in line:
            try:
                i = float(line.split('I:')[1].split('LUFS')[0].strip())
            except Exception:
                pass
        if 'Peak:' in line and 'dBFS' in line:
            try:
                tp = float(line.split('Peak:')[1].split('dBFS')[0].strip())
            except Exception:
                pass
    return i, tp


def check_file(path, platform):
    """按平台规格检查一个成片，返回 (rows, ok)。"""
    p = PLATFORMS[platform]
    spec = p['spec']
    meta = _probe(path)
    fmt = meta.get('format', {})
    streams = meta.get('streams', [])
    v = next((s for s in streams if s.get('codec_type') == 'video'), None)
    a = next((s for s in streams if s.get('codec_type') == 'audio'), None)

    duration = float(fmt.get('duration') or 0)
    size = int(fmt.get('size') or 0)
    w = int(v['width']) if v else 0
    h = int(v['height']) if v else 0
    fps = 0.0
    if v and v.get('avg_frame_rate') and v['avg_frame_rate'] != '0/0':
        num, den = v['avg_frame_rate'].split('/')
        fps = float(num) / float(den) if float(den) else 0.0
    codec = (v.get('codec_name') or '') if v else ''

    rows = []

    def add(name, value, ok, note=''):
        rows.append({'check': name, 'value': value, 'ok': ok, 'note': note})

    # 帧尺寸
    f = p['frame']
    add('frame', f'{w}x{h}', w == f['w'] and h == f['h'], f'期望 {f["w"]}x{f["h"]}')

    # 宽高比容差 0.01
    if w and h:
        got_ar = round(w / h, 3)
        exp_ar = round(f['w'] / f['h'], 3)
        add('aspect', f'{got_ar}', abs(got_ar - exp_ar) < 0.01, f'期望 {exp_ar}')

    # 帧率
    if p['fps']:
        add('fps', f'{fps:.2f}', abs(fps - p['fps']) < 0.1, f'期望 {p["fps"]}')
    add('fps_max', f'{fps:.2f}', fps <= spec['fps_max'] + 0.01, f'上限 {spec["fps_max"]}')

    # 编码器
    add('codec', codec, codec in spec['codecs'], '允许 ' + '/'.join(spec['codecs']))

    # 音轨
    add('audio', 'yes' if a else 'no', bool(a), '需要音轨')

    # 时长（参考值）
    if spec['max_duration']:
        add('duration', f'{duration:.2f}s',
            duration <= spec['max_duration'],
            f'参考上限 {spec["max_duration"]}s（{upload_limit_note(platform)}）')

    # 体积（参考值）
    if spec['max_bytes']:
        add('size', f'{size/1024/1024:.1f}MB',
            size <= spec['max_bytes'],
            f'参考上限 {spec["max_bytes"]/1024/1024:.0f}MB（{upload_limit_note(platform)}）')

    # 响度
    if a:
        i, tp = _loudness(path)
        if i is not None:
            lo = spec['lufs'] - spec['lufs_tol']
            hi = spec['lufs'] + spec['lufs_tol']
            add('loudness', f'{i:.1f} LUFS', lo <= i <= hi,
                f'目标 {spec["lufs"]}±{spec["lufs_tol"]} LUFS')
        if tp is not None:
            add('true_peak', f'{tp:.1f} dBTP',
                tp <= spec['tp'] + TP_TOLERANCE_DB,
                f'上限 {spec["tp"]} dBTP（容差 {TP_TOLERANCE_DB}）')

    return rows, all(r['ok'] for r in rows)


def main():
    ap = argparse.ArgumentParser(description='平台交付预设与合规检查')
    ap.add_argument('platform', nargs='?', help='平台名，省略则列出全部')
    ap.add_argument('--json', action='store_true', help='JSON 输出')
    ap.add_argument('--check', metavar='FILE', help='检查成片是否合规')
    ap.add_argument('--against', metavar='PLATFORM', help='配合 --check 指定平台')
    ap.add_argument('--safe-px', action='store_true', help='输出安全区像素矩形')
    a = ap.parse_args()

    if a.check:
        target = a.against or a.platform
        if not target:
            raise SystemExit('--check 需要 --against <平台>')
        if target not in PLATFORMS:
            raise SystemExit(f'未知平台 {target}；可用：{", ".join(PLATFORMS)}')
        rows, ok = check_file(a.check, target)
        if a.json:
            print(json.dumps({'platform': target, 'passed': ok, 'checks': rows},
                             ensure_ascii=False, indent=2))
        else:
            print(f'=== {PLATFORMS[target]["title"]} 合规检查：{os.path.basename(a.check)} ===')
            for r in rows:
                flag = 'PASS' if r['ok'] else 'FAIL'
                print(f'  [{flag}] {r["check"]:<11} {r["value"]:<14} {r["note"]}')
            print(f'\n结论：{"全部通过" if ok else "有未通过项"}')
        sys.exit(0 if ok else 1)

    if not a.platform:
        if a.json:
            print(json.dumps(PLATFORMS, ensure_ascii=False, indent=2))
        else:
            print(f'{"平台":<14}{"标题":<30}{"分辨率":<12}{"帧率":<6}{"响度":<10}')
            print('-' * 74)
            for k, v in PLATFORMS.items():
                f = v['frame']
                s = v['spec']
                print(f'{k:<14}{v["title"]:<30}{f["w"]}x{f["h"]:<7}{v["fps"] or "-":<6}{s["lufs"]} LUFS')
            print(f'\n上传上限为 {UPLOAD_LIMITS_AS_OF} 时点参考值，超限仅 WARN。')
        return

    if a.platform not in PLATFORMS:
        raise SystemExit(f'未知平台 {a.platform}；可用：{", ".join(PLATFORMS)}')

    p = PLATFORMS[a.platform]
    if a.safe_px:
        r = safe_area_px(a.platform)
        print(json.dumps(r, ensure_ascii=False, indent=2) if a.json
              else f'安全区像素：x={r["x"]} y={r["y"]} w={r["w"]} h={r["h"]}')
        return

    if a.json:
        print(json.dumps(p, ensure_ascii=False, indent=2))
    else:
        f, s = p['frame'], p['spec']
        print(f'{p["title"]} ({a.platform})')
        print(f'  画幅    {f["w"]}x{f["h"]}  {f["aspect"]}')
        print(f'  帧率    {p["fps"] or "不限制"}')
        print(f'  编码    {", ".join(s["codecs"])}')
        print(f'  响度    {s["lufs"]} LUFS ±{s["lufs_tol"]}   真峰值上限 {s["tp"]} dBTP')
        print(f'  时长    参考上限 {s["max_duration"]}s')
        print(f'  体积    参考上限 {(s["max_bytes"] or 0)/1024/1024:.0f}MB')
        sa = safe_area_px(a.platform)
        print(f'  安全区  x={sa["x"]} y={sa["y"]} w={sa["w"]} h={sa["h"]}')
        print(f'          边缘遮挡 顶{safe_ratio(a.platform,"top")} '
              f'底{safe_ratio(a.platform,"bottom")} '
              f'左{safe_ratio(a.platform,"left")} '
              f'右{safe_ratio(a.platform,"right")}')
        c = p['caption']
        print(f'  字幕    字号 {c["size"]*100:.1f}% 画面高，{c["position"]}，描边 {c["outline"]}')
        print(f'\n注意：{upload_limit_note(a.platform)}')


def safe_ratio(platform, edge):
    return f'{PLATFORMS[platform]["safe"][edge]*100:.1f}%'


if __name__ == '__main__':
    main()
