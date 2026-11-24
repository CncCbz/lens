import { getStoredToken } from "@/lib/auth";

export type ProtocolKind =
  | "openai_chat"
  | "openai_responses"
  | "openai_embedding"
  | "openai_image"
  | "rerank"
  | "anthropic"
  | "gemini"
  | "mistral_conversations"
  | "azure_openai_responses"
  | "openai_codex_responses"
  | "google_vertex"
  | "bedrock_converse_stream"
  | "pi_messages"
  | "openrouter_images"
  | "typesafe_system_one"
  | "cloudflare_workers_ai_system_one"
  | "llama_cpp_classify"
  | "openai_decisions";

export type ChannelProxyMode = "inherit" | "direct" | "custom";

let supportedConversions: Partial<Record<ProtocolKind, ProtocolKind[]>> = {};

export function hydrateProtocolConversions(
  matrix: Record<string, string[]> | undefined,
): void {
  if (!matrix) {
    console.warn(
      "Protocol conversion matrix not provided. UI filtering may be incorrect.",
    );
    return;
  }
  const next: Partial<Record<ProtocolKind, ProtocolKind[]>> = {};
  for (const [channel, targets] of Object.entries(matrix)) {
    const reachable = targets.filter(
      (t): t is ProtocolKind => t !== channel,
    ) as ProtocolKind[];
    if (reachable.length > 0) {
      next[channel as ProtocolKind] = reachable;
    }
  }
  supportedConversions = next;
}

export function canReachProtocol(
  channelProtocol: ProtocolKind,
  groupProtocol: ProtocolKind,
): boolean {
  if (channelProtocol === groupProtocol) return true;
  return (
    supportedConversions[channelProtocol]?.includes(groupProtocol) ?? false
  );
}

export function isItemValidForProtocols(
  itemProtocol: ProtocolKind,
  selectedProtocols: ProtocolKind[],
): boolean {
  return selectedProtocols.some((p) => canReachProtocol(itemProtocol, p));
}

export type RoutingStrategy = "round_robin" | "failover" | "priority_weighted";
export type ModelGroupSyncFilterMode = "" | "contains" | "regex";

export type MatchOp = "is" | "is_not";

export type MatchCondition =
  | { all: MatchCondition[] }
  | { any: MatchCondition[] }
  | { path: string; op: MatchOp; value: unknown };

export type MatchAction = {
  path: string;
  op?: "set" | "remove";
  value?: unknown;
};

export type MatchOverrideRule = {
  if: MatchCondition;
  then: MatchAction[];
};

export type ModelGroupItem = {
  channel_id: string;
  channel_name: string;
  protocol?: ProtocolKind | null;
  credential_id: string;
  credential_name: string;
  credential_number: number;
  model_name: string;
  enabled: boolean;
  priority: number;
  weight: number;
};

export type ModelGroup = {
  id: string;
  name: string;
  protocols: ProtocolKind[];
  strategy: RoutingStrategy;
  route_group_id?: string;
  route_group_name?: string;
  match_overrides?: MatchOverrideRule[];
  sync_filter_mode: ModelGroupSyncFilterMode;
  sync_filter_query: string;
  input_price_per_million: number;
  output_price_per_million: number;
  cache_read_price_per_million: number;
  cache_write_price_per_million: number;
  context_window?: number | null;
  pi_config: string;
  items: ModelGroupItem[];
  allowed_key_ids?: string[];
  restrict_keys?: boolean;
  multimodal: ModelGroupMultimodalMode;
  multimodal_resolved: Record<string, boolean>;
  multimodal_overrides: Record<string, boolean>;
  multimodal_effective?: ModelGroupMultimodalMode | null;
  multimodal_effective_overrides?: Record<string, boolean> | null;
  multimodal_inherited_from?: string;
  effective_modalities: string[];
};

export type ModelGroupMultimodalMode = "auto" | "manual" | "on" | "off";

export type MultimodalRelayGroupStatus = {
  group_id: string;
  name: string;
  route_group_id: string;
  multimodal: ModelGroupMultimodalMode;
  multimodal_overrides: Record<string, boolean>;
  multimodal_effective?: ModelGroupMultimodalMode | null;
  multimodal_effective_overrides?: Record<string, boolean> | null;
  multimodal_inherited_from?: string;
  effective_modalities: string[];
  supports_image: boolean;
  supports_audio: boolean;
  effective_supports_image: boolean;
  effective_supports_audio: boolean;
  modalities: string[];
  items: ModelGroupItem[];
};

