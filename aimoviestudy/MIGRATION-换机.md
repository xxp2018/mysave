# 换机搬迁手册 · 取景（导演学习 + AI 短片社区）

> 本项目没有 Docker（本机装不上），运行靠 **D:\WORK\doubaorj 便携栈**（Node / PostgreSQL / FFmpeg）+ **D:\WORK\doubaosoft 代码**。
> 所以「搬家」= 搬三样东西：**代码（16 MB）+ 数据（数据库 65 MB、素材 29 MB）+ 运行栈（约 1.5 GB）**。

## 一、先选路线

| 路线 | 做法 | 适合 | 耗时 | 风险 |
| --- | --- | --- | --- | --- |
| **A 整栈拷贝（推荐）** | 把 `D:\WORK\doubaorj` 整个目录 + 代码一起拷到新机，路径保持一致 | 目标机也是 Windows，且能接受 D 盘放 1.6 GB | 20-40 分钟 | 低（路径不变几乎零改造） |
| B 只搬代码、新机重装运行栈 | 代码从 GitHub 拉，Node/PG/FFmpeg 用 `doubaorj\downloads` 里的原版压缩包重装 | 想要干净环境、或目标机是另一套配置 | 40-70 分钟 | 中（PG 初始化、pgdata 不拷，靠 dump 还原） |
| C 搬到云服务器 / Linux | 代码照样拉，但 `scripts\*.ps1`、`.env` 绝对路径、FFmpeg 二进制全要换 | 要长期给外部用户访问 | 半天以上 | 高（本次不建议，见第五节） |

下面按 **A 路线** 写全流程；B、C 只列差异。

## 二、要搬什么（体积实测）

| 内容 | 位置 | 体积 | 必须 |
| --- | --- | --- | --- |
| 代码 | `D:\WORK\doubaosoft\aimoviestudy`（GitHub 分支 `aimoviestudy`） | 16.4 MB / 147 文件 | 是 |
| 数据库 | `D:\WORK\doubaorj\pgdata`（22 张表） | 64.8 MB | 是（也可只搬 dump） |
| 素材 | `D:\WORK\doubaorj\storage`（上传/成片/封面） | 29.3 MB / 37 文件 | 是 |
| Node 22 便携版 | `D:\WORK\doubaorj\node` | 108.8 MB | 是 |
| PostgreSQL 16.6 便携版 | `D:\WORK\doubaorj\pgsql` | 777 MB | 是 |
| FFmpeg 9.1 | `D:\WORK\doubaorj\ffmpeg` | 646.8 MB | 是（拼接/诊断必需） |
| 原始安装包 | `D:\WORK\doubaorj\downloads`（node-v22.14.0-win-x64.zip / pgsql-bin.zip / ffmpeg.zip） | 437 MB | 可选，B 路线必用 |
| `.env` | `aimoviestudy\.env` | 1 KB | 是（不在 git 里） |

## 三、A 路线：整栈拷贝（推荐）

### 旧机器（本机）上做

1. **停服务，避免文件被占用**（PG 必须停，否则 pgdata 拷出来是坏的）：

   ```powershell
   cd D:\WORK\doubaosoft\aimoviestudy
   . .\scripts\env.ps1
   .\scripts\db.ps1 stop
   Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like 'D:\WORK\doubaorj\node\*' } | Stop-Process -Force
   ```

2. **打搬迁包**（代码 + 数据库 dump + 素材 + .env 模板 + 校验清单，约 50 MB）：

   ```powershell
   pwsh -File scripts\export-machine.ps1
   # 产物在 D:\WORK\doubaorj\tmp\migrate-<时间戳>\，含 清单.csv（SHA256）
   ```

3. **拷两坨东西到移动硬盘 / 网络共享**：

   ```powershell
   # 运行栈 1.6 GB（含已停库的 pgdata）
   robocopy D:\WORK\doubaorj E:\migrate\doubaorj /E /MT:16 /NFL /NDL /NP
   # 搬迁包
   robocopy D:\WORK\doubaorj\tmp\migrate-<时间戳> E:\migrate\package /E /MT:8
   ```

