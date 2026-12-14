# Data assets

English | [中文](README.zh.md)

This local DSH Web plugin adds a Data assets entry below Automation tasks. The page uses React and a card adapted from [shadcn/ui Card](https://ui.shadcn.com/docs/components/card) to display `hello`.

## Build and launch

Prepare the DSH Web build outputs as described in the repository root, then run these commands from that directory.

```powershell
pnpm --dir plugins/dsh-data-assets install --frozen-lockfile
pnpm --dir plugins/dsh-data-assets build
pnpm --dir plugins/dsh-data-assets typecheck
./.dsh/start-web.ps1
```

Git ignores the local Web profile's `.dsh/profiles/web/cordis.patch.yml`. To enable the plugin in another checkout, append this entry to that file. Rebuild the plugin and restart Web after source changes.

```yaml
- insert:
    - id: dsh-data-assets
      name: ../../../plugins/dsh-data-assets/lib/index.js
```