export type MultimodalRelayConfig = {
  enabled: boolean;
  image_group_id: string;
  audio_group_id: string;
  image_group_name: string;
  audio_group_name: string;
  image_group_valid: boolean;
  audio_group_valid: boolean;
  groups: MultimodalRelayGroupStatus[];
};

export type MultimodalRelayUpdate = {
  enabled: boolean;
  image_group_id: string;
  audio_group_id: string;
  group_multimodal?: Record<string, ModelGroupMultimodalMode>;
  group_multimodal_overrides?: Record<string, Record<string, boolean>>;
};

export type ModelGroupItemPayload = {
  channel_id: string;
  credential_id: string;
  model_name: string;
  enabled: boolean;
  priority: number;
  weight: number;
};

export type ModelGroupPayload = {
  name: string;
  protocols: ProtocolKind[];
  strategy: RoutingStrategy;
  route_group_id?: string;
  match_overrides?: MatchOverrideRule[];
  pi_config?: string;
  sync_filter_mode: ModelGroupSyncFilterMode;
  sync_filter_query: string;
  multimodal?: ModelGroupMultimodalMode;
  multimodal_overrides?: Record<string, boolean>;
  items: ModelGroupItemPayload[];
  allowed_key_ids?: string[];
  restrict_keys?: boolean;
};

export type PiConfigGenerateResponse = {
  config: string;
  matched_by_channel: number;
  matched_by_model: number;
};

export type PiConfigExportResponse = {
  type: string;
  models: Array<Record<string, unknown>>;
};

export async function generateGroupPiConfig(groupId: string) {
  return apiRequest<PiConfigGenerateResponse>(
    `/admin/model-groups/${encodeURIComponent(groupId)}/pi-config`,
    { method: "GET" },
  );
}

export async function exportModelsConfig(type = "pi") {
  return apiRequest<PiConfigExportResponse>(
    `/admin/models/config?type=${encodeURIComponent(type)}`,
    { method: "GET" },
  );
}

export type RoutePreviewRole = "primary" | "fallback" | "skipped";

export type RoutePreviewTarget = {
  role: RoutePreviewRole;
  state: string;
  channel_id: string;
  channel_name: string;
  protocol: ProtocolKind;
  credential_id?: string | null;
  credential_name: string;
  model_name?: string | null;
  priority?: number;
  weight?: number;
  available: boolean;
  reason: string;
  cooldown_remaining_seconds: number;
  native_protocol: boolean;
};

export type RoutePreviewResponse = {
  success: boolean;
  protocol: ProtocolKind;
  requested_group_name: string;
  resolved_group_name?: string | null;
  strategy?: RoutingStrategy | null;
  error_message: string;
  targets: RoutePreviewTarget[];
};

export type ModelGroupCandidateItem = {
  site_id: string;
  channel_id: string;
  channel_name: string;
  protocol: ProtocolKind;
  credential_id: string;
  credential_name: string;
  credential_number: number;
  base_url: string;
  model_name: string;
  protocol_config_id: string;
  protocols: ProtocolKind[];
  protocol_channels: Partial<Record<ProtocolKind, string>>;
  items: ModelGroupItemPayload[];
};

export type SiteBaseUrl = {
  id: string;
  url: string;
  name: string;
  enabled: boolean;
  sort_order: number;
  supported_protocols: ProtocolKind[];
};

export type SiteBaseUrlInput = {
  id?: string | null;
  url: string;
  name: string;
  enabled: boolean;
  supported_protocols: ProtocolKind[];
};

export type SiteCredential = {
  id: string;
  name: string;
  api_key: string;
  enabled: boolean;
  cost_multiplier: number;
  sort_order: number;
  base_url_id: string;
  balance_script_id: string;
  balance_params: Record<string, string>;
};

export type SiteCredentialInput = {
  id?: string | null;
  name: string;
  api_key: string;
  enabled: boolean;
  cost_multiplier: number;
  base_url_id: string;
  balance_script_id?: string;
  balance_params?: Record<string, string>;
};

export type BalanceScriptParameter = {
  key: string;
  label: string;
};

export type BalanceScript = {
  id: string;
  name: string;
  code: string;
  timeout_seconds: number;
  parameters: BalanceScriptParameter[];
};

export type CredentialBalance = {
  credential_id: string;
  total: string;
  balance: string;
  currency: string;
  status: string;
  error_message: string;
  checked_at?: string | null;
};

export type SiteModel = {
  id: string;
  protocol?: ProtocolKind | null;
  credential_id: string;
  credential_name: string;
  model_name: string;
  enabled: boolean;
  sort_order: number;
};

