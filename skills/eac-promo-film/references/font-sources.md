# 字体与纹理来源清单

> 本文件记录 `scripts/fetch_missing_assets.py` 下载的每个资源的**上游来源、版本、授权**。
> 字体与纹理**不随仓库分发**，运行时从下列官方源获取。
> 多镜像路径配置见 `scripts/mirrors.py`，可用 `python scripts/mirrors.py --test` 实测。

补齐命令：

```bash
python scripts/fetch_missing_assets.py                      # 国内镜像优先（默认）
python scripts/fetch_missing_assets.py --mirror-set global  # 官方源优先
python scripts/fetch_missing_assets.py --dry-run            # 只看缺什么
```

---

## 一、下载路径与镜像

每类资源配置多条路径，主源失败自动回退。实测日期 **2026-12-08**。

### 1.1 通用文件（字体 / 纹理 / raw 文件）

按 `--mirror-set` 决定顺序：

| 策略 | 顺序 |
|---|---|
| `cn`（默认） | gh-proxy → ghfast → 直连 → jsDelivr |
| `global` | 直连 → gh-proxy → ghfast → jsDelivr |

实测可用性：

| 路径 | 状态 |
|---|---|
| `raw.githubusercontent.com`（直连） | ✅ 200 |
| `gh-proxy.com` | ✅ 200 |
| `ghfast.top` | ✅ 200 |
| `cdn.jsdelivr.net/gh/...` | ✅ 200 |
| `ghproxy.net` / `mirror.ghproxy.com` | ❌ 不可用，已剔除 |
| `gitee.com/mirrors/fonts` | ❌ 404，不可用 |

### 1.2 npm registry

| 策略 | 路径 |
|---|---|
| `cn` | `registry.npmmirror.com` → `mirrors.huaweicloud.com/repository/npm/` |
| `global` | `registry.npmjs.org` → `registry.npmmirror.com` |

> 实测 `mirrors.cloud.tencent.com/npm/` 返回 **404**，已剔除。

### 1.3 PyPI

| 策略 | 路径 |
|---|---|
| `cn` | 清华 TUNA → 阿里云 → 中科大 |
| `global` | `pypi.org` → 清华 TUNA |

四条国内镜像均返回 301 重定向，属正常（跟随即可）。

### 1.4 Playwright 浏览器

| 策略 | 路径 |
|---|---|
| `cn` | `registry.npmmirror.com/-/binary/playwright` |
| `global` | `playwright.azureedge.net` → npmmirror |

> 注意路径：**必须**是 `/-/binary/playwright`；旧路径 `cdn.npmmirror.com/binaries/` 已 404。

### 1.5 GitHub 仓库克隆

| 策略 | 路径 |
|---|---|
| `cn` | `gh-proxy.com` → `ghfast.top` |
| `global` | 直连 → `gh-proxy.com` → `ghfast.top` |

EAC 仓库克隆易中断（实测约 11MB 处 `early EOF`），脚本会**优先复用本机已有安装**，
克隆失败时给出三条备选方案。

---

## 二、Latin 字体（24 个）

全部来自 **Google Fonts**（`github.com/google/fonts`），授权均为 **SIL Open Font License 1.1**。
OFL 原文位置：`ofl/<family>/OFL.txt` 或 `apache/<family>/LICENSE.txt`。

