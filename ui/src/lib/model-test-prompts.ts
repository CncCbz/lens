import type { Locale } from "@/lib/i18n";

export const MODEL_TEST_PROMPTS_SETTING_KEY = "model_test_prompts";

export interface ModelTestPrompt {
  name: string;
  prompt: string;
}

export const DEFAULT_MODEL_TEST_PROMPTS: readonly ModelTestPrompt[] = [
  {
    name: "",
    prompt:
      "请直接回答：一个篮子里有 3 个苹果，又放入 2 个苹果，再拿走 1 个，还剩几个？",
  },
  {
    name: "",
    prompt: "请用两句话讲一个关于月亮和程序员的短故事。",
  },
  {
    name: "",
    prompt:
      "请判断这句话是否矛盾，并简短说明理由：所有模型都会失败，但这个模型没有失败。",
  },
];

function cloneDefaultPrompts(): ModelTestPrompt[] {
  return DEFAULT_MODEL_TEST_PROMPTS.map((item) => ({ ...item }));
}

function normalizeModelTestPrompt(
  name: unknown,
  prompt: unknown,
): ModelTestPrompt | null {
  if (typeof prompt !== "string") return null;
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) return null;
  return {
    name: typeof name === "string" ? name.trim() : "",
    prompt: normalizedPrompt,
  };
}

function isPromptRecord(
  value: unknown,
): value is { name?: unknown; prompt?: unknown } {
  return typeof value === "object" && value !== null;
}

export function parseModelTestPrompts(
  value: string | null | undefined,
): ModelTestPrompt[] {
  const rawValue = (value ?? "").trim();
  if (!rawValue) return cloneDefaultPrompts();

  try {
    const parsed = JSON.parse(rawValue);
    if (Array.isArray(parsed)) {
      const prompts = parsed
        .map((item) =>
          isPromptRecord(item)
            ? normalizeModelTestPrompt(item.name, item.prompt)
            : null,
        )
        .filter((item): item is ModelTestPrompt => item !== null);
      return prompts.length ? prompts : cloneDefaultPrompts();
    }
  } catch {
    // Legacy values are plain text; fall through to line parsing.
  }

  const prompts = rawValue
    .replace(/\r/g, "\n")
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => ({ name: "", prompt: item }));
  return prompts.length ? prompts : cloneDefaultPrompts();
}

export function serializeModelTestPrompts(
  presets: readonly ModelTestPrompt[],
): string {
  const prompts = presets
    .map((item) => normalizeModelTestPrompt(item.name, item.prompt))
    .filter((item): item is ModelTestPrompt => item !== null);
  return JSON.stringify(prompts.length ? prompts : cloneDefaultPrompts());
}

export function modelTestPromptLabel(
  preset: ModelTestPrompt,
  index: number,
  locale: Locale,
): string {
  const name = preset.name.trim();
  if (name) return name;
  return locale === "zh-CN" ? `预设 ${index + 1}` : `Preset ${index + 1}`;
}
