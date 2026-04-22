use serde::Deserialize;
use swc_core::{
    common::{DUMMY_SP, SourceMapper, Span, Spanned},
    ecma::{
        ast::*,
        visit::{VisitMut, VisitMutWith},
    },
    plugin::{
        metadata::{TransformPluginMetadataContextKind, TransformPluginProgramMetadata},
        plugin_transform,
        proxies::PluginSourceMapProxy,
    },
};

/// 默认属性名
const DEFAULT_ATTR_NAME: &str = "data-source";

/// 插件配置
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginConfig {
    /// 属性名，默认 "data-source"，必须以 "data-" 开头
    #[serde(default = "default_attr_name")]
    attr_name: String,
    /// 基础路径，用于将绝对路径转为相对路径，避免泄露目录结构
    /// 例如 basePath 为 "/project/src" 时，"/project/src/App.tsx" → "App.tsx"
    #[serde(default)]
    base_path: String,
}

fn default_attr_name() -> String {
    DEFAULT_ATTR_NAME.to_string()
}

/// 校验属性名是否合法（必须以 "data-" 开头）
fn is_valid_attr_name(name: &str) -> bool {
    name.starts_with("data-") && name.len() > 5
}

/// 将文件路径转为相对路径（如果配置了 basePath）
fn relativize_path(filename: &str, base_path: &str) -> String {
    if base_path.is_empty() {
        return filename.to_string();
    }
    if let Some(relative) = filename.strip_prefix(base_path) {
        relative.trim_start_matches('/').to_string()
    } else {
        filename.to_string()
    }
}

/// 源码位置注入器
struct SourceLocationInjector<'a> {
    /// 属性名（已校验）
    attr_name: String,
    /// 基础路径
    base_path: String,
    /// 源码文件名（从 metadata 中获取）
    filename: String,
    /// SourceMap 代理（用于计算行列号）
    source_map: &'a PluginSourceMapProxy,
}

impl<'a> SourceLocationInjector<'a> {
    fn new(config: PluginConfig, filename: String, source_map: &'a PluginSourceMapProxy) -> Self {
        // 校验 attr_name：空字符串或非 data- 开头时回退到默认值
        let attr_name = if !is_valid_attr_name(&config.attr_name) {
            eprintln!(
                "[swc-plugin-source-location] attr_name \"{}\" 不合法，必须以 \"data-\" 开头且长度大于 5，回退到默认值 \"{}\"",
                config.attr_name, DEFAULT_ATTR_NAME
            );
            DEFAULT_ATTR_NAME.to_string()
        } else {
            config.attr_name
        };

        Self {
            attr_name,
            base_path: config.base_path,
            filename,
            source_map,
        }
    }

    /// 判断是否是原生 HTML 标签（小写字母开头）
    fn is_html_element(name: &JSXElementName) -> bool {
        match name {
            JSXElementName::Ident(ident) => {
                ident.sym.chars().next().map_or(false, |c| c.is_ascii_lowercase())
            }
            // <ns:tag> 命名空间标签也视为原生元素
            JSXElementName::JSXNamespacedName(_) => true,
            // <Foo.Bar> 成员表达式视为组件
            JSXElementName::JSXMemberExpr(_) => false,
        }
    }

    /// 根据 Span 构建 data-source 属性值: "filepath:line:col"
    fn build_source_value(&self, span: Span) -> Option<String> {
        // 跳过 dummy span（SWC 内部生成的无位置节点）
        if span.is_dummy() {
            return None;
        }

        // 跳过空文件名，避免生成畸形属性值如 ":10:3"
        if self.filename.is_empty() {
            return None;
        }

        // 防护 lookup_char_pos 可能的 panic（WASM 环境中 panic 会导致宿主崩溃）
        let loc = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            self.source_map.lookup_char_pos(span.lo)
        })) {
            Ok(loc) => loc,
            Err(_) => return None,
        };

        let display_filename = relativize_path(&self.filename, &self.base_path);
        let line = loc.line; // 已从 1 开始
        let col = loc.col.0 + 1; // col.0 是字符偏移（0-based），转为 1-based；col_display 会展开 tab 导致列号偏大
        Some(format!("{}:{}:{}", display_filename, line, col))
    }

    /// 创建 JSX 属性节点: data-source="filepath:line:col"
    fn create_source_attr(&self, value: String) -> JSXAttrOrSpread {
        JSXAttrOrSpread::JSXAttr(JSXAttr {
            span: DUMMY_SP,
            name: JSXAttrName::Ident(IdentName::new(self.attr_name.clone().into(), DUMMY_SP)),
            value: Some(JSXAttrValue::Str(Str {
                span: DUMMY_SP,
                value: value.into(),
                raw: None,
            })),
        })
    }

    /// 检查元素是否已经有 data-source 属性（避免重复注入）
    /// 注意：无法检测 Spread 属性中的同名属性（如 {...{"data-source": "x"}}）
    fn has_source_attr(&self, attrs: &[JSXAttrOrSpread]) -> bool {
        attrs.iter().any(|attr| {
            if let JSXAttrOrSpread::JSXAttr(jsx_attr) = attr {
                if let JSXAttrName::Ident(ident) = &jsx_attr.name {
                    return ident.sym.as_ref() == self.attr_name;
                }
            }
            false
        })
    }
}

impl<'a> VisitMut for SourceLocationInjector<'a> {
    fn visit_mut_jsx_opening_element(&mut self, elem: &mut JSXOpeningElement) {
        // 只处理原生 HTML 元素，且不重复注入
        if Self::is_html_element(&elem.name) && !self.has_source_attr(&elem.attrs) {
            // 使用标签名的 span.lo 而非整个 opening element 的 span.lo，
            // 使列号指向标签名（如 div）而非 < 符号
            let name_span = elem.name.span();
            if let Some(source_value) = self.build_source_value(name_span) {
                let attr = self.create_source_attr(source_value);
                elem.attrs.push(attr);
            }
        }

        // 递归遍历子节点
        elem.visit_mut_children_with(self);
    }
}

#[plugin_transform]
pub fn process_transform(
    mut program: Program,
    metadata: TransformPluginProgramMetadata,
) -> Program {
    // 解析插件配置，配置解析失败时使用默认值
    let config: PluginConfig = metadata
        .get_transform_plugin_config()
        .and_then(|json| {
            serde_json::from_str(&json)
                .map_err(|e| {
                    eprintln!(
                        "[swc-plugin-source-location] 配置解析失败: {}, 使用默认配置",
                        e
                    );
                    e
                })
                .ok()
        })
        .unwrap_or_default();

    // 获取文件名
    let filename = metadata
        .get_context(&TransformPluginMetadataContextKind::Filename)
        .unwrap_or_default();

    // 使用 metadata 中的 SourceMap 代理计算行列号
    let source_map = &metadata.source_map;

    let mut injector = SourceLocationInjector::new(config, filename, source_map);
    program.visit_mut_with(&mut injector);
    program
}
