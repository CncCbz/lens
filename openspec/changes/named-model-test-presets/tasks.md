# Tasks

## 1. 预设数据模型与共享逻辑

- [x] 1.1 在 `ui/src/lib/model-test-prompts.ts` 定义 `ModelTestPrompt`，将默认预设改为名称为空的对象数组，并实现 JSON 数组与旧版按行文本的兼容解析以及 JSON 序列化；验证：用 Node 导入该模块，断言 JSON 数组、旧版多行文本、空值/全空白、名称裁剪以及多行/特殊字符序列化结果符合规格。
- [x] 1.2 在 `ui/src/lib/model-test-prompts.ts` 增加测试弹窗共用的预设标签函数：名称裁剪后非空返回名称，否则按索引返回 `预设 N` / `Preset N`；验证：用 Node 断言命名、未命名、纯空白名称在中英文 locale 下的输出。

## 2. 设置页结构化编辑

- [x] 2.1 将 `ui/src/components/screens/settings-screen.tsx` 的 `modelTestPrompts` 草稿从字符串改为 `ModelTestPrompt[]`，加载/重置走 `parseModelTestPrompts`，保存走 `serializeModelTestPrompts`，并把“模型测试”卡片的预设区替换为可增删的结构化列表（名称 `Input`、问题 `Textarea`、删除图标按钮、添加预设按钮），不添加说明文案；验证：浏览器进入设置页“模型测试”，确认可添加/编辑/删除预设，保存并刷新后名称与问题保留，名称为空的条目也可保存，且保存请求中的 `model_test_prompts` 为 JSON 数组。

## 3. 测试弹窗与页面接入

- [x] 3.1 更新 `ui/src/components/screens/channels/model-dialogs.tsx` 中 `ModelTestDialog` 与 `BatchModelTestDialog` 的 `modelTestPrompts` 属性类型为 `ModelTestPrompt[]`，下拉选项展示预设名称（未命名回退 `预设 N` / `Preset N`），选择预设时把对应条目的 `prompt` 写入内容框；验证：浏览器打开两个弹窗，确认命名预设显示名称、未命名预设显示回退标签、选中后内容框展示对应问题。
- [x] 3.2 更新 `ui/src/components/screens/channels-screen.tsx` 与 `ui/src/components/screens/groups-screen.tsx` 中的预设读取、打开测试弹窗与切换预设逻辑，统一从 `ModelTestPrompt` 条目取 `prompt`；验证：浏览器在渠道页单模型测试、渠道页批量测试、模型组页测试三个弹窗中切换命名预设与“自定义”，确认内容框填充正确且自定义模式行为未变。

## 4. 兼容与集成验证

- [x] 4.1 将本地 `model_test_prompts` 设置值临时改为旧版多行纯文本，刷新设置页与测试弹窗确认旧问题解析为未命名预设并显示 `预设 N`，再保存并确认存储值升级为 JSON 数组且名称/问题保留；验证：浏览器实际展示与保存后的设置值符合规格。
- [x] 4.2 运行 `cd ui && pnpm lint` 与 `cd ui && pnpm exec tsc --noEmit`，并逐项核对规格场景（命名预设、空白名称、空问题丢弃、默认回退、单模型与批量弹窗、自定义模式）；验证：两条命令退出码均为 0，三个测试弹窗与设置页行为符合规格。

## Workflow follow-up

- Archive the change after implementation and verification are complete.
- Verify the archived result.
