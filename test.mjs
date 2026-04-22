import { readFileSync } from 'fs';
import { join } from 'path';
import { transform } from '@swc/core';

const PLUGIN_WASM = join(
  import.meta.dirname,
  'target/wasm32-wasip1/release/swc_plugin_source_location.wasm'
);

const TESTS_DIR = join(import.meta.dirname, 'tests');

// SWC 编译 JSX 后输出 React.createElement，属性格式为 "key": "value"
const DS = /["']data-source["']\s*:\s*["'].*?:\d+:\d+["']/;

const cases = [
  {
    file: 'case1.jsx',
    desc: '原生 HTML 元素应注入，React 组件不应注入',
    checks: [
      { test: (code) => DS.test(code), expect: true, msg: 'h1/p/div 应有 data-source' },
      { test: (code) => /Button,\s*\{[^}]*\}/s.test(code) && !(/Button.*"data-source"/s.test(code)), expect: true, msg: 'Button 组件不应有 data-source' },
      { test: (code) => /Modal,\s*\{[^}]*\}/s.test(code) && !(/Modal.*"data-source"/s.test(code)), expect: true, msg: 'Modal 组件不应有 data-source' },
    ],
  },
  {
    file: 'case2.jsx',
    desc: '自闭合标签 + 嵌套元素',
    checks: [
      { test: (code) => /"img"/.test(code) && DS.test(code), expect: true, msg: 'img 自闭合标签应有 data-source' },
      { test: (code) => /"br"/.test(code) && DS.test(code), expect: true, msg: 'br 自闭合标签应有 data-source' },
      { test: (code) => (code.match(/"li"/g) || []).length >= 2, expect: true, msg: '应有多个 li 元素' },
    ],
  },
  {
    file: 'case3.jsx',
    desc: '已有 data-source 属性不重复注入',
    checks: [
      { test: (code) => /["']data-source["']\s*:\s*["']manual-value["']/.test(code), expect: true, msg: '已有的 data-source=manual-value 应保留' },
      { test: (code) => (/span/.test(code) && DS.test(code)), expect: true, msg: 'span 应被注入 data-source' },
    ],
  },
  {
    file: 'case4.jsx',
    desc: '命名空间标签视为原生，成员表达式视为组件',
    // JSX Namespace 需要启用 throwIfNamespace: false
    swcOptions: {
      jsc: {
        parser: { syntax: 'ecmascript', jsx: true },
        transform: { react: { throwIfNamespace: false } },
        experimental: {
          plugins: [[PLUGIN_WASM, {}]],
        },
      },
    },
    checks: [
      { test: (code) => /svg:rect/.test(code), expect: true, msg: '命名空间标签应被解析' },
      { test: (code) => !/App\.Header.*"data-source"/s.test(code), expect: true, msg: '成员表达式 App.Header 不应有 data-source' },
    ],
  },
  {
    file: 'case5.jsx',
    desc: 'Spread 属性场景',
    checks: [
      { test: (code) => /"span"/.test(code) && DS.test(code), expect: true, msg: 'span 应有 data-source' },
      { test: (code) => /"a"/.test(code) && DS.test(code), expect: true, msg: 'a 标签应有 data-source' },
    ],
  },
];

// ========== 自定义属性名测试 ==========
async function testCustomAttrName() {
  const code = readFileSync(join(TESTS_DIR, 'case1.jsx'), 'utf-8');
  const result = await transform(code, {
    filename: 'case1.jsx',
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      experimental: {
        plugins: [[PLUGIN_WASM, { attrName: 'data-loc' }]],
      },
    },
  });

  const hasDataLoc = /["']data-loc["']\s*:\s*["'].*?:\d+:\d+["']/.test(result.code);
  const noDataSource = !/["']data-source["']/.test(result.code);
  const pass = hasDataLoc && noDataSource;

  console.log(`  [自定义属性名] attrName="data-loc" → ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) {
    console.log('    data-loc 存在:', hasDataLoc, ', data-source 不存在:', noDataSource);
    console.log('    输出:', result.code.slice(0, 300));
  }
  return pass;
}

// ========== basePath 测试 ==========
async function testBasePath() {
  const code = '<div>test</div>';
  const result = await transform(code, {
    filename: '/project/src/components/App.tsx',
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      experimental: {
        plugins: [[PLUGIN_WASM, { basePath: '/project/src' }]],
      },
    },
  });

  const hasRelativePath = /["']data-source["']\s*:\s*["']components\/App\.tsx:\d+:\d+["']/.test(result.code);
  const noAbsolutePath = !/["']data-source["']\s*:\s*["']\/project/.test(result.code);
  const pass = hasRelativePath && noAbsolutePath;

  console.log(`  [basePath] 绝对路径转相对路径 → ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) {
    console.log('    相对路径:', hasRelativePath, ', 无绝对路径:', noAbsolutePath);
    console.log('    输出:', result.code);
  }
  return pass;
}

// ========== attrName 校验测试 ==========
async function testInvalidAttrName() {
  const code = '<div>test</div>';

  // 空 attrName 应回退到默认值
  const r1 = await transform(code, {
    filename: 'test.jsx',
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      experimental: {
        plugins: [[PLUGIN_WASM, { attrName: '' }]],
      },
    },
  });
  const emptyFallback = /["']data-source["']/.test(r1.code);

  // 非 data- 开头应回退
  const r2 = await transform(code, {
    filename: 'test.jsx',
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      experimental: {
        plugins: [[PLUGIN_WASM, { attrName: 'class' }]],
      },
    },
  });
  const invalidFallback = /["']data-source["']/.test(r2.code) && !/["']class["']\s*:\s*["'].*?:\d+:\d+["']/.test(r2.code);

  const pass = emptyFallback && invalidFallback;
  console.log(`  [attrName 校验] 空/非法 attrName 回退默认值 → ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) {
    console.log('    空回退:', emptyFallback, ', 非法回退:', invalidFallback);
  }
  return pass;
}

// ========== 格式验证 ==========
async function testFormat() {
  const code = '<div>test</div>';
  const result = await transform(code, {
    filename: 'App.tsx',
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      experimental: {
        plugins: [[PLUGIN_WASM, {}]],
      },
    },
  });

  // 验证格式为 filepath:line:col
  const match = result.code.match(/["']data-source["']\s*:\s*["'](.*?)["']/);
  if (!match) {
    console.log('  [格式验证] 未找到 data-source → FAIL');
    return false;
  }

  const value = match[1];
  const formatOk = /^.+:\d+:\d+$/.test(value);
  const noAbsolute = !value.startsWith('/');
  const pass = formatOk && noAbsolute;

  console.log(`  [格式验证] 值="${value}" 格式正确+无绝对路径 → ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) {
    console.log('    格式:', formatOk, ', 无绝对路径:', noAbsolute);
  }
  return pass;
}

// ========== 主测试流程 ==========
async function main() {
  let totalPassed = 0;
  let totalFailed = 0;

  console.log('=== SWC Plugin Source Location 测试 ===\n');

  for (const { file, desc, checks, swcOptions } of cases) {
    const code = readFileSync(join(TESTS_DIR, file), 'utf-8');
    const defaultOptions = {
      filename: file,
      jsc: {
        parser: { syntax: 'ecmascript', jsx: true },
        experimental: {
          plugins: [[PLUGIN_WASM, {}]],
        },
      },
    };
    const options = swcOptions ? { filename: file, ...swcOptions } : defaultOptions;
    let result;
    try {
      result = await transform(code, options);
    } catch (e) {
      console.log(`\n📄 ${file} — ${desc}`);
      console.log(`   ❌ 编译失败: ${e.message}`);
      totalFailed += checks.length;
      continue;
    }

    console.log(`\n📄 ${file} — ${desc}`);
    // 简化输出，只显示含 data-source 的行
    const relevantLines = result.code.split('\n').filter(l => /data-source|"div"|"h1"|"p"|"Button"|"Modal"/.test(l));
    console.log(`   关键输出: ${relevantLines.map(l => l.trim()).join(' | ')}`);

    for (const check of checks) {
      const actual = check.test(result.code);
      const pass = actual === check.expect;
      console.log(`   ${pass ? '✅' : '❌'} ${check.msg}`);
      pass ? totalPassed++ : totalFailed++;
    }
  }

  // 功能性测试
  console.log('\n🔧 功能性测试');
  if (await testCustomAttrName()) totalPassed++; else totalFailed++;
  if (await testBasePath()) totalPassed++; else totalFailed++;
  if (await testInvalidAttrName()) totalPassed++; else totalFailed++;
  if (await testFormat()) totalPassed++; else totalFailed++;

  console.log(`\n${'='.repeat(40)}`);
  console.log(`总计: ${totalPassed} 通过, ${totalFailed} 失败`);
  if (totalFailed > 0) {
    console.log('\n⚠️  有测试未通过！');
    process.exit(1);
  } else {
    console.log('\n✅ 全部通过！');
  }
}

main().catch((e) => {
  console.error('测试运行失败:', e);
  process.exit(1);
});