### 新机器上做

4. **还原路径**（保持一致最省事）：

   ```powershell
   robocopy E:\migrate\doubaorj D:\WORK\doubaorj /E /MT:16 /NFL /NDL /NP
   New-Item -ItemType Directory -Force -Path D:\WORK\doubaosoft | Out-Null
   ```

   > 新机没有 D 盘也行：拷到 `E:\doubaorj`，然后开机前先 `setx DOUBAORJ_ROOT E:\doubaorj`（或在当前窗口 `$env:DOUBAORJ_ROOT="E:\doubaorj"`），所有脚本会自动使用这个根目录；`.env` 里那 4 行由 `import-machine.ps1 -RuntimeRoot E:\doubaorj` 自动改写。

5. **删掉旧机残留的锁文件**（PG 的 `postmaster.pid`，拷过来会让库起不来）：

   ```powershell
   Remove-Item D:\WORK\doubaorj\pgdata\postmaster.pid -Force -ErrorAction SilentlyContinue
   ```

6. **还原代码 + 依赖 + 数据**：

   ```powershell
   cd D:\WORK\doubaosoft
   # 先把脚本拷出来执行（搬迁包里带着，或从 GitHub 拉）
   git clone -b aimoviestudy https://github.com/xxp2018/mysave.git tmpRepo
   Copy-Item tmpRepo\aimoviestudy\scripts\import-machine.ps1 D:\WORK\doubaorj\tmp\ -Force
   pwsh -File D:\WORK\doubaorj\tmp\import-machine.ps1 -PackageDir E:\migrate\package
   ```

   `import-machine.ps1` 会自动：解包代码到 `D:\WORK\doubaosoft\aimoviestudy` → 按新 `RuntimeRoot` 改写 `.env` → `pnpm install --frozen-lockfile`（**必须重装**，pnpm 的软链接是绝对路径）→ 起 PG → `pg_restore` 还原 22 张表 → 合并素材。

7. **起服务验证**：

   ```powershell
   cd D:\WORK\doubaosoft\aimoviestudy
   pwsh -File scripts\rebuild.ps1
   pwsh -File scripts\restart-worker.ps1
   Invoke-RestMethod http://localhost:3000/api/health   # 期望 ok:true, db:up
   ```

8. **验收清单**（逐条点开就够）：

   | 检查 | 期望 |
   | --- | --- |
   | `/api/health` | `ok:true`、`db:up` |
   | 首页有片、能播（Range 请求） | 播放器能拖进度 |
   | 登录 `e2e72586@test.local / pass12345` | 进得去，左栏有「消息」和未读数字 |
   | `/watch/<演示片 id>` 拉到底 | 诊断卡、逐镜清单、对比表都有内容 |
   | 传一段视频投稿 | worker 日志出现渲染任务并出片 |

## 四、B 路线：只搬代码，新机重装运行栈

差异只有「运行栈怎么来」，代码和数据仍用 `export-machine.ps1` 的产物：

1. 新机建目录：`D:\WORK\doubaorj\{node,pgsql,ffmpeg,storage,logs,tmp}`。
2. 用旧机 `doubaorj\downloads` 里的三个原包解压到位（**不要新下载别的版本，PG 版本必须仍是 16.x**）：
   - `node-v22.14.0-win-x64.zip` → `D:\WORK\doubaorj\node`
   - `pgsql-bin.zip` → `D:\WORK\doubaorj\pgsql`
   - `ffmpeg.zip` → `D:\WORK\doubaorj\ffmpeg`
3. 装 pnpm：`npm i -g pnpm@9.15.9`。
4. 跑 `import-machine.ps1`（它检测到 `pgdata` 为空会自动 `initdb -A trust`，再用 dump 还原）。

> 注意：B 路线**不拷 pgdata**，用 dump 还原；所以旧机必须先成功执行 `export-machine.ps1`（里面已包含 pg_dump）。

## 五、C 路线（云服务器 / Linux）先别急

