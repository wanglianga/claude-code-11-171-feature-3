# 兴趣社区讨论与跨社区分享应用（共享稿成稿关系）

一个完整的全栈演示系统：成员申请加入社区、经社区主批准后发帖，值班审核员按本社区**明示规则**先审再公开；
作者可修改、撤回本人内容；跨社区分享严格隔离讨论、回复、引用、搜索、通知与举报可见性。

- **前端**：React 18 + TypeScript + Vite（纯函数组件 + Hooks，无 UI 框架依赖）
- **后端**：FastAPI + SQLAlchemy 2 + Pydantic 2
- **持久化**：SQLite（单文件，命名卷持久化）
- **时间**：可手动推进的**逻辑日历**（整数日），不使用真实时间戳，不预填更新时间
- **数据**：全部为虚构账号、虚构内容；不接任何社交平台，不做自动内容识别

## 一、成稿关系的选择（题目允许二选一，本系统实现第一种）

题目允许两种结构，本系统实现并完整交付 **A. 共享稿（多个社区共用一份作者正文）**：

| 维度 | 本系统实现（共享稿） |
| --- | --- |
| 作者正文 | 多个社区共用同一份来源稿（`Post` + 不可变 `PostVersion`），作者只改这一份 |
| 各区讨论 | 每个社区一条 `Share`，讨论回复、审核记录彼此独立，绝不合并 |
| 新版本生效 | **新正文须所有在区（ACTIVE）社区都批准才共同替换**；慢社区拖住其他处 |
| 对外承诺 | 任意时刻只有一个“当前承诺版本”= 所有在区社区已批准版本号的最小值 |
| 每区新文 | 始终先审后公开；批准永远钉住提交时的不可变文本快照，**批准不跨区通用** |
| 旧文确认有误 | 立即停止错文作为现行指引、改挂“待更正说明”，不为等审批继续展示错内容，也不自动猜地址 |
| 撤回/删源 | 撤回只停本人在该区的公开内容并保留合法回复占位；删来源不静默删他区已获准内容，转为只读快照并标明来源状态 |

> 题目中的另一种“独立稿（按社区生成独立稿、先批处先更新、需维护多份正文与更正去向）”**未实现**，
> 按题目要求“只须实现选定成稿结构”。单区发帖、多区分享、回复引用、作者改删、举报、版务理由及通知均已完整实现。

## 二、一键启动（Docker，推荐）

```bash
cd /workspace/171-feature-3
docker compose up --build        # 首次构建并启动，浏览器打开 http://localhost:8000
```

- 容器入口 `backend/entrypoint.sh`：首次启动自动播种虚构数据（逻辑日第 1 日）；数据库已存在则保留演示进度。
- 重置演示：`docker compose down -v && docker compose up --build`
- SQLite 数据位于命名卷 `app-data`（容器内 `/app/data/app.db`）。
- 同一容器同时提供 API 与前端页面；FastAPI 自带交互式文档：`http://localhost:8000/docs`。

> 说明：本交付所在容器未安装 Docker，无法在此处实际执行镜像构建；
> Dockerfile/compose 已按多阶段构建规范编写，入口脚本已通过 `sh -n` 语法检查与首启播种路径模拟验证。

## 三、本地开发启动（无需 Docker）

要求使用仓库约定的运行时（Python 3.12、Node 22）。

```bash
# 1) 后端
cd /workspace/171-feature-3
/opt/python-3.12/bin/python3 -m venv .venv
.venv/bin/pip install -i https://pypi.tuna.tsinghua.edu.cn/simple -r backend/requirements.txt
cd backend
../.venv/bin/python seed_data.py                 # 初始化 SQLite 到第 1 日基线
STATIC_DIR=../frontend/dist ../.venv/bin/python -m uvicorn app.main:app --port 8000

# 2) 前端（另开终端，热更新）
cd /workspace/171-feature-3/frontend
/opt/node-22/bin/npm install --registry=https://registry.npmmirror.com
/opt/node-22/bin/npm run dev                     # http://localhost:5173 ，/api 代理到 8000
```

也可只构建前端后由后端统一托管：`npm run build:all`（含受控样本）后用上面的 `STATIC_DIR` 方式访问 `http://localhost:8000`。
`npm run build:all` 会先打包受控样本到 `frontend/sample/` 并同步 `sample-public/`，再由 Vite 复制到 `dist/sample`，
同时把登记附页 `document.txt` 放入构建根目录。

