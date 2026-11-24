from enum import Enum
import json
import re
from typing import Any, Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    ValidationError,
    computed_field,
    field_validator,
    model_serializer,
    model_validator,
)

from ..core import multimodal_modes
from ..core.match_overrides import (
    absorb_legacy_group_overrides,
    validate_action_path,
    validate_condition_path,
)


class StrictBaseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


_ALL_MODALITIES = ("text", "image", "video", "pdf", "audio")


def _validate_pi_config(value: str | None) -> str | None:
    """Reject non-empty pi configs that are not a JSON object."""
    if not value or not value.strip():
        return value
    try:
        payload = json.loads(value)
    except json.JSONDecodeError as exc:
        raise ValueError(f"pi_config is not valid JSON: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("pi_config must be a JSON object")
    return value


def _normalize_unique_str_list(values: list[str]) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for item in values:
        value = str(item).strip()
        if not value or value in seen:
            continue
        seen.add(value)
        normalized.append(value)
    return normalized


def resolve_effective_modalities(group: "ModelGroup") -> list[str]:
    """Modalities a group effectively supports, honoring manual overrides."""
    return multimodal_modes.effective_modalities(group)


def normalize_base_url(value: Any) -> Any:
    text = str(value).strip()
    parsed = urlsplit(text)
    path = parsed.path.rstrip("/")
    if path.endswith("/v1beta"):
        path = path[:-7]
    elif path.endswith("/v1"):
        path = path[:-3]
    rebuilt = urlunsplit(
        (parsed.scheme, parsed.netloc, path, parsed.query, parsed.fragment)
    )
    before_fragment, fragment_separator, _ = text.partition("#")
    has_empty_query = "?" in before_fragment and parsed.query == ""
    has_empty_fragment = bool(fragment_separator) and parsed.fragment == ""
    if has_empty_query:
        if "#" in rebuilt:
            rebuilt = rebuilt.replace("#", "?#", 1)
        else:
            rebuilt += "?"
    if has_empty_fragment and "#" not in rebuilt:
        rebuilt += "#"
    return rebuilt


def _validate_regex_pattern(pattern: str) -> str:
    if not pattern:
        return pattern
    try:
        re.compile(pattern)
    except re.error as exc:
        raise ValueError(f"Invalid regex pattern: {pattern}. {exc}") from exc
    return pattern


def _normalize_weekdays_list(value: list[int]) -> list[int]:
    normalized: list[int] = []
    seen: set[int] = set()
    for item in value:
        weekday = int(item)
        if weekday < 1 or weekday > 7:
            raise ValueError("Weekday must be between 1 and 7")
        if weekday in seen:
            continue
        seen.add(weekday)
        normalized.append(weekday)
    return sorted(normalized)


def _validate_cronjob_schedule(
    schedule_type: "CronjobScheduleType | None",
    run_at_time: str | None,
    weekdays: list[int] | None,
) -> None:
    if schedule_type == CronjobScheduleType.DAILY and not run_at_time:
        raise ValueError("Daily cron jobs require run_at_time")
    if schedule_type == CronjobScheduleType.WEEKLY:
        if not run_at_time:
            raise ValueError("Weekly cron jobs require run_at_time")
        if not weekdays:
            raise ValueError("Weekly cron jobs require weekdays")


class ProtocolKind(str, Enum):
    OPENAI_CHAT = "openai_chat"
    OPENAI_RESPONSES = "openai_responses"
    OPENAI_EMBEDDING = "openai_embedding"
    OPENAI_IMAGE = "openai_image"
    RERANK = "rerank"
    ANTHROPIC = "anthropic"
    GEMINI = "gemini"
    MISTRAL_CONVERSATIONS = "mistral_conversations"
    AZURE_OPENAI_RESPONSES = "azure_openai_responses"
    OPENAI_CODEX_RESPONSES = "openai_codex_responses"
    GOOGLE_VERTEX = "google_vertex"
    BEDROCK_CONVERSE_STREAM = "bedrock_converse_stream"
    PI_MESSAGES = "pi_messages"
    OPENROUTER_IMAGES = "openrouter_images"
    TYPESAFE_SYSTEM_ONE = "typesafe_system_one"
    CLOUDFLARE_WORKERS_AI_SYSTEM_ONE = "cloudflare_workers_ai_system_one"
    LLAMA_CPP_CLASSIFY = "llama_cpp_classify"
    OPENAI_DECISIONS = "openai_decisions"


class ChannelProxyMode(str, Enum):
    INHERIT = "inherit"
    DIRECT = "direct"
    CUSTOM = "custom"


class RequestLogStatusFilter(str, Enum):
    RUNNING = "running"
    SUCCESS = "success"
    FAILED = "failed"


class RequestLogSource(str, Enum):
    VERIFICATION = "verification"
    PLAYGROUND = "playground"
    API = "api"


class RequestLogLifecycleStatus(str, Enum):
    CONNECTING = "connecting"
    STREAMING = "streaming"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class RequestLogSortMode(str, Enum):
    LATEST = "latest"
    COST = "cost"
    LATENCY = "latency"
    TOKENS = "tokens"


class ChannelStatus(str, Enum):
    ENABLED = "enabled"
    DISABLED = "disabled"


class RoutingStrategy(str, Enum):
    ROUND_ROBIN = "round_robin"
    FAILOVER = "failover"
    PRIORITY_WEIGHTED = "priority_weighted"


class ModelGroupSyncFilterMode(str, Enum):
    NONE = ""
    CONTAINS = "contains"
    REGEX = "regex"


class ModelGroupMultimodalMode(str, Enum):
    AUTO = "auto"
    MANUAL = "manual"
    # Legacy values kept for backward compatibility with stored groups.
    ON = "on"
    OFF = "off"


class CronjobStatus(str, Enum):
    IDLE = "idle"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    DISABLED = "disabled"


class CronjobScheduleType(str, Enum):
    INTERVAL = "interval"
    DAILY = "daily"
    WEEKLY = "weekly"


class ChannelKeyItem(StrictBaseModel):
    id: str = ""
    key: str = Field(min_length=1)
    remark: str = ""
    enabled: bool = True
    cost_multiplier: float = Field(default=1.0, ge=0.0)


class ChannelDiscoveredModel(StrictBaseModel):
    id: str = ""
    credential_id: str = ""
    credential_name: str = ""
    model_name: str
    enabled: bool = True
    sort_order: int = Field(default=0, ge=0)


MAX_CHANNEL_CONCURRENCY = 2_147_483_647


class ChannelConfig(StrictBaseModel):
    id: str
    name: str
    protocol: ProtocolKind
    base_url: HttpUrl
    api_key: str = Field(min_length=1)
    status: ChannelStatus = ChannelStatus.ENABLED
    headers: dict[str, str] = Field(default_factory=dict)
    model_patterns: list[str] = Field(default_factory=list)
    keys: list[ChannelKeyItem] = Field(default_factory=list)
    models: list[ChannelDiscoveredModel] = Field(default_factory=list)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    concurrency_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    rpm_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    token_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    cost_limit_usd: float = Field(default=0.0, ge=0.0)
    first_token_timeout_seconds: float = Field(default=0.0, ge=0.0)
    stream_idle_timeout_seconds: float = Field(default=0.0, ge=0.0)
    spent_tokens: int = Field(default=0, ge=0)
    spent_cost_usd: float = Field(default=0.0, ge=0.0)
    param_override: str = ""
    match_regex: str = ""
    router_error_policy_config: str = ""

    _normalize_base_url = field_validator("base_url", mode="before")(normalize_base_url)


class SiteBaseUrl(StrictBaseModel):
    id: str
    url: HttpUrl
    name: str = ""
    enabled: bool = True
    sort_order: int = Field(default=0, ge=0)
    supported_protocols: list[ProtocolKind] = Field(default_factory=list)

    _normalize_url = field_validator("url", mode="before")(normalize_base_url)


class SiteBaseUrlInput(StrictBaseModel):
    id: str | None = None
    url: HttpUrl
    name: str = ""
    enabled: bool = True
    supported_protocols: list[ProtocolKind] = Field(default_factory=list)

    _normalize_url = field_validator("url", mode="before")(normalize_base_url)


class SiteCredential(StrictBaseModel):
    id: str
    name: str
    api_key: str = Field(min_length=1)
    enabled: bool = True
    cost_multiplier: float = Field(default=1.0, ge=0.0)
    sort_order: int = Field(default=0, ge=0)
    base_url_id: str = Field(min_length=1)
    balance_script_id: str = ""
    balance_params: dict[str, str] = Field(default_factory=dict)


class SiteCredentialInput(StrictBaseModel):
    id: str | None = None
    name: str
    api_key: str = Field(min_length=1)
    enabled: bool = True
    cost_multiplier: float = Field(default=1.0, ge=0.0)
    base_url_id: str = Field(min_length=1)
    balance_script_id: str = ""
    balance_params: dict[str, str] = Field(default_factory=dict)


class BalanceScriptParameter(StrictBaseModel):
    key: str = Field(min_length=1)
    label: str = Field(min_length=1)


class BalanceScript(StrictBaseModel):
    id: str
    name: str
    code: str
    timeout_seconds: int = Field(default=10, ge=1, le=15)
    parameters: list[BalanceScriptParameter] = Field(default_factory=list)


class BalanceScriptInput(StrictBaseModel):
    name: str = Field(min_length=1)
    code: str = Field(min_length=1)
    timeout_seconds: int = Field(default=10, ge=1, le=15)
    parameters: list[BalanceScriptParameter] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_parameter_keys(self) -> "BalanceScriptInput":
        seen: set[str] = set()
        for item in self.parameters:
            key = item.key.strip()
            if key in seen:
                raise ValueError(f"Duplicate balance script parameter: {key}")
            seen.add(key)
            item.key = key
            item.label = item.label.strip()
        return self


class CredentialBalance(StrictBaseModel):
    credential_id: str
    total: str = ""
    balance: str = ""
    currency: str = ""
    status: str = ""
    error_message: str = ""
    checked_at: str | None = None


class CredentialBalanceRefreshRequest(StrictBaseModel):
    balance_script_id: str = ""
    balance_params: dict[str, str] = Field(default_factory=dict)
    api_key: str = ""
    base_url: str = ""


class BalanceScriptTestRequest(StrictBaseModel):
    code: str = Field(min_length=1)
    timeout_seconds: int = Field(default=10, ge=1, le=15)
    api_key: str = Field(min_length=1)
    base_url: str = Field(min_length=1)
    proxy: str = ""
    params: dict[str, str] = Field(default_factory=dict)


class BalanceScriptTestResult(StrictBaseModel):
    ok: bool
    total: str = ""
    balance: str = ""
    currency: str = ""
    error_message: str = ""


class SiteModel(StrictBaseModel):
    id: str
    credential_id: str
    credential_name: str = ""
    model_name: str
    enabled: bool = True
    sort_order: int = Field(default=0, ge=0)
    protocol: ProtocolKind | None = None


class SiteModelInput(StrictBaseModel):
    id: str | None = None
    credential_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)
    enabled: bool = True
    protocol: ProtocolKind


