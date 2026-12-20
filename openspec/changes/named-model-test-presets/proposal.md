# Proposal

## Why

当前模型测试预设只能按“一行一个问题”的纯文本维护，无法给每个预设单独命名。测试弹窗的下拉框只能显示“预设 1/2/3”，用户无法从名称判断问题用途（例如把“不联网，日本首相是谁”命名为“降智测试”）。需要允许给预设命名，并在测试弹窗中展示名称。

## What Changes

- 设置页“模型测试”的“预设问题”从单一多行文本框改为结构化列表：每条预设包含“名称”和“问题”，支持添加和删除。
- 预设存储改为 JSON 数组，每项为 `{ name, prompt }`，仍保存在现有 `model_test_prompts` 设置键中。
- 读取时兼容旧格式：现有的一行一个问题纯文本解析为未命名预设；没有有效预设时回退到默认预设。
- 渠道页、模型组页的单模型测试弹窗以及渠道页的批量测试弹窗中，预设下拉选项展示名称；未命名预设回退展示“预设 N”；选中预设后内容框仍展示对应问题文本，“自定义”模式保持不变。
- 名称允许为空；保存时裁剪名称与问题首尾空白并丢弃问题为空的记录；默认预设保持未命名。

## Capabilities

### New Capabilities

- `model-test-presets`: 命名模型测试预设的数据格式、设置页编辑方式，以及测试弹窗中的名称展示与预设选择行为。

### Modified Capabilities

（无）

## Impact

- `ui/src/lib/model-test-prompts.ts`：预设数据结构、解析与序列化。
- `ui/src/components/screens/settings-screen.tsx`：模型测试预设编辑界面与保存。
- `ui/src/components/screens/channels-screen.tsx`、`ui/src/components/screens/groups-screen.tsx`：读取预设并驱动单模型/批量测试状态。
- `ui/src/components/screens/channels/model-dialogs.tsx`：两个测试弹窗的下拉展示与选择逻辑。
- 设置表 `model_test_prompts` 的值格式由纯文本升级为 JSON 数组；读取向后兼容，无后端接口、数据库迁移或新依赖。
