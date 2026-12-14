# 数据资产

[English](README.md) | 中文

本地 DSH Web 插件在「自动化任务」下方提供「数据资产」入口。页面使用 React 和从 [shadcn/ui Card](https://ui.shadcn.com/docs/components/card) 移入并适配的卡片，显示 `hello`。

## 构建与启动

先按仓库根目录的说明准备 DSH Web 构建产物，再在仓库根目录运行以下命令。

```powershell
pnpm --dir plugins/dsh-data-assets install --frozen-lockfile
pnpm --dir plugins/dsh-data-assets build
pnpm --dir plugins/dsh-data-assets typecheck
./.dsh/start-web.ps1
```

本机 Web profile 的 `.dsh/profiles/web/cordis.patch.yml` 由 Git 忽略。在另一份检出上启用插件时，把以下条目追加到该文件。修改插件源码后，重新构建插件并重启 Web。

```yaml
- insert:
    - id: dsh-data-assets
      name: ../../../plugins/dsh-data-assets/lib/index.js
```