class SiteProtocolConfigBase(StrictBaseModel):
    id: str
    name: str = ""
    protocols: list[ProtocolKind] = Field(default_factory=list)
    enabled: bool = True
    headers: dict[str, str] = Field(default_factory=dict)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    concurrency_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    rpm_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    token_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    cost_limit_usd: float = Field(default=0.0, ge=0.0)
    first_token_timeout_seconds: float = Field(default=0.0, ge=0.0)
    stream_idle_timeout_seconds: float = Field(default=0.0, ge=0.0)
    spent_tokens: int = Field(default=0, ge=0)
    spent_cost_usd: float = Field(default=0.0, ge=0.0)
    param_override: str = ""
    match_regex: str = ""
    router_error_policy_config: str = ""
    base_url_id: str = Field(min_length=1)
    credential_id: str = ""


class SiteProtocolConfig(SiteProtocolConfigBase):
    models: list[SiteModel] = Field(default_factory=list)


class SiteProtocolConfigInput(StrictBaseModel):
    id: str | None = None
    name: str = ""
    protocols: list[ProtocolKind] = Field(default_factory=list)
    enabled: bool = True
    headers: dict[str, str] = Field(default_factory=dict)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    concurrency_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    rpm_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    token_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    cost_limit_usd: float = Field(default=0.0, ge=0.0)
    first_token_timeout_seconds: float = Field(default=0.0, ge=0.0)
    stream_idle_timeout_seconds: float = Field(default=0.0, ge=0.0)
    param_override: str = ""
    match_regex: str = ""
    router_error_policy_config: str = ""
    base_url_id: str = Field(min_length=1)
    credential_id: str = ""
    models: list[SiteModelInput] = Field(default_factory=list)

    @field_validator("match_regex")
    @classmethod
    def validate_match_regex(cls, pattern: str) -> str:
        return _validate_regex_pattern(pattern)


class SiteConfig(StrictBaseModel):
    id: str
    name: str
    base_urls: list[SiteBaseUrl] = Field(default_factory=list)
    credentials: list[SiteCredential] = Field(default_factory=list)
    protocols: list[SiteProtocolConfig] = Field(default_factory=list)


class SiteProtocolConfigSummary(SiteProtocolConfigBase):
    """Combo without its model rows, for list views."""

    model_count: int = Field(default=0, ge=0)
    enabled_model_count: int = Field(default=0, ge=0)
    model_names: list[str] = Field(default_factory=list)


class SiteSummary(StrictBaseModel):
    """Site list row: same shape as SiteConfig minus the discovered models."""

    id: str
    name: str
    base_urls: list[SiteBaseUrl] = Field(default_factory=list)
    credentials: list[SiteCredential] = Field(default_factory=list)
    protocols: list[SiteProtocolConfigSummary] = Field(default_factory=list)


class SiteRuntimeSummary(StrictBaseModel):
    site_id: str
    site_name: str
    recent_request_count: int = 0
    latest_request_at: str | None = None
    latest_success: bool | None = None
    latest_status_code: int | None = None
    latest_error_message: str | None = None
    latest_channel_id: str | None = None
    latest_channel_name: str | None = None
    channel_summaries: list["SiteChannelRuntimeSummary"] = Field(default_factory=list)


class SiteChannelRuntimeSummary(StrictBaseModel):
    channel_id: str
    health_buckets: list["SiteChannelHealthBucket"] = Field(default_factory=list)


class SiteChannelHealthBucket(StrictBaseModel):
    started_at: str
    ended_at: str
    success_count: int = 0
    total_count: int = 0


class SiteCreate(StrictBaseModel):
    name: str
    base_urls: list[SiteBaseUrlInput] = Field(default_factory=list)
    credentials: list[SiteCredentialInput] = Field(default_factory=list)
    protocols: list[SiteProtocolConfigInput] = Field(default_factory=list)


class SiteUpdate(StrictBaseModel):
    name: str
    base_urls: list[SiteBaseUrlInput] = Field(default_factory=list)
    credentials: list[SiteCredentialInput] = Field(default_factory=list)
    protocols: list[SiteProtocolConfigInput] = Field(default_factory=list)


class SiteImportBaseUrlInput(StrictBaseModel):
    ref: str = ""
    url: HttpUrl
    name: str = ""
    enabled: bool = True

    _normalize_url = field_validator("url", mode="before")(normalize_base_url)


class SiteImportCredentialInput(StrictBaseModel):
    ref: str = ""
    name: str = ""
    api_key: str = Field(min_length=1)
    enabled: bool = True
    cost_multiplier: float = Field(default=1.0, ge=0.0)
    base_url_ref: str = ""
    balance_script_id: str = ""


class SiteImportModelInput(StrictBaseModel):
    model_name: str = Field(min_length=1)
    credential_ref: str = ""
    enabled: bool = True


class SiteImportProtocolInput(StrictBaseModel):
    protocol: ProtocolKind
    enabled: bool = True
    headers: dict[str, str] = Field(default_factory=dict)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    concurrency_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    rpm_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    token_limit: int = Field(default=0, ge=0, le=MAX_CHANNEL_CONCURRENCY)
    cost_limit_usd: float = Field(default=0.0, ge=0.0)
    first_token_timeout_seconds: float = Field(default=0.0, ge=0.0)
    stream_idle_timeout_seconds: float = Field(default=0.0, ge=0.0)
    param_override: str = ""
    match_regex: str = ""
    router_error_policy_config: str = ""
    base_url_ref: str = ""
    credential_ref: str = ""
    models: list[SiteImportModelInput] = Field(default_factory=list)

    @field_validator("match_regex")
    @classmethod
    def validate_match_regex(cls, pattern: str) -> str:
        return _validate_regex_pattern(pattern)


