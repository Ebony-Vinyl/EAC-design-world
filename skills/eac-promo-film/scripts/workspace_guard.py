#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""工作区护栏：确保产物不落在技能目录 / 系统盘。

用法（在其他脚本里调用）：
    from workspace_guard import assert_workspace, ensure_layout, SKILL_ROOT
    out = assert_workspace('D:/项目/输出/成片.mp4')

命令行自检：
    python scripts/workspace_guard.py              # 检查当前目录是否可作工作区
    python scripts/workspace_guard.py D:/项目      # 检查指定目录
"""
import os
import sys

sys.stdout.reconfigure(encoding='utf-8')

SKILL_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 禁止作为工作区的路径前缀（技能目录 + 常见系统盘位置）
FORBIDDEN_PREFIXES = [
    SKILL_ROOT,
    os.path.join(os.path.expanduser('~'), '.dsh', 'skills'),
    r'C:\Windows',
    r'C:\Program Files',
    r'C:\Program Files (x86)',
]


def _norm(p):
    return os.path.normcase(os.path.abspath(p))


def assert_workspace(path, what='产物'):
    """校验 path 可以存放产物，否则抛错。

    规则：
      1. 不能在技能目录内
      2. 不能在系统目录内
      3. 告警：若在 C 盘用户目录，提示但不阻止（用户可能确实想放那）
    """
    p = _norm(path)
    for bad in FORBIDDEN_PREFIXES:
        b = _norm(bad)
        if p == b or p.startswith(b + os.sep):
            raise SystemExit(
                f'[ERR] {what}不能写到技能包或系统目录：\n'
                f'      {path}\n'
                f'      请改到项目工作区，例如 D:/我的项目/工程/...\n'
                f'      技能目录：{SKILL_ROOT}'
            )

    home = os.path.expanduser('~')
    if p.startswith(_norm(home) + os.sep) and p[0].lower() == 'c':
        print(f'[WARN] {what}位于 C 盘用户目录（{path}）。')
        print('       建议放非系统盘（D: 等），避免 C 盘占满。')
    return path


def ensure_layout(ws):
    """在工作区创建标准目录结构，返回各路径。"""
    assert_workspace(ws, '工作区')
    ws = os.path.abspath(ws)
    dirs = {
        'root': ws,
        'project': os.path.join(ws, '工程'),
        'graphics': os.path.join(ws, '工程', '图形'),
        'assets': os.path.join(ws, '工程', '素材'),
        'shots': os.path.join(ws, '镜头'),
        'temp': os.path.join(ws, '.temp'),
        'output': os.path.join(ws, '输出'),
    }
    for k, d in dirs.items():
        if k != 'root':
            os.makedirs(d, exist_ok=True)
    return dirs


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    print(f'技能目录：{SKILL_ROOT}')
    print(f'检查目标：{target}')
    try:
        assert_workspace(target)
        print('[OK] 可作工作区')
        if len(sys.argv) > 1:
            dirs = ensure_layout(target)
            print('\n已创建目录结构：')
            for k, v in dirs.items():
                if k != 'root':
                    print(f'  {k:<10} {v}')
    except SystemExit as e:
        print(e)
        sys.exit(1)


if __name__ == '__main__':
    main()
