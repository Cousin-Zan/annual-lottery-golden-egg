# 年会抽奖 · 砸金蛋版（annual-lottery-golden-egg）

面向年会现场大屏（16:9 单屏）的**砸金蛋抽奖**程序。服务端按当前奖项人数抽取并分配金蛋，主持人或观众逐个点击金蛋（或「一键全砸」）揭晓中奖者，伴随砸蛋动画、音效与撒花特效，中奖记录实时落库并同步 CSV / 日志。

前端为纯静态 HTML/CSS/JS，无构建步骤；后端为 Python Flask + 本地 SQLite，单文件数据库、零外部服务，离线可用。

## 功能特性

- **砸蛋交互**：5 列自适应金蛋网格（10 蛋为 5×2，20 蛋 5×4，30 蛋 5×6），点击砸开后显示姓名、工号、部门与奖项，鼠标变为锤子光标；`egg.mp3` 砸蛋音效 + 彩带特效。
- **逐蛋 / 一键全砸**：支持单个金蛋点击揭晓，也支持「一键全砸」批量揭晓本轮剩余金蛋（音效限流播放，避免叠加杂音）。
- **蛋形与文字自适应**：蛋体固定 `104/130` 比例等比缩放，长姓名、长部门自动缩小字号完整显示，不截断、不溢出；超过 20 个金蛋时自动切换密集模式。
- **奖项进度控制**：服务端按 `winner_list` 统计各奖项已中奖人数，奖等满额后阻止继续抽取；支持「每轮砸完全部金蛋才算完成」，切换奖项自动回到空状态。
- **名单与奖品管理**：支持粘贴 / 上传 CSV/TXT 导入名单、一键生成 2000 人演示名单、自定义奖项与奖品；切换当前奖项时自动重置本轮金蛋。
- **本地留痕**：中奖记录自动同步 `中奖名单.csv`（含「蛋号」列），全过程写入 `抽奖日志.log`，支持下载。

## 快速开始

### 环境要求

- Python 3.9+
- 依赖仅 `Flask>=3.0,<4.0`（见 `requirements.txt`）
- 推荐 Chrome / Edge 浏览器，按 F11 全屏使用

### 安装与启动

**macOS / Linux**

```bash
cd annual-lottery-golden-egg
python3 -m pip install -r requirements.txt
./start.command                 # 或直接运行 python3 backend/app.py
```

**Windows**

```bat
cd annual-lottery-golden-egg
start.bat                       :: 或直接运行 python backend/app.py
```

启动后浏览器打开 <http://127.0.0.1:8000>；停止服务在终端按 `Ctrl+C`。
如需局域网内其他电脑访问，将 `backend/app.py` 末尾 `app.run(host="127.0.0.1", ...)` 改为 `host="0.0.0.0"`。

## 使用说明

1. **导入名单**：点击「名单管理」，粘贴 `工号 姓名 部门`（也可仅姓名）或上传 `demo.csv` 等 CSV/TXT 文件；首次启动可使用 2000 人演示名单。
2. **设置奖项**：点击「奖项设置」，填写奖项名称、奖品与人数，指定当前奖项。本轮抽取数量由当前奖项人数决定。
3. **开始新一轮**：点击「开始新一轮」由服务端分配金蛋；点击金蛋逐个砸开，或点击「一键全砸」揭晓全部。
4. **中奖记录**：右侧栏实时展示全部中奖者，顶部统计参与人数 / 已中奖 / 待抽取。
5. **清空记录**：「清空记录」重置中奖标记与抽奖状态，便于下一场活动复用。

## 数据与持久化

| 文件 | 说明 |
| --- | --- |
| `lottery.db` | SQLite 数据库，首次启动自动创建，**不要提交到 Git** |
| `中奖名单.csv` | 以数据库为准自动生成，含「序号/工号/姓名/部门/奖项/奖品/轮次/蛋号/中奖时间」 |
| `抽奖日志.log` | 服务启动、抽取、砸蛋、清空等全过程日志 |

数据库表结构：

- `user_list`：`work_no`（工号，主键）/ `name` / `dept` / `is_won`
- `winner_list`：`id` / `work_no`（唯一，防重复）/ `name` / `dept` / `round` / `egg`（蛋号）/ `award` / `prize` / `won_at`
- `lottery_state`：`key` / `value`（JSON 状态，如奖项、当前轮次 `round`、历史 `drawn_history`）

备份数据只需复制 `lottery.db`（建议同时保留 `中奖名单.csv`）。

## 目录结构

```text
annual-lottery-golden-egg/
├── backend/app.py       # Flask 后端与 SQLite 数据层
├── index.html           # 大屏页面
├── styles.css           # 16:9 单屏与金蛋样式
├── app.js               # 砸蛋动画、网格布局与交互
├── demo.csv             # 示例名单（19 人，可直接导入测试）
├── egg.mp3              # 砸蛋音效
├── Bingo.mp3            # 背景音乐
├── favicon.ico / .png   # 标签页金蛋图标
├── start.command        # macOS / Linux 一键启动
├── start.bat            # Windows 一键启动
├── requirements.txt     # Python 依赖
├── .gitignore           # 忽略运行时数据库、日志与中奖名单
└── LICENSE              # 版权声明
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/state` | 全量状态（奖项及进度、当前轮次、中奖记录、统计） |
| GET | `/api/winners` | 中奖记录 |
| POST | `/api/draw` | 按当前奖项抽取并分配本轮金蛋（`count`、`award`） |
| POST | `/api/smash` | 砸开单个金蛋并落库（`index`、`award`） |
| POST | `/api/smash/all` | 一键砸开本轮剩余金蛋并落库（`award`） |
| POST | `/api/clear` | 清空中奖记录与抽奖状态 |
| POST | `/api/roster/import` | 导入名单（`people` 数组） |
| POST | `/api/roster/demo` | 生成 2000 人演示名单 |
| GET | `/api/awards` | 获取奖项配置与进度 |
| POST | `/api/awards/save` | 保存奖项（`awards` 数组） |
| GET | `/api/local-files` | 中奖条数与日志行数等本地文件状态 |
| GET | `/api/download/winners` | 下载中奖名单 CSV |
| GET | `/api/download/log` | 下载抽奖日志 |

## 常见问题

- **为什么不能开始新一轮**：当前轮还有未砸开的金蛋，或当前奖项已抽满；请先砸完金蛋、切换奖项或调高人数。
- **长姓名/长部门会被截断吗**：不会，前端 `fitPrizeText()` 会按蛋体宽度自动缩小字号完整展示。
- **砸蛋时太吵**：一键全砸最多同时播放 6 段砸蛋音效（间隔 110ms），可在页面右下角关闭背景音乐。
- **如何确保不重复中奖**：服务端 `winner_list.work_no` 设了 `UNIQUE` 约束，并由 `drawn_history` 过滤候选池。

## 版权

Copyright © 2016-2026 cousin_zan. All Rights Reserved. 详见 [LICENSE](LICENSE)。