## 四、测试账号（全部虚构，密码统一 `pass1234`）

| 账号 | 身份 | 资格 |
| --- | --- | --- |
| `alice` | 林安安，活动作者 | 甲、乙、丙成员（**不是**丁区成员） |
| `modjia` / `modyi` / `modbing` / `modding` | 甲/乙/丙/丁 社区主兼审核员 | 各自社区 |
| `karen` | 甲区审核员 | 甲（可演示授岗/撤岗） |
| `ella` | 乙区审核员 | 乙 |
| `frank` | 房克明 | 甲 + 乙成员 |
| `gina` | 金娜 | 乙成员 |
| `henry` | 韩磊 | 丙成员 |
| `ivan` | 艾文 | 甲 + **丁（私密）**成员 |
| `dana` | 达娜 | 丁区成员 |
| `admin` | 平台管理员 | 全局审计 |

种子基线（第 1 日）：同一作者 `alice` 的 **100 字活动说明**（含错误地址“旧街十七号”）已在甲、乙、丙三社区分别审批公开；
丁区有一条私密书单帖；另有拼车征集帖（用于源稿删除）与甲区版务值班帖（用于本人帖举报回避）。

## 五、题目演示场景的页面操作路径

顶栏可随时“推进 1 日 / 2 日”。建议按下列顺序切换账号复现：

1. **新稿未齐而旧地址已知错误（样例主时间线）**
   - 登录 `alice` → 我的共享稿 → 《周六手作聚会活动说明》→ 版本/改稿：正文改为“新园路八号”，
     勾选“旧版本已确认有误”并填写待更正说明 → 提交。
   - 立即用 `frank/gina/henry` 查看三社区：**错文停展，只见待更正说明**。
   - 第 1 日由甲、丙审核员批准（审核队列）；乙不处理 → 三处对外承诺仍停在 v1。
   - 顶栏推进到第 3 日，乙审核员批准 → **三处共同替换**为新地址 v2，待更正解除。
2. **乙拒批**：任一作者向乙区发帖，`modyi/ella` 在审核队列拒批（必填理由）；本区保持待办不公开，不自动猜内容，
   作者通知中可见版务理由。
3. **源稿删除**：`alice` 打开《周末拼车征集》→ 删除来源稿（填原因）；甲、乙两区帖子变为**只读快照**并标明来源状态，
   合法回复保留，不会被静默删除。
4. **只一处撤成员资格**：`modyi` 在乙社区成员页对 `frank` 撤资格（填理由）；`frank` 立刻无法读乙区，
   但其甲区资格与内容完全不受影响。
5. **引用私密社区**：甲区帖内 `ivan` 的回复引用了丁区回复。`frank`（无丁区资格）只看到“无正文来源提示”；
   切换 `ivan/dana` 可看到引用正文。无权限者尝试引用他区回复会被后端拒绝。
6. **作者改文时另区刚通过**：在多区共享稿上提交修订，先在一个社区批准，查看其他社区仍展示旧当前承诺，
   “我的共享稿”页清楚显示每区“本区已批 / 待审 / 对外当前承诺”。
7. **审核员不办本人帖举报 & 撤岗即失权**：`frank` 举报《甲区版务值班安排》，`modjia` 处理会被拒（本人帖回避），
   换 `karen` 可结案；社区主撤销 `karen` 审核员后，其旧审核页面上的任何审批在后端直接 403。
8. **作者不能删他人合法回复**：帖子内只有本人回复可“本人撤回”；他人回复仅版务可带理由移除。
9. **分区搜索/通知不泄露**：用 `frank` 搜索“书单”无丁区结果；通知中心只收到本人或有权社区的消息。
10. **私信附件（本题修复）**：登录 `frank`（甲区成员）→ 顶栏“私信附件”→ 打开 alice 发来的甲区书单私信 →
    依次点书单一、书单二，快速切换观察迟到响应不覆盖；点“未授权样本”显示未开放且不发请求；
    点书单二内“附页”应显示登记内容且不新开窗口。切换 `henry`（非甲区）→ “私信附件”为空/不可打开。

## 六、私信附件预览的防御修复（本题 171-3）

私信附件沿用父应用的**原有社区资格判断**与**先审后公开**规则，但正文预览改为“声明式白名单重建”：

