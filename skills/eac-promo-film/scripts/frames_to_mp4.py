#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""frames_to_mp4.py —— 帧序列 PNG 合成 mp4（v2.1 审核合规迁移）

原 render.js / render_frames.js 在 Node 侧以子进程执行 ffmpeg 合成帧序列（上架审核对
Node 侧执行外部命令零容忍），合成步骤移植到本 Python 脚本（与本技能 11 个既有 Python
脚本的 subprocess ffmpeg 同一模式）。渲染器只负责输出帧目录。

用法:
  python scripts/frames_to_mp4.py <帧目录> <输出.mp4> <fps> [--frames N] [--keep]

  帧目录里的 PNG 命名兼容两种渲染器输出：000000.png（render_frames.js）/ f_0000.png（render.js）
  --frames N  显式限制总帧数（默认按目录里实际 PNG 数）
  --keep      合成后保留帧目录（默认删除）

退出码: 0 成功 / 1 ffmpeg 失败 / 2 参数错误
"""
import os
import re
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def main():
    argv = sys.argv[1:]
    keep = '--keep' in argv
    argv = [a for a in argv if a != '--keep']
    nframes = 0
    if '--frames' in argv:
        i = argv.index('--frames')
        nframes = int(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    if len(argv) < 3:
        print('用法: python scripts/frames_to_mp4.py <帧目录> <输出.mp4> <fps> [--frames N] [--keep]')
        sys.exit(2)
    frames_dir, out_mp4, fps = argv[0], argv[1], int(argv[2])

    if not os.path.isdir(frames_dir):
        print(f'[ERR] 帧目录不存在: {frames_dir}')
        sys.exit(2)

    pngs = sorted(f for f in os.listdir(frames_dir) if f.lower().endswith('.png'))
    if not pngs:
        print(f'[ERR] 帧目录里没有 PNG: {frames_dir}')
        sys.exit(2)

    # 识别帧命名模式：000000.png / f_0000.png
    if re.match(r'^\d{6}\.png$', pngs[0], re.I):
        pattern = '%06d.png'
    elif re.match(r'^f_\d{4}\.png$', pngs[0], re.I):
        pattern = 'f_%04d.png'
    else:
        print(f'[ERR] 无法识别帧命名（首帧 {pngs[0]}，支持 000000.png / f_0000.png 两种）')
        sys.exit(2)

    total = nframes or len(pngs)
    os.makedirs(os.path.dirname(os.path.abspath(out_mp4)) or '.', exist_ok=True)

    cmd = ['ffmpeg', '-y', '-v', 'error',
           '-framerate', str(fps), '-start_number', '0',
           '-i', os.path.join(frames_dir, pattern),
           '-frames:v', str(total),
           '-c:v', 'libx264', '-preset', 'medium', '-crf', '16',
           '-pix_fmt', 'yuv420p', '-r', str(fps), '-an', out_mp4]
    print(f'[..] 合成 {total} 帧 @ {fps}fps → {out_mp4}')
    p = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if p.returncode != 0:
        print('[ERR] ffmpeg 失败:')
        print((p.stderr or '')[:800])
        sys.exit(1)

    if not keep:
        import shutil
        # 安全护栏：只清理"纯帧目录"（只有 PNG、≥3 帧、非盘根）。传入工程素材目录时宁可不删。
        absd = os.path.abspath(frames_dir)
        others = [f for f in os.listdir(frames_dir) if not f.lower().endswith('.png')]
        if others or len(pngs) < 3 or os.path.dirname(absd) == absd:
            print(f'[WARN] 帧目录含非帧文件或层级异常，跳过自动清理（保留 {frames_dir}，确认后可手动删除）')
        else:
            shutil.rmtree(frames_dir, ignore_errors=True)
            print(f'[OK] 完成 {out_mp4}（帧目录已清理）')
    else:
        print(f'[OK] 完成 {out_mp4}（帧目录保留: {frames_dir}）')


if __name__ == '__main__':
    main()