export type SiteModelInput = {
  id?: string | null;
  protocol: ProtocolKind;
  credential_id: string;
  model_name: string;
  enabled: boolean;
};

export type SiteProtocolConfigBase = {
  id: string;
  name: string;
  protocols: ProtocolKind[];
  enabled: boolean;
  headers: Record<string, string>;
  proxy_mode: ChannelProxyMode;
  channel_proxy: string;
  concurrency_limit: number;
  rpm_limit: number;
  token_limit: number;
  cost_limit_usd: number;
  first_token_timeout_seconds: number;
  stream_idle_timeout_seconds: number;
  spent_tokens: number;
  spent_cost_usd: number;
  param_override: string;
  match_regex: string;
  router_error_policy_config: string;
  base_url_id: string;
  credential_id: string;
};

export type SiteProtocolConfig = SiteProtocolConfigBase & {
  models: SiteModel[];
};

export type SiteProtocolConfigInput = {
  id?: string | null;
  name: string;
  protocols: ProtocolKind[];
  enabled: boolean;
  headers: Record<string, string>;
  proxy_mode: ChannelProxyMode;
  channel_proxy: string;
  concurrency_limit: number;
  rpm_limit: number;
  token_limit: number;
  cost_limit_usd: number;
  first_token_timeout_seconds: number;
  stream_idle_timeout_seconds: number;
  param_override: string;
  match_regex: string;
  router_error_policy_config: string;
  base_url_id: string;
  credential_id: string;
  models: SiteModelInput[];
};

export type Site = {
  id: string;
  name: string;
  base_urls: SiteBaseUrl[];
  credentials: SiteCredential[];
  protocols: SiteProtocolConfig[];
};

export type SiteProtocolConfigSummary = SiteProtocolConfigBase & {
  model_count: number;
  enabled_model_count: number;
  model_names: string[];
};

// List rows carry combo and model counts instead of every model row; the editor
// fetches one site in full from `/admin/sites/{id}`.
export type SiteSummary = {
  id: string;
  name: string;
  base_urls: SiteBaseUrl[];
  credentials: SiteCredential[];
  protocols: SiteProtocolConfigSummary[];
};

export type SiteRuntimeSummary = {
  site_id: string;
  site_name: string;
  recent_request_count: number;
  latest_request_at?: string | null;
  latest_success?: boolean | null;
  latest_status_code?: number | null;
  latest_error_message?: string | null;
  latest_channel_id?: string | null;
  latest_channel_name?: string | null;
  channel_summaries: SiteChannelRuntimeSummary[];
};

export type SiteChannelRuntimeSummary = {
  channel_id: string;
  health_buckets: SiteChannelHealthBucket[];
};

export type SiteChannelHealthBucket = {
  started_at: string;
  ended_at: string;
  success_count: number;
  total_count: number;
};

export type SitePayload = {
  name: string;
  base_urls: SiteBaseUrlInput[];
  credentials: SiteCredentialInput[];
  protocols: SiteProtocolConfigInput[];
};

export type SiteBatchImportBaseUrlInput = {
  ref?: string;
  url: string;
  name?: string;
  enabled?: boolean;
};

export type SiteBatchImportCredentialInput = {
  ref?: string;
  name?: string;
  api_key: string;
  enabled?: boolean;
  cost_multiplier?: number;
};

export type SiteBatchImportModelInput = {
  model_name: string;
  credential_ref?: string;
  enabled?: boolean;
};

export type SiteBatchImportProtocolInput = {
  protocol: ProtocolKind;
  enabled?: boolean;
  headers?: Record<string, string>;
  proxy_mode?: ChannelProxyMode;
  channel_proxy?: string;
  concurrency_limit?: number;
  rpm_limit?: number;
  token_limit?: number;
  cost_limit_usd?: number;
  first_token_timeout_seconds?: number;
  stream_idle_timeout_seconds?: number;
  param_override?: string;
  match_regex?: string;
  router_error_policy_config?: string;
  base_url_ref?: string;
  credential_ref?: string;
  models?: SiteBatchImportModelInput[];
};

export type SiteBatchImportItem = {
  name: string;
  base_urls: SiteBatchImportBaseUrlInput[];
  credentials: SiteBatchImportCredentialInput[];
  protocols: SiteBatchImportProtocolInput[];
};

export type SiteBatchImportPayload = {
  sites: SiteBatchImportItem[];
};

export type SiteBatchImportSkipped = {
  index: number;
  name: string;
  reason: string;
};

