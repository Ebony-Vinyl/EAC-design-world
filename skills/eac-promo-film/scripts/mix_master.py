# -*- coding: utf-8 -*-
"""
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
mix_master.py — 旁白 + 配乐混音，含温和闪避（v2）

解决两个真实问题（客户明确反馈）：
1. 配音出现时配乐被消音太多，与无配音时差距过大
2. 逗号等短停顿处，配乐突然拉高又突然被压 → 抽吸感

关键设计：
- 旁白分两路：一路混音，一路做侧链键
- 【键信号先做慢速包络】低通 + 强压缩 → 短停顿不会让键电平掉下来
- 闪避参数温和：threshold 0.08 / ratio 2.2 / attack 180ms / release 900ms

用法：
    python mix_master.py voice.wav music.wav out.wav [--total 236.967]

量化验收（强烈建议跑）：
    计算「配乐原轨 减 成片轨」的 dB 差，看波动
    - 最大压低量应 ≤ 4 dB（过激参数会到 14 dB）
    - 50ms 内跳变 > 2dB 的次数应 ≤ 60（过激会到 435）
"""
import subprocess, sys, os

FF = "ffmpeg"
FFPROBE = "ffprobe"

# 闪避参数（过激 → 温和 的对照见 SKILL.md 阶段八）
DUCK = dict(
    threshold=0.08,   # 原 0.02 太低，稍有动静就触发
    ratio=2.2,        # 原 9 太狠，一压 14dB
    attack=180,       # 原 8ms 瞬间硬压
    release=900,      # 原 300ms 太短，逗号停顿处抽吸
    knee=6,
)

VOICE_GAIN = 1.34
MUSIC_GAIN = 0.85
TOTAL = 236.966667
LOCALNORM = "loudnorm=I=-16:TP=-1.5:LRA=11:linear=true"


def dur(p):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", p], capture_output=True)
    try:
        return float(r.stdout.decode().strip())
    except Exception:
        return 0.0


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    voice, music, out = sys.argv[1], sys.argv[2], sys.argv[3]
    total = TOTAL
    for i, a in enumerate(sys.argv):
        if a == "--total":
            total = float(sys.argv[i + 1])

    for p in (voice, music):
        if not os.path.exists(p):
            print("缺文件:", p)
            sys.exit(1)

    fc = (
        # 旁白分两路：vo 用于混音，vokey0 用于做侧链键
        "[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,volume=%.2f,asplit=2[vo][vokey0];"
        # 键信号做慢速包络：低通 + 强压缩 → 消除逗号停顿引发的抽吸
        "[vokey0]lowpass=f=6,"
        "acompressor=threshold=0.02:ratio=20:attack=120:release=900:makeup=1[key];"
        "[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo,volume=%.2f[mu];"
        # 温和闪避
        "[mu][key]sidechaincompress=threshold=%.3f:ratio=%.2f:attack=%d:release=%d:"
        "knee=%d:link=maximum:detection=rms[duck];"
        # 混合 + 限幅 + 响度标准化
        "[vo][duck]amix=inputs=2:duration=longest:normalize=0,apad,atrim=0:%.6f,"
        "alimiter=limit=0.84:attack=4:release=60,"
        "%s,aresample=48000[a]"
    ) % (VOICE_GAIN, MUSIC_GAIN, DUCK["threshold"], DUCK["ratio"],
         DUCK["attack"], DUCK["release"], DUCK["knee"], total, LOCALNORM)

    r = subprocess.run([FF, "-hide_banner", "-y", "-loglevel", "error",
                        "-i", voice, "-i", music,
                        "-filter_complex", fc, "-map", "[a]",
                        "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", out],
                       capture_output=True)
    if r.returncode != 0:
        print(r.stderr.decode("utf-8", "replace")[-800:])
        sys.exit(1)
    print("混音完成: %s  %.3fs" % (out, dur(out)))

    # 提示量化验收
    print()
    print("建议验收：计算「配乐原轨 减 成片轨」的 dB 差")
    print("  最大压低量应 ≤ 4 dB；50ms 内跳变 >2dB 次数应 ≤ 60")


if __name__ == "__main__":
    main()
