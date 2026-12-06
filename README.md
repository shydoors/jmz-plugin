# jmz-plugin

![ico](./img/icon.png)

在 VS Code 及 Trae 等兼容编辑器中直接翻阅 `.jmz` 格式的漫画，无需解压。

- 仓库：<https://github.com/shydoors/jmz-plugin>
- 许可证：[MIT](./LICENSE)

> </br> 为什么是 zip 格式？
> </br> 为什么内部全是 webp 图片？
> </br> 为什么用数字命名？
> </br> 为什么新格式叫 jmz，和 jmcomic 有什么关系？

这中奇怪且无聊的问题就别问了。问就是我的个人喜好。

## jmz 格式

自定义的漫画格式，用于存储漫画图片

1. 本质是 zip 压缩包，只是后缀名为 `.jmz`
2. 解压后全部是 webp 格式的图片
3. 图片以数字命名，并按固定位数补零（如 5 位：`00001`），保证字典序与数字顺序一致

## 渲染规则

1. 按文件名顺序渲染
2. 每张图片作为一页，页间无间距，效果参考 WPS 中的 PDF
3. 支持像 PDF 一样跳转到指定页码
4. 支持缩放模式，默认 100%

## 使用

双击任意 `.jmz` 文件，默认由「JMZ 查看器」打开：图片按文件名顺序竖直排列，滚动浏览；右下角页码框输入页码后回车即可跳转，也可用 `PageUp` / `PageDown` 或空格翻页，右下角切换缩放模式。重新打开同一文件会回到上次阅读的页码。

## 开发

```bash
npm install
npm run compile
```

在 VS Code 中按 `F5` 启动扩展开发宿主进行调试。

## 打包

```bash
npm run package
```

生成 `jmz-plugin-<version>.vsix`，可用 `code --install-extension <file>.vsix` 安装。
