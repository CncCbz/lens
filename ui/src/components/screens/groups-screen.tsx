"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { Plus, RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import {
  ApiError,
  ModelGroup,
  ModelGroupCandidateItem,
  ModelGroupCandidatesPayload,
  ModelGroupCandidatesResponse,
  ProtocolKind,
  RoutePreviewResponse,
  RoutingStrategy,
  SettingItem,
  SiteSummary,
  SiteModelTestPayload,
  SiteModelTestResult,
  apiRequest,
  generateGroupPiConfig,
  isItemValidForProtocols,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { getModelFamilyKey } from "@/lib/model-icons";
import {
  buildModelPrefixOptions,
  resolveEffectiveModelPrefix,
} from "@/lib/model-prefix";
import {
  MODEL_TEST_PROMPTS_SETTING_KEY,
  parseModelTestPrompts,
} from "@/lib/model-test-prompts";
import { DashboardHeaderActions } from "@/components/shell/dashboard-header-actions";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  apiErrorMessage,
  buildGroupDisplayMembers,
  candidatePayloadToFormItems,
  compileCandidateRegex,
  emptyForm,
  isGroupEnabled,
  itemKey,
  matchesCandidateSearch,
  modelFoldKey,
  moveItems,
  protocolBaseUrl,
  protocolConfigIdFromChannelId,
  routeGroupChain,
  routeGroupRootId,
  toForm,
  toPayload,
  type CandidateChannelGroup,
  type CandidateSearchMode,
  type FoldedMember,
  type FormItem,
  type FormState,
  type GroupRow,
  type GroupSort,
  type ProtocolMeta,
  type SelectedModelPrefix,
} from "./groups/shared";
import {
  activeBaseUrlValue,
  fallbackCredentialName,
  formHeaders,
  modelSupportedProtocols,
  selectedModelTestProtocol,
  type FormState as ChannelFormState,
  type ModelTestTarget,
} from "./channels/shared";
import { GroupsOverview } from "./groups/overview";

const GroupEditorDialog = dynamic(() =>
  import("./groups/dialogs").then((module) => module.GroupEditorDialog),
);
const DeleteGroupDialog = dynamic(() =>
  import("./groups/dialogs").then((module) => module.DeleteGroupDialog),
);
const ModelTestDialog = dynamic(async () => {
  const loaded = await import("./channels/model-dialogs");
  return loaded.ModelTestDialog;
});

function renumberFailoverItems(items: FormItem[]): FormItem[] {
  const orderMap = new Map<string, number>();
  for (const item of items) {
    const key = modelFoldKey(
      protocolConfigIdFromChannelId(item.channel_id),
      item.credential_id,
      item.model_name,
    );
    if (!orderMap.has(key)) orderMap.set(key, orderMap.size);
  }
  return items.map((item) => {
    const key = modelFoldKey(
      protocolConfigIdFromChannelId(item.channel_id),
      item.credential_id,
      item.model_name,
    );
    return { ...item, priority: orderMap.get(key) ?? item.priority };
  });
}