- **资格实时判定**：打开附件时，读者必须仍是该私信上下文社区的已批准成员；私信只有参与者可见；
  撤成员资格只影响该社区上下文，其他社区不受影响（与既有规则一致）。
- **审核规则保持**：每份附件按上下文社区单独走“待审 → 批准/拒批（必填理由）”；
  未获本区批准的附件一律不开放，且不下发正文与登记路径。
- **白名单重建**：只保留段落 `<p>`、加粗 `<strong>`、可展开简介 `<details>/<summary>`、
  以及指向**本次清单登记的站内路径**的 `<a>`。`form`/`iframe`/`script`/`img` 等未登记标记
  连同子树丢弃，其他属性（`target`、`style`、事件等）一律不继承。全程不使用 `innerHTML`。
- **附页由清单声明**：登记路径只能是本地附件目录 `/attachments/` 下的文件（拒绝上溯、外链、目录）；
  点击附页时同源取回纯文本展示，**不创建新窗口/内嵌框架**。
- **竞态**：每次打开附件递增代次，迟到响应被标记 `stale` 丢弃，不会覆盖已打开的新附件。
- **未开放附件**：清除旧预览、显示“未开放”，**不发任何正文请求**（请求计数核验为 0）。

安全内核位于 `frontend/src/preview/core.ts`，独立受控样本入口为 `frontend/src/preview-lab.ts`，
父应用内集成在 `frontend/src/pages/MessageAttachmentsPage.tsx`；后端规则在
`backend/app/services.py`（私信/附件段）与 `backend/app/routers/messages.py`。

### 复跑受控样本（附件同款可控等待）

```bash
cd /workspace/171-feature-3
/opt/python-3.12/bin/python3 verify/serve_sample.py frontend/dist 0   # 打印环回地址
# 在另一终端，用真实 Chromium 联合核验两种视口
/opt/node-22/bin/node verify/preview-browser.mjs http://127.0.0.1:<端口>
```

## 七、验证方式与实际验证结论

以下均为本次交付中**实际执行过**的命令与结果（在 `backend/` 目录）：

| 验证 | 命令 | 实际结果 |
| --- | --- | --- |
| 领域规则端到端（55 个断言，覆盖 A–P 全部场景） | `../.venv/bin/python verify_scenarios.py` | **55/55 通过** |
| HTTP 路由/认证/权限码冒烟（17 项） | `../.venv/bin/python verify_http.py` | **全部通过** |
| 真实 HTTP 端口主时间线（待更正→拖住→共同替换） | `../.venv/bin/python verify_http_timeline.py` | **5 个检查点全部 OK** |
| 前端类型检查与生产构建 | `npm run build`（`tsc -b && vite build`） | **零错误**，产出 `frontend/dist` |
| 100 字基线 | 种子脚本输出 | v1/v2 正文均为 **100 字符** |
| 容器入口 | `sh -n entrypoint.sh` + 临时库首启模拟 | 语法 OK，首启自动播种 13 用户、逻辑日 1 |
| 私信附件后端规则（23 项：资格/审核/撤资格/路径白名单） | `../.venv/bin/python verify_attachments.py` | **23/23 通过** |
| 受控样本联合核验（真实 Chromium，390×844 与 1024×844） | `node verify/preview-browser.mjs <环回地址>` | **44/44 通过** |
| 父应用端到端核验（真实后端 + Chromium，两种视口） | `node verify/parent-e2e.mjs http://127.0.0.1:8000` | **38/38 通过** |
| 前端构建（含受控样本） | `npm run build:all`（`build:sample` + `build`） | **零错误**，`dist` 与 `dist/sample` 同时产出 |

关键可追查能力：

- **读取记录**：普通成员打开分区帖才记录“人 × 分享 × 实际读到的版本 × 逻辑日”，同版本去重；
  前端“我的读取记录”与作者侧“成员读取追查”均可查。
- **审计**：申请、批准/拒批理由、撤岗、撤回、举报处置、待更正标记全部落 `audit_events`，
  社区版务可看本区审计，`admin` 可看全局审计。
- **快照核对**：审批项冻结提交文本；若快照与不可变版本不一致，审批返回 409 `snapshot_mismatch`。

### 7.1 受控样本复跑记录（最近一次实际执行，2026-12-08）

