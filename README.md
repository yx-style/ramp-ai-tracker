# Ramp 企业 token 支出：Anthropic 追踪

用 [Ramp AI Index](https://ramp.com/data/ai-index) 的公开周度接口 `tokenVolumes`，跟踪 Anthropic 在美国企业 token 支出中的份额、用量和单位 token 支出。

- 页面：`docs/`（静态 HTML，无构建依赖），由 GitHub Pages 发布
- 数据：`scripts/build.py` 抓取接口和看板 Tokenomics 表，生成 `docs/data/`；每次接口数据变化在 `data/snapshots/` 留一份原始快照，用于对比修订
- 更新：`.github/workflows/update.yml` 每天检查一次 tokenVolumes，在 `docs/data/ramp-status.json` 记录最近尝试时间、结果和上次成功核实的数据。失败时工作流报错，只提交检查记录，保留已发布的周数据。检查时距最新周末满 7 天，首页提示距接口最新一期的天数。

当前使用 `/data/ai-index/token-data/tokenVolumes` 的周六至周五序列，整段重建。仅拼接带 `_fri_` 的同日历存档。

旧版周日序列截至 2026-11-15。2026-11-01 及以前使用官方厂商指数和当时的模型序列，冻结数据来自 `2026-11-19T0749Z.json.gz`，与 `3c4c2ca` 发布的周序列相同。11 月 2 日起按模型汇总。页面可切换到最新口径全历史，CSV 与当前视图一致。

`data/calibers/<生效周六>_fri_<来源>.json` 保存截至切换前最后一周的厂商、系列和模型指数、原始快照 SHA-256、换算系数与逐月误差范围。每周优先取完整的官方厂商序列；同等精度取当周生效的版本。拼接版 JSON 用 `caliber_by_week` 指向 `calibers` 中的对应记录，混合序列的顶层 `usd` 为空。厂商来源发生变化时，构建从上一次发布的 `tracker-latest.json` 自动冻结旧口径，仅创建新文件。若 Ramp 公布了厂商来源不变的方法调整，在首次构建该次数据时运行 `python3 scripts/build.py --new-caliber`。常规历史修订和指数缩放仍在当前口径内更新。

本地预览：

```sh
python3 scripts/build.py
cd docs && python3 -m http.server 8765
```

## YipitData Anthropic

`docs/yipit.html` 使用 YipitData Anthropic Data File 和同期研究报告。页面与已提交的 `docs/data/yipit.json` 随 GitHub Pages 一起发布。日常 Ramp 更新只重建 Ramp 数据。

下载的 XLSX 放在仓库外。在仓库根目录运行：

```sh
/Users/owen/projects/yipit-data/.venv/bin/python scripts/build_yipit.py /Users/owen/projects/yipit-data/raw/*.xlsx
python3 -m http.server 8766 --bind 127.0.0.1 --directory docs
```

打开 <http://127.0.0.1:8766/yipit.html>。脚本按文件名中的日期识别报告，支持一次传入多份文件，也可只传新一期。重跑同一期会替换该期数据，其余期次保留。页面可切换期次，并在「历史期次与修订」中对比相邻两期的同一观察值。

脚本使用 openpyxl。公式没有缓存时，会用本机 LibreOffice 在临时目录重算。也可传入已由 Excel 重算并保存的副本。网页无需安装依赖。新增期次的图表从工作簿生成。报告摘要及报告专属外推按发布日期单独维护。工作表改名或表头变动时应检查脚本中的字段映射。

## GPU 租价汇总

`docs/gpu-rent.html` 按型号、地区、产品和租期比较公开报价，单独列示公司披露和合同。GitHub Actions 每天 13:23 UTC 更新，可手动选择 `gpu-rent` 单独运行。

```sh
python -m pip install -r scripts/gpu-rent-requirements.txt
python scripts/build_gpu_rent.py
python -m unittest discover -s tests -v
```

页面先读取 `docs/data/gpu-rent-all/index.json` 中的历史目录和 `docs/data/gpu-rent.json` 中的每日目录，再按需加载所选型号的历史与每日报价。型号、来源、产品、口径、租期、地区和单位一致时，按观察日合并，同日优先采用每日归档。走势图与所选 CSV 共用合并结果。页面分别显示每日观察日、来源核实日和历史归档日期。

CoreWeave 合并地区价表后，新增的报价列为“价目表未分地区”，原北美及欧洲序列保留各自最后的观察日。Verda 只采用按需表中的普通实例，按原表折扣另算预留价。

每个自动来源单独检查 robots.txt、下载并验证报价。同日重试保留已经确认的记录。缺报时，原有报价保留上次观察日期，检查状态记录当次结果。大多数来源按 UTC 日期和内容摘要在 `data/gpu-rent/<来源>/raw/` 保存 gzip 快照。Oracle 仅归档每个观察日的美元报价、料号及来源链接。AWS 旧版区域 CSV 保留表头和选定实例的原始行，导出数据附有源文件地址。

Impossible Cloud 的普通预留挂牌和候补起价分别计数。GPU Rental Prices 出现同一欧盟 SKU 的普通预留挂牌时，日更按实际采集日归档。若上游将厂商标记为过期，保留最近核实值。SAVRN 的普通报价通过获许可的文件手工导入。使用 `python scripts/build_gpu_rent.py --savrn-file <JSON文件路径>` 导入当日 UTC 核实的记录，字段见 `scripts/gpu_rent_sources.py` 中的 `savrn_facts`。

Nebius 任务用本次日线重建并验证 GPU 导出，两者一起提交。打包 Pages 时，工作流对照线上版本。首次发布或 GPU 文件有变化时，工作流在打包前重新核对合约、CSV、目录和分片。

历史观察点存于 `data/gpu-rent/historical.json`，合同及出处存于 `docs/data/gpu-contracts.json`。单独运行 `python scripts/build_gpu_rent.py --export-only` 可从本地归档重建汇总，无需联网。走势图的 JSON 按同一来源、型号、实例、口径、期限和地区分组，points 每行依次为观察日、美元／GPU 小时、计算说明、来源 URL、可公开的快照路径（如有）和配置等补充字段。Nebius 现货引用已有日线归档。受限制的指数按各自条款在页面注明。

## OpenRouter 公开周榜

[周榜页面](docs/openrouter.html)按 UTC 周一至周日统计。每周一 15:37 UTC 运行，也可在现有 Actions 工作流选择 `openrouter` 单独更新，或选 `all` 一起更新。无需密钥。

```sh
python3 scripts/build_openrouter.py
python3 scripts/build_openrouter.py --export-only
python3 -m unittest discover -s tests -p 'test_*openrouter*.py' -v
```

[官网 Top Models 周图](https://openrouter.ai/api/frontend/v1/public/stats/rankings/model-rankings-chart)提供前 9 个模型及 Others。周一再取 [This Week 明细](https://openrouter.ai/api/frontend/v1/public/stats/rankings/models?view=week)，要求日期在上周内、最晚为周日，前 9 名与总量和周图一致。其余日期只能补周图，完整榜滚动更新，错过周一的完整榜留空。首次回填的 52 周自 2025-12-15 起，完整榜从 2026-12-07 当周开始。每周首次核实的数值保存在 `data/openrouter/weeks.json`，按周一起始日去重。抓取或校验失败会中止，保留原有文件。离线重建用第二条命令。

[官网统计说明](https://openrouter.ai/docs/guides/features/rankings-methodology)给出隐私排除和 BYOK 上限。本站按 `variant_permaslug` 区分变体，按斜杠前的作者账号聚合厂商。CSV 的 `top9` 只计算入榜贡献，`full` 包含全部正用量模型。每组按 token 数降序排名，同量时按 ID 升序。两组份额都除以含 Others 的全榜总量。CSV 的 share 为小数，按 scope、kind 分别使用，避免重复加总。

2026-12-14 对照[官网周榜](https://openrouter.ai/rankings?view=week)核实 12 月 7 至 13 日前十名及显示精度。DeepSeek V4.1 Flash 1017 为 83.8T，GLM 5.3 Flash 为 14.7T，Muse Ember 1.1 免费版为 14.5T。完整榜快照保存 731 项及每项的日期。39 项日期早于 12 月 13 日，其中 34 项有用量，合计 841,801,141,467 tokens，已计入全榜。页面默认显示完整榜，69 项零用量记录仅保存在归档中。662 个正用量变体合计 250,018,651,245,405 tokens，等于周图前九合计加 Others。81 个作者中 deepseek 合计 101,727,728,753,907 tokens，占 40.69%。

Source: OpenRouter (openrouter.ai/rankings), as of 2026-12-14T15:04:45+00:00. Licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
