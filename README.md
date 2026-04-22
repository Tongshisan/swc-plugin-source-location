# swc-plugin-source-location

SWC 插件：在编译 JSX 时给原生 HTML 元素注入 `data-source` 属性，包含源码文件路径、行号、列号。

## 功能

```jsx
// 编译前 (src/components/Hero.tsx:10:3)
<h1 className="title">Hello</h1>

// 编译后
<h1 className="title" data-source="src/components/Hero.tsx:10:3">Hello</h1>
```

**只注入到原生 HTML 元素**（小写开头：div, span, h1 等），不注入到 React 组件（大写开头：Button, Modal 等）。

> ⚠️ **安全警告**：此插件会将源码文件路径写入 HTML 属性。**请勿在生产构建中使用**，否则可能泄露服务器目录结构等敏感信息。建议仅在开发/调试环境启用。

## 构建

```bash
# 安装 wasm 编译目标
rustup target add wasm32-wasip1

# 编译
cargo build --release --target wasm32-wasip1

# 产物在 target/wasm32-wasip1/release/swc_plugin_source_location.wasm
```

## 使用

### .swcrc 配置

```json
{
  "jsc": {
    "experimental": {
      "plugins": [
        ["./swc_plugin_source_location.wasm", {}]
      ]
    }
  }
}
```

### 自定义属性名

属性名必须以 `data-` 开头，否则会回退到默认值 `data-source`。

```json
{
  "jsc": {
    "experimental": {
      "plugins": [
        ["./swc_plugin_source_location.wasm", { "attrName": "data-loc" }]
      ]
    }
  }
}
```

### 基础路径配置

默认情况下，插件会使用 SWC 提供的原始文件路径（可能是绝对路径）。通过 `basePath` 配置可以将绝对路径转为相对路径，避免泄露目录结构：

```json
{
  "jsc": {
    "experimental": {
      "plugins": [
        ["./swc_plugin_source_location.wasm", { "basePath": "/project/src" }]
      ]
    }
  }
}
```

配置后，`/project/src/components/Hero.tsx:10:3` → `components/Hero.tsx:10:3`

### 开发环境示例（Next.js）

```js
// next.config.js
module.exports = {
  swcPlugins: process.env.NODE_ENV === 'development'
    ? [
        ['swc-plugin-source-location', { basePath: process.cwd() + '/src' }]
      ]
    : []
}
```

## 设计决策

- **只处理原生 HTML 元素**：React 组件最终会渲染为 HTML 元素，在最底层注入即可
- **使用 SourceMap 计算行列号**：通过 `source_map.lookup_char_pos()` 精确获取，行号从 1 开始，列号从 1 开始（字符偏移，非显示列）
- **列号指向标签名**：使用标签名的 span 而非整个 opening element 的 span，使列号指向标签名（如 `div`）而非 `<` 符号
- **避免重复注入**：检查元素是否已有同名属性（注意：无法检测 Spread 属性中的同名属性）
- **DUMMY_SP 标记生成的节点**：注入的属性使用 DUMMY_SP，便于与原始代码区分
- **panic 防护**：`lookup_char_pos` 调用通过 `catch_unwind` 保护，避免 WASM 环境中 panic 导致宿主崩溃
- **attr_name 校验**：属性名必须以 `data-` 开头且长度大于 5，不合法时回退到默认值

## 常见问题

**属性没有注入？**
- 检查是否是 React 组件（大写开头），只有原生 HTML 元素才会注入
- 检查文件名是否为空（某些 SWC 集成可能不传递 filename 元数据）
- 检查 span 是否为 dummy（SWC 内部生成的节点没有源码位置）

**属性值包含绝对路径？**
- 配置 `basePath` 将路径转为相对路径

**Spread 属性中有同名属性导致重复？**
- 当前无法检测 Spread 中的属性，如 `<div {...{"data-source": "x"}} />` 可能导致重复属性，请避免此用法