export type SiteBatchImportError = {
  index: number;
  field: string;
  message: string;
};

export type SiteBatchImportResult = {
  committed: boolean;
  created_count: number;
  skipped_count: number;
  error_count: number;
  created: SiteSummary[];
  skipped: SiteBatchImportSkipped[];
  errors: SiteBatchImportError[];
};

export type SiteModelFetchPayload = {
  protocol?: ProtocolKind;
  base_url: string;
  headers: Record<string, string>;
  proxy_mode: ChannelProxyMode;
  channel_proxy: string;
  match_regex: string;
  credentials: SiteCredentialInput[];
  credential_id: string;
};

export type SiteModelFetchItem = {
  credential_id: string;
  credential_name: string;
  model_name: string;
};

export type SiteModelTestPayload = {
  protocol: ProtocolKind;
  base_url: string;
  headers: Record<string, string>;
  proxy_mode: ChannelProxyMode;
  channel_proxy: string;
  param_override: string;
  credential: {
    id: string;
    name: string;
    api_key: string;
  };
  model_name: string;
  prompt: string;
};

export type SiteModelTestResult = {
  success: boolean;
  status_code?: number | null;
  latency_ms: number;
  model_name: string;
  credential_id: string;
  output_text: string;
  error_message: string;
  upstream_headers?: Record<string, string>;
  upstream_response_headers?: Record<string, string>;
  request_content?: string | null;
  response_content?: string | null;
};

export type ModelVerificationTarget = {
  site_id: string;
  protocol_config_id: string;
  credential_id: string;
  model_name: string;
};

export type ModelVerificationPayload = {
  target: ModelVerificationTarget;
  count: number;
  strict: boolean;
  reasoning_effort: string;
  expected_model: string;
};

export type ModelVerificationSample = {
  state: string;
  count: number;
  expected_count: number;
  first_byte_ms?: number | null;
  response_model?: string | null;
  error?: string | null;
};

export type ModelVerificationCandidate = {
  model: string;
  display_name: string;
  family: string;
  family_name: string;
  score: number;
  probability?: number | null;
};

export type ModelVerificationResult = {
  id: string;
  site_id: string;
  site_name: string;
  protocol_config_id: string;
  credential_id: string;
  model_name: string;
  channel_id: string;
  channel_name: string;
  protocol: string;
  reasoning_effort: string;
  trigger: string;
  challenge_count: number;
  decision: string;
  prediction: string;
  prediction_name: string;
  family_prediction: string;
  family_prediction_name: string;
  ranking_score?: number | null;
  probability?: number | null;
  probability_status: string;
  used_outputs: number;
  model_like?: boolean | null;
  expected_model: string;
  expected_probability?: number | null;
  matches_expected?: boolean | null;
  error_message: string;
  results: ModelVerificationCandidate[];
  samples: ModelVerificationSample[];
  detector_built_at: string;
  request_id: string;
  duration_ms: number;
  created_at: string;
};

export type ModelVerificationLatest = {
  model_name: string;
  expected_model?: string;
  protocol_config_id: string;
  credential_id: string;
  channel_id: string;
  trigger: string;
  decision: string;
  prediction: string;
  prediction_name: string;
  probability?: number | null;
  /** The claimed model's own probability, not the winner's. */
  expected_probability?: number | null;
  matches_expected?: boolean | null;
  error_message: string;
  created_at: string;
};

export type ModelVerificationPage = {
  items: ModelVerificationResult[];
  total: number;
  limit: number;
  offset: number;
};

export type ModelVerificationRun = {
  run_id: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  result?: ModelVerificationResult | null;
  error: string;
};