class SiteImportItem(StrictBaseModel):
    name: str
    base_urls: list[SiteImportBaseUrlInput] = Field(default_factory=list)
    credentials: list[SiteImportCredentialInput] = Field(default_factory=list)
    protocols: list[SiteImportProtocolInput] = Field(default_factory=list)


class SiteBatchImportRequest(StrictBaseModel):
    sites: list[SiteImportItem] = Field(default_factory=list)


class SiteBatchImportSkipped(StrictBaseModel):
    index: int = Field(ge=0)
    name: str
    reason: str


class SiteBatchImportError(StrictBaseModel):
    index: int = Field(ge=0)
    field: str
    message: str


class SiteBatchImportResult(StrictBaseModel):
    committed: bool = False
    created_count: int = 0
    skipped_count: int = 0
    error_count: int = 0
    created: list[SiteSummary] = Field(default_factory=list)
    skipped: list[SiteBatchImportSkipped] = Field(default_factory=list)
    errors: list[SiteBatchImportError] = Field(default_factory=list)


class SiteModelFetchRequest(StrictBaseModel):
    protocol: ProtocolKind = ProtocolKind.OPENAI_CHAT
    base_url: HttpUrl
    headers: dict[str, str] = Field(default_factory=dict)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    match_regex: str = ""
    credentials: list[SiteCredentialInput] = Field(default_factory=list)
    credential_id: str = Field(min_length=1)

    _normalize_base_url = field_validator("base_url", mode="before")(normalize_base_url)

    @field_validator("match_regex")
    @classmethod
    def validate_match_regex(cls, pattern: str) -> str:
        return _validate_regex_pattern(pattern)


class SiteModelFetchItem(StrictBaseModel):
    credential_id: str
    credential_name: str = ""
    model_name: str


class SiteModelTestCredential(StrictBaseModel):
    id: str = Field(min_length=1)
    name: str = ""
    api_key: str = Field(min_length=1)


class SiteModelTestRequest(StrictBaseModel):
    protocol: ProtocolKind
    base_url: HttpUrl
    headers: dict[str, str] = Field(default_factory=dict)
    proxy_mode: ChannelProxyMode = ChannelProxyMode.INHERIT
    channel_proxy: str = ""
    param_override: str = ""
    credential: SiteModelTestCredential
    model_name: str = Field(min_length=1)
    prompt: str = Field(min_length=1, max_length=2000)

    _normalize_base_url = field_validator("base_url", mode="before")(normalize_base_url)

    @field_validator("model_name", "prompt")
    @classmethod
    def validate_non_empty_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Value cannot be empty")
        return normalized


class SiteModelTestResult(StrictBaseModel):
    success: bool
    status_code: int | None = None
    latency_ms: int = Field(default=0, ge=0)
    model_name: str
    credential_id: str
    output_text: str = ""
    error_message: str = ""
    upstream_headers: dict[str, str] = Field(default_factory=dict)
    upstream_response_headers: dict[str, str] = Field(default_factory=dict)
    request_content: str | None = None
    response_content: str | None = None


class ChannelKeyHealth(StrictBaseModel):
    credential_id: str
    consecutive_failures: int = 0
    cooled_until: float = 0.0
    cooldown_remaining_seconds: int = 0
    last_cooldown_seconds: int = 0
    available: bool = True


class ChannelHealth(StrictBaseModel):
    channel_id: str
    state: str = "available"
    consecutive_failures: int = 0
    last_error: str | None = None
    last_error_category: str | None = None
    opened_until: float = 0.0
    cooldown_remaining_seconds: int = 0
    last_cooldown_seconds: int = 0
    score: float = 1.0
    failure_rate: float = 0.0
    window_request_count: int = 0
    available: bool = True
    available_key_count: int = 0
    cooled_key_count: int = 0
    key_health: list[ChannelKeyHealth] = Field(default_factory=list)


class RouteState(StrictBaseModel):
    protocol: ProtocolKind
    next_index: int = 0
    next_channel_id: str | None = None
    channel_ids: list[str] = Field(default_factory=list)
    available_channel_ids: list[str] = Field(default_factory=list)
    cooldown_channel_ids: list[str] = Field(default_factory=list)
    open_channel_ids: list[str] = Field(default_factory=list)
    probe_channel_ids: list[str] = Field(default_factory=list)
    requested_model: str | None = None


class RouterSnapshot(StrictBaseModel):
    routes: list[RouteState]
    health: list[ChannelHealth]


class RoutePreviewRequest(StrictBaseModel):
    protocol: ProtocolKind
    model: str = Field(min_length=1)


class RoutePreviewTarget(StrictBaseModel):
    role: Literal["primary", "fallback", "skipped"]
    state: str = "available"
    channel_id: str
    channel_name: str
    protocol: ProtocolKind
    credential_id: str | None = None
    credential_name: str = ""
    model_name: str | None = None
    priority: int = Field(default=0, ge=0)
    weight: int = Field(default=1, ge=1)
    available: bool = False
    reason: str = ""
    cooldown_remaining_seconds: int = Field(default=0, ge=0)
    native_protocol: bool = False


class RoutePreviewResponse(StrictBaseModel):
    success: bool
    protocol: ProtocolKind
    requested_group_name: str
    resolved_group_name: str | None = None
    strategy: RoutingStrategy | None = None
    error_message: str = ""
    targets: list[RoutePreviewTarget] = Field(default_factory=list)


class ErrorResponse(StrictBaseModel):
    error: dict[str, Any]


class AdminLoginRequest(StrictBaseModel):
    username: str = Field(min_length=1)
    password: str = Field(min_length=1)


class AuthTokenResponse(StrictBaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int


class AdminProfile(StrictBaseModel):
    id: int
    username: str


class AdminPasswordChangeRequest(StrictBaseModel):
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=1)


class AdminProfileUpdateRequest(StrictBaseModel):
    username: str = Field(min_length=1)
    current_password: str = ""
    new_password: str = ""