样本数据即附件 `dist/one.json`、`dist/two.json`、`dist/three.json`、`dist/document.txt`，
可控等待沿用附件 `lab.json`（`one=200ms`、`two=25ms`，映射到 `/sample/` 路径）。两次视口均用真实 Chromium。

| 视口 | 合法书单 | 准备时间 | 点击→可操作 | 插入节点数 |
| --- | --- | --- | --- | --- |
| 390×844 | 书单一 | 237.4 ms | 240.5 ms | 11 |
| 390×844 | 书单二 | 34.3 ms | 46.4 ms | 8 |
| 1024×844 | 书单一 | 254.5 ms | 261.3 ms | 11 |
| 1024×844 | 书单二 | 62.8 ms | 62.9 ms | 8 |

- **快速切换 + 迟到旧响应**：先点书单一（慢响应 200ms）再点书单二（快响应 25ms）；书单一迟到响应被
  记为 `stale` 并丢弃，两视口 `staleDiscarded=1`，预览始终为书单二（“作者说明”从未覆盖“馆藏说明”）。
- **未开放第三份**：两视口均 `locked=1`，活动文档清空、状态显示“未开放”，对 `/sample/three.json`
  以及后端的附件正文请求计数均为 **0**。
- **重复展开**：键盘聚焦 `summary` 触发 Enter 展开→收起→再展开→再收起，各次 ≤ 850ms，
  最终 `details.open=false` 状态一致（两视口均记录于 `verify/preview-browser-results.json`）。
- **活动文档**：全程 `form`/`iframe`/`frameset`/`object`/`embed` 计数为 **0**；未登记框架的“保留字样”
  未进入活动文档；正文顺序 `书单 → 说明 → 简介` 保持原序。
- **登记附页**：书单二附页链接仅指向清单声明的 `/attachments/document.txt`，点击后同源取回
  “目录批准的附页（本地虚构样本）”，未新开任何浏览上下文。

父应用端到端（真实 FastAPI + Chromium，两视口）：frank 以甲区成员身份打开私信附件，书单一准备
30.6 ms、可操作 40.4 ms（远低于 850ms 上限），插入节点 11 与活动文档计数一致；书单二成功取到登记附页；
henry（非甲区）取清单/正文均 403；未开放第三份清除预览且无请求；甲区共享稿逐区审批展示不受影响。

全部原始结果保存在 `verify/preview-browser-results.json` 与 `verify/parent-e2e-results.json`。

## 八、目录结构

```
.
├── Dockerfile                 # 多阶段：Node 构建前端 → Python 运行时托管
├── docker-compose.yml         # 一键启动 + 命名卷持久化 + 健康检查
├── backend/
│   ├── app/
│   │   ├── main.py            # FastAPI 入口、静态托管、SPA 回退
│   │   ├── models.py          # ORM（用户/社区/共享稿/版本/分享/审核/回复/引用/举报/通知/审计/读取记录/私信附件）
│   │   ├── services.py        # 全部领域规则与权限边界
│   │   ├── routers/           # communities / posts / moderation / misc / messages
│   │   ├── serializers.py schemas.py deps.py security.py database.py
│   ├── seed_data.py           # 虚构种子（重建基线）
│   ├── verify_scenarios.py    # 55 项领域场景断言
│   ├── verify_http.py         # HTTP 冒烟
│   ├── verify_http_timeline.py# 真实端口主时间线
│   ├── verify_attachments.py  # 私信附件资格/审核/路径白名单断言
│   ├── attachments/           # 本地虚构附页（仅 /attachments/ 下可取）
│   └── entrypoint.sh
├── frontend/
│   ├── src/preview/core.ts    # 无框架安全内核（白名单重建 + 代次竞态）
│   ├── src/preview-lab.ts     # 受控样本入口
│   ├── src/pages/MessageAttachmentsPage.tsx  # 父应用私信附件页
│   ├── sample/ sample-public/ # 受控样本（Vite publicDir 复制到 dist/sample）
│   └── src/（pages、components、api.ts、state.tsx、types.ts、styles.css）
└── verify/
    ├── serve_sample.py        # 带可控等待的静态托管
    ├── preview-browser.mjs    # 44 项样本联合核验
    ├── parent-e2e.mjs         # 38 项父应用端到端核验
    ├── preview-browser-results.json / parent-e2e-results.json
```
