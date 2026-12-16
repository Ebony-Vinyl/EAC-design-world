#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
宣传片制作环境一键初始化（非系统盘）

用法：
    python scripts/bootstrap_env.py                  # 安装到默认位置
    python scripts/bootstrap_env.py --dry-run        # 只检查不安装
    python scripts/bootstrap_env.py --root D:/_prodtools
    python scripts/bootstrap_env.py --no-mirror      # 用官方源

默认安装到 D:/_prodtools（避开系统盘），通过环境变量 EAC_ROOT 指向。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')

# ---------------- 国内镜像 ----------------
# ─────────────────────────────────────────────────────────────
# 多镜像配置：每类资源多条路径，主源失败自动回退
# 实测 2026-12-08；失效地址已剔除（见 references/font-sources.md 第一节）
# ─────────────────────────────────────────────────────────────
MIRRORS_CN = {
    "npm": [
        "https://registry.npmmirror.com",
        "https://mirrors.huaweicloud.com/repository/npm/",
    ],
    "pypi": [
        "https://pypi.tuna.tsinghua.edu.cn/simple",
        "https://mirrors.aliyun.com/pypi/simple",
        "https://mirrors.ustc.edu.cn/pypi/simple",
    ],
    "playwright": [
        "https://registry.npmmirror.com/-/binary/playwright",
    ],
    "github_proxy": [
        "https://gh-proxy.com/",
        "https://ghfast.top/",
    ],
}

MIRRORS_GLOBAL = {
    "npm": [
        "https://registry.npmjs.org",
        "https://registry.npmmirror.com",
    ],
    "pypi": [
        "https://pypi.org/simple",
        "https://pypi.tuna.tsinghua.edu.cn/simple",
    ],
    "playwright": [
        "https://playwright.azureedge.net",
        "https://registry.npmmirror.com/-/binary/playwright",
    ],
    "github_proxy": [
        "",
        "https://gh-proxy.com/",
        "https://ghfast.top/",
    ],
}

# 当前生效的镜像策略（由 --mirror-set 决定）
MIRRORS = MIRRORS_CN

DEFAULT_ROOT = "D:/_prodtools"
EAC_REPO = "https://github.com/Ebony-Vinyl/EAC-design-world.git"
EAC_VER = "0.6.0"
EAC_PORT = "4173"

PY_DEPS = [
    ("pillow", "11.3.0"),
    ("numpy", "2.5.4"),
    ("edge-tts", "7.3.1"),
    ("python-docx", "1.2.0"),
    ("python-pptx", "1.0.2"),
]



def first_of(kind):
    """取该类资源的首选地址（列表首项）。"""
    v = MIRRORS.get(kind) or []
    return v[0] if v else ''


def each_of(kind):
    """取该类资源的全部候选（用于逐个重试）。"""
    return list(MIRRORS.get(kind) or [])


