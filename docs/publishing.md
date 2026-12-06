# 发布流程说明

本文记录 jmz-plugin 发布到插件市场的完整流程，也可作为以后新插件的操作模板。

## 一、核心概念

一个插件，两个市场，互不同步：

| 市场 | 面向编辑器 | 当前状态 |
|---|---|---|
| VS Code Marketplace（微软官方） | VS Code、Cursor 等 | 已发布 |
| Open VSX（Eclipse 基金会） | Trae、VSCodium 等 | 待发布 |

发布链路：

```
package.json（清单） + src/（代码）
        ↓ npm run compile
      out/（编译产物）
        ↓ vsce package
   xxx.vsix（本质是 zip）
        ↓ vsce publish
        市场
```

## 二、发布到官方市场需要什么

1. **publisher 账号**：`package.json` 里的 `publisher` 必须与市场后台的 publisher ID 完全一致（当前为 `shydoors`）。
2. **身份凭证**：证明你是该 publisher 的所有者。

| 方式 | 要求 | 说明 |
|---|---|---|
| PAT（Personal Access Token） | Azure DevOps 组织 | 现在新建组织强制绑定有效 Azure 订阅（免费/学生订阅不支持），无订阅时走不通 |
| Trusted Publishing（OIDC） | GitHub 仓库 | 当前采用。无需 token、无需订阅 |

OIDC 原理：GitHub Actions 运行时向微软出示一张「我是 `shydoors/jmz-plugin` 的 `publish.yml`」的短期身份凭证，微软核对后台策略后换发一张 15 分钟有效的临时发布凭证。没有长期密钥落地，安全性高于 PAT。

## 三、当前配置

| 项目 | 值 |
|---|---|
| Publisher ID | `shydoors` |
| 扩展 ID | `shydoors.jmz-plugin` |
| 市场页面 | https://marketplace.visualstudio.com/items?itemName=shydoors.jmz-plugin |
| 信任策略 | Release workflow / GitHub Actions / `shydoors` / `jmz-plugin` / `publish.yml` |
| 发布工作流 | `.github/workflows/publish.yml` |
| vsce 版本 | `@vscode/vsce` ≥ 4（3.x 不支持 `--oidc`） |

## 四、新插件操作清单

### 1. 修改 package.json

```json
{
  "name": "my-new-plugin",
  "publisher": "shydoors",
  "version": "0.0.1",
  "engines": { "vscode": "^1.85.0" },
  "main": "./out/extension.js",
  "repository": { "type": "git", "url": "https://github.com/shydoors/my-new-plugin.git" }
}
```

publisher 沿用 `shydoors`，无需重新注册。

### 2. 新建 Trusted Publishing 策略

打开 https://marketplace.visualstudio.com/manage/publishers/shydoors/trustedpublishing → Create：

| 字段 | 填写 |
|---|---|
| Policy name | 任意，如 `Release workflow` |
| Provider | GitHub Actions |
| Repository owner | `shydoors` |
| Repository | 仓库名（不含 owner） |
| Workflow | `publish.yml` |
| Environment | 留空 |

每个仓库需要单独建一条策略。

### 3. 复制发布工作流

`.github/workflows/publish.yml`：

```yaml
name: Publish Extension

on:
  push:
    tags:
      - 'v*'
  workflow_dispatch:

jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Download source
        run: |
          curl -fsSL "https://github.com/${GITHUB_REPOSITORY}/archive/refs/heads/main.tar.gz" | tar -xz --strip-components=1
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx @vscode/vsce publish --oidc --githubBranch main
```

注意 `permissions` 必须包含 `id-token: write`，否则拿不到 OIDC 令牌。

### 4. 检查 .vscodeignore

确认源码、配置、CI 文件不会被打进 vsix：

```
src/**
tsconfig.json
**/*.map
package-lock.json
**/*.vsix
node_modules/**
.github/**
.vscode/**
```

### 5. 本地自检

```bash
npm ci
npm run package                          # 能产出 vsix 说明清单没问题
code --install-extension jmz-plugin-*.vsix   # 装上手动验证功能
```

### 6. 发布

```bash
git push origin main
git tag v0.0.3
git push origin v0.0.3     # 推送不带 v 前缀的 tag 不会触发
```

推送 tag 后工作流自动执行，无需在网页点 Run。约 1 分钟跑完，市场「验证中」约 5–8 分钟后转 `validated, public`。

也可以在 https://github.com/shydoors/jmz-plugin/actions/workflows/publish.yml 手动点 **Run workflow** 触发。

> tag 名（`v0.0.3`）要与 `package.json` 的 `version` 对应，便于追溯。

## 五、日常发新版

```bash
# 1. package.json 的 version 改成更大的值（如 0.0.2 → 0.0.3）
# 2. 提交推送
git commit -am "chore: bump to 0.0.3"
git push
# 3. 打 tag 并推送，自动发布
git tag v0.0.3
git push origin v0.0.3
```

版本号已存在时 vsce 会报错，属于正常保护。

## 六、已知问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `couldn't find remote ref <sha>` | push 后立刻触发，服务端未就绪 | 重跑 |
| `mismatched algorithms: client sha1; server sha256` | runner 的 git 客户端与仓库对象格式协商失败 | 不使用 `actions/checkout`，改用 curl 下载源码 tarball |
| `--oidc` 参数不存在 | vsce 3.x 不支持 | 升级到 vsce ≥ 4 |

## 七、Open VSX（Trae 市场）

VS Code 官方市场与 Open VSX 不同步，需要单独发布。

前置步骤（人工）：

1. https://open-vsx.org/ 用 GitHub 账号登录
2. https://open-vsx.org/user-settings/namespaces 创建命名空间 `shydoors`
3. https://open-vsx.org/user-settings/tokens 生成 Access Token

发布命令：

```bash
npx ovsx publish jmz-plugin-<version>.vsix -p <TOKEN>
```

也可把 token 存为 GitHub 仓库 Secret `OVSX_PAT`，在 CI 中自动发布。

## 八、用户安装方式

```bash
# VS Code 官方市场
code --install-extension shydoors.jmz-plugin

# 本地 vsix
code --install-extension jmz-plugin-<version>.vsix
```

Trae：扩展面板 → `⋯` → Install from VSIX，选择 vsix 文件。
