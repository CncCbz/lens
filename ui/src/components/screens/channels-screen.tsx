"use client";

import {
  ChangeEvent,
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { FileInput, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  ApiError,
  ModelGroup,
  ModelGroupEnsureFromSitePayload,
  ModelGroupEnsureFromSiteResponse,
  ModelGroupEnsureModelInput,
  ModelGroupEnsureResultItem,
  ProtocolKind,
  BalanceScript,
  CredentialBalance,
  Site,
  SiteBatchImportPayload,
  SiteBatchImportResult,
  SiteSummary,
  SiteModelFetchItem,
  SiteModelFetchPayload,
  SiteModelTestPayload,
  SiteModelTestResult,
  SiteRuntimeSummary,
  SettingItem,
  apiRequest,
  subscribeSseJsonLoop,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import {
  MODEL_TEST_PROMPTS_SETTING_KEY,
  parseModelTestPrompts,
} from "@/lib/model-test-prompts";
import { useAppTimeZone } from "@/hooks/use-app-time-zone";
import { DashboardHeaderActions } from "@/components/shell/dashboard-header-actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import {
  canSubmitModelGroupEnsureItem,
  executionModelGroups,
  modelGroupEnsureInputsFromResult,
  modelGroupEnsureResultKey,
  modelGroupEnsureSkippedToastMessage,
  suggestModelGroupName,
} from "./channels/model-group-ensure";
import { ChannelsOverview } from "./channels/overview";
import {
  activeBaseUrlValue,
  batchImportTemplateText,
  BatchModelTestOption,
  BatchModelTestRow,
  ChannelSort,
  ChannelStatusFilter,
  createLocalId,
  credentialLabel,
  defaultBaseUrlId,
  emptyForm,
  emptyProtocolConfig,
  FormBaseUrl,
  FormCredential,
  formHeaders,
  FormProtocolConfig,
  FormState,
  fallbackCredentialName,
  genericModelKey,
  groupPickerModels,
  invalidModelProtocolCount,
  invalidProtocolBaseUrlCount,
  isSiteEnabled,
  ModelTestTarget,
  modelSupportedProtocols,
  nextProtocolConfigName,
  parseBatchImportPayload,
  pickerModelKeys,
  PickerModelItem,
  protocolConfigDisplayName,
  protocolConfigModelKey,
  resolveBaseUrlId,
  safeText,
  selectedModelTestProtocol,
  siteEndpointSummary,
  siteModelCount,
  SiteRow,
  siteSubtitle,
  toForm,
  toPayload,
  TestableModelOption,
} from "./channels/shared";

const ChannelEditorDialog = dynamic(() =>
  import("./channels/dialogs").then((module) => module.ChannelEditorDialog),
);
const DeleteChannelDialog = dynamic(() =>
  import("./channels/dialogs").then((module) => module.DeleteChannelDialog),
);
const AdvancedProtocolConfigDialog = dynamic(() =>
  import("./channels/form-sections").then(
    (module) => module.AdvancedProtocolConfigDialog,
  ),
);
const BatchImportDialog = dynamic(() =>
  import("./channels/import-dialog").then((module) => module.BatchImportDialog),
);
const BatchModelTestDialog = dynamic(() =>
  import("./channels/model-dialogs").then(
    (module) => module.BatchModelTestDialog,
  ),
);
const ModelGroupEnsureDialog = dynamic(() =>
  import("./channels/model-dialogs").then(
    (module) => module.ModelGroupEnsureDialog,
  ),
);
const ModelTestDialog = dynamic(() =>
  import("./channels/model-dialogs").then((module) => module.ModelTestDialog),
);
const ModelPickerDialog = dynamic(() =>
  import("./channels/model-dialogs").then((module) => module.ModelPickerDialog),
);

function buildModelGroupEnsureInputs(
  site: Site,
  modelGroups: ModelGroup[],
): ModelGroupEnsureModelInput[] {
  const enabledBaseUrlIds = new Set(
    site.base_urls
      .filter((item) => item.enabled && item.url.trim())
      .map((item) => item.id),
  );
  const enabledCredentialIds = new Set(
    site.credentials
      .filter((item) => item.enabled && item.api_key.trim())
      .map((item) => item.id),
  );
  const modelsByKey = new Map<string, ModelGroupEnsureModelInput>();

  for (const protocolConfig of site.protocols) {
    if (
      !protocolConfig.enabled ||
      !enabledBaseUrlIds.has(protocolConfig.base_url_id)
    ) {
      continue;
    }
    const configuredProtocols = new Set(protocolConfig.protocols);
    for (const model of protocolConfig.models) {
      const modelName = model.model_name.trim();
      if (
        !model.enabled ||
        !modelName ||
        !model.protocol ||
        !configuredProtocols.has(model.protocol) ||
        !enabledCredentialIds.has(model.credential_id)
      ) {
        continue;
      }

      const key = JSON.stringify([
        protocolConfig.id,
        model.credential_id,
        modelName,
      ]);
      const current = modelsByKey.get(key);
      if (current) {
        if (!current.protocols.includes(model.protocol)) {
          current.protocols.push(model.protocol);
        }
        continue;
      }
      modelsByKey.set(key, {
        protocol_config_id: protocolConfig.id,
        credential_id: model.credential_id,
        model_name: modelName,
        group_name: suggestModelGroupName(modelName, modelGroups),
        protocols: [model.protocol],
      });
    }
  }

  return Array.from(modelsByKey.values());
}

function showModelGroupEnsureSkippedToast(
  result: ModelGroupEnsureFromSiteResponse,
  locale: string,
) {
  const message = modelGroupEnsureSkippedToastMessage(result, locale);
  if (message) toast.warning(message);
}

export function ChannelsScreen() {
  const queryClient = useQueryClient();
  const { locale } = useI18n();
  const timeZone = useAppTimeZone();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ChannelStatusFilter>("all");
  const [protocolFilter, setProtocolFilter] = useState<"all" | ProtocolKind>(
    "all",
  );
  const [sortBy, setSortBy] = useState<ChannelSort>("name-asc");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [batchImportOpen, setBatchImportOpen] = useState(false);
  const [batchImportText, setBatchImportText] = useState("");
  const [batchImportError, setBatchImportError] = useState("");
  const [batchImportResult, setBatchImportResult] =
    useState<SiteBatchImportResult | null>(null);
  const [batchImporting, setBatchImporting] = useState(false);
  const savingSiteRef = useRef(false);
  const [savingSite, setSavingSite] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SiteSummary | null>(null);
  const [editingSiteId, setEditingSiteId] = useState<string | null>(null);
  const [refreshingCredentialId, setRefreshingCredentialId] = useState<
    string | null
  >(null);
  const [form, setForm] = useState<FormState>(() => emptyForm(locale));
  const [newProtocolConfigName, setNewProtocolConfigName] = useState("");
  const [protocolConfigNameDialogOpen, setProtocolConfigNameDialogOpen] =
    useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fetchingProtocolConfigIndex, setFetchingProtocolConfigIndex] =
    useState<number | null>(null);
  const [advancedProtocolConfigIndex, setAdvancedProtocolConfigIndex] =
    useState<number | null>(null);
  const [modelPickerProtocolConfigIndex, setModelPickerProtocolConfigIndex] =
    useState<number | null>(null);
  const [availableModels, setAvailableModels] = useState<PickerModelItem[]>([]);
  const [pickerSelectedModelKeys, setPickerSelectedModelKeys] = useState<
    string[]
  >([]);
  const [modelTestTarget, setModelTestTarget] =
    useState<ModelTestTarget | null>(null);
  const [modelTestPromptMode, setModelTestPromptMode] = useState("0");
  const [modelTestPrompt, setModelTestPrompt] = useState("");
  const [modelTestProtocol, setModelTestProtocol] =
    useState<ProtocolKind | null>(null);
  const [modelTestResult, setModelTestResult] =
    useState<SiteModelTestResult | null>(null);
  const [testingModel, setTestingModel] = useState(false);
  const [batchModelTestOpen, setBatchModelTestOpen] = useState(false);
  const [batchTestingModels, setBatchTestingModels] = useState(false);
  const [batchTestPromptMode, setBatchTestPromptMode] = useState("0");
  const [batchTestConcurrency, setBatchTestConcurrency] = useState("1");
  const [batchTestPrompt, setBatchTestPrompt] = useState("");
  const [batchTestProtocolByKey, setBatchTestProtocolByKey] = useState<
    Record<string, ProtocolKind>
  >({});
  const [batchTestRows, setBatchTestRows] = useState<BatchModelTestRow[]>([]);
  const [modelGroupEnsureOpen, setModelGroupEnsureOpen] = useState(false);
  const [ensuringModelGroups, setEnsuringModelGroups] = useState(false);
  const [modelGroupEnsureSiteId, setModelGroupEnsureSiteId] = useState("");
  const [modelGroupEnsureResult, setModelGroupEnsureResult] =
    useState<ModelGroupEnsureFromSiteResponse | null>(null);
  const [modelGroupEnsureGroups, setModelGroupEnsureGroups] = useState<
    ModelGroup[]
  >([]);
  const [
    allowModelGroupProtocolExtension,
    setAllowModelGroupProtocolExtension,
  ] = useState(false);
  const [selectedModelGroupEnsureKeys, setSelectedModelGroupEnsureKeys] =
    useState<string[]>([]);
  const [formSnapshot, setFormSnapshot] = useState("");

  const {
    data: sites,
    error: sitesError,
    isError: sitesIsError,
    isLoading,
  } = useQuery({
    queryKey: ["sites"],
    queryFn: () => apiRequest<SiteSummary[]>("/admin/sites"),
    staleTime: 2 * 60_000,
    refetchOnMount: "always",
  });
  const [siteRuntimeSummaries, setSiteRuntimeSummaries] =
    useState<SiteRuntimeSummary[]>();
  useEffect(
    () =>
      subscribeSseJsonLoop<SiteRuntimeSummary[]>(
        "/admin/sites/runtime",
        setSiteRuntimeSummaries,
      ),
    [],
  );
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingItem[]>("/admin/settings"),
    staleTime: 5 * 60_000,
    refetchOnMount: "always",
  });
  const { data: balanceScripts = [] } = useQuery({
    queryKey: ["balance-scripts"],
    queryFn: () => apiRequest<BalanceScript[]>("/admin/balance-scripts"),
    staleTime: 60_000,
  });
  const { data: credentialBalances = [] } = useQuery({
    queryKey: ["credential-balances"],
    queryFn: () =>
      apiRequest<CredentialBalance[]>("/admin/credential-balances"),
    staleTime: 30_000,
  });
  const balancesByCredentialId = useMemo(() => {
    const map = new Map<string, CredentialBalance>();
    for (const item of credentialBalances) map.set(item.credential_id, item);
    return map;
  }, [credentialBalances]);

  const siteRuntimeById = useMemo(
    () =>
      new Map(
        (siteRuntimeSummaries ?? []).map(
          (item) => [item.site_id, item] as const,
        ),
      ),
    [siteRuntimeSummaries],
  );
  const modelTestPrompts = useMemo(() => {
    const mapping = new Map(
      (settings ?? []).map((item) => [item.key, item.value]),
    );
    return parseModelTestPrompts(mapping.get(MODEL_TEST_PROMPTS_SETTING_KEY));
  }, [settings]);
  const errorPolicyGlobals = useMemo(() => {
    const mapping = new Map(
      (settings ?? []).map((item) => [item.key, item.value]),
    );
    return {
      threshold: Number(mapping.get("circuit_breaker_threshold") || "3") || 3,
      cooldown: Number(mapping.get("circuit_breaker_cooldown") || "60") || 60,
      maxCooldown:
        Number(mapping.get("circuit_breaker_max_cooldown") || "600") || 600,
    };
  }, [settings]);
  const hasModels = useMemo(
    () => form.protocolConfigs.some((item) => item.models.length > 0),
    [form.protocolConfigs],
  );
  const modelTestOptionByKey = useMemo(() => {
    const options = new Map<string, TestableModelOption>();
    const credentialById = new Map(
      form.credentials.map(
        (credential, index) => [credential.id, { credential, index }] as const,
      ),
    );
    for (const [
      protocolConfigIndex,
      protocolConfig,
    ] of form.protocolConfigs.entries()) {
      if (
        !protocolConfig.enabled ||
        !activeBaseUrlValue(form, protocolConfig).trim()
      )
        continue;
      for (const [modelIndex, model] of protocolConfig.models.entries()) {
        const key = protocolConfigModelKey(
          protocolConfigIndex,
          protocolConfig,
          model,
        );
        if (options.has(key) || !model.model_name.trim()) continue;
        const credentialEntry = credentialById.get(model.credential_id);
        if (!credentialEntry?.credential.api_key.trim()) continue;
        const protocols = modelSupportedProtocols(model);
        if (!protocols.length) continue;
        options.set(key, {
          key,
          target: { protocolConfigIndex, modelIndex },
          modelName: model.model_name.trim(),
          credentialName: credentialLabel(
            credentialEntry.credential,
            credentialEntry.index,
            locale,
          ),
          protocols,
        });
      }
    }
    return options;
  }, [form, locale]);
  const batchTestOptions = useMemo<BatchModelTestOption[]>(() => {
    const options: BatchModelTestOption[] = [];
    for (const option of modelTestOptionByKey.values()) {
      const selectedProtocol = selectedModelTestProtocol(
        option.protocols,
        batchTestProtocolByKey[option.key] ?? null,
      );
      if (!selectedProtocol) continue;
      options.push({
        ...option,
        selectedProtocol,
      });
    }
    return options;
  }, [batchTestProtocolByKey, modelTestOptionByKey]);
  const siteRows = useMemo<SiteRow[]>(
    () =>
      (sites ?? []).map((site) => ({
        ...site,
        subtitle: siteSubtitle(site, locale),
        enabled_protocol_channel_count: site.protocols.reduce(
          (total, protocolConfig) => {
            if (!protocolConfig.enabled) return total;
            return total + protocolConfig.protocols.length;
          },
          0,
        ),
        model_count: siteModelCount(site),
        endpoint_summary: siteEndpointSummary(site, locale),
      })),
    [sites, locale],
  );
  const visibleSites = useMemo<SiteRow[]>(() => {
    const keyword = search.trim().toLowerCase();
    const filtered = siteRows.filter((site) => {
      if (statusFilter === "enabled" && !isSiteEnabled(site)) return false;
      if (statusFilter === "disabled" && isSiteEnabled(site)) return false;
      if (
        protocolFilter !== "all" &&
        !site.protocols.some((protocolConfig) => {
          if (!protocolConfig.enabled) return false;
          return protocolConfig.protocols.includes(protocolFilter);
        })
      )
        return false;
      if (!keyword) return true;
      const stack = [
        site.name,
        site.subtitle,
        site.endpoint_summary,
        ...site.protocols.flatMap(
          (protocolConfig) => protocolConfig.model_names,
        ),
      ]
        .join(" ")
        .toLowerCase();
      return stack.includes(keyword);
    });

    return [...filtered].sort((left, right) => {
      const leftRequestCount =
        siteRuntimeById.get(left.id)?.recent_request_count ?? 0;
      const rightRequestCount =
        siteRuntimeById.get(right.id)?.recent_request_count ?? 0;
      if (sortBy === "name-asc")
        return left.name.localeCompare(right.name, locale);
      if (sortBy === "name-desc")
        return right.name.localeCompare(left.name, locale);
      if (sortBy === "models-desc")
        return (
          right.model_count - left.model_count ||
          left.name.localeCompare(right.name, locale)
        );
      if (sortBy === "protocols-desc")
        return (
          right.enabled_protocol_channel_count -
            left.enabled_protocol_channel_count ||
          left.name.localeCompare(right.name, locale)
        );
      return (
        rightRequestCount - leftRequestCount ||
        left.name.localeCompare(right.name, locale)
      );
    });
  }, [
    locale,
    protocolFilter,
    search,
    siteRows,
    siteRuntimeById,
    sortBy,
    statusFilter,
  ]);
  const activeFilterCount = [
    Boolean(search.trim()),
    statusFilter !== "all",
    protocolFilter !== "all",
  ].filter(Boolean).length;
  const duplicatedProtocolConfigNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [index, protocolConfig] of form.protocolConfigs.entries()) {
      const name = protocolConfigDisplayName(protocolConfig, index, locale)
        .trim()
        .toLowerCase();
      if (!name) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set(
      [...counts.entries()]
        .filter(([, count]) => count > 1)
        .map(([name]) => name),
    );
  }, [form.protocolConfigs, locale]);
  const currentSnapshot = useMemo(
    () => JSON.stringify(toPayload(form)),
    [form],
  );
  const hasUnsavedChanges = dialogOpen && currentSnapshot !== formSnapshot;
  useEffect(() => {
    if (!dialogOpen) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dialogOpen, hasUnsavedChanges]);

  useEffect(() => {
    if (!sitesIsError) return;
    toast.error(
      locale === "zh-CN" ? "渠道加载失败" : "Failed to load channels",
      {
        id: "channels-load-error",
        description:
          sitesError instanceof Error
            ? sitesError.message
            : locale === "zh-CN"
              ? "无法读取渠道"
              : "Unable to read channels",
      },
    );
  }, [locale, sitesError, sitesIsError]);

  function markChannelRelatedStale() {
    void queryClient.invalidateQueries({
      queryKey: ["model-groups"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["group-candidates"],
    });
    void queryClient.invalidateQueries({ queryKey: ["route-preview"] });
  }

  function applyPreparedForm(nextForm: FormState) {
    setForm(nextForm);
    setFormSnapshot(JSON.stringify(toPayload(nextForm)));
  }

  function confirmDiscardChanges() {
    if (!hasUnsavedChanges) return true;
    return window.confirm(
      locale === "zh-CN"
        ? "当前有未保存修改，确定离开吗？"
        : "You have unsaved changes. Leave anyway?",
    );
  }

  function clearBatchModelTestResults() {
    setBatchModelTestOpen(false);
    setBatchTestPromptMode("0");
    setBatchTestPrompt("");
    setBatchTestProtocolByKey({});
    setBatchTestRows([]);
  }

  function openBatchModelTestDialog() {
    setBatchTestPromptMode("0");
    setBatchTestPrompt(modelTestPrompts[0]?.prompt ?? "");
    setBatchTestProtocolByKey({});
    setBatchTestRows([]);
    setBatchModelTestOpen(true);
  }

  function changeBatchTestPromptMode(value: string) {
    setBatchTestPromptMode(value);
    setBatchTestRows([]);
    if (value === "custom") {
      return;
    }
    setBatchTestPrompt(modelTestPrompts[Number(value)]?.prompt ?? "");
  }

  function changeBatchTestPrompt(value: string) {
    if (batchTestPromptMode !== "custom") {
      setBatchTestPromptMode("custom");
    }
    setBatchTestPrompt(value);
    setBatchTestRows([]);
  }

  function changeBatchTestProtocol(key: string, protocol: ProtocolKind) {
    setBatchTestProtocolByKey((current) => ({ ...current, [key]: protocol }));
    setBatchTestRows([]);
  }

  function openCreate() {
    if (!confirmDiscardChanges()) return;
    setEditingSiteId(null);
    clearBatchModelTestResults();
    applyPreparedForm(emptyForm(locale));
    setDialogOpen(true);
  }

  async function openEdit(site: SiteSummary) {
    if (!confirmDiscardChanges()) return;
    clearBatchModelTestResults();
    setBusyId(site.id);
    try {
      const detail = await apiRequest<Site>(`/admin/sites/${site.id}`);
      queryClient.setQueryData(["sites", site.id, "detail"], detail);
      setEditingSiteId(site.id);
      applyPreparedForm(toForm(detail, locale));
      setDialogOpen(true);
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "无法读取渠道"
            : "Unable to read channel";
      toast.error(message);
    } finally {
      setBusyId(null);
    }
  }

  function closeEditor() {
    if (!confirmDiscardChanges()) return;
    setDialogOpen(false);
    setEditingSiteId(null);
    applyPreparedForm(emptyForm(locale));
  }

  function openBatchImport() {
    setBatchImportText("");
    setBatchImportError("");
    setBatchImportResult(null);
    setBatchImportOpen(true);
  }

  function updateBatchImportText(value: string) {
    setBatchImportText(value);
    setBatchImportError("");
    setBatchImportResult(null);
  }

  async function handleBatchImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      updateBatchImportText(text);
    } catch (e) {
      const message =
        e instanceof Error
          ? e.message
          : locale === "zh-CN"
            ? "读取文件失败"
            : "Failed to read file";
      setBatchImportError(message);
      setBatchImportResult(null);
    }
  }

  function downloadBatchImportTemplate() {
    const blob = new Blob([batchImportTemplateText()], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "lens-channels-import-template.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function importBatchSites() {
    let payload: SiteBatchImportPayload;
    try {
      payload = parseBatchImportPayload(batchImportText, locale);
    } catch (e) {
      const message =
        e instanceof Error
          ? e.message
          : locale === "zh-CN"
            ? "JSON 格式无效"
            : "Invalid JSON format";
      setBatchImportError(message);
      setBatchImportResult(null);
      return;
    }

    setBatchImporting(true);
    setBatchImportError("");
    try {
      const result = await apiRequest<SiteBatchImportResult>(
        "/admin/sites/import",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setBatchImportResult(result);

      if (result.error_count) {
        toast.error(
          locale === "zh-CN"
            ? "导入校验失败"
            : "Channel import validation failed",
        );
        return;
      }

      if (result.created.length) {
        queryClient.setQueryData<SiteSummary[]>(["sites"], (current) => {
          const rows = current ?? [];
          const existingIds = new Set(rows.map((site) => site.id));
          return [
            ...result.created.filter((site) => !existingIds.has(site.id)),
            ...rows,
          ];
        });
        markChannelRelatedStale();
        toast.success(
          locale === "zh-CN"
            ? `已导入 ${result.created_count} 个渠道`
            : `Imported ${result.created_count} channels`,
        );
        if (!result.skipped_count) {
          setBatchImportOpen(false);
        }
        return;
      }

      toast.info(
        locale === "zh-CN"
          ? "没有新的渠道被导入"
          : "No new channels were imported",
      );
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "导入渠道失败"
            : "Failed to import channels";
      setBatchImportError(message);
      setBatchImportResult(null);
      toast.error(message);
    } finally {
      setBatchImporting(false);
    }
  }

  function resetFilters() {
    setSearch("");
    setStatusFilter("all");
    setProtocolFilter("all");
    setSortBy("name-asc");
  }

  function validateSiteForm() {
    if (invalidProtocolBaseUrlCount(form)) {
      toast.error(
        locale === "zh-CN"
          ? "组合地址来源无效"
          : "Combination Base URL is invalid",
      );
      return false;
    }
    if (duplicatedProtocolConfigNames.size) {
      toast.error(
        locale === "zh-CN"
          ? "组合名称不允许重复"
          : "Combination names must be unique",
      );
      return false;
    }
    if (invalidModelProtocolCount(form)) {
      toast.error(
        locale === "zh-CN"
          ? "请为每个模型选择至少一个有效协议"
          : "Select at least one valid protocol for every model",
      );
      return false;
    }
    return true;
  }

  async function saveCurrentSite({ keepEditing = false } = {}) {
    const wasEditing = Boolean(editingSiteId);
    const savedSite = await apiRequest<SiteSummary>(
      editingSiteId ? `/admin/sites/${editingSiteId}` : "/admin/sites",
      {
        method: editingSiteId ? "PUT" : "POST",
        body: JSON.stringify(toPayload(form)),
      },
    );
    queryClient.setQueryData<SiteSummary[]>(["sites"], (current) => {
      const rows = current ?? [];
      const exists = rows.some((site) => site.id === savedSite.id);
      return exists
        ? rows.map((site) => (site.id === savedSite.id ? savedSite : site))
        : [savedSite, ...rows];
    });
    queryClient.removeQueries({ queryKey: ["sites", savedSite.id, "detail"] });
    let savedDetail: Site | null = null;
    if (keepEditing) {
      // The write endpoint answers with the list row; re-read to keep editing.
      savedDetail = await apiRequest<Site>(`/admin/sites/${savedSite.id}`);
      applyPreparedForm(toForm(savedDetail, locale));
      setEditingSiteId(savedSite.id);
    }
    markChannelRelatedStale();
    return { savedSite, savedDetail, wasEditing };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingSiteRef.current) return;
    if (!validateSiteForm()) return;
    savingSiteRef.current = true;
    setSavingSite(true);
    try {
      const { wasEditing } = await saveCurrentSite();
      setDialogOpen(false);
      setEditingSiteId(null);
      applyPreparedForm(emptyForm(locale));
      toast.success(
        wasEditing
          ? locale === "zh-CN"
            ? "渠道已更新"
            : "Channel updated"
          : locale === "zh-CN"
            ? "渠道已创建"
            : "Channel created",
      );
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "保存渠道失败"
            : "Failed to save channel";
      toast.error(message);
    } finally {
      savingSiteRef.current = false;
      setSavingSite(false);
    }
  }

  async function openModelGroupEnsureDialog() {
    if (!validateSiteForm()) return;
    setEnsuringModelGroups(true);
    setModelGroupEnsureResult(null);
    setModelGroupEnsureGroups([]);
    setAllowModelGroupProtocolExtension(false);
    setSelectedModelGroupEnsureKeys([]);
    try {
      const { savedSite, savedDetail } = await saveCurrentSite({
        keepEditing: true,
      });
      if (!savedDetail) return;
      const modelGroups = await queryClient.fetchQuery<ModelGroup[]>({
        queryKey: ["model-groups"],
        queryFn: () => apiRequest<ModelGroup[]>("/admin/model-groups"),
      });
      const models = buildModelGroupEnsureInputs(
        savedDetail,
        executionModelGroups(modelGroups),
      );
      if (!models.length) {
        toast.info(
          locale === "zh-CN"
            ? "没有可加入模型组的启用模型"
            : "No enabled models can be added to groups",
        );
        return;
      }

      const payload: ModelGroupEnsureFromSitePayload = {
        site_id: savedSite.id,
        dry_run: true,
        allow_protocol_extension: false,
        models,
      };
      const result = await apiRequest<ModelGroupEnsureFromSiteResponse>(
        "/admin/model-groups/ensure-from-site",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setModelGroupEnsureSiteId(savedSite.id);
      setModelGroupEnsureGroups(modelGroups);
      setModelGroupEnsureResult(result);
      setSelectedModelGroupEnsureKeys(
        result.items
          .filter(canSubmitModelGroupEnsureItem)
          .map(modelGroupEnsureResultKey),
      );
      showModelGroupEnsureSkippedToast(result, locale);
      setModelGroupEnsureOpen(true);
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "生成模型组预览失败"
            : "Failed to preview model groups";
      toast.error(message);
    } finally {
      setEnsuringModelGroups(false);
    }
  }

  async function updateModelGroupEnsureTarget(
    item: ModelGroupEnsureResultItem,
    groupName: string,
  ) {
    if (!modelGroupEnsureResult || !modelGroupEnsureSiteId) return;
    const changedKey = modelGroupEnsureResultKey(item);
    const wasSelected = selectedModelGroupEnsureKeys.includes(changedKey);
    const groupNameOverrides = new Map([[changedKey, groupName]]);
    setEnsuringModelGroups(true);
    try {
      const payload: ModelGroupEnsureFromSitePayload = {
        site_id: modelGroupEnsureSiteId,
        dry_run: true,
        allow_protocol_extension: allowModelGroupProtocolExtension,
        models: modelGroupEnsureInputsFromResult(
          modelGroupEnsureResult.items,
          groupNameOverrides,
        ),
      };
      const result = await apiRequest<ModelGroupEnsureFromSiteResponse>(
        "/admin/model-groups/ensure-from-site",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setModelGroupEnsureResult(result);
      showModelGroupEnsureSkippedToast(result, locale);
      setSelectedModelGroupEnsureKeys((current) => {
        const executableKeys = new Set(
          result.items
            .filter(canSubmitModelGroupEnsureItem)
            .map(modelGroupEnsureResultKey),
        );
        const next = current.filter((key) => executableKeys.has(key));
        const changedItem = result.items.find(
          (row) => modelGroupEnsureResultKey(row) === changedKey,
        );
        if (
          changedItem &&
          canSubmitModelGroupEnsureItem(changedItem) &&
          (wasSelected || !canSubmitModelGroupEnsureItem(item)) &&
          !next.includes(changedKey)
        ) {
          next.push(changedKey);
        }
        return next;
      });
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "更新模型组预览失败"
            : "Failed to update model group preview";
      toast.error(message);
    } finally {
      setEnsuringModelGroups(false);
    }
  }

  async function updateModelGroupEnsureProtocolExtension(allowed: boolean) {
    if (!modelGroupEnsureResult || !modelGroupEnsureSiteId) return;
    setAllowModelGroupProtocolExtension(allowed);
    setEnsuringModelGroups(true);
    try {
      const payload: ModelGroupEnsureFromSitePayload = {
        site_id: modelGroupEnsureSiteId,
        dry_run: true,
        allow_protocol_extension: allowed,
        models: modelGroupEnsureInputsFromResult(modelGroupEnsureResult.items),
      };
      const result = await apiRequest<ModelGroupEnsureFromSiteResponse>(
        "/admin/model-groups/ensure-from-site",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setModelGroupEnsureResult(result);
      showModelGroupEnsureSkippedToast(result, locale);
      setSelectedModelGroupEnsureKeys((current) => {
        const executableKeys = new Set(
          result.items
            .filter(canSubmitModelGroupEnsureItem)
            .map(modelGroupEnsureResultKey),
        );
        if (allowed) return Array.from(executableKeys);
        return current.filter((key) => executableKeys.has(key));
      });
    } catch (e) {
      setAllowModelGroupProtocolExtension(!allowed);
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "更新模型组预览失败"
            : "Failed to update model group preview";
      toast.error(message);
    } finally {
      setEnsuringModelGroups(false);
    }
  }

  function toggleModelGroupEnsureItem(item: ModelGroupEnsureResultItem) {
    if (!canSubmitModelGroupEnsureItem(item)) return;
    const key = modelGroupEnsureResultKey(item);
    setSelectedModelGroupEnsureKeys((current) =>
      current.includes(key)
        ? current.filter((itemKey) => itemKey !== key)
        : [...current, key],
    );
  }

  async function confirmModelGroupEnsure(
    groupNameOverrides: Record<string, string> = {},
  ) {
    if (!modelGroupEnsureResult || !modelGroupEnsureSiteId) return;
    const selectedKeys = new Set(selectedModelGroupEnsureKeys);
    const groupNameOverrideMap = new Map(
      Object.entries(groupNameOverrides)
        .map(([key, value]) => [key, value.trim()] as const)
        .filter(([, value]) => value),
    );
    const models = modelGroupEnsureResult.items
      .filter(
        (item) =>
          canSubmitModelGroupEnsureItem(item) &&
          selectedKeys.has(modelGroupEnsureResultKey(item)),
      )
      .map<ModelGroupEnsureModelInput>(
        (item) =>
          modelGroupEnsureInputsFromResult([item], groupNameOverrideMap)[0],
      );
    if (!models.length) {
      toast.info(
        locale === "zh-CN" ? "请选择要处理的模型" : "Select models to process",
      );
      return;
    }

    setEnsuringModelGroups(true);
    try {
      const payload: ModelGroupEnsureFromSitePayload = {
        site_id: modelGroupEnsureSiteId,
        dry_run: false,
        allow_protocol_extension: allowModelGroupProtocolExtension,
        models,
      };
      const result = await apiRequest<ModelGroupEnsureFromSiteResponse>(
        "/admin/model-groups/ensure-from-site",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      setModelGroupEnsureOpen(false);
      setModelGroupEnsureSiteId("");
      setModelGroupEnsureResult(null);
      setModelGroupEnsureGroups([]);
      setAllowModelGroupProtocolExtension(false);
      setSelectedModelGroupEnsureKeys([]);
      toast.success(
        locale === "zh-CN"
          ? `已处理 ${result.created_count + result.updated_count} 项`
          : `Processed ${result.created_count + result.updated_count} items`,
      );
      markChannelRelatedStale();
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "处理模型组失败"
            : "Failed to process model groups";
      toast.error(message);
    } finally {
      setEnsuringModelGroups(false);
    }
  }

  async function removeSite(site: SiteSummary) {
    setBusyId(site.id);
    try {
      await apiRequest<void>(`/admin/sites/${site.id}`, { method: "DELETE" });
      queryClient.setQueryData<SiteSummary[]>(["sites"], (current) =>
        (current ?? []).filter((item) => item.id !== site.id),
      );
      setDeleteTarget(null);
      if (editingSiteId === site.id) {
        setDialogOpen(false);
        setEditingSiteId(null);
      }
      toast.success(locale === "zh-CN" ? "渠道已删除" : "Channel deleted");
      markChannelRelatedStale();
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "删除渠道失败"
            : "Failed to delete channel";
      toast.error(message);
    } finally {
      setBusyId(null);
    }
  }

  async function refreshCredentialBalance(credentialId: string) {
    if (!editingSiteId) return;
    const credential = form.credentials.find(
      (item) => item.id === credentialId,
    );
    const baseUrl = form.base_urls.find(
      (item) => item.id === credential?.base_url_id,
    );
    if (
      !credential?.balance_script_id ||
      !credential.api_key.trim() ||
      !baseUrl?.url.trim()
    ) {
      return;
    }
    setRefreshingCredentialId(credentialId);
    try {
      const updated = await apiRequest<CredentialBalance>(
        `/admin/sites/${editingSiteId}/credentials/${credentialId}/balance`,
        {
          method: "POST",
          body: JSON.stringify({
            balance_script_id: credential.balance_script_id,
            balance_params: credential.balance_params ?? {},
            api_key: credential.api_key,
            base_url: baseUrl.url,
          }),
        },
      );
      queryClient.setQueryData<CredentialBalance[]>(
        ["credential-balances"],
        (current) => [
          ...(current ?? []).filter(
            (item) => item.credential_id !== credentialId,
          ),
          updated,
        ],
      );
      if (updated.status !== "ok") {
        toast.error(updated.error_message || "Balance query failed");
      }
    } catch (error) {
      const message =
        error instanceof ApiError ? error.message : "Balance query failed";
      toast.error(message);
    } finally {
      setRefreshingCredentialId(null);
    }
  }

  async function toggleSiteEnabled(site: SiteSummary, enabled: boolean) {
    setBusyId(site.id);
    try {
      // Only the list row is cached now, so read the site back before the PUT.
      const detail = await apiRequest<Site>(`/admin/sites/${site.id}`);
      const updatedSite = await apiRequest<SiteSummary>(
        `/admin/sites/${site.id}`,
        {
          method: "PUT",
          body: JSON.stringify({
            name: detail.name,
            base_urls: detail.base_urls.map((item) => ({
              id: item.id,
              url: item.url,
              name: item.name,
              enabled: item.enabled,
              supported_protocols: item.supported_protocols ?? [],
            })),
            credentials: detail.credentials.map((item) => ({
              id: item.id,
              name: item.name,
              api_key: item.api_key,
              enabled: item.enabled,
              cost_multiplier: item.cost_multiplier,
              base_url_id: item.base_url_id,
              balance_script_id: item.balance_script_id || "",
              balance_params: item.balance_params ?? {},
            })),
            protocols: detail.protocols.map((protocolConfig) => ({
              id: protocolConfig.id,
              name: protocolConfig.name,
              protocols: protocolConfig.protocols,
              enabled,
              headers: protocolConfig.headers,
              proxy_mode: protocolConfig.proxy_mode,
              channel_proxy: protocolConfig.channel_proxy,
              concurrency_limit: protocolConfig.concurrency_limit,
              rpm_limit: protocolConfig.rpm_limit,
              token_limit: protocolConfig.token_limit,
              cost_limit_usd: protocolConfig.cost_limit_usd,
              first_token_timeout_seconds:
                protocolConfig.first_token_timeout_seconds,
              stream_idle_timeout_seconds:
                protocolConfig.stream_idle_timeout_seconds,
              param_override: protocolConfig.param_override,
              match_regex: protocolConfig.match_regex,
              base_url_id: protocolConfig.base_url_id,
              credential_id: protocolConfig.credential_id,
              models: protocolConfig.models.map((model) => ({
                id: model.id,
                protocol: model.protocol,
                credential_id: model.credential_id,
                model_name: model.model_name,
                enabled: model.enabled,
              })),
            })),
          }),
        },
      );
      queryClient.setQueryData<SiteSummary[]>(["sites"], (current) =>
        (current ?? []).map((item) =>
          item.id === updatedSite.id ? updatedSite : item,
        ),
      );
      queryClient.removeQueries({
        queryKey: ["sites", updatedSite.id, "detail"],
      });
      toast.success(
        enabled
          ? locale === "zh-CN"
            ? "渠道已启用"
            : "Channel enabled"
          : locale === "zh-CN"
            ? "渠道已停用"
            : "Channel disabled",
      );
      markChannelRelatedStale();
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "更新渠道状态失败"
            : "Failed to update channel status";
      toast.error(message);
    } finally {
      setBusyId(null);
    }
  }

  function updateCredential(index: number, patch: Partial<FormCredential>) {
    setForm((current) => ({
      ...current,
      credentials: current.credentials.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  }

  function removeCredential(index: number) {
    setForm((current) => {
      if (current.credentials.length <= 1) {
        return current;
      }
      const target = current.credentials[index];
      if (!target) {
        return current;
      }
      const nextCredentials = current.credentials.filter(
        (_, itemIndex) => itemIndex !== index,
      );
      return {
        ...current,
        credentials: nextCredentials,
        protocolConfigs: current.protocolConfigs.map((protocolConfig) => {
          const credentialId =
            protocolConfig.credential_id === target.id
              ? (nextCredentials[0]?.id ?? "")
              : protocolConfig.credential_id;
          return {
            ...protocolConfig,
            credential_id: credentialId,
            models: protocolConfig.models.filter(
              (model) => model.credential_id !== target.id,
            ),
          };
        }),
      };
    });
  }

  function updateProtocolConfig(
    index: number,
    patch: Partial<FormProtocolConfig>,
  ) {
    setForm((current) => ({
      ...current,
      protocolConfigs: current.protocolConfigs.map(
        (protocolConfig, protocolConfigIndex) =>
          protocolConfigIndex === index
            ? { ...protocolConfig, ...patch }
            : protocolConfig,
      ),
    }));
  }

  function updateModelProtocols(
    protocolConfigIndex: number,
    modelIndex: number,
    nextProtocols: ProtocolKind[],
  ) {
    if (nextProtocols.length === 0) {
      toast.error(
        locale === "zh-CN"
          ? "每个模型必须保留至少一个协议"
          : "Each model must retain at least one protocol",
      );
      return;
    }
    const modelProtocols = Array.from(new Set(nextProtocols));
    setForm((current) => ({
      ...current,
      protocolConfigs: current.protocolConfigs.map((protocolConfig, index) => {
        if (index !== protocolConfigIndex) return protocolConfig;
        return {
          ...protocolConfig,
          models: protocolConfig.models.map((model, currentModelIndex) =>
            currentModelIndex === modelIndex
              ? { ...model, protocols: modelProtocols }
              : model,
          ),
        };
      }),
    }));
  }

  function canTestModel(protocolConfigIndex: number, modelIndex: number) {
    const protocolConfig = form.protocolConfigs[protocolConfigIndex];
    const model = protocolConfig?.models[modelIndex];
    if (!protocolConfig || !model) return false;
    return modelTestOptionByKey.has(
      protocolConfigModelKey(protocolConfigIndex, protocolConfig, model),
    );
  }

  function openAddProtocolConfigDialog() {
    setNewProtocolConfigName(
      nextProtocolConfigName(form.protocolConfigs, locale),
    );
    setProtocolConfigNameDialogOpen(true);
  }

  function addProtocolConfigWithName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newProtocolConfigName.trim();
    if (!name) {
      toast.error(
        locale === "zh-CN" ? "请输入组合名称" : "Enter a combination name",
      );
      return;
    }
    const exists = form.protocolConfigs.some(
      (protocolConfig, index) =>
        protocolConfigDisplayName(
          protocolConfig,
          index,
          locale,
        ).toLowerCase() === name.toLowerCase(),
    );
    if (exists) {
      toast.error(
        locale === "zh-CN"
          ? "组合名称已存在"
          : "Combination name already exists",
      );
      return;
    }
    setForm((current) => ({
      ...current,
      protocolConfigs: [
        ...current.protocolConfigs,
        {
          ...emptyProtocolConfig(
            defaultBaseUrlId(current.base_urls),
            name,
            current.credentials[0]?.id ?? "",
          ),
        },
      ],
    }));
    setProtocolConfigNameDialogOpen(false);
    setNewProtocolConfigName("");
  }

  function addBaseUrl() {
    const baseUrl = {
      id: createLocalId("baseurl"),
      url: "",
      name: "",
      enabled: true,
      supported_protocols: [] as ProtocolKind[],
    };
    setForm((current) => ({
      ...current,
      base_urls: [...current.base_urls, baseUrl],
    }));
  }

  function updateBaseUrl(index: number, patch: Partial<FormBaseUrl>) {
    setForm((current) => ({
      ...current,
      base_urls: current.base_urls.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item,
      ),
    }));
  }

  function removeBaseUrl(index: number) {
    setForm((current) => {
      if (current.base_urls.length <= 1) {
        return current;
      }
      const target = current.base_urls[index];
      if (!target) {
        return current;
      }
      const baseUrls = current.base_urls.filter(
        (_, itemIndex) => itemIndex !== index,
      );
      const credentials = current.credentials.filter(
        (item) => item.base_url_id !== target.id,
      );
      const nextCredentials = credentials.length
        ? credentials
        : [
            {
              id: createLocalId("credential"),
              name: "",
              api_key: "",
              enabled: true,
              cost_multiplier: 1,
              base_url_id: baseUrls[0]?.id ?? "",
              balance_script_id: "",
              balance_params: {},
            },
          ];
      return {
        ...current,
        base_urls: baseUrls,
        credentials: nextCredentials,
        protocolConfigs: current.protocolConfigs.map((protocolConfig) => {
          const baseUrlId =
            protocolConfig.base_url_id === target.id
              ? (baseUrls[0]?.id ?? "")
              : resolveBaseUrlId(baseUrls, protocolConfig.base_url_id);
          const credentialStillValid = nextCredentials.some(
            (item) =>
              item.id === protocolConfig.credential_id &&
              item.base_url_id === baseUrlId,
          );
          return {
            ...protocolConfig,
            base_url_id: baseUrlId,
            credential_id: credentialStillValid
              ? protocolConfig.credential_id
              : (nextCredentials.find((item) => item.base_url_id === baseUrlId)
                  ?.id ?? ""),
          };
        }),
      };
    });
  }

  function addManualProtocolConfigModel(
    protocolConfigIndex: number,
    credentialId: string,
  ) {
    const protocolConfig = form.protocolConfigs[protocolConfigIndex];
    const modelName = protocolConfig?.manual_model_name.trim() ?? "";
    if (!protocolConfig || !credentialId || !modelName) return;
    if (
      protocolConfig.models.some(
        (model) =>
          model.credential_id === credentialId &&
          model.model_name === modelName,
      )
    ) {
      toast.info(locale === "zh-CN" ? "模型已存在" : "Model already exists");
      return;
    }
    setForm((current) => ({
      ...current,
      protocolConfigs: current.protocolConfigs.map(
        (protocolConfig, currentProtocolConfigIndex) => {
          if (currentProtocolConfigIndex !== protocolConfigIndex) {
            return protocolConfig;
          }
          return {
            ...protocolConfig,
            manual_model_name: "",
            expanded: true,
            models: [
              ...protocolConfig.models,
              {
                id: null,
                protocols: [],
                protocolIds: {},
                credential_id: credentialId,
                model_name: modelName,
                enabled: true,
              },
            ],
          };
        },
      ),
    }));
  }

  function togglePickerModel(key: string) {
    setPickerSelectedModelKeys((current) =>
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key],
    );
  }

  function closeModelPicker() {
    setModelPickerProtocolConfigIndex(null);
    setAvailableModels([]);
    setPickerSelectedModelKeys([]);
  }

  function buildModelTestPayload(
    target: ModelTestTarget,
    selectedProtocol: ProtocolKind | null,
    promptValue: string,
  ): SiteModelTestPayload | null {
    const protocolConfig = form.protocolConfigs[target.protocolConfigIndex];
    const model = protocolConfig?.models[target.modelIndex];
    const credentialIndex = model
      ? form.credentials.findIndex((item) => item.id === model.credential_id)
      : -1;
    const credential =
      credentialIndex >= 0 ? form.credentials[credentialIndex] : undefined;
    const activeBaseUrl = protocolConfig
      ? activeBaseUrlValue(form, protocolConfig).trim()
      : "";
    const prompt = promptValue.trim();
    if (
      !protocolConfig ||
      !model ||
      !credential ||
      !credential.api_key.trim() ||
      !activeBaseUrl ||
      !prompt
    ) {
      return null;
    }
    const testProtocol = selectedModelTestProtocol(
      modelSupportedProtocols(model),
      selectedProtocol,
    );
    if (!testProtocol) return null;
    return {
      protocol: testProtocol,
      base_url: activeBaseUrl,
      headers: formHeaders(protocolConfig),
      proxy_mode: protocolConfig.proxy_mode,
      channel_proxy: protocolConfig.channel_proxy.trim(),
      param_override: protocolConfig.param_override.trim(),
      credential: {
        id: credential.id,
        name: credential.name.trim() || fallbackCredentialName(credentialIndex),
        api_key: credential.api_key.trim(),
      },
      model_name: model.model_name.trim(),
      prompt,
    };
  }

  function openModelTest(protocolConfigIndex: number, modelIndex: number) {
    const protocolConfig = form.protocolConfigs[protocolConfigIndex];
    const model = protocolConfig?.models[modelIndex];
    const protocols = modelSupportedProtocols(model);
    if (!protocols.length) {
      toast.error(
        locale === "zh-CN"
          ? "请先为模型选择有效协议"
          : "Select a valid protocol for the model first",
      );
      return;
    }
    setModelTestTarget({ protocolConfigIndex, modelIndex });
    setModelTestProtocol(protocols[0]);
    setModelTestPromptMode("0");
    setModelTestPrompt(modelTestPrompts[0]?.prompt ?? "");
    setModelTestResult(null);
  }

  function closeModelTest() {
    if (testingModel) return;
    setModelTestTarget(null);
    setModelTestProtocol(null);
    setModelTestResult(null);
  }

  function changeModelTestPromptMode(value: string) {
    setModelTestPromptMode(value);
    if (value === "custom") {
      return;
    }
    const prompt = modelTestPrompts[Number(value)]?.prompt;
    if (prompt) {
      setModelTestPrompt(prompt);
    }
  }

  function applyModelSelection(selectedKeys: string[]) {
    if (modelPickerProtocolConfigIndex === null) return;
    const targetConfig = form.protocolConfigs[modelPickerProtocolConfigIndex];
    if (!targetConfig) return;
    const selectedModels = availableModels.filter((item) =>
      selectedKeys.includes(genericModelKey(item)),
    );
    const existingKeys = new Set(
      targetConfig.models.map((model) => genericModelKey(model)),
    );
    const newModels = groupPickerModels(selectedModels).filter(
      (model) => !existingKeys.has(genericModelKey(model)),
    );
    if (newModels.length) {
      setForm((current) => ({
        ...current,
        protocolConfigs: current.protocolConfigs.map(
          (protocolConfig, protocolConfigIndex) => {
            if (protocolConfigIndex !== modelPickerProtocolConfigIndex) {
              return protocolConfig;
            }
            return {
              ...protocolConfig,
              models: [
                ...protocolConfig.models,
                ...newModels.map((model) => ({
                  id: null,
                  protocols: [],
                  protocolIds: {},
                  credential_id: model.credential_id,
                  model_name: model.model_name,
                  enabled: true,
                })),
              ],
              expanded: true,
            };
          },
        ),
      }));
    }
    closeModelPicker();
    if (newModels.length) {
      toast.success(
        locale === "zh-CN"
          ? `已加入 ${newModels.length} 个模型`
          : `Added ${newModels.length} models`,
      );
    } else {
      toast.info(
        locale === "zh-CN" ? "所选模型已存在" : "Selected models already exist",
      );
    }
  }

  async function fetchProtocolModels(protocolConfigIndex: number) {
    const protocolConfig = form.protocolConfigs[protocolConfigIndex];
    if (!protocolConfig) return;
    const selectedCredentialId = protocolConfig.credential_id;
    if (!selectedCredentialId) {
      toast.error(
        locale === "zh-CN" ? "组合密钥无效" : "Combination key is invalid",
      );
      return;
    }
    setFetchingProtocolConfigIndex(protocolConfigIndex);
    try {
      const activeBaseUrl = activeBaseUrlValue(form, protocolConfig);
      const configuredProtocols = [
        ...(form.base_urls.find(
          (item) => item.id === protocolConfig.base_url_id,
        )?.supported_protocols ?? []),
        ...protocolConfig.models.flatMap((model) => model.protocols),
      ];
      const payload: SiteModelFetchPayload = {
        protocol:
          configuredProtocols.find((protocol) =>
            [
              "openai_chat",
              "openai_responses",
              "openai_embedding",
              "openai_image",
              "rerank",
              "anthropic",
              "gemini",
              "mistral_conversations",
              "openrouter_images",
              "llama_cpp_classify",
            ].includes(protocol),
          ) ??
          configuredProtocols[0] ??
          "openai_chat",
        base_url: safeText(activeBaseUrl).trim(),
        headers: formHeaders(protocolConfig),
        proxy_mode: protocolConfig.proxy_mode,
        channel_proxy: protocolConfig.channel_proxy.trim(),
        match_regex: safeText(protocolConfig.match_regex).trim(),
        credentials: form.credentials
          .map((item, index) => ({
            id: item.id,
            name: item.name.trim() || fallbackCredentialName(index),
            api_key: item.api_key.trim(),
            enabled: item.enabled,
            cost_multiplier: Number.isFinite(item.cost_multiplier)
              ? Math.max(item.cost_multiplier, 0)
              : 1,
            base_url_id: item.base_url_id,
            balance_script_id: item.balance_script_id || "",
            balance_params: item.balance_params ?? {},
          }))
          .filter((item) => item.api_key),
        credential_id: selectedCredentialId,
      };
      const models = await apiRequest<SiteModelFetchItem[]>(
        "/admin/site-model-discoveries",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      const nextAvailableModels = models.map((item) => ({
        credential_id: item.credential_id,
        model_name: item.model_name,
      }));
      setAvailableModels(nextAvailableModels);
      const existingModelKeys = new Set(
        protocolConfig.models.map((model) => genericModelKey(model)),
      );
      setPickerSelectedModelKeys(
        pickerModelKeys(nextAvailableModels).filter((key) =>
          existingModelKeys.has(key),
        ),
      );
      setModelPickerProtocolConfigIndex(protocolConfigIndex);
      toast.success(
        locale === "zh-CN"
          ? `已获取 ${models.length} 个可选模型`
          : `Fetched ${models.length} available models`,
      );
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : locale === "zh-CN"
            ? "获取模型失败"
            : "Failed to fetch models";
      toast.error(message);
    } finally {
      setFetchingProtocolConfigIndex(null);
    }
  }

  async function runModelTest() {
    if (!modelTestTarget) return;
    const payload = buildModelTestPayload(
      modelTestTarget,
      modelTestProtocol,
      modelTestPrompt,
    );
    if (!payload) {
      toast.error(
        locale === "zh-CN"
          ? "测试参数不完整"
          : "Test parameters are incomplete",
      );
      return;
    }
    setTestingModel(true);
    setModelTestResult(null);
    try {
      const result = await apiRequest<SiteModelTestResult>(
        "/admin/site-model-tests",
        {
          method: "POST",
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(60_000),
        },
      );
      setModelTestResult(result);
      if (result.success) {
        toast.success(
          locale === "zh-CN" ? "模型测试成功" : "Model test succeeded",
        );
      } else {
        toast.error(locale === "zh-CN" ? "模型测试失败" : "Model test failed");
      }
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.message
          : e instanceof Error && e.name === "TimeoutError"
            ? locale === "zh-CN"
              ? "测试请求超时"
              : "Test request timed out"
            : locale === "zh-CN"
              ? "模型测试失败"
              : "Model test failed";
      setModelTestResult({
        success: false,
        status_code: null,
        latency_ms: 0,
        model_name: payload.model_name,
        credential_id: payload.credential.id,
        output_text: "",
        error_message: message,
      });
      toast.error(message);
    } finally {
      setTestingModel(false);
    }
  }

  function updateBatchTestRow(key: string, patch: Partial<BatchModelTestRow>) {
    setBatchTestRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  }

  async function runBatchModelTests() {
    const prompt = batchTestPrompt.trim();
    if (!prompt) {
      toast.error(locale === "zh-CN" ? "测试问题为空" : "Test prompt is empty");
      return;
    }
    const entries: Array<{
      key: string;
      payload: SiteModelTestPayload;
      row: BatchModelTestRow;
    }> = [];
    for (const option of batchTestOptions) {
      const payload = buildModelTestPayload(
        option.target,
        option.selectedProtocol,
        prompt,
      );
      if (!payload) continue;
      const key = `${option.key}:${payload.protocol}`;
      entries.push({
        key,
        payload,
        row: {
          key,
          modelName: payload.model_name,
          credentialName: payload.credential.name,
          protocol: payload.protocol,
          status: "pending",
          statusCode: null,
          latencyMs: undefined,
          message: "",
        },
      });
    }
    if (!entries.length) {
      toast.error(
        locale === "zh-CN" ? "没有可测试的模型" : "No testable models",
      );
      return;
    }
    setBatchTestPrompt(prompt);
    setBatchTestRows(entries.map((entry) => entry.row));
    const parsedConcurrency = Number.parseInt(batchTestConcurrency, 10);
    const concurrency = Math.max(
      1,
      Math.min(
        Number.isFinite(parsedConcurrency) ? parsedConcurrency : 1,
        20,
        entries.length,
      ),
    );
    let cursor = 0;
    let succeeded = 0;
    let failed = 0;
    setBatchTestingModels(true);
    try {
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < entries.length) {
            const entry = entries[cursor];
            cursor += 1;
            updateBatchTestRow(entry.key, {
              status: "running",
              message: "",
            });
            try {
              const result = await apiRequest<SiteModelTestResult>(
                "/admin/site-model-tests",
                {
                  method: "POST",
                  body: JSON.stringify(entry.payload),
                  signal: AbortSignal.timeout(60_000),
                },
              );
              const success = result.success;
              updateBatchTestRow(entry.key, {
                status: success ? "success" : "failed",
                statusCode: result.status_code ?? null,
                latencyMs: result.latency_ms,
                message: success
                  ? result.output_text ||
                    (locale === "zh-CN"
                      ? "上游返回成功，但没有可展示文本"
                      : "Upstream succeeded but returned no displayable text")
                  : result.error_message ||
                    (locale === "zh-CN" ? "测试失败" : "Test failed"),
              });
              if (result.success) {
                succeeded += 1;
              } else {
                failed += 1;
              }
            } catch (error) {
              const message =
                error instanceof Error && error.name === "TimeoutError"
                  ? locale === "zh-CN"
                    ? "测试请求超时"
                    : "Test request timed out"
                  : error instanceof Error
                    ? error.message
                    : locale === "zh-CN"
                      ? "测试请求失败"
                      : "Test request failed";
              updateBatchTestRow(entry.key, {
                status: "failed",
                statusCode: null,
                latencyMs: undefined,
                message,
              });
              failed += 1;
            }
          }
        }),
      );
      const message =
        locale === "zh-CN"
          ? `批量测试完成：成功 ${succeeded}，失败 ${failed}`
          : `Batch test finished: ${succeeded} succeeded, ${failed} failed`;
      if (failed) {
        toast.error(message);
      } else {
        toast.success(message);
      }
    } finally {
      setBatchTestingModels(false);
    }
  }

  return (
    <TooltipProvider>
      <DashboardHeaderActions>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={locale === "zh-CN" ? "新增渠道" : "Add channels"}
                >
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              {locale === "zh-CN" ? "新增渠道" : "Add channels"}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={openCreate}>
              <Plus />
              {locale === "zh-CN" ? "新建渠道" : "New channel"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={openBatchImport}>
              <FileInput />
              {locale === "zh-CN" ? "批量导入" : "Import channels"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </DashboardHeaderActions>
      <section className="flex flex-col gap-4">
        <ChannelsOverview
          locale={locale}
          visibleSites={visibleSites}
          isLoading={isLoading}
          sitesIsError={sitesIsError}
          siteRuntimeById={siteRuntimeById}
          timeZone={timeZone}
          search={search}
          statusFilter={statusFilter}
          protocolFilter={protocolFilter}
          sortBy={sortBy}
          activeFilterCount={activeFilterCount}
          busyId={busyId}
          onSearchChange={setSearch}
          onStatusChange={setStatusFilter}
          onProtocolChange={setProtocolFilter}
          onSortChange={setSortBy}
          onReset={resetFilters}
          onOpenEdit={openEdit}
          onToggleSiteEnabled={toggleSiteEnabled}
          setDeleteTarget={setDeleteTarget}
          balancesByCredentialId={balancesByCredentialId}
        />
        {dialogOpen ? (
          <ChannelEditorDialog
            dialogOpen={dialogOpen}
            hasUnsavedChanges={hasUnsavedChanges}
            editingSiteId={editingSiteId}
            locale={locale}
            form={form}
            newProtocolConfigName={newProtocolConfigName}
            protocolConfigNameDialogOpen={protocolConfigNameDialogOpen}
            fetchingProtocolConfigIndex={fetchingProtocolConfigIndex}
            savingSite={savingSite}
            batchTestOptions={batchTestOptions}
            batchTestingModels={batchTestingModels}
            testingModel={testingModel}
            ensuringModelGroups={ensuringModelGroups}
            hasModels={hasModels}
            balanceScripts={balanceScripts}
            balancesByCredentialId={balancesByCredentialId}
            refreshingCredentialId={refreshingCredentialId}
            onRefreshBalance={(credentialId) =>
              void refreshCredentialBalance(credentialId)
            }
            setDialogOpen={setDialogOpen}
            setEditingSiteId={setEditingSiteId}
            setForm={setForm}
            setNewProtocolConfigName={setNewProtocolConfigName}
            setProtocolConfigNameDialogOpen={setProtocolConfigNameDialogOpen}
            setAdvancedProtocolConfigIndex={setAdvancedProtocolConfigIndex}
            submit={submit}
            addBaseUrl={addBaseUrl}
            updateBaseUrl={updateBaseUrl}
            removeBaseUrl={removeBaseUrl}
            updateCredential={updateCredential}
            removeCredential={removeCredential}
            openAddProtocolConfigDialog={openAddProtocolConfigDialog}
            addProtocolConfigWithName={addProtocolConfigWithName}
            updateProtocolConfig={updateProtocolConfig}
            addManualProtocolConfigModel={addManualProtocolConfigModel}
            fetchProtocolModels={fetchProtocolModels}
            openModelGroupEnsureDialog={openModelGroupEnsureDialog}
            openBatchModelTestDialog={openBatchModelTestDialog}
            updateModelProtocols={updateModelProtocols}
            openModelTest={openModelTest}
            canTestModel={canTestModel}
            closeEditor={closeEditor}
          />
        ) : null}

        {modelGroupEnsureOpen ? (
          <ModelGroupEnsureDialog
            open={modelGroupEnsureOpen}
            locale={locale}
            result={modelGroupEnsureResult}
            modelGroups={modelGroupEnsureGroups}
            selectedItemKeys={selectedModelGroupEnsureKeys}
            allowProtocolExtension={allowModelGroupProtocolExtension}
            confirming={ensuringModelGroups}
            onOpenChange={setModelGroupEnsureOpen}
            onToggleItem={toggleModelGroupEnsureItem}
            onAllowProtocolExtensionChange={(allowed) =>
              void updateModelGroupEnsureProtocolExtension(allowed)
            }
            onTargetGroupChange={(item, groupName) =>
              void updateModelGroupEnsureTarget(item, groupName)
            }
            onConfirm={(groupNameOverrides) =>
              void confirmModelGroupEnsure(groupNameOverrides)
            }
          />
        ) : null}

        {batchImportOpen ? (
          <BatchImportDialog
            open={batchImportOpen}
            onOpenChange={setBatchImportOpen}
            locale={locale}
            importText={batchImportText}
            importError={batchImportError}
            importResult={batchImportResult}
            importing={batchImporting}
            onTextChange={updateBatchImportText}
            onFileChange={(event) => void handleBatchImportFile(event)}
            onDownloadTemplate={downloadBatchImportTemplate}
            onImport={() => void importBatchSites()}
          />
        ) : null}

        {batchModelTestOpen ? (
          <BatchModelTestDialog
            open={batchModelTestOpen}
            locale={locale}
            modelTestPrompts={modelTestPrompts}
            batchTestPromptMode={batchTestPromptMode}
            batchTestPrompt={batchTestPrompt}
            batchTestConcurrency={batchTestConcurrency}
            batchTestOptions={batchTestOptions}
            batchTestRows={batchTestRows}
            batchTestingModels={batchTestingModels}
            onOpenChange={setBatchModelTestOpen}
            onPromptModeChange={changeBatchTestPromptMode}
            onPromptChange={changeBatchTestPrompt}
            onConcurrencyChange={setBatchTestConcurrency}
            onProtocolChange={changeBatchTestProtocol}
            onRun={() => void runBatchModelTests()}
          />
        ) : null}

        {advancedProtocolConfigIndex !== null ? (
          <AdvancedProtocolConfigDialog
            open={advancedProtocolConfigIndex !== null}
            protocolConfig={form.protocolConfigs[advancedProtocolConfigIndex]}
            protocolConfigIndex={advancedProtocolConfigIndex}
            locale={locale}
            globals={errorPolicyGlobals}
            onOpenChange={(open) => {
              if (!open) setAdvancedProtocolConfigIndex(null);
            }}
            onUpdateProtocolConfig={updateProtocolConfig}
          />
        ) : null}

        {deleteTarget ? (
          <DeleteChannelDialog
            deleteTarget={deleteTarget}
            locale={locale}
            busyId={busyId}
            setDeleteTarget={setDeleteTarget}
            removeSite={removeSite}
          />
        ) : null}

        {modelTestTarget ? (
          <ModelTestDialog
            target={modelTestTarget}
            form={form}
            locale={locale}
            modelTestPrompts={modelTestPrompts}
            modelTestPromptMode={modelTestPromptMode}
            modelTestPrompt={modelTestPrompt}
            modelTestProtocol={modelTestProtocol}
            modelTestResult={modelTestResult}
            testingModel={testingModel}
            onClose={closeModelTest}
            onPromptModeChange={changeModelTestPromptMode}
            onPromptChange={(value) => {
              setModelTestPrompt(value);
              if (modelTestPromptMode !== "custom") {
                setModelTestPromptMode("custom");
              }
            }}
            onProtocolChange={setModelTestProtocol}
            onRun={() => void runModelTest()}
          />
        ) : null}

        {modelPickerProtocolConfigIndex !== null ? (
          <ModelPickerDialog
            open={modelPickerProtocolConfigIndex !== null}
            availableModels={availableModels}
            pickerSelectedModelKeys={pickerSelectedModelKeys}
            locale={locale}
            onOpenChange={(open) => {
              if (!open) closeModelPicker();
            }}
            onToggleModel={togglePickerModel}
            onConfirm={() => applyModelSelection(pickerSelectedModelKeys)}
            onConfirmAll={(keys) => applyModelSelection(keys)}
            onCancel={closeModelPicker}
          />
        ) : null}
      </section>
    </TooltipProvider>
  );
}
