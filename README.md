# jmz-plugin

VS Code 插件，自动渲染 `.jmz` 格式文件。

## jmz 格式

1. 本质为 zip 格式的压缩文件
2. 文件后缀名为 `jmz`
3. 内部全是 webp 格式的图片
4. 解压后，所有图片文件名都是数字
   - 名字为 5 位数字，不足 5 位的在前面补 0
   - 从 `00001` 开始

## 渲染规则

1. 文件名作为渲染顺序
2. 每张图片作为一页，页间无间距，参考 PDF 在 WPS 中的渲染效果
3. 像pdf那样，有跳转到指定页数的功能

## 使用

双击任意 `.jmz` 文件，默认由「JMZ 查看器」打开；图片按文件名顺序竖直排列，滚动浏览。右下角页码框可直接输入页码并回车跳转。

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

生成 `jmz-plugin-<version>.vsix`，可通过 `code --install-extension` 安装。
