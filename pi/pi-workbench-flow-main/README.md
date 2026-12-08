# PI 流程工作台（v2.0 流程版）

在 **PI 工作台 v1.1** 基础上的独立版本，采用 **五步 PI 业务流程** 导航，与原工作台数据、安装包互不干扰。

## 与 v1.1 的区别

| 项目 | PI 工作台 v1.1 | PI 流程工作台 v2.0 |
|------|----------------|---------------------|
| 目录 | `pi-workbench` | `pi-workbench-flow` |
| 界面 | 基础数据四卡片 + 状态汇总 | **流程导航** 分步操作 |
| 数据 | `PIWorkbenchDB` | `PIWorkbenchFlowDB`（独立） |
| 安装包 | `PI-Workbench-Setup-1.1.0.exe` | `PI-Flow-Setup-2.0.0.exe` |
| 开始菜单 | PI工作台 | PI流程工作台 |

## PI 业务流程

1. **基础数据** — 产品明细 / 图片  
2. **下单需求** — 需求清单导入  
3. **PI 管理** — 标准 PI、列表与明细  
4. **海运出运** — INV&PL、柜号、列表/明细导出  
5. **状态跟踪** — 需求·PI·出运汇总与 Excel 导出  

## Supabase（v3 云端数据）

业务数据在 Supabase（项目 `hdljiewktjtrcgvxalgv`，区域 eu-central-1）。登录后的修改通过 Realtime 同步给在线同事。角色写在 `profiles` 表，由数据库 RLS 限制，不看客户端传来的角色。

### 1. 应用数据库迁移

新环境按文件名顺序执行 `supabase/migrations/` 下的 SQL。也可以在空库上用 CLI 一次推送：

```bash
supabase link --project-ref hdljiewktjtrcgvxalgv
supabase db push
```

线上项目已经应用了前两份。控制台里第一份的版本号是 `20261016055102`，和仓库文件名 `20261015234000` 不同，不要对线上库执行 `supabase db push`，否则会试图重建已有表。线上只再执行 `20261028122104_super_admin_rpc_guard.sql`。

在 Authentication → Providers 中关闭公开注册。用户由终极管理员在工作台创建。首位登录并完成认领的账号是唯一的终极管理员。

### 2. 环境变量

复制 `.env.example` 为 `.env`：

- `VITE_SUPABASE_URL`：`https://hdljiewktjtrcgvxalgv.supabase.co`
- `VITE_SUPABASE_ANON_KEY`：控制台 Project Settings → API 的 anon public key
- `SUPABASE_SERVICE_ROLE_KEY`：只给下面的导入脚本使用。桌面端读取 `.env` 时会跳过名称里带 `SERVICE_ROLE`、`SECRET`、`PRIVATE` 的变量，不要把 service role 写进安装包。

### 3. 创建首个管理员

1. 在 Supabase Authentication → Users 里手动添加一个用户（邮箱 + 密码）。
2. 用该邮箱在工作台登录。若当时还没有终极管理员，登录会调用 `claim_first_admin()`，把这个用户写成 admin，并设上 `profiles.is_super_admin`。该标记不能由客户端自己修改。
3. 之后只有这个终极管理员能在「系统设置 → 工作台账号」里创建同事、改角色或删除账号。其他 `admin` 仍可做日常业务（PI、海运、产品行级维护），但不能清空数据、整表替换产品、导入备份，也不能修改汇率、币种或新老货号。

若以后 Auth 表结构变化导致应用内建号失败，仍可在控制台建用户，再在 `profiles` 里写入 `role`（`admin`、`domestic`、`overseas`）。

### 4. 导入旧备份

把现有导出的 `pi-workbench-flow-backup` JSON，或坚果云同步快照 `pi-workbench-flow-sync`，导入云端：

```bash
node scripts/import-backup-to-supabase.mjs path/to/备份.json
node scripts/import-backup-to-supabase.mjs --merge path/to/备份.json
```

不加 `--merge` 时，`import_backup` 在一次服务器调用里替换业务表，中途失败不会只清空一半。`--merge` 按 ID 覆盖或新增，不删除云端独有记录。脚本使用 service role，执行前请确认文件来源。

### 5. 更新与旧同步

自动更新的清单地址由主进程决定（`electron/updateConfig.cjs` 或 `APP_UPDATE_MANIFEST_URL`）。页面不能指定下载链接。安装前要求清单里的 `downloadUrl` 为 HTTPS，并且带 64 位 `sha256`；下载完成后主进程核对哈希，不一致则删除安装包。`npm run release:manifest` 会在安装包存在时写入该哈希。

坚果云 JSON 同步包默认关闭。只有同时设置 `ENABLE_NUTSTORE_SYNC=true` 和 `VITE_ENABLE_NUTSTORE_SYNC=true` 才会恢复旧的目录监听。清空数据不再使用共享密码，改为终极管理员调用 `admin_clear`。

## 开发

```bash
npm install
npm run dev          # 浏览器 http://localhost:5173
npm run dev:desktop  # Electron 桌面调试
```

## 打包安装程序

```bash
npm run pack:installer
```

安装包输出到桌面：`PI-Flow-Setup-2.0.0.exe`