| 字体 | 目标路径 | 上游路径 | 授权 |
|---|---|---|---|
| Anton | `latin/anton/Anton-Regular.ttf` | `ofl/anton/` | OFL-1.1 |
| Bebas Neue | `latin/bebasneue/BebasNeue-Regular.ttf` | `ofl/bebasneue/` | OFL-1.1 |
| Chakra Petch | `latin/chakrapetch/ChakraPetch-SemiBold.ttf` | `ofl/chakrapetch/` | OFL-1.1 |
| Luckiest Guy | `latin/luckiestguy/LuckiestGuy-Regular.ttf` | `apache/luckiestguy/` | Apache-2.0 |
| Michroma | `latin/michroma/Michroma-Regular.ttf` | `ofl/michroma/` | OFL-1.1 |
| Press Start 2P | `latin/pressstart2p/PressStart2P-Regular.ttf` | `ofl/pressstart2p/` | OFL-1.1 |
| Rajdhani Bold | `latin/rajdhani/Rajdhani-Bold.ttf` | `ofl/rajdhani/` | OFL-1.1 |
| Rajdhani SemiBold | `latin/rajdhani/Rajdhani-SemiBold.ttf` | `ofl/rajdhani/` | OFL-1.1 |
| VT323 | `latin/vt323/VT323-Regular.ttf` | `ofl/vt323/` | OFL-1.1 |
| Poppins Black | `latin/poppins/Poppins-Black.ttf` | `ofl/poppins/` | OFL-1.1 |
| Poppins SemiBold | `latin/poppins/Poppins-SemiBold.ttf` | `ofl/poppins/` | OFL-1.1 |
| Caveat | `latin/caveat/Caveat-VF.ttf` | `ofl/caveat/` | OFL-1.1 |
| DM Sans | `latin/dmsans/DMSans-VF.ttf` | `ofl/dmsans/` | OFL-1.1 |
| Fredoka | `latin/fredoka/Fredoka-VF.ttf` | `ofl/fredoka/` | OFL-1.1 |
| Sora | `latin/sora/Sora-VF.ttf` | `ofl/sora/` | OFL-1.1 |
| Unbounded | `latin/unbounded/Unbounded-VF.ttf` | `ofl/unbounded/` | OFL-1.1 |
| Cormorant Garamond | `latin/cormorantgaramond/CormorantGaramond-VF.ttf` | `ofl/cormorantgaramond/` | OFL-1.1 |
| Instrument Serif Regular | `latin/instrumentserif/InstrumentSerif-Regular.ttf` | `ofl/instrumentserif/` | OFL-1.1 |
| Instrument Serif Italic | `latin/instrumentserif/InstrumentSerif-Italic.ttf` | `ofl/instrumentserif/` | OFL-1.1 |
| Archivo Italic | `latin/archivo/Archivo-Italic-VF.ttf` | `ofl/archivo/` | OFL-1.1 |
| Inter | `latin/inter/Inter-VF.ttf` | `github.com/rsms/inter` → `docs/font-files/InterVariable.ttf` | OFL-1.1 |
| JetBrains Mono | `latin/jetbrainsmono/JetBrainsMono-VF.ttf` | `github.com/JetBrains/JetBrainsMono` → `fonts/variable/` | OFL-1.1 |
| IBM Plex Mono Medium | `latin/ibmplexmono/IBMPlexMono-Medium.ttf` | `github.com/IBM/plex` → `packages/plex-mono/fonts/complete/ttf/` | OFL-1.1 |
| IBM Plex Mono SemiBold | `latin/ibmplexmono/IBMPlexMono-SemiBold.ttf` | 同上 | OFL-1.1 |

---

## 三、CJK 字体

| 字体 | 目标路径 | 上游 | 授权 |
|---|---|---|---|
| Noto Sans SC | `cjk/notosanssc/NotoSansSC-VF.ttf` | `github.com/notofonts/noto-cjk` → `Sans/Variable/TTF/Subset/` | OFL-1.1 |
| Noto Serif SC | `cjk/notoserifsc/NotoSerifSC-VF.ttf` | 同上 → `Serif/Variable/TTF/Subset/` | OFL-1.1 |
| ZCOOL KuaiLe | `cjk/zcoolkuaile/ZCOOLKuaiLe-Regular.ttf` | Google Fonts `ofl/zcoolkuaile/` | OFL-1.1 |
| Long Cang | `cjk/longcang/LongCang-Regular.ttf` | Google Fonts `ofl/longcang/` | OFL-1.1 |
| Fusion Pixel 12px | `cjk/fusionpixel/fusion-pixel-12px-proportional-zh_hans.ttf` | `github.com/TakWolf/fusion-pixel-font` Release `2026.11.10` | OFL-1.1 |

> Fusion Pixel 的 Release 包 34MB（含 7 个语言变体），脚本只提取 `zh_hans` 那一个。
> 国内直连 GitHub Release 易超时，走 `gh-proxy` 镜像。