export function GroupsScreen() {
  const queryClient = useQueryClient();
  const { locale } = useI18n();
  const [selectedModelPrefix, setSelectedModelPrefix] =
    useState<SelectedModelPrefix>("all");
  const [search, setSearch] = useState("");
  const [protocolFilter, setProtocolFilter] = useState<"all" | ProtocolKind>(
    "all",
  );
  const [strategyFilter, setStrategyFilter] = useState<"all" | RoutingStrategy>(
    "all",
  );
  const [sortBy, setSortBy] = useState<GroupSort>("name-asc");
  const [previewGroupName, setPreviewGroupName] = useState("");
  const [previewProtocol, setPreviewProtocol] =
    useState<ProtocolKind>("openai_chat");
  const [candidateSearchMode, setCandidateSearchMode] =
    useState<CandidateSearchMode>("contains");
  const [candidateSearch, setCandidateSearch] = useState("");
  const [candidateSearchUsesGroupName, setCandidateSearchUsesGroupName] =
    useState(true);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingGroup, setSavingGroup] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ModelGroup | null>(null);
  const [modelTestForm, setModelTestForm] = useState<ChannelFormState | null>(
    null,
  );
  const [modelTestTarget, setModelTestTarget] =
    useState<ModelTestTarget | null>(null);
  const [modelTestPromptMode, setModelTestPromptMode] = useState("0");
  const [modelTestPrompt, setModelTestPrompt] = useState("");
  const [modelTestProtocol, setModelTestProtocol] =
    useState<ProtocolKind | null>(null);
  const [modelTestResult, setModelTestResult] =
    useState<SiteModelTestResult | null>(null);
  const [testingModel, setTestingModel] = useState(false);
  const [expandedChannels, setExpandedChannels] = useState<string[]>([]);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [cardDragging, setCardDragging] = useState<{
    groupId: string;
    index: number;
  } | null>(null);
  const [showEnabledOnly, setShowEnabledOnly] = useState(false);
  const [syncingPrices, setSyncingPrices] = useState(false);
  const [generatingPiConfig, setGeneratingPiConfig] = useState(false);
  const {
    data: groups,
    error: groupsError,
    isError: groupsIsError,
    isLoading,
  } = useQuery({
    queryKey: ["model-groups"],
    queryFn: () => apiRequest<ModelGroup[]>("/admin/model-groups"),
    staleTime: 2 * 60_000,
    refetchOnMount: "always",
  });
  const {
    data: sites,
    error: sitesError,
    isError: sitesIsError,
  } = useQuery({
    queryKey: ["sites"],
    queryFn: () => apiRequest<SiteSummary[]>("/admin/sites"),
    staleTime: 2 * 60_000,
    refetchOnMount: "always",
  });
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingItem[]>("/admin/settings"),
    staleTime: 5 * 60_000,
  });
  const modelTestPrompts = useMemo(() => {
    const mapping = new Map(
      (settings ?? []).map((item) => [item.key, item.value]),
    );
    return parseModelTestPrompts(mapping.get(MODEL_TEST_PROMPTS_SETTING_KEY));
  }, [settings]);
  const candidatePayload: ModelGroupCandidatesPayload = useMemo(
    () => ({
      protocols: form.protocols,
      exclude_items: form.items.map((item) => ({
        channel_id: item.channel_id,
        credential_id: item.credential_id,
        model_name: item.model_name,
        enabled: item.enabled,
        priority: item.priority,
        weight: item.weight,
      })),
    }),
    [form.items, form.protocols],
  );
  const {
    data: candidateResponse,
    error: candidateError,
    isError: candidateIsError,
    refetch: refetchCandidates,
    isFetching: isFetchingCandidates,
  } = useQuery({
    queryKey: ["group-candidates", candidatePayload],
    queryFn: () =>
      apiRequest<ModelGroupCandidatesResponse>(
        "/admin/model-group-candidates",
        {
          method: "POST",
          body: JSON.stringify(candidatePayload),
        },
      ),
    enabled: dialogOpen && form.protocols.length > 0,
  });

  const channelMap = useMemo(() => {
    const map = new Map<string, ProtocolMeta>();
    for (const site of sites ?? []) {
      for (const protocolConfig of site.protocols) {
        const baseUrl = site.base_urls.find(
          (b) => b.id === protocolConfig.base_url_id,
        );
        const baseUrlStr =
          baseUrl?.url ?? protocolBaseUrl(site, protocolConfig.base_url_id);
        for (const p of protocolConfig.protocols) {
          const runtimeChannelId = `${protocolConfig.id}_${p}`;
          map.set(runtimeChannelId, {
            id: runtimeChannelId,
            site_id: site.id,
            name: site.name,
            base_url: baseUrlStr,
            protocol: p,
            enabled: protocolConfig.enabled,
          });
        }
        if (
          !map.has(protocolConfig.id) &&
          protocolConfig.protocols.length > 0
        ) {
          map.set(protocolConfig.id, {
            id: protocolConfig.id,
            site_id: site.id,
            name: site.name,
            base_url: baseUrlStr,
            protocol: protocolConfig.protocols[0],
            enabled: protocolConfig.enabled,
          });
        }
      }
    }
    return map;
  }, [sites]);

  const groupRows = useMemo<GroupRow[]>(
    () =>
      (groups ?? []).map((group) => {
        const isRouteGroup = Boolean(group.route_group_id);
        const hasOwnItems = group.items.length > 0;
        const delegatesToParent = isRouteGroup && !hasOwnItems;
        const items = group.items
          .slice()
          .sort((a, b) => a.priority - b.priority);
        const displayMembers = delegatesToParent
          ? []
          : buildGroupDisplayMembers(items, channelMap);
        const channelNames = delegatesToParent
          ? [group.route_group_name || group.route_group_id || ""]
          : [
              ...new Set(
                items
                  .map(
                    (item) =>
                      channelMap.get(item.channel_id)?.name ||
                      item.channel_name ||
                      item.channel_id,
                  )
                  .filter(Boolean),
              ),
            ];
        return {
          ...group,
          items,
          member_count: delegatesToParent ? 1 : displayMembers.length,
          enabled_member_count: delegatesToParent
            ? 1
            : displayMembers.filter((member) => member.enabled).length,
          disabled_channel_member_count: delegatesToParent
            ? 0
            : displayMembers.filter((member) => member.has_disabled_channel)
                .length,
          channel_summary: channelNames.slice(0, 2).join(" · "),
          channel_names: channelNames,
          display_members: displayMembers,
          is_route_group: isRouteGroup,
        };
      }),
    [channelMap, groups],
  );

  const groupById = useMemo(
    () => new Map<string, ModelGroup>((groups ?? []).map((g) => [g.id, g])),
    [groups],
  );

  const routeTargetOptions = useMemo(() => {
    const isSelfOrDescendant = (candidate: ModelGroup) => {
      if (!editingId) return false;
      const seen = new Set<string>();
      let cursor: ModelGroup | undefined = candidate;
      while (cursor && !seen.has(cursor.id)) {
        if (cursor.id === editingId) return true;
        seen.add(cursor.id);
        const parentId = (cursor.route_group_id ?? "").trim();
        cursor = parentId ? groupById.get(parentId) : undefined;
      }
      return false;
    };
    return (groups ?? [])
      .filter(
        (group) =>
          form.protocols.every((protocol) =>
            group.protocols.includes(protocol),
          ) && !isSelfOrDescendant(group),
      )
      .sort((left, right) => left.name.localeCompare(right.name, locale));
  }, [editingId, form.protocols, groupById, groups, locale]);

  const routeTargetSource = useMemo(() => {
    const seen = new Set<string>();
    let cursor = form.route_group_id
      ? groupById.get(form.route_group_id)
      : undefined;
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      if (cursor.items.length > 0) {
        return { name: cursor.name, items: cursor.items };
      }
      const parentId = (cursor.route_group_id ?? "").trim();
      cursor = parentId ? groupById.get(parentId) : undefined;
    }
    return { name: "", items: [] as ModelGroup["items"] };
  }, [form.route_group_id, groupById]);

  const modelPrefixOptions = useMemo(
    () =>
      buildModelPrefixOptions(
        groupRows.map((group) => group.name),
        locale,
      ),
    [groupRows, locale],
  );
  const hasModelPrefixOptions = modelPrefixOptions.length > 0;

  const effectiveSelectedModelPrefix = resolveEffectiveModelPrefix(
    modelPrefixOptions,
    selectedModelPrefix,
  );

  const visibleGroups = useMemo<GroupRow[]>(() => {
    const keyword = search.trim().toLowerCase();
    const activeRootIds = new Set<string>();
    for (const group of groupRows) {
      if (
        effectiveSelectedModelPrefix !== "all" &&
        getModelFamilyKey(group.name) !== effectiveSelectedModelPrefix &&
        getModelFamilyKey(group.route_group_name || group.name) !==
          effectiveSelectedModelPrefix
      )
        continue;
      if (protocolFilter !== "all" && !group.protocols.includes(protocolFilter))
        continue;
      if (strategyFilter !== "all" && group.strategy !== strategyFilter)
        continue;
      if (keyword) {
        const ancestorNames = routeGroupChain(group, groupById).map(
          (parent) => parent.name,
        );
        const haystack = [
          group.name,
          group.route_group_name,
          ...ancestorNames,
          group.channel_summary,
          ...group.channel_names,
          ...group.items.map((item) => item.model_name),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) continue;
      }
      activeRootIds.add(routeGroupRootId(group, groupById));
    }
    // Keep whole families together: a matched variant still shows its root
    // group, and a matched root still shows every descendant variant.
    const filtered = groupRows.filter((group) =>
      activeRootIds.has(routeGroupRootId(group, groupById)),
    );

    return [...filtered].sort((left, right) => {
      if (sortBy === "name-asc")
        return left.name.localeCompare(right.name, locale);
      if (sortBy === "name-desc")
        return right.name.localeCompare(left.name, locale);
      if (sortBy === "enabled-desc")
        return (
          right.enabled_member_count - left.enabled_member_count ||
          left.name.localeCompare(right.name, locale)
        );
      return (
        right.member_count - left.member_count ||
        left.name.localeCompare(right.name, locale)
      );
    });
  }, [
    effectiveSelectedModelPrefix,
    groupById,
    groupRows,
    locale,
    protocolFilter,
    search,
    sortBy,
    strategyFilter,
  ]);
  const activeFilterCount = [
    effectiveSelectedModelPrefix !== "all",
    Boolean(search.trim()),
    protocolFilter !== "all",
    strategyFilter !== "all",
  ].filter(Boolean).length;

  const previewGroups = useMemo(
    () => groupRows.filter((group) => group.protocols.length > 0),
    [groupRows],
  );
  const selectedPreviewGroup = useMemo(
    () =>
      previewGroups.find((group) => group.name === previewGroupName) ??
      previewGroups[0] ??
      null,
    [previewGroupName, previewGroups],
  );
  const {
    data: routePreview,
    error: routePreviewError,
    isFetching: routePreviewIsFetching,
    refetch: refetchRoutePreview,
  } = useQuery({
    queryKey: [
      "route-preview",
      previewProtocol,
      selectedPreviewGroup?.name ?? "",
    ],
    queryFn: () =>
      apiRequest<RoutePreviewResponse>("/admin/routes/preview", {
        method: "POST",
        body: JSON.stringify({
          protocol: previewProtocol,
          model: selectedPreviewGroup?.name ?? "",
        }),
      }),
    enabled: Boolean(
      selectedPreviewGroup &&
      selectedPreviewGroup.protocols.includes(previewProtocol),
    ),
    staleTime: 5_000,
  });

  const candidateRegexInvalid =
    candidateSearchMode === "regex" &&
    Boolean(candidateSearch.trim()) &&
    !compileCandidateRegex(candidateSearch);

  const filteredCandidates = useMemo(() => {
    return (candidateResponse?.candidates ?? []).filter((item) => {
      return matchesCandidateSearch(
        item,
        candidateSearchMode,
        candidateSearch,
        channelMap,
        locale,
      );
    });
  }, [
    candidateResponse,
    candidateSearch,
    candidateSearchMode,
    channelMap,
    locale,
  ]);

  const groupedCandidates = useMemo(() => {
    const groupsBySite = new Map<string, CandidateChannelGroup>();

    for (const candidate of filteredCandidates) {
      const channel = channelMap.get(candidate.channel_id);
      const channelName = channel?.name || candidate.channel_name;
      const groupKey =
        candidate.protocol_config_id ||
        channel?.site_id ||
        candidate.site_id ||
        candidate.channel_id;
      let existing = groupsBySite.get(groupKey);
      if (!existing) {
        existing = {
          key: groupKey,
          site_id: channel?.site_id || candidate.site_id,
          channel_name: channelName,
          candidates: [],
        };
        groupsBySite.set(groupKey, existing);
      }
      existing.candidates.push(candidate);
    }

    return Array.from(groupsBySite.values()).sort((a, b) =>
      a.channel_name.localeCompare(b.channel_name, locale),
    );
  }, [channelMap, filteredCandidates, locale]);

  const candidateListError = candidateIsError ? candidateError : sitesError;

  const foldedMembers = useMemo<FoldedMember[]>(() => {
    const orderMap = new Map<string, number>();
    const memberMap = new Map<string, FoldedMember>();

    for (const item of form.items) {
      const protocolConfigId = protocolConfigIdFromChannelId(item.channel_id);
      const key = modelFoldKey(
        protocolConfigId,
        item.credential_id,
        item.model_name,
      );
      if (!memberMap.has(key)) {
        orderMap.set(key, orderMap.size);
        memberMap.set(key, {
          key,
          protocolConfigId,
          model_name: item.model_name,
          credential_id: item.credential_id,
          credential_name: item.credential_name,
          credential_number: item.credential_number,
          protocols: [],
          subItems: [],
          enabled: false,
          invalid: false,
          priority: item.priority,
          weight: item.weight,
        });
      }
      const member = memberMap.get(key)!;
      member.subItems.push(item);
      if (item.enabled) member.enabled = true;
      if (item.protocol && !member.protocols.includes(item.protocol)) {
        member.protocols.push(item.protocol);
      }
    }

    for (const member of memberMap.values()) {
      member.invalid = member.subItems.every(
        (sub) =>
          !sub.protocol ||
          !isItemValidForProtocols(sub.protocol, form.protocols),
      );
    }

    return Array.from(orderMap.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([key]) => memberMap.get(key)!);
  }, [form.items, form.protocols]);

  const visibleFoldedMembers = useMemo(() => {
    if (!showEnabledOnly) {
      return foldedMembers.map((member, index) => ({ member, index }));
    }
    return foldedMembers.flatMap((member, index) =>
      member.enabled ? [{ member, index }] : [],
    );
  }, [foldedMembers, showEnabledOnly]);

  const invalidSelectedMemberCount = useMemo(
    () => foldedMembers.filter((m) => m.invalid).length,
    [foldedMembers],
  );

  useEffect(() => {
    if (!selectedPreviewGroup) {
      if (previewGroupName) {
        setPreviewGroupName("");
      }
      return;
    }
    if (previewGroupName !== selectedPreviewGroup.name) {
      setPreviewGroupName(selectedPreviewGroup.name);
      return;
    }
    if (!selectedPreviewGroup.protocols.includes(previewProtocol)) {
      setPreviewProtocol(selectedPreviewGroup.protocols[0]);
    }
  }, [previewGroupName, previewProtocol, selectedPreviewGroup]);

  useEffect(() => {
    if (!dialogOpen) {
      setCandidateSearch("");
      setCandidateSearchMode("contains");
      setCandidateSearchUsesGroupName(true);
      setExpandedChannels([]);
      setDraggingIndex(null);
    }
  }, [dialogOpen]);

  useEffect(() => {
    if (
      !dialogOpen ||
      candidateSearchMode !== "contains" ||
      !candidateSearchUsesGroupName
    ) {
      return;
    }
    setCandidateSearch(form.name);
  }, [
    candidateSearchMode,
    candidateSearchUsesGroupName,
    dialogOpen,
    form.name,
  ]);

  useEffect(() => {
    if (!groupedCandidates.length) {
      setExpandedChannels([]);
      return;
    }
    setExpandedChannels((current) => {
      const available = new Set(groupedCandidates.map((item) => item.key));
      const filtered = current.filter((item) => available.has(item));
      if (filtered.length) {
        return filtered;
      }
      return [groupedCandidates[0].key];
    });
  }, [groupedCandidates]);

  useEffect(() => {
    if (!groupsIsError) return;
    toast.error(
      locale === "zh-CN" ? "模型组加载失败" : "Failed to load groups",
      {
        id: "groups-load-error",
        description:
          groupsError instanceof Error
            ? groupsError.message
            : locale === "zh-CN"
              ? "无法读取模型组"
              : "Unable to read groups",
      },
    );
  }, [groupsError, groupsIsError, locale]);

  async function invalidateGroupData() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["model-groups"] }),
      queryClient.invalidateQueries({ queryKey: ["sites"] }),
      queryClient.invalidateQueries({ queryKey: ["group-candidates"] }),
      queryClient.invalidateQueries({ queryKey: ["route-preview"] }),
    ]);
  }

  function openCreate() {
    setEditingId(null);
    setForm(emptyForm);
    setCandidateSearch("");
    setCandidateSearchMode("contains");
    setCandidateSearchUsesGroupName(true);
    setDialogOpen(true);
  }

  function openCreateVariant(parent: ModelGroup) {
    setEditingId(null);
    setForm({
      ...emptyForm,
      name: `${parent.name}-`,
      protocols: [...parent.protocols],
      strategy: parent.strategy,
      route_group_id: parent.id,
      input_price_per_million: String(parent.input_price_per_million ?? 0),
      output_price_per_million: String(parent.output_price_per_million ?? 0),
      cache_read_price_per_million: String(
        parent.cache_read_price_per_million ?? 0,
      ),
      cache_write_price_per_million: String(
        parent.cache_write_price_per_million ?? 0,
      ),
      context_window:
        parent.context_window == null ? "" : String(parent.context_window),
    });
    setCandidateSearch(parent.name);
    setCandidateSearchMode("contains");
    setCandidateSearchUsesGroupName(false);
    setDialogOpen(true);
  }

  function openEdit(item: ModelGroup) {
    const hasSavedFilter = Boolean(
      item.sync_filter_mode && item.sync_filter_query.trim(),
    );
    setEditingId(item.id);
    setForm(toForm(item));
    setCandidateSearch(hasSavedFilter ? item.sync_filter_query : item.name);
    setCandidateSearchMode(
      item.sync_filter_mode === "regex" ? "regex" : "contains",
    );
    setCandidateSearchUsesGroupName(
      !hasSavedFilter && item.sync_filter_mode !== "regex",
    );
    setDialogOpen(true);
  }

  async function saveGroup(
    payload: FormState,
    groupId: string | null,
    background = false,
  ) {
    const savedGroup = await apiRequest<ModelGroup>(
      groupId ? "/admin/model-groups/" + groupId : "/admin/model-groups",
      {
        method: groupId ? "PUT" : "POST",
        body: JSON.stringify(toPayload(payload)),
      },
    );
    if (background) {
      void invalidateGroupData();
    } else {
      await invalidateGroupData();
    }
    return savedGroup;
  }

  async function saveGroupPrice(
    groupName: string,
    payload: {
      input_price_per_million: number;
      output_price_per_million: number;
      cache_read_price_per_million: number;
      cache_write_price_per_million: number;
      context_window: number | null;
    },
    background = false,
  ) {
    await apiRequest("/admin/model-prices", {
      method: "PUT",
      body: JSON.stringify({
        model_key: groupName,
        display_name: groupName,
        ...payload,
      }),
    });
    if (background) {
      void queryClient.invalidateQueries({ queryKey: ["model-groups"] });
      void queryClient.invalidateQueries({ queryKey: ["route-preview"] });
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ["model-groups"] });
    void queryClient.invalidateQueries({ queryKey: ["route-preview"] });
  }

  function parsePriceForm(payload: FormState) {
    const input = Number(payload.input_price_per_million);
    const output = Number(payload.output_price_per_million);
    const cacheRead = Number(payload.cache_read_price_per_million);
    const cacheWrite = Number(payload.cache_write_price_per_million);

    if (
      !Number.isFinite(input) ||
      input < 0 ||
      !Number.isFinite(output) ||
      output < 0 ||
      !Number.isFinite(cacheRead) ||
      cacheRead < 0 ||
      !Number.isFinite(cacheWrite) ||
      cacheWrite < 0
    ) {
      throw new Error(
        locale === "zh-CN"
          ? "价格必须是大于等于 0 的数字"
          : "Prices must be numbers greater than or equal to 0",
      );
    }

    let contextWindow: number | null = null;
    const rawContextWindow = payload.context_window.trim();
    if (rawContextWindow !== "") {
      const parsed = Number(rawContextWindow);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(
          locale === "zh-CN"
            ? "上下文窗口必须是大于等于 1 的整数"
            : "Context window must be an integer greater than or equal to 1",
        );
      }
      contextWindow = parsed;
    }

    return {
      input_price_per_million: input,
      output_price_per_million: output,
      cache_read_price_per_million: cacheRead,
      cache_write_price_per_million: cacheWrite,
      context_window: contextWindow,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.protocols.length) {
      toast.error(
        locale === "zh-CN"
          ? "至少需要选择一项协议。"
          : "At least one protocol is required.",
      );
      return;
    }
    if (invalidSelectedMemberCount > 0) {
      toast.error(
        locale === "zh-CN"
          ? "请先移除不适用于所选协议的失效节点"
          : "Please remove invalid nodes invalid for the selected protocols",
      );
      return;
    }
    setSavingGroup(true);
    try {
      const pricePayload = parsePriceForm(form);
      const savedGroup = await saveGroup(form, editingId, true);
      await saveGroupPrice(savedGroup.name, pricePayload, true);
      toast.success(
        editingId
          ? locale === "zh-CN"
            ? "模型组已更新"
            : "Group updated"
          : locale === "zh-CN"
            ? "模型组已创建"
            : "Group created",
      );
      setDialogOpen(false);
      setEditingId(null);
      setForm(emptyForm);
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN" ? "保存模型组失败" : "Failed to save group",
        ),
      );
    } finally {
      setSavingGroup(false);
    }
  }

  async function generatePiConfig() {
    if (!editingId) {
      toast.error(
        locale === "zh-CN"
          ? "请先保存模型组再生成配置"
          : "Save the group before generating config",
      );
      return;
    }
    setGeneratingPiConfig(true);
    try {
      const result = await generateGroupPiConfig(editingId);
      setForm((current) => ({ ...current, pi_config: result.config }));
      toast.success(
        locale === "zh-CN" ? "pi.dev 配置已生成" : "pi.dev config generated",
      );
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN"
            ? "生成 pi.dev 配置失败"
            : "Failed to generate pi.dev config",
        ),
      );
    } finally {
      setGeneratingPiConfig(false);
    }
  }

  async function syncPrices() {
    setSyncingPrices(true);
    try {
      await apiRequest("/admin/model-price-sync-jobs", { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: ["model-groups"] });
      void queryClient.invalidateQueries({ queryKey: ["route-preview"] });
      toast.success(
        locale === "zh-CN" ? "模型价格已同步" : "Model prices synced",
      );
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN"
            ? "同步模型价格失败"
            : "Failed to sync model prices",
        ),
      );
    } finally {
      setSyncingPrices(false);
    }
  }

  async function remove(item: ModelGroup) {
    setBusyId(item.id);
    try {
      await apiRequest<void>("/admin/model-groups/" + item.id, {
        method: "DELETE",
      });
      setDeleteTarget(null);
      await invalidateGroupData();
      toast.success(locale === "zh-CN" ? "模型组已删除" : "Group deleted");
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN" ? "删除模型组失败" : "Failed to delete group",
        ),
      );
    } finally {
      setBusyId(null);
    }
  }

  function addCandidate(candidate: ModelGroupCandidateItem) {
    const newFormItems = candidatePayloadToFormItems(candidate, channelMap);
    setForm((current) => {
      const existingKeys = new Set(current.items.map((m) => itemKey(m)));
      const toAdd = newFormItems.filter((fi) => !existingKeys.has(itemKey(fi)));
      if (!toAdd.length) return current;
      const nextItems = [...current.items, ...toAdd];
      return {
        ...current,
        items:
          current.strategy === "failover"
            ? renumberFailoverItems(nextItems)
            : nextItems,
      };
    });
  }

  function removeFoldedMember(foldKey: string) {
    setForm((current) => {
      const toRemove = new Set<string>();
      for (const item of current.items) {
        const protocolConfigId = protocolConfigIdFromChannelId(item.channel_id);
        if (
          modelFoldKey(
            protocolConfigId,
            item.credential_id,
            item.model_name,
          ) === foldKey
        ) {
          toRemove.add(itemKey(item));
        }
      }
      return {
        ...current,
        items: current.items.filter((item) => !toRemove.has(itemKey(item))),
      };
    });
  }

  function toggleFoldedMember(foldKey: string, enabled: boolean) {
    setForm((current) => ({
      ...current,
      items: current.items.map((item) => {
        const protocolConfigId = protocolConfigIdFromChannelId(item.channel_id);
        if (
          modelFoldKey(
            protocolConfigId,
            item.credential_id,
            item.model_name,
          ) === foldKey
        ) {
          return { ...item, enabled };
        }
        return item;
      }),
    }));
  }

  function moveFoldedMember(fromIndex: number, toIndex: number) {
    setForm((current) => {
      const orderMap = new Map<string, number>();
      const memberMap = new Map<string, FormItem[]>();
      for (const item of current.items) {
        const protocolConfigId = protocolConfigIdFromChannelId(item.channel_id);
        const key = modelFoldKey(
          protocolConfigId,
          item.credential_id,
          item.model_name,
        );
        if (!memberMap.has(key)) {
          orderMap.set(key, orderMap.size);
          memberMap.set(key, []);
        }
        memberMap.get(key)!.push(item);
      }
      const orderedKeys = Array.from(orderMap.entries())
        .sort((a, b) => a[1] - b[1])
        .map(([k]) => k);
      const nextKeys = moveItems(orderedKeys, fromIndex, toIndex);
      if (nextKeys === orderedKeys) return current;
      const nextItems = nextKeys.flatMap((k) => memberMap.get(k) ?? []);
      if (current.strategy === "failover") {
        const priorityByKey = new Map(nextKeys.map((k, i) => [k, i]));
        for (const item of nextItems) {
          const key = modelFoldKey(
            protocolConfigIdFromChannelId(item.channel_id),
            item.credential_id,
            item.model_name,
          );
          item.priority = priorityByKey.get(key) ?? item.priority;
        }
      }
      return { ...current, items: nextItems };
    });
  }

  function buildMemberModelTestForm(
    member: FoldedMember,
  ): ChannelFormState | null {
    const sourceItem =
      member.subItems.find((item) => item.enabled && item.protocol) ??
      member.subItems.find((item) => item.protocol) ??
      member.subItems[0];
    if (!sourceItem) return null;

    const protocolConfigId = protocolConfigIdFromChannelId(
      sourceItem.channel_id,
    );
    for (const site of sites ?? []) {
      const protocolConfig = site.protocols.find(
        (item) => item.id === protocolConfigId,
      );
      if (!protocolConfig) continue;

      const credential = site.credentials.find(
        (item) => item.id === sourceItem.credential_id,
      );
      const baseUrl =
        site.base_urls.find((item) => item.id === protocolConfig.base_url_id) ??
        site.base_urls.find((item) => item.enabled && item.url.trim()) ??
        site.base_urls[0];
      const protocols = member.protocols.length
        ? member.protocols
        : sourceItem.protocol
          ? [sourceItem.protocol]
          : [];
      if (!credential || !baseUrl || !protocols.length) return null;

      return {
        name: site.name,
        base_urls: site.base_urls.map((item) => ({ ...item })),
        credentials: [credential],
        protocolConfigs: [
          {
            id: protocolConfig.id,
            name: protocolConfig.name,
            enabled: protocolConfig.enabled,
            headers: Object.entries(protocolConfig.headers).map(
              ([key, value]) => ({ key, value }),
            ),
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
            router_error_policy_config:
              protocolConfig.router_error_policy_config,
            manual_model_name: "",
            base_url_id: baseUrl.id,
            credential_id: credential.id,
            models: [
              {
                id: null,
                protocols,
                protocolIds: {},
                credential_id: credential.id,
                model_name: sourceItem.model_name,
                enabled: sourceItem.enabled,
              },
            ],
            expanded: true,
          },
        ],
      };
    }

    return null;
  }

  function openMemberModelTest(member: FoldedMember) {
    const nextForm = buildMemberModelTestForm(member);
    const model = nextForm?.protocolConfigs[0]?.models[0];
    const protocols = modelSupportedProtocols(model);
    if (!nextForm || !protocols.length) {
      toast.error(
        locale === "zh-CN"
          ? "测试参数不完整"
          : "Test parameters are incomplete",
      );
      return;
    }

    setModelTestForm(nextForm);
    setModelTestTarget({ protocolConfigIndex: 0, modelIndex: 0 });
    setModelTestProtocol(protocols[0]);
    setModelTestPromptMode("0");
    setModelTestPrompt(modelTestPrompts[0]?.prompt ?? "");
    setModelTestResult(null);
  }

  function closeModelTest() {
    if (testingModel) return;
    setModelTestForm(null);
    setModelTestTarget(null);
    setModelTestProtocol(null);
    setModelTestResult(null);
  }

  function changeModelTestPromptMode(value: string) {
    setModelTestPromptMode(value);
    if (value === "custom") return;

    const prompt = modelTestPrompts[Number(value)]?.prompt;
    if (prompt) {
      setModelTestPrompt(prompt);
    }
  }

  function buildModelTestPayload(): SiteModelTestPayload | null {
    if (!modelTestForm || !modelTestTarget) return null;

    const protocolConfig =
      modelTestForm.protocolConfigs[modelTestTarget.protocolConfigIndex];
    const model = protocolConfig?.models[modelTestTarget.modelIndex];
    const credentialIndex = model
      ? modelTestForm.credentials.findIndex(
          (item) => item.id === model.credential_id,
        )
      : -1;
    const credential =
      credentialIndex >= 0 ? modelTestForm.credentials[credentialIndex] : null;
    const activeBaseUrl = protocolConfig
      ? activeBaseUrlValue(modelTestForm, protocolConfig).trim()
      : "";
    const prompt = modelTestPrompt.trim();
    if (!protocolConfig || !model || !credential || !activeBaseUrl || !prompt) {
      return null;
    }

    const testProtocol = selectedModelTestProtocol(
      modelSupportedProtocols(model),
      modelTestProtocol,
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

  async function runModelTest() {
    const payload = buildModelTestPayload();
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

  async function updateGroupPartial(
    group: ModelGroup,
    updates: Partial<FormState>,
  ) {
    setBusyId(group.id);
    try {
      await saveGroup({ ...toForm(group), ...updates }, group.id);
      return true;
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN" ? "更新模型组失败" : "Failed to update group",
        ),
      );
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function reorderGroupMembers(
    group: GroupRow,
    fromIndex: number,
    toIndex: number,
  ) {
    if (
      (group.is_route_group && !group.items.length) ||
      fromIndex === toIndex ||
      busyId === group.id
    ) {
      return;
    }
    const nextMembers = moveItems(group.display_members, fromIndex, toIndex);
    if (nextMembers === group.display_members) {
      return;
    }
    const nextItems = nextMembers.flatMap((member, memberIndex) =>
      member.items.map((item) => ({
        channel_id: item.channel_id,
        channel_name: item.channel_name,
        protocol: item.protocol,
        credential_id: item.credential_id,
        credential_name: item.credential_name,
        credential_number: item.credential_number,
        model_name: item.model_name,
        enabled: item.enabled,
        priority: memberIndex,
        weight: item.weight,
      })),
    );
    await updateGroupPartial(group, { items: nextItems });
  }

  async function changeStrategy(group: GroupRow, strategy: RoutingStrategy) {
    if (
      (group.is_route_group && !group.items.length) ||
      busyId === group.id ||
      group.strategy === strategy
    ) {
      return;
    }
    const updated = await updateGroupPartial(group, { strategy });
    if (updated) {
      toast.success(locale === "zh-CN" ? "策略已更新" : "Strategy updated");
    }
  }

  async function toggleGroupEnabled(group: GroupRow, enabled: boolean) {
    if (
      !group.items.length ||
      busyId === group.id ||
      isGroupEnabled(group) === enabled
    ) {
      return;
    }
    const nextItems = toForm(group).items.map((item) => ({ ...item, enabled }));
    const updated = await updateGroupPartial(group, { items: nextItems });
    if (updated) {
      toast.success(
        enabled
          ? locale === "zh-CN"
            ? "模型组已启动"
            : "Group enabled"
          : locale === "zh-CN"
            ? "模型组已停止"
            : "Group disabled",
      );
    }
  }

  async function removeGroupMember(group: GroupRow, memberKey: string) {
    if ((group.is_route_group && !group.items.length) || busyId === group.id) {
      return;
    }
    const member = group.display_members.find((item) => item.key === memberKey);
    if (!member) {
      return;
    }
    const removedKeys = new Set(member.items.map((item) => itemKey(item)));
    const nextItems = toForm(group).items.filter(
      (item) => !removedKeys.has(itemKey(item)),
    );
    const updated = await updateGroupPartial(group, { items: nextItems });
    if (updated) {
      toast.success(locale === "zh-CN" ? "成员已删除" : "Member removed");
    }
  }

  function toggleChannel(channelId: string) {
    setExpandedChannels((current) =>
      current.includes(channelId)
        ? current.filter((item) => item !== channelId)
        : [...current, channelId],
    );
  }

  function addMatchedItems() {
    if (!filteredCandidates.length && !candidateSearch.trim()) {
      return;
    }
    setForm((current) => {
      const existing = new Set(current.items.map((item) => itemKey(item)));
      const additions = filteredCandidates.flatMap((candidate) =>
        candidatePayloadToFormItems(candidate, channelMap).filter(
          (fi) => !existing.has(itemKey(fi)),
        ),
      );
      const nextItems = additions.length
        ? [...current.items, ...additions]
        : current.items;
      return {
        ...current,
        sync_filter_mode: candidateSearch.trim() ? candidateSearchMode : "",
        sync_filter_query: candidateSearch.trim(),
        items:
          current.strategy === "failover"
            ? renumberFailoverItems(nextItems)
            : nextItems,
      };
    });
  }

  async function applySavedFilter() {
    if (!form.sync_filter_mode || !form.sync_filter_query.trim()) {
      return;
    }
    const regex =
      form.sync_filter_mode === "regex"
        ? compileCandidateRegex(form.sync_filter_query)
        : null;
    if (form.sync_filter_mode === "regex" && !regex) {
      toast.error(
        locale === "zh-CN" ? "保存的正则表达式无效" : "Saved regex is invalid",
      );
      return;
    }
    try {
      const response = await apiRequest<ModelGroupCandidatesResponse>(
        "/admin/model-group-candidates",
        {
          method: "POST",
          body: JSON.stringify({
            protocols: form.protocols,
            exclude_items: [],
          } satisfies ModelGroupCandidatesPayload),
        },
      );
      const previous = new Map(form.items.map((item) => [itemKey(item), item]));
      const matchedFormItems: FormItem[] = [];
      const seenKeys = new Set<string>();
      for (const candidate of response.candidates) {
        if (
          !matchesCandidateSearch(
            candidate,
            form.sync_filter_mode as CandidateSearchMode,
            form.sync_filter_query,
            channelMap,
            locale,
          )
        ) {
          continue;
        }
        const expanded = candidatePayloadToFormItems(candidate, channelMap);
        for (const fi of expanded) {
          const k = itemKey(fi);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          const old = previous.get(k);
          matchedFormItems.push(old ? { ...old } : fi);
        }
      }
      const existingKeys = new Set(
        form.items.map((item) => itemKey(item)).filter((k) => seenKeys.has(k)),
      );
      const existingItems = matchedFormItems.filter((fi) =>
        existingKeys.has(itemKey(fi)),
      );
      const newItems = matchedFormItems.filter(
        (fi) => !existingKeys.has(itemKey(fi)),
      );
      const nextItems = [...existingItems, ...newItems];
      setForm((current) => ({
        ...current,
        items:
          current.strategy === "failover"
            ? renumberFailoverItems(nextItems)
            : nextItems,
      }));
      toast.success(
        locale === "zh-CN"
          ? `已按规则更新 ${nextItems.length} 个模型，保存后生效`
          : `Updated ${nextItems.length} models by rule. Save to apply`,
      );
    } catch (e) {
      toast.error(
        apiErrorMessage(
          e,
          locale === "zh-CN" ? "按规则更新失败" : "Failed to update by rule",
        ),
      );
    }
  }

  function clearSavedFilter() {
    setForm((current) => ({
      ...current,
      sync_filter_mode: "",
      sync_filter_query: "",
    }));
  }

  function changeCandidateSearchMode(mode: CandidateSearchMode) {
    setCandidateSearchMode(mode);
    if (mode === "contains") {
      setCandidateSearch(form.name);
      setCandidateSearchUsesGroupName(true);
      return;
    }
    setCandidateSearchUsesGroupName(false);
  }

  function changeCandidateSearch(value: string) {
    setCandidateSearch(value);
    setCandidateSearchUsesGroupName(false);
  }

  function toggleProtocol(protocol: ProtocolKind) {
    setForm((current) => ({
      ...current,
      protocols: current.protocols.includes(protocol)
        ? current.protocols.filter((item) => item !== protocol)
        : [...current.protocols, protocol],
    }));
  }

  function changeRouteTarget(routeGroupId: string) {
    setForm((current) => ({
      ...current,
      route_group_id: routeGroupId,
      sync_filter_mode: routeGroupId ? "" : current.sync_filter_mode,
      sync_filter_query: routeGroupId ? "" : current.sync_filter_query,
    }));
    setExpandedChannels([]);
  }

  function syncMembersFromRouteTarget() {
    // Nested variants inherit from the nearest ancestor that owns members.
    const seen = new Set<string>();
    let target = groupById.get(form.route_group_id);
    while (target && !seen.has(target.id)) {
      seen.add(target.id);
      if (target.items.length > 0) break;
      const parentId = (target.route_group_id ?? "").trim();
      target = parentId ? groupById.get(parentId) : undefined;
    }
    if (!target || target.items.length === 0) return;
    const parentItems = toForm(target).items;
    setForm((current) => {
      if (current.items.length === 0) {
        return {
          ...current,
          items:
            current.strategy === "failover"
              ? renumberFailoverItems(parentItems)
              : parentItems,
        };
      }
      const existing = new Set(current.items.map((item) => itemKey(item)));
      const additions = parentItems.filter(
        (item) => !existing.has(itemKey(item)),
      );
      const nextItems = [...current.items, ...additions];
      return {
        ...current,
        items:
          current.strategy === "failover"
            ? renumberFailoverItems(nextItems)
            : nextItems,
      };
    });
  }

  function changeRouteMemberMode(mode: "inherit" | "custom") {
    if (mode === "inherit") {
      setForm((current) => ({ ...current, items: [] }));
      return;
    }
    syncMembersFromRouteTarget();
  }

  function setAllMembersEnabled(enabled: boolean) {
    setForm((current) => ({
      ...current,
      items: current.items.map((item) => ({ ...item, enabled })),
    }));
  }

  function removeInvalidItems() {
    const invalidKeys = new Set(
      foldedMembers.filter((m) => m.invalid).map((m) => m.key),
    );
    setForm((current) => ({
      ...current,
      items: current.items.filter((item) => {
        const protocolConfigId = protocolConfigIdFromChannelId(item.channel_id);
        const key = modelFoldKey(
          protocolConfigId,
          item.credential_id,
          item.model_name,
        );
        return !invalidKeys.has(key);
      }),
    }));
  }

  function resetFilters() {
    setSelectedModelPrefix("all");
    setSearch("");
    setProtocolFilter("all");
    setStrategyFilter("all");
    setSortBy("name-asc");
  }

  const syncPricesLabel = syncingPrices
    ? locale === "zh-CN"
      ? "同步中..."
      : "Syncing..."
    : locale === "zh-CN"
      ? "同步价格"
      : "Sync prices";
  const createGroupLabel =
    locale === "zh-CN" ? "新增模型组" : "New model group";

  return (
    <>
      <DashboardHeaderActions>
        <div className="flex items-center justify-end gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={syncPricesLabel}
                onClick={() => void syncPrices()}
                disabled={syncingPrices}
              >
                <RefreshCcw
                  data-icon="inline-start"
                  className={syncingPrices ? "animate-spin" : ""}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              {syncPricesLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                aria-label={createGroupLabel}
                onClick={openCreate}
              >
                <Plus />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              {createGroupLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </DashboardHeaderActions>

      <section className="flex flex-col gap-4">
        <GroupsOverview
          locale={locale}
          hasModelPrefixOptions={hasModelPrefixOptions}
          modelPrefixOptions={modelPrefixOptions}
          effectiveSelectedModelPrefix={effectiveSelectedModelPrefix}
          setSelectedModelPrefix={setSelectedModelPrefix}
          isLoading={isLoading}
          groupsIsError={groupsIsError}
          allGroups={groupRows}
          visibleGroups={visibleGroups}
          busyId={busyId}
          cardDragging={cardDragging}
          setCardDragging={setCardDragging}
          search={search}
          protocolFilter={protocolFilter}
          strategyFilter={strategyFilter}
          sortBy={sortBy}
          activeFilterCount={activeFilterCount}
          setSearch={setSearch}
          setProtocolFilter={setProtocolFilter}
          setStrategyFilter={setStrategyFilter}
          setSortBy={setSortBy}
          resetFilters={resetFilters}
          previewGroups={previewGroups}
          selectedPreviewGroup={selectedPreviewGroup}
          previewGroupName={previewGroupName}
          setPreviewGroupName={setPreviewGroupName}
          previewProtocol={previewProtocol}
          setPreviewProtocol={setPreviewProtocol}
          routePreview={routePreview}
          routePreviewIsFetching={routePreviewIsFetching}
          routePreviewError={routePreviewError}
          refetchRoutePreview={refetchRoutePreview}
          openEdit={openEdit}
          openCreateVariant={openCreateVariant}
          changeStrategy={changeStrategy}
          reorderGroupMembers={reorderGroupMembers}
          removeGroupMember={removeGroupMember}
          toggleGroupEnabled={toggleGroupEnabled}
          setDeleteTarget={setDeleteTarget}
        />

        {dialogOpen ? (
          <GroupEditorDialog
            dialogOpen={dialogOpen}
            setDialogOpen={setDialogOpen}
            editingId={editingId}
            locale={locale}
            submit={submit}
            saving={savingGroup}
            form={form}
            setForm={setForm}
            toggleProtocol={toggleProtocol}
            routeTargetOptions={routeTargetOptions}
            routeTargetSourceName={routeTargetSource.name}
            routeTargetSourceItems={routeTargetSource.items}
            changeRouteTarget={changeRouteTarget}
            changeRouteMemberMode={changeRouteMemberMode}
            syncMembersFromRouteTarget={syncMembersFromRouteTarget}
            candidateSearchMode={candidateSearchMode}
            changeCandidateSearchMode={changeCandidateSearchMode}
            candidateSearch={candidateSearch}
            changeCandidateSearch={changeCandidateSearch}
            addMatchedItems={addMatchedItems}
            candidateRegexInvalid={candidateRegexInvalid}
            filteredCandidates={filteredCandidates}
            refetchCandidates={refetchCandidates}
            isFetchingCandidates={isFetchingCandidates}
            applySavedFilter={applySavedFilter}
            clearSavedFilter={clearSavedFilter}
            groupedCandidates={groupedCandidates}
            expandedChannels={expandedChannels}
            toggleChannel={toggleChannel}
            foldedMembers={foldedMembers}
            addCandidate={addCandidate}
            sitesIsError={sitesIsError}
            candidateIsError={candidateIsError}
            candidateListError={candidateListError}
            invalidSelectedMemberCount={invalidSelectedMemberCount}
            removeInvalidItems={removeInvalidItems}
            setAllMembersEnabled={setAllMembersEnabled}
            showEnabledOnly={showEnabledOnly}
            setShowEnabledOnly={setShowEnabledOnly}
            visibleFoldedMembers={visibleFoldedMembers}
            draggingIndex={draggingIndex}
            testingModel={testingModel}
            toggleFoldedMember={toggleFoldedMember}
            removeFoldedMember={removeFoldedMember}
            setDraggingIndex={setDraggingIndex}
            moveFoldedMember={moveFoldedMember}
            onOpenModelTest={openMemberModelTest}
            onGeneratePiConfig={() => void generatePiConfig()}
            generatingPiConfig={generatingPiConfig}
          />
        ) : null}

        {modelTestTarget && modelTestForm ? (
          <ModelTestDialog
            target={modelTestTarget}
            form={modelTestForm}
            locale={locale}
            modelTestPrompts={modelTestPrompts}
            modelTestPromptMode={modelTestPromptMode}
            modelTestPrompt={modelTestPrompt}
            modelTestProtocol={modelTestProtocol}
            modelTestResult={modelTestResult}
            testingModel={testingModel}
            onClose={closeModelTest}
            onPromptModeChange={changeModelTestPromptMode}
            onPromptChange={setModelTestPrompt}
            onProtocolChange={setModelTestProtocol}
            onRun={() => void runModelTest()}
          />
        ) : null}

        {deleteTarget ? (
          <DeleteGroupDialog
            deleteTarget={deleteTarget}
            locale={locale}
            busyId={busyId}
            setDeleteTarget={setDeleteTarget}
            remove={remove}
          />
        ) : null}
      </section>
    </>
  );
}