export async function startModelVerification(
  payload: ModelVerificationPayload,
): Promise<ModelVerificationRun> {
  const response = await apiFetch("/admin/model-verifications", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return (await response.json()) as ModelVerificationRun;
}

export async function getModelVerificationRun(
  runId: string,
): Promise<ModelVerificationRun> {
  const response = await apiFetch(
    `/admin/model-verifications/runs/${encodeURIComponent(runId)}`,
  );
  return (await response.json()) as ModelVerificationRun;
}

export async function listModelVerifications(
  params: {
    site_id?: string;
    model_name?: string;
    decision?: string;
    trigger?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<ModelVerificationPage> {
  const search = new URLSearchParams();
  if (params.site_id) search.set("site_id", params.site_id);
  if (params.model_name) search.set("model_name", params.model_name);
  if (params.decision) search.set("decision", params.decision);
  if (params.trigger) search.set("trigger", params.trigger);
  if (params.limit) search.set("limit", String(params.limit));
  if (params.offset) search.set("offset", String(params.offset));
  const suffix = search.toString();
  const response = await apiFetch(
    "/admin/model-verifications" + (suffix ? "?" + suffix : ""),
  );
  return (await response.json()) as ModelVerificationPage;
}

export async function listLatestModelVerifications(): Promise<
  ModelVerificationLatest[]
> {
  const response = await apiFetch("/admin/model-verifications/latest");
  return (await response.json()) as ModelVerificationLatest[];
}

export type ModelGroupCandidatesPayload = {
  protocols?: ProtocolKind[];
  exclude_items: ModelGroupItemPayload[];
};

export type ModelGroupCandidatesResponse = {
  candidates: ModelGroupCandidateItem[];
};

export type ModelGroupEnsureStatus =
  "create" | "update" | "unchanged" | "skipped";

export type ModelGroupEnsureModelInput = {
  protocol_config_id: string;
  credential_id: string;
  model_name: string;
  group_name?: string;
  protocols: ProtocolKind[];
};

export type ModelGroupEnsureFromSitePayload = {
  site_id: string;
  dry_run: boolean;
  allow_protocol_extension: boolean;
  models: ModelGroupEnsureModelInput[];
};

export type ModelGroupEnsureResultItem = {
  group_id: string;
  group_name: string;
  protocol_config_id: string;
  credential_id: string;
  model_name: string;
  protocols: ProtocolKind[];
  status: ModelGroupEnsureStatus;
  added_count: number;
  existing_count: number;
  skipped_reason: string;
  missing_protocols: ProtocolKind[];
};

export type ModelGroupEnsureFromSiteResponse = {
  dry_run: boolean;
  created_count: number;
  updated_count: number;
  unchanged_count: number;
  skipped_count: number;
  items: ModelGroupEnsureResultItem[];
};

export type ModelPriceItem = {
  model_key: string;
  display_name: string;
  protocols: ProtocolKind[];
  input_price_per_million: number;
  output_price_per_million: number;
  cache_read_price_per_million: number;
  cache_write_price_per_million: number;
};

export type ModelPriceListResponse = {
  items: ModelPriceItem[];
  last_synced_at?: string | null;
};

export type ModelPriceUpdatePayload = {
  model_key: string;
  display_name: string;
  input_price_per_million: number;
  output_price_per_million: number;
  cache_read_price_per_million: number;
  cache_write_price_per_million: number;
};

export type SettingItem = {
  key: string;
  value: string;
};

export type GatewayApiKey = {
  id: string;
  remark: string;
  api_key: string;
  enabled: boolean;
  allowed_models: string[];
  excluded_models: string[];
  max_cost_usd: number;
  spent_cost_usd: number;
  has_custom_models_config: boolean;
  expires_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type GatewayApiKeyPayload = {
  remark: string;
  enabled: boolean;
  allowed_models: string[];
  excluded_models: string[];
  max_cost_usd: number;
  expires_at?: string | null;
};

export type ConfigBackupImportedStatsTotal = {
  input_token: number;
  output_token: number;
  input_cost: number;
  output_cost: number;
  wait_time: number;
  request_success: number;
  request_failed: number;
};

export type ConfigBackupImportedStatsDaily = {
  date: string;
  input_token: number;
  output_token: number;
  input_cost: number;
  output_cost: number;
  wait_time: number;
  request_success: number;
  request_failed: number;
};

export type ConfigBackupRequestLogDailyStat = {
  date: string;
  request_count: number;
  successful_requests: number;
  failed_requests: number;
  wait_time_ms: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
};

export type ConfigBackupOverviewModelDailyStat = {
  date: string;
  model: string;
  requests: number;
  total_tokens: number;
  total_cost_usd: number;
};

export type ConfigBackupOverviewChannelDailyStat = {
  date: string;
  channel_id: string;
  channel_name: string;
  requests: number;
  total_tokens: number;
  total_cost_usd: number;
};

export type ConfigBackupOverviewDimensionDailyStat = {
  date: string;
  dimension_type: string;
  dimension_id: string;
  dimension_name: string;
  request_count: number;
  successful_requests: number;
  failed_requests: number;
  latency_ms_sum: number;
  first_token_latency_ms_sum: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
};

export type ConfigBackupStatsSnapshot = {
  imported_total?: ConfigBackupImportedStatsTotal | null;
  imported_daily: ConfigBackupImportedStatsDaily[];
  request_daily: ConfigBackupRequestLogDailyStat[];
  model_daily: ConfigBackupOverviewModelDailyStat[];
  channel_daily: ConfigBackupOverviewChannelDailyStat[];
  dimension_daily: ConfigBackupOverviewDimensionDailyStat[];
};

export type ConfigBackupGatewayApiKey = {
  id: string;
  remark: string;
  api_key: string;
  enabled: boolean;
  allowed_models: string[];
  excluded_models: string[];
  max_cost_usd: number;
  spent_cost_usd: number;
  custom_models_config?: PiConfigExportResponse | null;
  expires_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ConfigBackupDump = {
  version: number;
  exported_at: string;
  lens_version: string;
  include_gateway_api_keys: boolean;
  settings: SettingItem[];
  sites: Site[];
  groups: ModelGroup[];
  model_prices: ModelPriceItem[];
  cronjobs: {
    id: string;
    enabled: boolean;
    schedule_type: CronjobScheduleType;
    interval_hours: number;
    run_at_time?: string | null;
    weekdays: number[];
  }[];
  stats: ConfigBackupStatsSnapshot;
  gateway_api_keys: ConfigBackupGatewayApiKey[];
};

export type ConfigImportResult = {
  rows_affected: Record<string, number>;
};

export type PublicBranding = {
  site_name: string;
  logo_url: string;
};

export type AppInfo = {
  system_version: string;
  site_name: string;
  logo_url: string;
  time_zone: string;
  protocol_conversions?: Record<string, string[]>;
};

export type AdminProfile = {
  id: number;
  username: string;
};

export type AdminPasswordChangePayload = {
  current_password: string;
  new_password: string;
};

export type AdminProfileUpdatePayload = {
  username: string;
  current_password: string;
  new_password: string;
};

export type AdminProfileUpdateResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  profile: AdminProfile;
};

export type RouteSnapshot = {
  routes: Array<{
    protocol: ProtocolKind;
    next_index: number;
    next_channel_id?: string | null;
    channel_ids: string[];
    available_channel_ids: string[];
    cooldown_channel_ids: string[];
    open_channel_ids: string[];
    probe_channel_ids: string[];
  }>;
  health: Array<{
    channel_id: string;
    state: string;
    consecutive_failures: number;
    last_error?: string | null;
    last_error_category?: string | null;
    opened_until: number;
    cooldown_remaining_seconds: number;
    last_cooldown_seconds: number;
    score: number;
    failure_rate: number;
    window_request_count: number;
    available: boolean;
    available_key_count: number;
    cooled_key_count: number;
    key_health: Array<{
      credential_id: string;
      consecutive_failures: number;
      cooled_until: number;
      cooldown_remaining_seconds: number;
      last_cooldown_seconds: number;
      available: boolean;
    }>;
  }>;
};

export type OverviewSummaryMetric = {
  value: number;
  delta: number;
};

export type OverviewSummary = {
  request_count: OverviewSummaryMetric;
  successful_requests: OverviewSummaryMetric;
  failed_requests: OverviewSummaryMetric;
  success_rate: OverviewSummaryMetric;
  wait_time_ms: OverviewSummaryMetric;
  average_latency_ms: OverviewSummaryMetric;
  total_tokens: OverviewSummaryMetric;
  total_cost_usd: OverviewSummaryMetric;
  input_tokens: OverviewSummaryMetric;
  cache_read_input_tokens: OverviewSummaryMetric;
  cache_write_input_tokens: OverviewSummaryMetric;
  input_cost_usd: OverviewSummaryMetric;
  output_tokens: OverviewSummaryMetric;
  output_cost_usd: OverviewSummaryMetric;
};

export type OverviewDailyPoint = {
  date: string;
  request_count: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
  wait_time_ms: number;
  successful_requests: number;
  failed_requests: number;
};

export type OverviewModelMetricPoint = {
  model: string;
  requests: number;
  total_tokens: number;
  total_cost_usd: number;
};

export type OverviewModelTrendPoint = {
  date: string;
  model: string;
  value: number;
};

export type OverviewModelAnalytics = {
  distribution: OverviewModelMetricPoint[];
  trend: OverviewModelTrendPoint[];
  available_models: string[];
};

export type OverviewChannelMetricPoint = {
  channel_id: string;
  channel_name: string;
  requests: number;
  total_tokens: number;
  total_cost_usd: number;
};

export type OverviewChannelTrendPoint = {
  date: string;
  channel_id: string;
  channel_name: string;
  value: number;
};

export type OverviewChannelAnalytics = {
  distribution: OverviewChannelMetricPoint[];
  trend: OverviewChannelTrendPoint[];
  available_channels: string[];
};

export type OverviewChannelHealthPoint = {
  channel_id: string;
  channel_name: string;
  request_count: number;
  successful_requests: number;
  failed_requests: number;
  success_rate: number;
  average_latency_ms: number;
};

export type OverviewModelChannelUsagePoint = {
  id: string;
  name: string;
  request_count: number;
  successful_requests: number;
  failed_requests: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
  average_latency_ms: number;
  cost_multiplier: number;
};

export type OverviewDimensionUsagePoint = {
  id: string;
  name: string;
  request_count: number;
  successful_requests: number;
  failed_requests: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
  average_latency_ms: number;
  channel_items: OverviewModelChannelUsagePoint[];
};

export type OverviewDimensionTrendPoint = {
  date: string;
  id: string;
  name: string;
  request_count: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  average_latency_ms: number;
};

export type OverviewDimensionUsageAnalytics = {
  dimension_type: string;
  items: OverviewDimensionUsagePoint[];
  trend: OverviewDimensionTrendPoint[];
};

export type OverviewPerformancePoint = {
  id: string;
  name: string;
  request_count: number;
  average_latency_ms: number;
  average_first_token_latency_ms: number;
  throughput_tokens_per_second: number;
  total_tokens: number;
  output_tokens: number;
};

export type OverviewPerformanceTrendPoint = {
  date: string;
  id: string;
  name: string;
  request_count: number;
  average_latency_ms: number;
  average_first_token_latency_ms: number;
  throughput_tokens_per_second: number;
};

export type OverviewPerformanceAnalytics = {
  dimension_type: string;
  items: OverviewPerformancePoint[];
  trend: OverviewPerformanceTrendPoint[];
};

export type RequestLogItem = {
  id: number;
  request_id: string;
  protocol: ProtocolKind;
  user_agent: string;
  requested_group_name?: string | null;
  resolved_group_name?: string | null;
  upstream_model_name?: string | null;
  channel_id?: string | null;
  channel_name?: string | null;
  credential_id?: string | null;
  credential_name: string;
  channel_has_multiple_credentials: boolean;
  gateway_key_id?: string | null;
  gateway_key_remark?: string | null;
  gateway_has_multiple_keys: boolean;
  reasoning_effort?: string | null;
  status_code?: number | null;
  success: boolean;
  lifecycle_status: RequestLogLifecycleStatus;
  is_stream: boolean;
  first_token_latency_ms: number;
  latency_ms: number;
  tokens_per_second: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
  attempt_count: number;
  error_message?: string | null;
  created_at: string;
};

export type RequestLogLifecycleStatus =
  "connecting" | "streaming" | "succeeded" | "failed";

export type RequestLogAttempt = {
  request_id?: string;
  channel_id: string;
  channel_name: string;
  credential_id?: string | null;
  credential_name: string;
  model_name?: string | null;
  status_code?: number | null;
  success: boolean;
  duration_ms: number;
  headers_ms?: number | null;
  wait_ms?: number | null;
  stream_ms?: number | null;
  error_message?: string | null;
  error_category?: string | null;
  retryable?: boolean | null;
  cooldown_candidate?: boolean | null;
  user_actionable?: boolean | null;
  skip_retry?: boolean | null;
  provider_status_code?: number | null;
  provider_error_code?: string | null;
  retry_after_seconds?: number | null;
  error_policy_key?: string | null;
  cooldown_scope?: string | null;
  cooldown_seconds_applied?: number | null;
  relay_kind?: string | null;
  request_headers?: string | null;
  request_url?: string | null;
  request_body?: string | null;
  response_headers?: string | null;
  response_body?: string | null;
};

export type RequestLogDetail = RequestLogItem & {
  request_content?: string | null;
  client_request_content?: string | null;
  upstream_request_content?: string | null;
  request_headers?: string | null;
  upstream_headers?: string | null;
  upstream_response_headers?: string | null;
  response_content?: string | null;
  upstream_response_content?: string | null;
  upstream_response_distilled?: string | null;
  client_response_raw_content?: string | null;
  client_response_headers?: string | null;
  upstream_protocol?: ProtocolKind | null;
  attempts: RequestLogAttempt[];
};

export type RequestLogFilterOption = {
  id: string;
  label: string;
};

export type RequestLogPage = {
  items: RequestLogItem[];
  total: number;
  total_capped: boolean;
  limit: number;
  offset: number;
  channels: RequestLogFilterOption[];
  gateway_keys: RequestLogFilterOption[];
  gateway_has_multiple_keys: boolean;
  model_names: string[];
};

export type CronjobStatus =
  "idle" | "running" | "succeeded" | "failed" | "disabled";

export type CronjobScheduleType = "interval" | "daily" | "weekly";

export type CronjobItem = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  schedule_type: CronjobScheduleType;
  interval_hours: number;
  run_at_time?: string | null;
  weekdays: number[];
  status: CronjobStatus;
  last_started_at?: string | null;
  last_finished_at?: string | null;
  last_error?: string | null;
  next_run_at?: string | null;
};

export type CronjobUpdate = {
  enabled?: boolean | null;
  schedule_type?: CronjobScheduleType | null;
  interval_hours?: number | null;
  run_at_time?: string | null;
  weekdays?: number[] | null;
};

export type CronjobRunResult = {
  cronjob: CronjobItem;
};

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const token = getStoredToken();
  if (token) {
    headers.set("authorization", "Bearer " + token);
  }

  const response = await fetch("/api" + path, { ...init, headers });
  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    let errorMessage = "";

    if (contentType.includes("application/json") && text) {
      let payload: {
        detail?: unknown;
        error?: { message?: unknown };
      };
      try {
        payload = JSON.parse(text);
      } catch (parseError) {
        throw new ApiError(
          "Invalid JSON error response from API: " + String(parseError),
          response.status,
        );
      }
      const detail = payload?.detail;
      if (typeof detail === "string" && detail) {
        errorMessage = detail;
      } else {
        const message = payload?.error?.message;
        if (typeof message === "string" && message) {
          errorMessage = message;
        }
      }
    }

    if (!errorMessage) {
      errorMessage = text || "Request failed with status " + response.status;
    }

    throw new ApiError(errorMessage, response.status);
  }

  return response;
}

export async function apiRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await apiFetch(path, init);

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export function subscribeSseJsonLoop<T>(
  path: string,
  onEvent: (data: T) => void,
): () => void {
  const ac = new AbortController();
  const run = async () => {
    while (!ac.signal.aborted) {
      try {
        await subscribeSseJson(path, onEvent, ac.signal);
      } catch {
        if (ac.signal.aborted) return;
      }
      if (ac.signal.aborted) return;
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
    }
  };
  void run();
  return () => ac.abort();
}

export async function subscribeSseJson<T>(
  path: string,
  onEvent: (data: T) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await apiFetch(path, {
    signal,
    cache: "no-store",
    headers: { accept: "text/event-stream" },
  });
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("SSE response has no body");
  }
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buf.indexOf("\n\n");
      while (sep >= 0) {
        const raw = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const data = raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) {
          onEvent(JSON.parse(data) as T);
        }
        sep = buf.indexOf("\n\n");
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // stream already closed
    }
  }
}

