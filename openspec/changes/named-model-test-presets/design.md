# Design

## Context

- 现有 `model_test_prompts` 设置由 `ui/src/lib/model-test-prompts.ts` 解析为 `string[]`（按行拆分、裁空白、过滤空行，为空时回退 `DEFAULT_MODEL_TEST_PROMPTS`）。
- `ui/src/components/screens/settings-screen.tsx` 用单个 `Textarea` 编辑原始文本，加载时解析后 `join("\n")`，保存时序列化回文本。
- `channels-screen.tsx` 与 `groups-screen.tsx` 读取同一设置，把 `string[]` 传给 `ui/src/components/screens/channels/model-dialogs.tsx` 中的 `ModelTestDialog` 与 `BatchModelTestDialog`；下拉选项值使用索引字符串（`"0"`、`"1"`、…）或 `"custom"`，内容框单独维护当前问题文本。
- 后端把设置作为通用键值文本存储（`settings.value` 为 `Text`），`update_settings` 对 `model_test_prompts` 无特殊校验或白名单，因此无需后端改动或数据库迁移。该键也不在备份导出白名单内，备份行为保持不变。
- 项目没有前端单测运行器（`ui/package.json` 仅提供 `dev/build/start/lint`），实现验证依赖 TypeScript/ESLint 与浏览器实际操作。

## Goals / Non-Goals

**Goals:**

- 支持可选的预设名称，并在设置页以结构化列表编辑名称与问题。
- 使用现有 `model_test_prompts` 设置键保存 JSON 数组，读取时兼容旧版纯文本。
- 在单模型测试与批量测试弹窗中展示预设名称或 `预设 N` 回退标签，保持“自定义”行为和内容框编辑逻辑不变。
- 不引入新依赖、不改后端接口与数据库结构。

**Non-Goals:**

- 不校验名称唯一性，不增加名称必填或格式限制。
- 不改变批量测试结果表结构，不在结果中附加预设名称。
- 不把 `model_test_prompts` 加入备份导出范围（维持现状）。
- 不改动模型验真等其他使用提示词的子系统。

## Decisions

### 1. 预设数据结构与 JSON 持久化

在 `ui/src/lib/model-test-prompts.ts` 定义统一类型：

```ts
interface ModelTestPrompt {
  name: string;
  prompt: string;
}
```

- `DEFAULT_MODEL_TEST_PROMPTS` 改为 `readonly ModelTestPrompt[]`，默认名称均为空，保持现有三条默认问题不变。
- `parseModelTestPrompts(raw)` 返回 `ModelTestPrompt[]`：
  1. 裁剪原始值；尝试解析为 JSON。若结果是数组，则逐项读取字符串 `name`（缺省为空）与 `prompt`，裁剪二者并跳过问题为空的项；数组解析成功但没有有效问题时回退默认预设。
  2. 不是有效 JSON 数组时按旧版纯文本处理：统一换行后按行拆分、裁剪、过滤空行，映射为 `{ name: "", prompt: line }`；没有有效行时回退默认预设。
- `serializeModelTestPrompts(presets)` 先按同样规则裁剪 `name` 与 `prompt`、丢弃空问题，全部为空时使用默认预设，然后 `JSON.stringify` 为 `{ name, prompt }` 对象数组。
- 选择现有设置键而不是新键：键名语义已经匹配，避免额外读取双键或清理旧键；JSON 能无损承载多行问题与特殊字符。
- 备选方案“每行 `名称 | 问题`”被放弃：分隔符可能与问题或名称冲突，且需要说明文案；备选“新设置键”被放弃：需要额外兼容读取和迁移清理，收益有限。

### 2. 设置页结构化列表

- `DraftState.modelTestPrompts` 从 `string` 改为 `ModelTestPrompt[]`；加载时用 `parseModelTestPrompts` 还原，保存时用 `serializeModelTestPrompts`。
- “模型测试”卡片保留 `预设问题` 字段标签，内容改为可增删的预设行：名称为 `Input`，问题为 `Textarea`（支持多行），每行带删除图标按钮，列表底部提供“添加预设 / Add preset”按钮；不加引导性说明文案。
- 行内更新采用不可变数组替换；新增行默认为空名称与空问题，交由保存时过滤空问题。
- 布局示意：

```text
模型测试
  预设问题
  +--------------------------------------------------------+
  | 名称            | 问题                                 |
  | [降智测试      ] | [不联网，日本首相是谁             ] [删除]
  | [              ] | [请用两句话讲一个关于月亮...       ] [删除]
  | [+ 添加预设]                                            |
  +--------------------------------------------------------+
```

### 3. 测试弹窗与页面状态适配

- `ModelTestDialog` 与 `BatchModelTestDialog` 的 `modelTestPrompts` 属性类型改为 `ModelTestPrompt[]`。
- 下拉标签统一由辅助函数生成：`name.trim()` 非空时显示名称，否则按索引显示 `预设 N` / `Preset N`；选项值仍用索引字符串，避免改动已有选择状态模型。
- 选择预设时把对应条目的 `prompt` 写入内容框；`channels-screen.tsx`、`groups-screen.tsx` 中打开弹窗、切换预设、修改内容时改为访问 `.prompt`。
- “自定义”逻辑保持原样：切换为自定义不覆盖当前内容，编辑内容会自动切到自定义。

## Risks / Trade-offs

- [旧前端降级无法解析 JSON] 旧版本会把 JSON 文本按行拆成问题文本 → 接受该单向升级；如需回滚前端，应同时把 `model_test_prompts` 恢复为纯文本（或从升级前备份恢复该设置值）。
- [手工写入的损坏 JSON] JSON 解析失败时会退回旧版按行解析，可能展示原始片段 → 回退解析仅在解析失败或非数组时触发；正常设置页保存始终输出合法 JSON。
- [重名预设] 允许重名，下拉中可能显示相同标签 → 选项按索引区分，选中与保存不受影响；不额外引入名称唯一性校验与错误文案。
- [旧纯文本中的多行问题] 旧格式本身无法表达多行问题；升级后结构化编辑支持多行，保存时完整保留 → 无需额外迁移，首次保存后自然进入新格式。

## Migration Plan

- 无数据库迁移、无后端发布项。前端发布后，旧设置值在首次读取时按纯文本兼容解析；用户首次保存设置时写为 JSON 数组。
- 回滚策略：回退前端版本前，先将 `model_test_prompts` 的值恢复为旧版纯文本格式（一行一个问题），避免旧界面把 JSON 当作问题内容展示。