def sh(cmd, cwd=None, env=None, check=True, quiet=False):
    """执行命令，失败时给出可读错误。

    Windows 上 npm/npx 是 .cmd 包装器，必须经 shell 调用才能被解析；
    POSIX 上直接 exec 更安全。字符串命令一律走 shell。
    """
    e = os.environ.copy()
    if env:
        e.update(env)

    use_shell = isinstance(cmd, str) or (os.name == 'nt' and cmd[0] in ('npm', 'npx', 'yarn', 'pnpm'))
    if use_shell and isinstance(cmd, list):
        # 列表命令经 shell 时需自行拼接；这里元素不含空格以外特殊字符时安全
        cmd = ' '.join(f'"{c}"' if ' ' in c else c for c in cmd)

    p = subprocess.run(cmd, cwd=cwd, env=e, shell=use_shell,
                       capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    out = ((p.stdout or '') + (p.stderr or '')).strip()
    if not quiet:
        print(out[-800:] if len(out) > 800 else out)
    if check and p.returncode != 0:
        raise SystemExit(f"\n[失败] 命令: {cmd}\n返回码: {p.returncode}\n{out[-600:]}")
    return p.returncode, out


def which(name):
    return shutil.which(name)


def step(msg):
    print(f"\n{'='*62}\n{msg}\n{'='*62}")


# ---------------- 各步骤 ----------------

def check_runtimes():
    step("1/6  检查运行时")
    ok = True
    for name, cmd, minimum in [
        ("Node.js", ["node", "-v"], (22, 0)),
        ("Python", ["python", "--version"], (3, 12)),
        ("git", ["git", "--version"], (0, 0)),
    ]:
        if not which(cmd[0]):
            print(f"  [缺失] {name} 未安装")
            ok = False
            continue
        rc, out = sh(cmd, check=False, quiet=True)
        ver = out.strip()
        print(f"  [OK]   {name:<8} {ver}")
        # 取版本号首段并转成 (major, minor) 元组比较，避免 "3" < "3.12" 的误判
        try:
            raw = ver.split()[-1].lstrip('vV')
            parts = []
            for seg in raw.replace('-', '.').split('.'):
                digits = ''.join(ch for ch in seg if ch.isdigit())
                if not digits:
                    break
                parts.append(int(digits))
                if len(parts) == 2:
                    break
            major = parts[0] if parts else 0
            minor = parts[1] if len(parts) > 1 else 0
            if minimum and (major, minor) < minimum:
                print(f"         ^ 版本低于要求 {minimum[0]}.{minimum[1]}")
                ok = False
        except Exception:
            pass

    # ffmpeg
    if which("ffmpeg"):
        rc, out = sh(["ffmpeg", "-version"], check=False, quiet=True)
        print(f"  [OK]   ffmpeg   {out.splitlines()[0][:60]}")
    else:
        print("  [缺失] ffmpeg 未在 PATH 中")
        print("         下载: https://www.gyan.dev/ffmpeg/builds/")
        print("         或国内镜像: https://www.gyan.dev/ffmpeg/builds/（建议加速器）")
        ok = False

    if not ok:
        print("\n  ⚠ 有缺失项，仍会继续尝试安装可自动化的部分。")
    return ok


def pip_install(use_mirror):
    step("2/6  Python 依赖")
    args = [sys.executable, "-m", "pip", "install"]
    if use_mirror:
        args += ["-i", first_of("pypi")]
    args += ["--quiet"] + [f"{n}=={v}" for n, v in PY_DEPS]
    print(f"  pip 源: {first_of('pypi') if use_mirror else '官方 PyPI'}")
    sh(args)
    print("  [OK] Python 依赖安装完成")


def npm_install_playwright(root, use_mirror):
    step("3/6  Playwright（渲染硬依赖）")
    pw_dir = os.path.join(root, "playwright")
    os.makedirs(pw_dir, exist_ok=True)

    pkg = os.path.join(pw_dir, "package.json")
    if not os.path.isfile(pkg):
        with open(pkg, "w", encoding="utf-8") as f:
            json.dump({"name": "pw-runner", "private": True,
                       "version": "1.0.0"}, f, indent=2)

    env = {}
    if use_mirror:
        env["npm_config_registry"] = first_of("npm")

    sh(["npm", "install", "playwright@1.64.1", "--no-audit", "--no-fund"],
       cwd=pw_dir, env=env)

    # 浏览器二进制：默认装到系统盘，这里强制指到 root
    browsers = os.path.join(root, "ms-playwright")
    os.makedirs(browsers, exist_ok=True)
    pw_env = {"PLAYWRIGHT_BROWSERS_PATH": browsers}
    if use_mirror:
        pw_env["PLAYWRIGHT_DOWNLOAD_HOST"] = first_of("playwright")

    print(f"  浏览器目录: {browsers}")
    if use_mirror:
        print(f"  下载镜像:   {first_of('playwright')}")
    sh(["npx", "--yes", "playwright", "install", "chromium"],
       cwd=pw_dir, env=pw_env)
    print("  [OK] Playwright + Chromium 就绪")
    return pw_dir, browsers


def find_local_eac():
    """扫描本机已有的 EAC 安装，优先复用而不是重新克隆。"""
    candidates = [
        os.environ.get("EAC_ROOT"),
        os.path.join(os.path.expanduser("~"), "eac-tools", "eac-design-world"),
        os.path.join(os.path.expanduser("~"), "eac-design-world"),
        os.path.join(os.getcwd(), "eac-design-world"),
        r"C:\Users\{}\Documents\deepseek-harness\default-workspace\EAC-design-world".format(
            os.environ.get("USERNAME", "")),
    ]
    for c in candidates:
        if not c:
            continue
        pkg = os.path.join(c, "package.json")
        if os.path.isfile(pkg):
            try:
                if json.load(open(pkg, encoding="utf-8")).get("name") == "eac-design-world":
                    return os.path.abspath(c)
            except Exception:
                pass
    return None


def clone_eac(root, use_mirror):
    step("4/6  EAC 工作台（核心）")
    target = os.path.join(root, "eac-design-world")

    if os.path.isfile(os.path.join(target, "package.json")):
        print(f"  已存在，跳过：{target}")
        return target

    # 优先复用本机已有安装（GitHub 克隆在部分网络下会 early EOF）
    local = find_local_eac()
    if local:
        print(f"  发现本机已有 EAC: {local}")
        if os.path.isdir(os.path.join(local, "node_modules")):
            print("  已含 node_modules，直接迁移，无需重新 npm install")
            print(f"  迁移到: {target}")
            shutil.copytree(local, target, dirs_exist_ok=True)
            return target
        else:
            print("  缺少 node_modules，迁移后需安装依赖")
            shutil.copytree(local, target, dirs_exist_ok=True)
            env = {"npm_config_registry": first_of("npm")} if use_mirror else {}
            sh(["npm", "install", "--no-audit", "--no-fund"], cwd=target, env=env)
            return target

    # 本机无安装，走网络克隆（多个代理依次回退，最后直连）
    urls = []
    for proxy in each_of("github_proxy"):
        if proxy:
            urls.append(proxy + EAC_REPO)
    urls.append(EAC_REPO)
    # 去重保序
    _seen, _uniq = set(), []
    for u in urls:
        if u not in _seen:
            _seen.add(u)
            _uniq.append(u)
    urls = _uniq

    last_err = None
    for url in urls:
        print(f"  克隆: {url}")
        rc, out = sh(["git", "-c", "http.postBuffer=524288000",
                      "clone", "--depth", "1", "--single-branch", url, target],
                     check=False, quiet=True)
        if rc == 0 and os.path.isfile(os.path.join(target, "package.json")):
            print("  [OK] 克隆成功")
            break
        last_err = out
        print(f"  [失败] {out.splitlines()[-1][:100] if out.strip() else '无输出'}")
        if os.path.isdir(target):
            shutil.rmtree(target, ignore_errors=True)
    else:
        raise SystemExit(
            "\n[失败] EAC 克隆不成功（网络中断或仓库过大）。\n"
            "  可行方案：\n"
            "    1. 用加速器/代理后重跑本脚本\n"
            "    2. 手动下载 ZIP 解压到: " + target + "\n"
            "       下载页: https://github.com/Ebony-Vinyl/EAC-design-world\n"
            "    3. 若本机其他位置已有 EAC，设置 EAC_ROOT 指向它后重跑\n"
        )

    pkgf = os.path.join(target, "package.json")
    if os.path.isfile(pkgf):
        try:
            pv = json.load(open(pkgf, encoding="utf-8"))
            print(f"  版本: {pv.get('name')} @ {pv.get('version')}（期望 {EAC_VER}）")
        except Exception:
            pass

    env = {"npm_config_registry": first_of("npm")} if use_mirror else {}
    print("  安装依赖（可能较慢）…")
    sh(["npm", "install", "--no-audit", "--no-fund"], cwd=target, env=env)
    print("  [OK] EAC 依赖安装完成")
    return target


def write_env_file(root, eac, pw_dir, browsers):
    step("5/6  写入环境变量文件")
    lines = [
        "# 宣传片制作环境 —— 由 bootstrap_env.py 生成",
        "# 用法：PowerShell 执行  . <此文件路径>   或  加入系统环境变量",
        "",
        f'$env:EAC_ROOT = "{eac}"',
        f'$env:EAC_PORT = "{EAC_PORT}"',
        f'$env:EAC_URL  = "http://127.0.0.1:{EAC_PORT}"',
        f'$env:PLAYWRIGHT_BROWSERS_PATH = "{browsers}"',
        f'$env:NODE_PATH = "{os.path.join(pw_dir, "node_modules")}"',
        f'$env:npm_config_registry = "{first_of("npm")}"',
        f'$env:PIP_INDEX_URL = "{first_of("pypi")}"',
    ]
    envfile = os.path.join(root, "env.ps1")
    with open(envfile, "w", encoding="utf-8-sig") as f:
        f.write("\n".join(lines) + "\n")
    print(f"  已写入: {envfile}")

    # 同时给一份 bash 版
    bash_lines = [
        "# 由 bootstrap_env.py 生成",
        f'export EAC_ROOT="{eac}"',
        f'export EAC_PORT="{EAC_PORT}"',
        f'export EAC_URL="http://127.0.0.1:{EAC_PORT}"',
        f'export PLAYWRIGHT_BROWSERS_PATH="{browsers}"',
        f'export NODE_PATH="{os.path.join(pw_dir, "node_modules")}"',
    ]
    envsh = os.path.join(root, "env.sh")
    with open(envsh, "w", encoding="utf-8") as f:
        f.write("\n".join(bash_lines) + "\n")
    print(f"  已写入: {envsh}")


def doctor(eac):
    step("6/6  自检")
    results = []
    for label, cmd in [
        ("EAC doctor", ["node", "scripts/doctor.mjs"]),
        ("EAC smoke", ["node", "scripts/smoke.mjs"]),
    ]:
        if not os.path.isfile(os.path.join(eac, cmd[1])):
            print(f"  [跳过] {label}（脚本不存在）")
            continue
        rc, out = sh(cmd, cwd=eac, check=False, quiet=True)
        status = "OK" if rc == 0 else f"返回码 {rc}"
        print(f"  [{status}] {label}")
        if rc != 0 and out:
            print(f"        {out.splitlines()[-1][:120] if out.splitlines() else ''}")
        results.append(rc == 0)
    return all(results) if results else True


def serve_hint(eac):
    """探测工作台是否已在运行。"""
    url = f"http://127.0.0.1:{EAC_PORT}/"
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            if r.status == 200:
                print(f"  [运行中] 工作台已可访问: {url}")
                return True
    except Exception:
        pass
    print(f"  [未启动] 启动命令：")
    print(f"           cd \"{eac}\"")
    print(f"           node src/server.mjs")
    print(f"           然后浏览器打开 {url}")
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=DEFAULT_ROOT, help="安装根目录（默认 D:/_prodtools）")
    ap.add_argument("--no-mirror", action="store_true", help="使用官方源而非国内镜像")
    ap.add_argument("--mirror-set", choices=["cn", "global"], default="cn",
                    help="镜像策略：cn=国内优先（默认），global=官方优先")
    ap.add_argument("--dry-run", action="store_true", help="只检查不安装")
    ap.add_argument("--skip-eac", action="store_true", help="跳过 EAC 克隆")
    a = ap.parse_args()

    # 按策略切换镜像表
    global MIRRORS
    if a.no_mirror:
        MIRRORS = MIRRORS_GLOBAL
    else:
        MIRRORS = MIRRORS_CN if a.mirror_set == 'cn' else MIRRORS_GLOBAL

    root = os.path.abspath(a.root)
    use_mirror = not a.no_mirror

    print(f"安装根目录: {root}")
    label = "官方优先" if (a.no_mirror or a.mirror_set == "global") else "国内优先"
    print(f"包源:       {label}（每类资源多条路径，失败自动回退）")
    if use_mirror:
        for k, v in MIRRORS.items():
            print(f"  {k:<14} {v}")

    if a.dry_run:
        check_runtimes()
        print("\n[dry-run] 不做任何修改。")
        return

    os.makedirs(root, exist_ok=True)
    check_runtimes()
    pip_install(use_mirror)
    pw_dir, browsers = npm_install_playwright(root, use_mirror)

    eac = os.path.join(root, "eac-design-world")
    if not a.skip_eac:
        eac = clone_eac(root, use_mirror)
    else:
        print("\n[跳过] EAC 克隆")

    write_env_file(root, eac, pw_dir, browsers)
    doctor(eac) if not a.skip_eac else None

    step("完成")
    print(f"  根目录: {root}")
    print(f"  EAC:    {eac}")
    print(f"  浏览器: {browsers}")
    print(f"\n  下一步：")
    print(f"    1. 加载环境:  . \"{os.path.join(root, 'env.ps1')}\"")
    print(f"    2. 启动工作台: cd \"{eac}\"; node src/server.mjs")
    print(f"    3. 打开:      http://127.0.0.1:{EAC_PORT}/")
    serve_hint(eac)


if __name__ == "__main__":
    main()