class AdminProfileUpdateResponse(StrictBaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    profile: AdminProfile


class PublicBranding(StrictBaseModel):
    site_name: str
    logo_url: str = ""


class AppInfo(StrictBaseModel):
    system_version: str
    site_name: str
    logo_url: str = ""
    time_zone: str
    protocol_conversions: dict[str, list[str]] = Field(default_factory=dict)


class MatchCondition(StrictBaseModel):
    all: list["MatchCondition"] | None = None
    any: list["MatchCondition"] | None = None
    path: str | None = None
    op: Literal["is", "is_not"] | None = None
    value: Any = None

    @model_validator(mode="after")
    def validate_shape(self) -> "MatchCondition":
        has_all = self.all is not None
        has_any = self.any is not None
        has_leaf = self.path is not None
        if sum((has_all, has_any, has_leaf)) != 1:
            raise ValueError("condition must be all, any, or path")
        if has_leaf:
            if self.op not in {"is", "is_not"}:
                raise ValueError("leaf condition requires op")
            validate_condition_path(self.path or "")
        return self

    @model_serializer
    def serialize(self) -> dict[str, Any]:
        if self.all is not None:
            return {"all": self.all}
        if self.any is not None:
            return {"any": self.any}
        return {"path": self.path, "op": self.op, "value": self.value}


class MatchAction(StrictBaseModel):
    path: str
    op: Literal["set", "remove"] = "set"
    value: Any = None

    @field_validator("path")
    @classmethod
    def validate_path(cls, value: str) -> str:
        return validate_action_path(value)

    @model_serializer
    def serialize(self) -> dict[str, Any]:
        result: dict[str, Any] = {"path": self.path}
        if self.op != "set":
            result["op"] = self.op
        if self.op == "set":
            result["value"] = self.value
        return result

    @model_validator(mode="after")
    def validate_remove_path(self) -> "MatchAction":
        if self.op == "remove" and not self.path.startswith("body."):
            raise ValueError("remove actions require a body path")
        return self


class MatchOverrideRule(StrictBaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    if_: MatchCondition = Field(alias="if")
    then: list[MatchAction] = Field(default_factory=list)

    @model_serializer
    def serialize(self) -> dict[str, Any]:
        return {"if": self.if_, "then": self.then}


MatchCondition.model_rebuild()
MatchOverrideRule.model_rebuild()


class ModelGroup(StrictBaseModel):
    id: str
    name: str
    protocols: list[ProtocolKind] = Field(min_length=1)
    strategy: RoutingStrategy
    route_group_id: str = ""
    route_group_name: str = ""
    match_overrides: list[MatchOverrideRule] = Field(default_factory=list)
    pi_config: str = ""
    pi_config_auto: bool = False
    sync_filter_mode: ModelGroupSyncFilterMode = ModelGroupSyncFilterMode.NONE
    sync_filter_query: str = ""
    input_price_per_million: float = 0.0
    output_price_per_million: float = 0.0
    cache_read_price_per_million: float = 0.0
    cache_write_price_per_million: float = 0.0
    context_window: int | None = None
    items: list["ModelGroupItem"] = Field(default_factory=list)
    allowed_key_ids: list[str] = Field(default_factory=list)
    restrict_keys: bool = False
    multimodal: ModelGroupMultimodalMode = ModelGroupMultimodalMode.AUTO
    multimodal_resolved: dict[str, bool] = Field(default_factory=dict)
    multimodal_overrides: dict[str, bool] = Field(default_factory=dict)
    # Resolved by the repository for route variants that inherit their
    # capability from an ancestor instead of declaring their own.
    multimodal_effective: ModelGroupMultimodalMode | None = None
    multimodal_effective_overrides: dict[str, bool] | None = None
    multimodal_inherited_from: str = ""

    @computed_field
    @property
    def effective_modalities(self) -> list[str]:
        return resolve_effective_modalities(self)

    @field_validator("allowed_key_ids")
    @classmethod
    def normalize_allowed_key_ids(cls, value: list[str]) -> list[str]:
        return _normalize_unique_str_list(value)

    @model_validator(mode="before")
    @classmethod
    def absorb_legacy_param_override(cls, data: Any) -> Any:
        return absorb_legacy_group_overrides(data)

    @model_validator(mode="after")
    def validate_sync_filter(self) -> "ModelGroup":
        self.sync_filter_mode, self.sync_filter_query = (
            normalize_model_group_sync_filter(
                self.sync_filter_mode,
                self.sync_filter_query,
                route_group_id=self.route_group_id,
            )
        )
        return self


class ModelGroupItem(StrictBaseModel):
    channel_id: str
    channel_name: str = ""
    protocol: ProtocolKind | None = None
    credential_id: str = Field(min_length=1)
    credential_name: str = ""
    credential_number: int = Field(default=0, ge=0)
    model_name: str
    enabled: bool = True
    priority: int = Field(default=0, ge=0)
    weight: int = Field(default=1, ge=1)


class ModelGroupItemInput(StrictBaseModel):
    channel_id: str = Field(min_length=1)
    credential_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)
    enabled: bool = True
    priority: int = Field(default=0, ge=0)
    weight: int = Field(default=1, ge=1)


class ModelGroupCreate(StrictBaseModel):
    name: str
    protocols: list[ProtocolKind] = Field(min_length=1)
    strategy: RoutingStrategy = RoutingStrategy.ROUND_ROBIN
    route_group_id: str = ""
    match_overrides: list[MatchOverrideRule] = Field(default_factory=list)
    pi_config: str = ""
    sync_filter_mode: ModelGroupSyncFilterMode = ModelGroupSyncFilterMode.NONE
    sync_filter_query: str = ""
    items: list[ModelGroupItemInput] = Field(default_factory=list)
    allowed_key_ids: list[str] = Field(default_factory=list)
    restrict_keys: bool = False
    multimodal: ModelGroupMultimodalMode = ModelGroupMultimodalMode.AUTO
    multimodal_overrides: dict[str, bool] = Field(default_factory=dict)

    @field_validator("allowed_key_ids")
    @classmethod
    def normalize_allowed_key_ids(cls, value: list[str]) -> list[str]:
        return _normalize_unique_str_list(value)

    @model_validator(mode="before")
    @classmethod
    def absorb_legacy_param_override(cls, data: Any) -> Any:
        return absorb_legacy_group_overrides(data)

    @model_validator(mode="after")
    def validate_pi_config(self) -> "ModelGroupCreate":
        _validate_pi_config(self.pi_config)
        return self

    @model_validator(mode="after")
    def validate_sync_filter(self) -> "ModelGroupCreate":
        self.sync_filter_mode, self.sync_filter_query = (
            normalize_model_group_sync_filter(
                self.sync_filter_mode,
                self.sync_filter_query,
                route_group_id=self.route_group_id,
            )
        )
        return self


class ModelGroupUpdate(StrictBaseModel):
    name: str | None = None
    protocols: list[ProtocolKind] | None = Field(default=None, min_length=1)
    strategy: RoutingStrategy | None = None
    route_group_id: str | None = None
    match_overrides: list[MatchOverrideRule] | None = None
    pi_config: str | None = None
    sync_filter_mode: ModelGroupSyncFilterMode | None = None
    sync_filter_query: str | None = None
    items: list[ModelGroupItemInput] | None = None
    allowed_key_ids: list[str] | None = None
    restrict_keys: bool | None = None
    multimodal: ModelGroupMultimodalMode | None = None
    multimodal_overrides: dict[str, bool] | None = None

    @field_validator("allowed_key_ids")
    @classmethod
    def normalize_allowed_key_ids(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _normalize_unique_str_list(value)

    @model_validator(mode="before")
    @classmethod
    def absorb_legacy_param_override(cls, data: Any) -> Any:
        return absorb_legacy_group_overrides(data)

    @model_validator(mode="after")
    def validate_pi_config(self) -> "ModelGroupUpdate":
        _validate_pi_config(self.pi_config)
        return self

    @model_validator(mode="after")
    def validate_sync_filter(self) -> "ModelGroupUpdate":
        if self.sync_filter_mode is None and self.sync_filter_query is None:
            return self
        mode = (
            self.sync_filter_mode
            if self.sync_filter_mode is not None
            else ModelGroupSyncFilterMode.NONE
        )
        query = self.sync_filter_query if self.sync_filter_query is not None else ""
        self.sync_filter_mode, self.sync_filter_query = (
            normalize_model_group_sync_filter(
                mode,
                query,
                route_group_id=self.route_group_id or "",
            )
        )
        return self


def normalize_model_group_sync_filter(
    mode: ModelGroupSyncFilterMode,
    query: str,
    *,
    route_group_id: str = "",
) -> tuple[ModelGroupSyncFilterMode, str]:
    normalized_query = query.strip()
    if route_group_id.strip() or not normalized_query:
        return ModelGroupSyncFilterMode.NONE, ""
    if mode == ModelGroupSyncFilterMode.NONE:
        return ModelGroupSyncFilterMode.NONE, ""
    if mode == ModelGroupSyncFilterMode.REGEX:
        try:
            re.compile(normalized_query)
        except re.error as exc:
            raise ValueError(
                f"Invalid model group sync regex: {normalized_query}. {exc}"
            ) from exc
    return mode, normalized_query


RouterErrorCooldownScope = Literal["none", "credential", "target", "channel"]
ROUTER_ERROR_POLICY_CATEGORY_KEYS = frozenset({"4xx", "5xx"})
ROUTER_ERROR_POLICY_VIRTUAL_KEYS = frozenset({"timeout", "transport_error"})
ROUTER_ERROR_POLICY_MAX_FAILURE_THRESHOLD = 100
ROUTER_ERROR_POLICY_MAX_COOLDOWN_SECONDS = 604800


def _is_router_error_policy_key(key: str) -> bool:
    if (
        key in ROUTER_ERROR_POLICY_CATEGORY_KEYS
        or key in ROUTER_ERROR_POLICY_VIRTUAL_KEYS
    ):
        return True
    if not key.isdigit() or len(key) != 3:
        return False
    status_code = int(key)
    return 400 <= status_code <= 599


def _sort_router_error_policy_key(key: str) -> tuple[int, str]:
    if key == "4xx":
        return (0, key)
    if key == "5xx":
        return (1, key)
    if key.isdigit():
        return (2, f"{int(key):03d}")
    if key == "timeout":
        return (3, key)
    if key == "transport_error":
        return (4, key)
    return (9, key)


class RouterErrorPolicy(StrictBaseModel):
    same_target_retries: int = Field(default=3, ge=0)
    fallback: bool = True
    cooldown_scope: RouterErrorCooldownScope = "none"
    failure_threshold: int = Field(
        default=1, ge=1, le=ROUTER_ERROR_POLICY_MAX_FAILURE_THRESHOLD
    )
    cooldown_seconds: int = Field(
        default=0, ge=0, le=ROUTER_ERROR_POLICY_MAX_COOLDOWN_SECONDS
    )
    max_cooldown_seconds: int = Field(
        default=0, ge=0, le=ROUTER_ERROR_POLICY_MAX_COOLDOWN_SECONDS
    )
    respect_retry_after: bool = False
    count_toward_failure_rate: bool = False

    @model_validator(mode="after")
    def validate_cooldown_bounds(self) -> "RouterErrorPolicy":
        if self.cooldown_seconds > self.max_cooldown_seconds:
            raise ValueError("cooldown_seconds cannot exceed max_cooldown_seconds")
        return self


class RouterErrorPolicyOverride(StrictBaseModel):
    same_target_retries: int | None = Field(default=None, ge=0)
    fallback: bool | None = None
    cooldown_scope: RouterErrorCooldownScope | None = None
    failure_threshold: int | None = Field(
        default=None, ge=1, le=ROUTER_ERROR_POLICY_MAX_FAILURE_THRESHOLD
    )
    cooldown_seconds: int | None = Field(
        default=None, ge=0, le=ROUTER_ERROR_POLICY_MAX_COOLDOWN_SECONDS
    )
    max_cooldown_seconds: int | None = Field(
        default=None, ge=0, le=ROUTER_ERROR_POLICY_MAX_COOLDOWN_SECONDS
    )
    respect_retry_after: bool | None = None
    count_toward_failure_rate: bool | None = None

    def has_values(self) -> bool:
        return any(value is not None for value in self.model_dump().values())


class RouterErrorPolicyConfig(StrictBaseModel):
    overrides: dict[str, RouterErrorPolicyOverride] = Field(default_factory=dict)

    @field_validator("overrides")
    @classmethod
    def validate_overrides(
        cls, overrides: dict[str, RouterErrorPolicyOverride]
    ) -> dict[str, RouterErrorPolicyOverride]:
        normalized: dict[str, RouterErrorPolicyOverride] = {}
        for raw_key, override in overrides.items():
            key = str(raw_key).strip().lower()
            if not _is_router_error_policy_key(key):
                raise ValueError(f"Invalid router error policy key: {raw_key}")
            if not override.has_values():
                continue
            normalized[key] = override
        return dict(
            sorted(
                normalized.items(),
                key=lambda item: _sort_router_error_policy_key(item[0]),
            )
        )


def normalize_router_error_policy_config_json(value: str) -> str:
    raw_value = value.strip()
    if raw_value:
        payload = json.loads(raw_value)
        config = RouterErrorPolicyConfig.model_validate(payload)
    else:
        config = RouterErrorPolicyConfig()
    dumped = config.model_dump(mode="json", exclude_none=True)
    # Keep stable key order for overrides map.
    overrides = dumped.get("overrides") or {}
    dumped["overrides"] = {
        key: dict(sorted(value.items()))
        for key, value in sorted(
            overrides.items(), key=lambda item: _sort_router_error_policy_key(item[0])
        )
    }
    return json.dumps(dumped, ensure_ascii=True, sort_keys=True)


class ModelGroupCandidateItem(StrictBaseModel):
    site_id: str = ""
    channel_id: str
    channel_name: str
    protocol: ProtocolKind
    credential_id: str = Field(min_length=1)
    credential_name: str = ""
    credential_number: int = Field(default=0, ge=0)
    base_url: str
    model_name: str
    protocol_config_id: str = ""
    protocols: list[ProtocolKind] = Field(default_factory=list)
    protocol_channels: dict[ProtocolKind, str] = Field(default_factory=dict)
    items: list[ModelGroupItemInput] = Field(default_factory=list)


class ModelGroupCandidatesRequest(StrictBaseModel):
    protocols: list[ProtocolKind] = Field(default_factory=list)
    exclude_items: list[ModelGroupItemInput] = Field(default_factory=list)


class ModelGroupCandidatesResponse(StrictBaseModel):
    candidates: list[ModelGroupCandidateItem] = Field(default_factory=list)


class ModelGroupEnsureModelInput(StrictBaseModel):
    protocol_config_id: str = Field(min_length=1)
    credential_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)
    group_name: str = ""
    protocols: list[ProtocolKind] = Field(min_length=1)


class ModelGroupEnsureFromSiteRequest(StrictBaseModel):
    site_id: str = Field(min_length=1)
    dry_run: bool = True
    allow_protocol_extension: bool = False
    models: list[ModelGroupEnsureModelInput] = Field(default_factory=list)


class ModelGroupEnsureResultItem(StrictBaseModel):
    group_id: str = ""
    group_name: str
    protocol_config_id: str
    credential_id: str
    model_name: str
    protocols: list[ProtocolKind] = Field(default_factory=list)
    status: Literal["create", "update", "unchanged", "skipped"]
    added_count: int = Field(default=0, ge=0)
    existing_count: int = Field(default=0, ge=0)
    skipped_reason: str = ""
    missing_protocols: list[ProtocolKind] = Field(default_factory=list)


class ModelGroupEnsureFromSiteResponse(StrictBaseModel):
    dry_run: bool
    created_count: int = Field(default=0, ge=0)
    updated_count: int = Field(default=0, ge=0)
    unchanged_count: int = Field(default=0, ge=0)
    skipped_count: int = Field(default=0, ge=0)
    items: list[ModelGroupEnsureResultItem] = Field(default_factory=list)


class ModelPriceItem(StrictBaseModel):
    model_key: str
    display_name: str
    protocols: list[ProtocolKind] = Field(default_factory=list)
    input_price_per_million: float = 0.0
    output_price_per_million: float = 0.0
    cache_read_price_per_million: float = 0.0
    cache_write_price_per_million: float = 0.0
    context_window: int | None = None


class ModelPriceUpdate(StrictBaseModel):
    model_key: str = Field(min_length=1)
    display_name: str = ""
    input_price_per_million: float = Field(default=0.0, ge=0.0)
    output_price_per_million: float = Field(default=0.0, ge=0.0)
    cache_read_price_per_million: float = Field(default=0.0, ge=0.0)
    cache_write_price_per_million: float = Field(default=0.0, ge=0.0)
    context_window: int | None = Field(default=None, ge=1)


class ModelPriceListResponse(StrictBaseModel):
    items: list[ModelPriceItem] = Field(default_factory=list)
    last_synced_at: str | None = None


class PiModelCatalogItem(StrictBaseModel):
    provider: str
    model_id: str
    display_name: str = ""
    api: str = ""
    base_url: str = ""
    reasoning: bool = False
    input_modalities: list[str] = Field(default_factory=list)
    context_window: int | None = None
    max_tokens: int | None = None
    input_price_per_million: float = 0.0
    output_price_per_million: float = 0.0
    cache_read_price_per_million: float = 0.0
    cache_write_price_per_million: float = 0.0
    config_json: str = ""


class PiConfigGenerateResponse(StrictBaseModel):
    config: str
    matched_by_channel: int = Field(default=0, ge=0)


class PiConfigExportResponse(StrictBaseModel):
    type: str
    models: list[dict[str, Any]] = Field(default_factory=list)

    @classmethod
    def from_json(cls, raw: str | None) -> "PiConfigExportResponse | None":
        text = (raw or "").strip()
        if not text:
            return None
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError("Invalid custom models config JSON") from exc
        if not isinstance(payload, dict):
            raise ValueError("Invalid custom models config JSON")
        try:
            return cls.model_validate(payload)
        except ValidationError as exc:
            raise ValueError("Invalid custom models config JSON") from exc


class CronjobItem(StrictBaseModel):
    id: str
    name: str
    description: str = ""
    enabled: bool
    schedule_type: CronjobScheduleType = CronjobScheduleType.INTERVAL
    interval_hours: int
    run_at_time: str | None = None
    weekdays: list[int] = Field(default_factory=list)
    status: CronjobStatus
    last_started_at: str | None = None
    last_finished_at: str | None = None
    last_error: str | None = None
    next_run_at: str | None = None


class CronjobUpdate(StrictBaseModel):
    enabled: bool | None = None
    schedule_type: CronjobScheduleType | None = None
    interval_hours: int | None = Field(default=None, ge=1)
    run_at_time: str | None = Field(
        default=None, pattern=r"^([01]\d|2[0-3]):([0-5]\d)$"
    )
    weekdays: list[int] | None = None

    @field_validator("weekdays")
    @classmethod
    def normalize_weekdays(cls, value: list[int] | None) -> list[int] | None:
        if value is None:
            return None
        return _normalize_weekdays_list(value)

    @model_validator(mode="after")
    def validate_schedule(self) -> "CronjobUpdate":
        _validate_cronjob_schedule(self.schedule_type, self.run_at_time, self.weekdays)
        return self


class CronjobRunResult(StrictBaseModel):
    cronjob: CronjobItem


class SettingItem(StrictBaseModel):
    key: str
    value: str


class GatewayApiKeyBase(StrictBaseModel):
    remark: str = ""
    enabled: bool = True
    allowed_models: list[str] = Field(default_factory=list)
    excluded_models: list[str] = Field(default_factory=list)
    max_cost_usd: float = Field(default=0.0, ge=0.0)
    expires_at: str | None = None

    @field_validator("allowed_models")
    @classmethod
    def normalize_allowed_models(cls, models: list[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for item in models:
            value = str(item).strip()
            if not value or value in seen:
                continue
            seen.add(value)
            normalized.append(value)
        return normalized

    @field_validator("excluded_models")
    @classmethod
    def normalize_excluded_models(cls, models: list[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for item in models:
            value = str(item).strip()
            if not value or value in seen:
                continue
            seen.add(value)
            normalized.append(value)
        return normalized


class GatewayApiKeyCreate(GatewayApiKeyBase):
    pass


class GatewayApiKeyUpdate(GatewayApiKeyBase):
    pass


class GatewayApiKey(GatewayApiKeyBase):
    id: str
    api_key: str
    spent_cost_usd: float = 0.0
    has_custom_models_config: bool = False
    created_at: str
    updated_at: str


class ModelVerificationTarget(StrictBaseModel):
    site_id: str = Field(min_length=1)
    protocol_config_id: str = Field(min_length=1)
    credential_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)


class ModelVerificationRequest(StrictBaseModel):
    target: ModelVerificationTarget
    count: int = Field(default=3, ge=1, le=3)
    strict: bool = False
    reasoning_effort: str = ""
    expected_model: str = ""


class ModelVerificationSample(StrictBaseModel):
    state: str
    count: int = 0
    expected_count: int = 0
    first_byte_ms: int | None = None
    response_model: str | None = None
    error: str | None = None


class ModelVerificationCandidate(StrictBaseModel):
    model: str
    display_name: str = ""
    family: str = ""
    family_name: str = ""
    score: float = 0.0
    probability: float | None = None


class ModelVerificationResult(StrictBaseModel):
    id: str
    site_id: str
    site_name: str = ""
    protocol_config_id: str
    credential_id: str
    model_name: str
    channel_id: str
    channel_name: str = ""
    protocol: str = ""
    reasoning_effort: str = ""
    trigger: str = "manual"
    challenge_count: int = 0
    decision: str = ""
    prediction: str = ""
    prediction_name: str = ""
    family_prediction: str = ""
    family_prediction_name: str = ""
    ranking_score: float | None = None
    probability: float | None = None
    probability_status: str = ""
    used_outputs: int = 0
    model_like: bool | None = None
    expected_model: str = ""
    expected_probability: float | None = None
    matches_expected: bool | None = None
    error_message: str = ""
    results: list[ModelVerificationCandidate] = Field(default_factory=list)
    samples: list[ModelVerificationSample] = Field(default_factory=list)
    detector_built_at: str = ""
    request_id: str = ""
    duration_ms: int = 0
    created_at: str = ""


class ModelVerificationPage(StrictBaseModel):
    items: list[ModelVerificationResult] = Field(default_factory=list)
    total: int = 0
    limit: int = 0
    offset: int = 0


class ModelVerificationRun(StrictBaseModel):
    run_id: str
    status: str
    result: ModelVerificationResult | None = None
    error: str = ""


class ModelVerificationLatest(StrictBaseModel):
    model_name: str
    expected_model: str = ""
    protocol_config_id: str
    credential_id: str
    channel_id: str
    trigger: str = "manual"
    decision: str = ""
    prediction: str = ""
    prediction_name: str = ""
    probability: float | None = None
    # The probability the verifier gave the model the name claims; the top-1
    # number answers a different question and must not stand in for it.
    expected_probability: float | None = None
    matches_expected: bool | None = None
    error_message: str = ""
    created_at: str = ""


class PlaygroundTarget(StrictBaseModel):
    channel_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)
    credential_id: str | None = None


class PlaygroundChatRequest(StrictBaseModel):
    target: PlaygroundTarget
    request: dict[str, Any]


class SettingsUpdate(StrictBaseModel):
    items: list[SettingItem]


class MultimodalRelayGroupStatus(StrictBaseModel):
    group_id: str
    name: str
    route_group_id: str = ""
    multimodal: ModelGroupMultimodalMode
    multimodal_overrides: dict[str, bool] = Field(default_factory=dict)
    multimodal_effective: ModelGroupMultimodalMode | None = None
    multimodal_effective_overrides: dict[str, bool] | None = None
    multimodal_inherited_from: str = ""
    effective_modalities: list[str] = Field(default_factory=list)
    supports_image: bool
    supports_audio: bool
    effective_supports_image: bool
    effective_supports_audio: bool
    modalities: list[str] = Field(default_factory=list)
    items: list[ModelGroupItem] = Field(default_factory=list)


class MultimodalRelayConfig(StrictBaseModel):
    enabled: bool = False
    image_group_id: str = ""
    audio_group_id: str = ""
    image_group_name: str = ""
    audio_group_name: str = ""
    image_group_valid: bool = False
    audio_group_valid: bool = False
    groups: list[MultimodalRelayGroupStatus] = Field(default_factory=list)


class MultimodalRelayUpdate(StrictBaseModel):
    enabled: bool = False
    image_group_id: str = ""
    audio_group_id: str = ""
    group_multimodal: dict[str, ModelGroupMultimodalMode] = Field(default_factory=dict)
    group_multimodal_overrides: dict[str, dict[str, bool]] = Field(default_factory=dict)


class RequestLogItem(StrictBaseModel):
    id: int
    request_id: str = ""
    protocol: ProtocolKind
    user_agent: str = ""
    requested_group_name: str | None = None
    resolved_group_name: str | None = None
    upstream_model_name: str | None = None
    channel_id: str | None = None
    channel_name: str | None = None
    credential_id: str | None = None
    credential_name: str = ""
    channel_has_multiple_credentials: bool = False
    gateway_key_id: str | None = None
    gateway_key_remark: str | None = None
    gateway_has_multiple_keys: bool = False
    reasoning_effort: str | None = None
    status_code: int | None = None
    success: bool
    lifecycle_status: RequestLogLifecycleStatus
    is_stream: bool = False
    first_token_latency_ms: int = 0
    latency_ms: int
    tokens_per_second: float = 0.0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0
    attempt_count: int = 0
    error_message: str | None = None
    created_at: str


class RequestLogAttempt(StrictBaseModel):
    request_id: str = ""
    channel_id: str
    channel_name: str
    credential_id: str | None = None
    credential_name: str = ""
    model_name: str | None = None
    status_code: int | None = None
    success: bool
    duration_ms: int = 0
    headers_ms: int | None = None
    wait_ms: int | None = None
    stream_ms: int | None = None
    error_message: str | None = None
    error_category: str | None = None
    retryable: bool | None = None
    cooldown_candidate: bool | None = None
    user_actionable: bool | None = None
    skip_retry: bool | None = None
    provider_status_code: int | None = None
    provider_error_code: str | None = None
    retry_after_seconds: float | None = None
    error_policy_key: str | None = None
    cooldown_scope: str | None = None
    cooldown_seconds_applied: float | None = None
    reasoning_effort: str | None = None
    relay_kind: str | None = None
    request_headers: str | None = None
    request_url: str | None = None
    request_body: str | None = None
    response_headers: str | None = None
    response_body: str | None = None


class RequestLogDetail(RequestLogItem):
    request_content: str | None = None
    client_request_content: str | None = None
    upstream_request_content: str | None = None
    request_headers: str | None = None
    upstream_headers: str | None = None
    upstream_response_headers: str | None = None
    response_content: str | None = None
    upstream_response_content: str | None = None
    upstream_response_distilled: str | None = None
    client_response_raw_content: str | None = None
    client_response_headers: str | None = None
    upstream_protocol: ProtocolKind | None = None
    attempts: list[RequestLogAttempt] = Field(default_factory=list)


class RequestLogFilterOption(StrictBaseModel):
    id: str
    label: str


class RequestLogPage(StrictBaseModel):
    items: list[RequestLogItem] = Field(default_factory=list)
    total: int = 0
    total_capped: bool = False
    limit: int = 0
    offset: int = 0
    channels: list[RequestLogFilterOption] = Field(default_factory=list)
    gateway_keys: list[RequestLogFilterOption] = Field(default_factory=list)
    gateway_has_multiple_keys: bool = False
    model_names: list[str] = Field(default_factory=list)


class ConfigBackupImportedStatsTotal(StrictBaseModel):
    input_token: int = 0
    output_token: int = 0
    input_cost: float = 0.0
    output_cost: float = 0.0
    wait_time: int = 0
    request_success: int = 0
    request_failed: int = 0


class ConfigBackupImportedStatsDaily(StrictBaseModel):
    date: str
    input_token: int = 0
    output_token: int = 0
    input_cost: float = 0.0
    output_cost: float = 0.0
    wait_time: int = 0
    request_success: int = 0
    request_failed: int = 0


class ConfigBackupRequestLogDailyStat(StrictBaseModel):
    date: str
    request_count: int = 0
    successful_requests: int = 0
    failed_requests: int = 0
    wait_time_ms: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0


class ConfigBackupOverviewModelDailyStat(StrictBaseModel):
    date: str
    model: str
    requests: int = 0
    total_tokens: int = 0
    total_cost_usd: float = 0.0


class ConfigBackupOverviewChannelDailyStat(StrictBaseModel):
    date: str
    channel_id: str
    channel_name: str = ""
    requests: int = 0
    total_tokens: int = 0
    total_cost_usd: float = 0.0


class ConfigBackupOverviewDimensionDailyStat(StrictBaseModel):
    date: str
    dimension_type: str
    dimension_id: str
    dimension_name: str = ""
    request_count: int = 0
    successful_requests: int = 0
    failed_requests: int = 0
    latency_ms_sum: int = 0
    first_token_latency_ms_sum: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0


class ConfigBackupStatsSnapshot(StrictBaseModel):
    imported_total: ConfigBackupImportedStatsTotal | None = None
    imported_daily: list[ConfigBackupImportedStatsDaily] = Field(default_factory=list)
    request_daily: list[ConfigBackupRequestLogDailyStat] = Field(default_factory=list)
    model_daily: list[ConfigBackupOverviewModelDailyStat] = Field(default_factory=list)
    channel_daily: list[ConfigBackupOverviewChannelDailyStat] = Field(
        default_factory=list
    )
    dimension_daily: list[ConfigBackupOverviewDimensionDailyStat] = Field(
        default_factory=list
    )


class ConfigBackupGatewayApiKey(GatewayApiKeyBase):
    id: str
    api_key: str
    spent_cost_usd: float = 0.0
    custom_models_config: PiConfigExportResponse | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ConfigBackupCronjob(StrictBaseModel):
    id: str
    enabled: bool = True
    schedule_type: CronjobScheduleType = CronjobScheduleType.INTERVAL
    interval_hours: int = Field(default=1, ge=1)
    run_at_time: str | None = Field(
        default=None, pattern=r"^([01]\d|2[0-3]):([0-5]\d)$"
    )
    weekdays: list[int] = Field(default_factory=list)

    @field_validator("weekdays")
    @classmethod
    def normalize_weekdays(cls, value: list[int]) -> list[int]:
        return _normalize_weekdays_list(value)

    @model_validator(mode="after")
    def validate_schedule(self) -> "ConfigBackupCronjob":
        _validate_cronjob_schedule(self.schedule_type, self.run_at_time, self.weekdays)
        return self


class ConfigBackupRequestLog(StrictBaseModel):
    request_id: str = ""
    protocol: ProtocolKind
    user_agent: str = ""
    requested_group_name: str | None = None
    resolved_group_name: str | None = None
    upstream_model_name: str | None = None
    channel_id: str | None = None
    channel_name: str | None = None
    gateway_key_id: str | None = None
    status_code: int | None = None
    success: bool
    lifecycle_status: RequestLogLifecycleStatus | None = None
    is_stream: bool = False
    first_token_latency_ms: int = 0
    latency_ms: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0
    error_message: str | None = None
    created_at: str
    stats_archived: bool = False
    request_content: str | None = None
    client_request_content: str | None = None
    upstream_request_content: str | None = None
    request_headers: str | None = None
    upstream_headers: str | None = None
    upstream_response_headers: str | None = None
    response_content: str | None = None
    upstream_response_content: str | None = None
    upstream_response_distilled: str | None = None
    client_response_raw_content: str | None = None
    client_response_headers: str | None = None
    upstream_protocol: ProtocolKind | None = None
    attempts: list["RequestLogAttempt"] = Field(default_factory=list)

    @model_validator(mode="after")
    def infer_lifecycle_status(self) -> "ConfigBackupRequestLog":
        if self.lifecycle_status is None:
            self.lifecycle_status = (
                RequestLogLifecycleStatus.SUCCEEDED
                if self.success
                else RequestLogLifecycleStatus.FAILED
            )
        return self


class ConfigBackupDump(StrictBaseModel):
    version: int = 1
    exported_at: str
    lens_version: str
    include_request_logs: bool = False
    include_gateway_api_keys: bool = False
    settings: list[SettingItem] = Field(default_factory=list)
    sites: list[SiteConfig] = Field(default_factory=list)
    groups: list[ModelGroup] = Field(default_factory=list)
    model_prices: list[ModelPriceItem] = Field(default_factory=list)
    cronjobs: list[ConfigBackupCronjob] = Field(default_factory=list)
    stats: ConfigBackupStatsSnapshot = Field(default_factory=ConfigBackupStatsSnapshot)
    gateway_api_keys: list[ConfigBackupGatewayApiKey] = Field(default_factory=list)
    request_logs: list[ConfigBackupRequestLog] = Field(default_factory=list)
    balance_scripts: list[BalanceScript] = Field(default_factory=list)


class ConfigImportResult(StrictBaseModel):
    rows_affected: dict[str, int] = Field(default_factory=dict)


class OverviewSummaryMetric(StrictBaseModel):
    value: float
    delta: float = 0.0


class OverviewSummary(StrictBaseModel):
    request_count: OverviewSummaryMetric
    successful_requests: OverviewSummaryMetric
    failed_requests: OverviewSummaryMetric
    success_rate: OverviewSummaryMetric
    wait_time_ms: OverviewSummaryMetric
    average_latency_ms: OverviewSummaryMetric
    total_tokens: OverviewSummaryMetric
    total_cost_usd: OverviewSummaryMetric
    input_tokens: OverviewSummaryMetric
    cache_read_input_tokens: OverviewSummaryMetric
    cache_write_input_tokens: OverviewSummaryMetric
    input_cost_usd: OverviewSummaryMetric
    output_tokens: OverviewSummaryMetric
    output_cost_usd: OverviewSummaryMetric


class OverviewDailyPoint(StrictBaseModel):
    date: str
    request_count: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0
    wait_time_ms: int = 0
    successful_requests: int = 0
    failed_requests: int = 0


class OverviewModelMetricPoint(StrictBaseModel):
    model: str
    requests: int = 0
    total_tokens: int = 0
    total_cost_usd: float = 0.0


class OverviewModelTrendPoint(StrictBaseModel):
    date: str
    model: str
    value: float


class OverviewModelAnalytics(StrictBaseModel):
    distribution: list[OverviewModelMetricPoint] = Field(default_factory=list)
    trend: list[OverviewModelTrendPoint] = Field(default_factory=list)
    available_models: list[str] = Field(default_factory=list)


class OverviewChannelMetricPoint(StrictBaseModel):
    channel_id: str
    channel_name: str
    requests: int = 0
    total_tokens: int = 0
    total_cost_usd: float = 0.0


class OverviewChannelTrendPoint(StrictBaseModel):
    date: str
    channel_id: str
    channel_name: str
    value: float


class OverviewChannelAnalytics(StrictBaseModel):
    distribution: list[OverviewChannelMetricPoint] = Field(default_factory=list)
    trend: list[OverviewChannelTrendPoint] = Field(default_factory=list)
    available_channels: list[str] = Field(default_factory=list)


class OverviewChannelHealthPoint(StrictBaseModel):
    channel_id: str
    channel_name: str
    request_count: int = 0
    successful_requests: int = 0
    failed_requests: int = 0
    success_rate: float = 0.0
    average_latency_ms: float = 0.0


class OverviewModelChannelUsagePoint(StrictBaseModel):
    id: str
    name: str
    request_count: int = 0
    successful_requests: int = 0
    failed_requests: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0
    average_latency_ms: float = 0.0
    cost_multiplier: float = 1.0


class OverviewDimensionUsagePoint(StrictBaseModel):
    id: str
    name: str
    request_count: int = 0
    successful_requests: int = 0
    failed_requests: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    input_cost_usd: float = 0.0
    output_cost_usd: float = 0.0
    total_cost_usd: float = 0.0
    average_latency_ms: float = 0.0
    channel_items: list[OverviewModelChannelUsagePoint] = Field(default_factory=list)


class OverviewDimensionTrendPoint(StrictBaseModel):
    date: str
    id: str
    name: str
    request_count: int = 0
    input_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_write_input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    total_cost_usd: float = 0.0
    average_latency_ms: float = 0.0


class OverviewDimensionUsageAnalytics(StrictBaseModel):
    dimension_type: str
    items: list[OverviewDimensionUsagePoint] = Field(default_factory=list)
    trend: list[OverviewDimensionTrendPoint] = Field(default_factory=list)


class OverviewPerformancePoint(StrictBaseModel):
    id: str
    name: str
    request_count: int = 0
    average_latency_ms: float = 0.0
    average_first_token_latency_ms: float = 0.0
    throughput_tokens_per_second: float = 0.0
    total_tokens: int = 0
    output_tokens: int = 0


class OverviewPerformanceTrendPoint(StrictBaseModel):
    date: str
    id: str
    name: str
    request_count: int = 0
    average_latency_ms: float = 0.0
    average_first_token_latency_ms: float = 0.0
    throughput_tokens_per_second: float = 0.0


class OverviewPerformanceAnalytics(StrictBaseModel):
    dimension_type: str
    items: list[OverviewPerformancePoint] = Field(default_factory=list)
    trend: list[OverviewPerformanceTrendPoint] = Field(default_factory=list)


__all__ = [
    "StrictBaseModel",
    "normalize_base_url",
    "ProtocolKind",
    "ChannelProxyMode",
    "RequestLogStatusFilter",
    "RequestLogLifecycleStatus",
    "RequestLogSortMode",
    "ChannelStatus",
    "RoutingStrategy",
    "ModelGroupSyncFilterMode",
    "CronjobStatus",
    "CronjobScheduleType",
    "ChannelKeyItem",
    "ChannelDiscoveredModel",
    "ChannelConfig",
    "SiteBaseUrl",
    "SiteBaseUrlInput",
    "SiteCredential",
    "SiteCredentialInput",
    "SiteModel",
    "SiteModelInput",
    "SiteProtocolConfig",
    "SiteProtocolConfigInput",
    "SiteConfig",
    "SiteRuntimeSummary",
    "SiteChannelRuntimeSummary",
    "SiteChannelHealthBucket",
    "SiteCreate",
    "SiteUpdate",
    "SiteImportBaseUrlInput",
    "SiteImportCredentialInput",
    "SiteImportModelInput",
    "SiteImportProtocolInput",
    "SiteImportItem",
    "SiteBatchImportRequest",
    "SiteBatchImportSkipped",
    "SiteBatchImportError",
    "SiteBatchImportResult",
    "SiteModelFetchRequest",
    "SiteModelFetchItem",
    "SiteModelTestCredential",
    "SiteModelTestRequest",
    "SiteModelTestResult",
    "ChannelKeyHealth",
    "ChannelHealth",
    "RouteState",
    "RouterSnapshot",
    "RoutePreviewRequest",
    "RoutePreviewTarget",
    "RoutePreviewResponse",
    "ErrorResponse",
    "AdminLoginRequest",
    "AuthTokenResponse",
    "AdminProfile",
    "AdminPasswordChangeRequest",
    "AdminProfileUpdateRequest",
    "AdminProfileUpdateResponse",
    "PublicBranding",
    "AppInfo",
    "ModelGroup",
    "ModelGroupItem",
    "ModelGroupItemInput",
    "ModelGroupCreate",
    "ModelGroupUpdate",
    "ModelGroupMultimodalMode",
    "MultimodalRelayGroupStatus",
    "MultimodalRelayConfig",
    "MultimodalRelayUpdate",
    "normalize_model_group_sync_filter",
    "RouterErrorCooldownScope",
    "RouterErrorPolicy",
    "RouterErrorPolicyOverride",
    "RouterErrorPolicyConfig",
    "normalize_router_error_policy_config_json",
    "ModelGroupCandidateItem",
    "ModelGroupCandidatesRequest",
    "ModelGroupCandidatesResponse",
    "ModelGroupEnsureModelInput",
    "ModelGroupEnsureFromSiteRequest",
    "ModelGroupEnsureResultItem",
    "ModelGroupEnsureFromSiteResponse",
    "ModelPriceItem",
    "ModelPriceUpdate",
    "ModelPriceListResponse",
    "CronjobItem",
    "CronjobUpdate",
    "CronjobRunResult",
    "SettingItem",
    "GatewayApiKeyBase",
    "GatewayApiKeyCreate",
    "GatewayApiKeyUpdate",
    "GatewayApiKey",
    "PlaygroundTarget",
    "PlaygroundChatRequest",
    "SettingsUpdate",
    "ConfigBackupImportedStatsTotal",
    "ConfigBackupImportedStatsDaily",
    "ConfigBackupRequestLogDailyStat",
    "ConfigBackupOverviewModelDailyStat",
    "ConfigBackupOverviewChannelDailyStat",
    "ConfigBackupOverviewDimensionDailyStat",
    "ConfigBackupStatsSnapshot",
    "ConfigBackupGatewayApiKey",
    "ConfigBackupCronjob",
    "ConfigBackupRequestLog",
    "ConfigBackupDump",
    "ConfigImportResult",
    "RequestLogItem",
    "RequestLogAttempt",
    "RequestLogDetail",
    "RequestLogFilterOption",
    "RequestLogPage",
    "OverviewSummaryMetric",
    "OverviewSummary",
    "OverviewDailyPoint",
    "OverviewModelMetricPoint",
    "OverviewModelTrendPoint",
    "OverviewModelAnalytics",
    "OverviewChannelMetricPoint",
    "OverviewChannelTrendPoint",
    "OverviewChannelAnalytics",
    "OverviewChannelHealthPoint",
    "OverviewModelChannelUsagePoint",
    "OverviewDimensionUsagePoint",
    "OverviewDimensionTrendPoint",
    "OverviewDimensionUsageAnalytics",
    "OverviewPerformancePoint",
    "OverviewPerformanceTrendPoint",
    "OverviewPerformanceAnalytics",
]