---

## 四、替代字体（重要）

下列字体**无可靠开源直链**，用 Noto Sans SC 顶替：

| 原字体 | 原因 | 替代 |
|---|---|---|
| **HarmonyOS Sans SC**（5 个字重） | 华为未开源，无官方直链 | Noto Sans SC |
| **Resource Han Rounded**（2 个字重） | 上游 `CyanoHao/Resource-Han-Rounded` 已删库 | Noto Sans SC |

**影响**：字形细节有别（HarmonyOS 更几何、Resource Han Rounded 更圆润），
但**不影响可渲染性**，不会出方框或豆腐块。

若要求字形严格一致，需自行从华为官网下载并同意其授权条款，放入：

```
<EAC>/vendor/mg-styles-15/assets/fonts/cjk/harmonyossanssc/
```

---

## 五、单集专用静态字重

| 目标路径 | 来源 | 授权 |
|---|---|---|
| `demos/03-isometric/assets/fonts/Unbounded-800-static.ttf` | 由 `Unbounded-VF.ttf` 复制 | OFL-1.1 |
| `demos/07-liquid/assets/Fraunces-Liquid-72-900-Soft.ttf` | Google Fonts `ofl/fraunces/` | OFL-1.1 |
| `demos/08-morph/assets/fonts/Outfit-SemiBold.ttf` | Google Fonts `ofl/outfit/` | OFL-1.1 |
| `demos/10-synthwave/assets/fonts/MrDafoe-Regular.ttf` | Google Fonts `ofl/mrdafoe/` | OFL-1.1 |

---

## 六、纹理（9 个文件，约 11MB）

来自上游 **`Vincentwei1021/mg-styles-15`** 的 `assets/textures/`，授权 **CC0 / 公有领域**。

| 路径 | 用途 | 大小 |
|---|---|---|
| `assets/textures/grain/grain_film35_2048.png` | 胶片颗粒 | 3.0 MB |
| `assets/textures/grain/grain_fine_2048.png` | 细颗粒 | 3.4 MB |
| `assets/textures/paper/Paper001_4K_color.jpg` | 纸张纹理（包豪斯等） | 3.5 MB |
| `assets/textures/dust/dust_01..04_3840x2160.png` | 尘埃粒子（4 个） | 各 0.08 MB |
| `assets/textures/washi/washi_solid_12.png` | 和纸纹理 | 0.6 MB |
| `assets/textures/washi/washi_solid_14.png` | 和纸纹理 | 0.4 MB |

> 纹理在本地 EAC 快照里缺失（打包时未拉取），但上游仓库**一直有**。
> 与字体不同，纹理是 CC0，可自由分发。

---

## 七、地图数据

| 路径 | 来源 | 授权 |
|---|---|---|
| `assets/land-50m.json` | 上游 `demos/22-hud/assets/land-50m.json` | Natural Earth（公有领域） |

> 注意：`22-hud` 模板因上游路径 bug 仍无法渲染，此文件补齐后仍会 `fetch failed`。
> 详见 `references/eac-render-verification.md` 2.8。

---

## 八、授权合规提示

1. **OFL-1.1 要求**：再分发字体时须附带 OFL 原文与版权声明。
   本脚本只下载到本地使用，**不随本仓库分发**，因此仓库不承担该义务。
2. **若您要把字体打包进自己的发行物**，必须：
   - 附上对应字体的 `OFL.txt`
   - 保留原版权声明
   - 不得单独售卖字体
3. **Apache-2.0 字体**（Luckiest Guy）：保留 `LICENSE.txt` 与 NOTICE。
4. **CC0 纹理**：无义务，但建议保留来源说明。

---

## 九、更新此清单

字体版本或路径变化时：

1. 改 `scripts/fetch_missing_assets.py` 的 `FONTS` / `SUBSTITUTES`
2. 同步改本文件的对应表格
3. 跑 `python scripts/fetch_missing_assets.py --dry-run` 确认路径可解析
4. 在 `UPDATE-NOTES.md` 记录变更
