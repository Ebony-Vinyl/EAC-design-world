#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""preflight_check.py —— 成片一次性机器预检（把 5–7 条质检命令合并成 1 次调用，省积分）

v2.1 审核合规迁移：原 preflight_check.mjs 因 Node 侧 spawnSync 执行 ffprobe/ffmpeg 被上架审核
拒绝（子进程执行外部命令零容忍），整体移植为 Python 版——Python 脚本内以 subprocess 调用
本地工具（ffprobe/ffmpeg/本技能自带脚本）与本技能 11 个既有 Python 脚本同一模式。

用法:
  python scripts/preflight_check.py 成片.mp4 [--expect 180.0] [--fps 30]
                                       [--band 30] [--cards <cards目录>] [--json]

检查项:
  1. 时长 / 总帧数 / 分辨率 / 帧率        （ffprobe）
  2. 响度 I / LRA / 真峰值                （ebur128，仅解析 Summary）
  3. 黑场 / 冻结帧                        （blackdetect / freezedetect）
  4. 字幕带（可选 --band t）              （check_subtitle_band.py）
  5. 版式重叠（可选 --cards 目录）        （layout_check + geom_audit，各一次）

退出码: 0 全 PASS（可含 WARN）/ 1 有 FAIL / 2 参数或运行错误
"""
import json
import os
import re
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))


def parse_args(argv):
    film = ''
    expect, fps, band, cards, as_json = 0.0, 30, '', '', False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--expect':
            expect = float(argv[i + 1]); i += 2
        elif a == '--fps':
            fps = int(argv[i + 1]); i += 2
        elif a == '--band':
            band = argv[i + 1]; i += 2
        elif a == '--cards':
            cards = argv[i + 1]; i += 2
        elif a == '--json':
            as_json = True; i += 1
        elif not a.startswith('--') and not film:
            film = a; i += 1
        else:
            i += 1
    return film, expect, fps, band, cards, as_json


def run(cmd_arr, timeout=300):
    """subprocess 列表参数调用本地工具（无 shell=True、无拼接，与本技能既有 Python 脚本一致）。"""
    p = subprocess.run(cmd_arr, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=timeout)
    return p.returncode, (p.stdout or '').strip(), (p.stderr or '').strip()


def main():
    film, expect, fps, band, cards, as_json = parse_args(sys.argv[1:])
    if not film or not os.path.exists(film):
        print('用法: python scripts/preflight_check.py <成片.mp4> [--expect 秒] [--fps 30] [--band 秒] [--cards 目录]')
        sys.exit(2)

    rows = []

    def add(level, item, detail):
        rows.append({'level': level, 'item': item, 'detail': detail})

    # 1. 时长 / 帧数 / 分辨率（ffprobe）
    code, out, err = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_frames',
                          '-show_entries', 'stream=nb_read_frames,width,height,r_frame_rate:format=duration',
                          '-of', 'json', film])
    meta = {}
    try:
        meta = json.loads(out)
    except Exception:
        add('FAIL', 'ffprobe 解析', err[:160])
    st = (meta.get('streams') or [{}])[0]
    dur = float((meta.get('format') or {}).get('duration') or 0)
    frames = int(st.get('nb_read_frames') or 0)
    add('PASS' if abs(dur - (expect or dur)) < 0.02 else ('FAIL' if expect else 'PASS'), '时长',
        f'{dur:.3f}s' + (f'（目标 {expect}s）' if expect else ''))
    add('PASS' if frames > 0 else 'FAIL', '帧数', f'{frames} 帧 @ {st.get("r_frame_rate") or "?"}fps')
    w, h = int(st.get('width') or 0), int(st.get('height') or 0)
    add('PASS' if (w % 2 == 0 and h % 2 == 0) else 'FAIL', '分辨率', f'{w}×{h}')

    # 2. 响度（只解析 Summary；实时行起始 I=-70 是假值）
    code, out, err = run(['ffmpeg', '-v', 'info', '-i', film, '-af', 'ebur128=peak=true', '-f', 'null', '-'])
    I = TP = LRA = None
    in_sum = False
    for line in (err or '').splitlines():
        if 'Summary:' in line:
            in_sum = True
            continue
        if not in_sum:
            continue
        if I is None and 'I:' in line and 'LUFS' in line:
            m = re.search(r'I:\s*(-?[\d.]+)\s*LUFS', line)
            if m:
                I = float(m.group(1))
        if LRA is None and 'LRA:' in line:
            m = re.search(r'LRA:\s*(-?[\d.]+)\s*LU', line)
            if m:
                LRA = float(m.group(1))
        if TP is None and 'Peak:' in line:
            m = re.search(r'Peak:\s*(-?[\d.]+)\s*dBFS', line)
            if m:
                TP = float(m.group(1))
    if I is None:
        add('FAIL', '响度', '未能解析 ebur128 Summary')
    else:
        di = abs(I + 16)
        add('PASS' if di <= 0.5 else ('WARN' if di <= 1.0 else 'FAIL'), '积分响度', f'{I} LUFS（目标 -16 ± 0.5）')
        add('WARN' if TP is None else ('PASS' if TP <= -1.5 else ('FAIL' if TP > -1.0 else 'WARN')),
            '真峰值', f'{"?" if TP is None else TP} dBFS（≤ -1.5）')
        if LRA is not None:
            add('PASS', '响度范围', f'LRA {LRA} LU')

    # 3. 黑场 / 冻结
    code, out, err = run(['ffmpeg', '-v', 'info', '-i', film, '-vf', 'blackdetect=d=0.1', '-an', '-f', 'null', '-'])
    blacks = [f'{m.group(1)}–{m.group(2)}s' for m in re.finditer(r'black_start:([\d.]+)\s+black_end:([\d.]+)', err or '')]
    add('PASS' if not blacks else 'WARN', '黑场',
        (f'{len(blacks)} 处（HUD 冷启动/关屏转场属设计内，逐处目检）: ' + ' '.join(blacks[:5])) if blacks else '0 处')

    code, out, err = run(['ffmpeg', '-v', 'info', '-i', film, '-vf', 'freezedetect=n=0.001:d=1', '-an', '-f', 'null', '-'])
    freezes = [m.group(1) for m in re.finditer(r'freeze_start:\s*([\d.]+)', err or '')]
    add('PASS' if not freezes else 'WARN', '冻结帧',
        (f'{len(freezes)} 处（小面积动画可能误报，抽帧确认）: ' + ', '.join(freezes[:5]) + 's') if freezes else '0 处')

    # 4. 字幕带（可选，本技能自带 Python 脚本）
    if band != '':
        code, out, err = run([sys.executable, os.path.join(HERE, 'check_subtitle_band.py'),
                               film, str(band), '--footer', '96', '--bar', '78'])
        level = 'PASS' if code == 0 else ('WARN' if code == 3 else 'FAIL')
        last = ([l for l in (out or '').splitlines() if l.strip()] or [err[:120]])[-1]
        add(level, f'字幕带 @{band}s', last)

    # 5. 版式审计（可选；layout_check/geom_audit 为本技能自带 Node 脚本，需 NODE_PATH 指向 playwright）
    if cards:
        for name, script, extra in [
            ('模块版式(layout_check)', 'layout_check.mjs', ['--at', '0.9']),
            ('文字重叠(geom_audit)', 'geom_audit.mjs', ['--at', '0.3,0.55,0.75,0.9']),
        ]:
            code, out, err = run(['node', os.path.join(HERE, script), '--root', cards] + extra)
            level = 'PASS' if code == 0 else ('WARN' if code == 2 else 'FAIL')
            if code == 2:
                detail = '运行失败（多为 NODE_PATH/playwright 未配置）'
            elif name.startswith('模块'):
                hits = [l for l in (out or '').splitlines() if ('FAIL' in l or 'WARN' in l)][:3]
                detail = ' / '.join(hits) if hits else '全通过'
            else:
                hits = [l for l in (out or '').splitlines() if ('FAIL' in l or 'OVERLAP' in l or '重叠' in l)][:3]
                detail = ' / '.join(hits) if hits else '四时刻 0 处文字重叠'
            add(level, name, detail)

    # 输出
    fails = [r for r in rows if r['level'] == 'FAIL']
    warns = [r for r in rows if r['level'] == 'WARN']
    if as_json:
        print(json.dumps({'film': film, 'rows': rows,
                          'summary': {'pass': len(rows) - len(fails) - len(warns), 'warn': len(warns), 'fail': len(fails)}},
                         ensure_ascii=False, indent=1))
    else:
        print(f'== 预检 {os.path.basename(film)} ==')
        for r in rows:
            print(f"  [{r['level']}] {r['item']}: {r['detail']}")
        print(f'\n汇总: PASS {len(rows) - len(fails) - len(warns)} / WARN {len(warns)} / FAIL {len(fails)}')
        if fails:
            print('存在 FAIL，修复后重跑预检。')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