真要上云给外部用户用，至少这 6 处要改，属于「半个重写」：

| 要改的 | 现状 | 上云后 |
| --- | --- | --- |
| 启动脚本 | `scripts\*.ps1`（PowerShell） | 改 systemd / pm2 / docker compose |
| 绝对路径 | `.env` 里 `D:\WORK\doubaorj\...` | 改成 `/opt/...` 或环境变量注入 |
| FFmpeg | Windows exe | 换 Linux 版 `ffmpeg` 二进制或 `apt install ffmpeg` |
| PostgreSQL | 便携版单机 | 托管库（RDS / Neon / Supabase）或容器 + 定期备份 |
| 素材存储 | 本地目录 | 对象存储（OSS / TOS / S3），代码里 `STORAGE_ROOT` 抽成适配层 |
| 视频转码压力 | 单机 worker | 独立 worker 机器 / 队列，注意 CPU 与磁盘 |

建议顺序：先按 A 路线在另一台 Windows 上跑通（验证可迁移性），再讨论上云。

## 六、路径与坑（照着核对，一条都别漏）

| 坑 | 说明 | 处理 |
| --- | --- | --- |
| 运行栈不在 D 盘 | 脚本里 `D:\WORK\doubaorj` 是默认值 | 设环境变量 `DOUBAORJ_ROOT=E:\doubaorj` 后所有脚本自动跟随（env/db/rebuild/restart-worker/export/import 都支持），`.env` 仍需改那 4 行 |
| `.env` 里 4 处绝对路径 | `FFMPEG_BIN` / `FFPROBE_BIN` / `STORAGE_ROOT` + PG 连接串 | 目标路径变了就改这 4 行；`import-machine.ps1` 会自动替换 `D:\WORK\doubaorj` |
| `node_modules` 不能直接拷 | pnpm 用软链接，链接目标写死绝对路径 | 必须在新机 `pnpm install --frozen-lockfile` |
| `pgdata` 不能热拷 | 库运行时拷出来会损坏 | 先 `db.ps1 stop` 再拷；或用 `pg_dump`（推荐，跨路径也安全） |
| `postmaster.pid` 残留 | 旧机锁文件会让新机 PG 拒绝启动 | 删掉 `D:\WORK\doubaorj\pgdata\postmaster.pid` |
| PG 版本 | 数据目录与 `pg_ctl` 必须同为 16.x | 只用 `downloads\pgsql-bin.zip` 那个包 |
| `.next` 构建产物 | 可以拷，但换路径后建议重建 | `rebuild.ps1`（不加 `-SkipBuild`） |
| 端口 | 3000（web）/ 5432（PG） | 目标机占用就改 `-o "-p <端口>"` 与 `.env` 连接串 |
| `.env` 不在 git | 换机不会自动带 | 已放进搬迁包的 `env.template.txt` |
| 中文 SQL | `psql -c` 带中文会 invalid byte sequence | 写 UTF8 文件后用 `psql -f`，或设 `$env:PGCLIENTENCODING="UTF8"` |
| `pnpm install` 卡确认 | 检测到旧 modules 会问一次 | 先设 `$env:CI="true"`（脚本已内置） |

## 七、一键命令速查

```powershell
# 旧机
cd D:\WORK\doubaosoft\aimoviestudy
. .\scripts\env.ps1
.\scripts\db.ps1 stop
pwsh -File scripts\export-machine.ps1
robocopy D:\WORK\doubaorj E:\migrate\doubaorj /E /MT:16

# 新机
robocopy E:\migrate\doubaorj D:\WORK\doubaorj /E /MT:16
Remove-Item D:\WORK\doubaorj\pgdata\postmaster.pid -Force -ErrorAction SilentlyContinue
pwsh -File D:\WORK\doubaorj\tmp\import-machine.ps1 -PackageDir E:\migrate\package
cd D:\WORK\doubaosoft\aimoviestudy
pwsh -File scripts\rebuild.ps1
pwsh -File scripts\restart-worker.ps1
```