export async function downloadConfigBackup(options?: {
  includeGatewayApiKeys?: boolean;
}) {
  const params = new URLSearchParams();
  params.set(
    "include_gateway_api_keys",
    String(Boolean(options?.includeGatewayApiKeys)),
  );

  const response = await apiFetch(
    "/admin/backups/export?" + params.toString(),
    { method: "GET" },
  );
  const blob = await response.blob();

  const disposition = response.headers.get("content-disposition");
  const match = disposition?.match(/filename="([^"]+)"/i);
  const filename =
    match?.[1] ??
    `lens-backup-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}.json`;

  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
  return { filename };
}

export async function importConfigBackup(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return apiRequest<ConfigImportResult>("/admin/backups/import", {
    method: "POST",
    body: formData,
  });
}

export type PlaygroundTarget = {
  channel_id: string;
  model_name: string;
  credential_id?: string | null;
};

export type PlaygroundChatPayload = {
  target: PlaygroundTarget;
  request: Record<string, unknown>;
};

export async function playgroundChat(
  payload: PlaygroundChatPayload,
  signal?: AbortSignal,
): Promise<Response> {
  return apiFetch("/admin/playground/chat", {
    method: "POST",
    body: JSON.stringify(payload),
    signal,
    headers: { accept: "text/event-stream" },
  });
}

export async function readSseJsonStream<T>(
  response: Response,
  onEvent: (data: T) => void,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("SSE response has no body");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let separator = buffer.indexOf("\n\n");
      while (separator >= 0) {
        const raw = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data && data !== "[DONE]") {
          onEvent(JSON.parse(data) as T);
        }
        separator = buffer.indexOf("\n\n");
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // stream already closed
    }
  }
}
