from __future__ import annotations

import logging

from sqlalchemy import case
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ...core.auth import (
    redact_sensitive_header_json,
    redact_sensitive_log_content,
)
from ...core.runtime_channel_ids import (
    protocol_config_id_from_runtime_channel_id,
    split_runtime_channel_id,
)
from ..shared import (
    Any,
    OverviewChannelDailyStatsEntity,
    primary_attempt_from_list,
    OverviewDimensionDailyStatsEntity,
    OverviewModelDailyStatsEntity,
    REQUEST_LOG_RUNNING_STATUSES,
    REQUEST_LOG_TERMINAL_STATUSES,
    RequestLogDailyStatsEntity,
    RequestLogEntity,
    RequestLogItem,
    RequestLogLifecycleStatus,
    SETTING_STATS_TIME_ZONE,
    SettingEntity,
    SiteProtocolConfigEntity,
    UTC,
    ZoneInfo,
    datetime,
    delete,
    func,
    json,
    literal,
    select,
    timedelta,
    update,
    uuid,
)

logger = logging.getLogger(__name__)


def _primary_attempt_field(
    attempts: list[dict[str, Any]] | None, field: str
) -> str | None:
    attempt = primary_attempt_from_list(attempts or [])
    if attempt is None:
        return None
    value = str(attempt.get(field) or "").strip()
    return value or None


def _protocol_config_id_for_channel(channel_id: str | None) -> str | None:
    if not channel_id:
        return None
    if split_runtime_channel_id(channel_id) is None:
        return None
    value = protocol_config_id_from_runtime_channel_id(channel_id).strip()
    return value[:80] or None


class RequestLogWriteMixin:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    async def persist_request_log_stats(self, *, force: bool = False) -> None:
        runtime = await self._settings_repo.get_runtime_settings()
        now = datetime.now(UTC).replace(tzinfo=None)
        time_zone = self._runtime_time_zone(runtime)
        local_now = now.replace(tzinfo=UTC).astimezone(time_zone)
        today_key = local_now.strftime("%Y%m%d")
        today_start_utc = (
            local_now.replace(hour=0, minute=0, second=0, microsecond=0)
            .astimezone(UTC)
            .replace(tzinfo=None)
        )

        async with self._session_factory() as session:
            stored_time_zone = await session.get(SettingEntity, SETTING_STATS_TIME_ZONE)
            if stored_time_zone is None:
                session.add(
                    SettingEntity(key=SETTING_STATS_TIME_ZONE, value=time_zone.key)
                )
            elif stored_time_zone.value != time_zone.key:
                await session.execute(delete(RequestLogDailyStatsEntity))
                await session.execute(delete(OverviewModelDailyStatsEntity))
                await session.execute(delete(OverviewChannelDailyStatsEntity))
                await session.execute(delete(OverviewDimensionDailyStatsEntity))
                await session.execute(update(RequestLogEntity).values(stats_archived=0))
                stored_time_zone.value = time_zone.key
                force = True

            if not force:
                # Keep today's archived rows live so the current-day bucket can move
                # with the configured application time zone.
                await session.execute(
                    delete(RequestLogDailyStatsEntity).where(
                        RequestLogDailyStatsEntity.date == today_key
                    )
                )
                await session.execute(
                    delete(OverviewModelDailyStatsEntity).where(
                        OverviewModelDailyStatsEntity.date == today_key
                    )
                )
                await session.execute(
                    delete(OverviewChannelDailyStatsEntity).where(
                        OverviewChannelDailyStatsEntity.date == today_key
                    )
                )
                await session.execute(
                    delete(OverviewDimensionDailyStatsEntity).where(
                        OverviewDimensionDailyStatsEntity.date == today_key
                    )
                )
                await session.execute(
                    update(RequestLogEntity)
                    .where(RequestLogEntity.stats_archived == 1)
                    .where(RequestLogEntity.created_at >= today_start_utc)
                    .values(stats_archived=0)
                )

            await session.commit()

        first_stmt = (
            select(func.min(RequestLogEntity.created_at))
            .where(RequestLogEntity.stats_archived == 0)
            .where(RequestLogEntity.lifecycle_status.in_(REQUEST_LOG_TERMINAL_STATUSES))
        )
        if not force:
            first_stmt = first_stmt.where(RequestLogEntity.created_at < today_start_utc)
        async with self._session_factory() as session:
            first_created_at = await session.scalar(first_stmt)
        first_day = self._to_utc_datetime(first_created_at)
        if first_day is None:
            return

        last_day = local_now.date() if force else local_now.date() - timedelta(days=1)
        day = first_day.astimezone(time_zone).date()
        failures: list[str] = []
        last_error: Exception | None = None
        while day <= last_day:
            day_key = day.strftime("%Y%m%d")
            try:
                await self._persist_request_log_day_stats(day_key, time_zone)
            except Exception as exc:
                logger.exception("Request log stats persist failed for %s", day_key)
                failures.append(day_key)
                last_error = exc
            day += timedelta(days=1)
        if failures:
            raise RuntimeError(
                "Request log stats persist failed for day(s): " + ", ".join(failures)
            ) from last_error

    @staticmethod
    def _local_day_utc_range(
        day_key: str, time_zone: ZoneInfo
    ) -> tuple[datetime, datetime]:
        local_start = datetime.strptime(day_key, "%Y%m%d").replace(tzinfo=time_zone)
        local_end = local_start + timedelta(days=1)
        return (
            local_start.astimezone(UTC).replace(tzinfo=None),
            local_end.astimezone(UTC).replace(tzinfo=None),
        )

    async def _persist_request_log_day_stats(
        self, day_key: str, time_zone: ZoneInfo
    ) -> None:
        day_start_utc, day_end_utc = self._local_day_utc_range(day_key, time_zone)
        async with self._session_factory() as session:
            day_filters = (
                RequestLogEntity.stats_archived == 0,
                RequestLogEntity.lifecycle_status.in_(REQUEST_LOG_TERMINAL_STATUSES),
                RequestLogEntity.created_at >= day_start_utc,
                RequestLogEntity.created_at < day_end_utc,
            )
            daily_rows = (
                await session.execute(
                    select(
                        RequestLogEntity.created_at,
                        RequestLogEntity.success,
                        RequestLogEntity.latency_ms,
                        RequestLogEntity.input_tokens,
                        RequestLogEntity.cache_read_input_tokens,
                        RequestLogEntity.cache_write_input_tokens,
                        RequestLogEntity.output_tokens,
                        RequestLogEntity.total_tokens,
                        RequestLogEntity.input_cost_usd,
                        RequestLogEntity.output_cost_usd,
                        RequestLogEntity.total_cost_usd,
                    )
                    .where(*day_filters)
                    .order_by(RequestLogEntity.created_at.asc())
                )
            ).all()

            model_expr = func.nullif(
                func.trim(RequestLogEntity.upstream_model_name), ""
            )
            model_rows = (
                await session.execute(
                    select(
                        RequestLogEntity.created_at,
                        model_expr,
                        RequestLogEntity.total_tokens,
                        RequestLogEntity.total_cost_usd,
                    )
                    .where(*day_filters)
                    .where(RequestLogEntity.success == 1)
                    .where(model_expr.is_not(None))
                    .order_by(RequestLogEntity.created_at.asc())
                )
            ).all()

            channel_id_expr = func.coalesce(RequestLogEntity.channel_id, literal("n/a"))
            channel_name_expr = func.coalesce(
                func.nullif(func.trim(RequestLogEntity.channel_name), ""),
                RequestLogEntity.channel_id,
                literal("n/a"),
            )
            channel_rows = (
                await session.execute(
                    select(
                        RequestLogEntity.created_at,
                        channel_id_expr,
                        channel_name_expr,
                        RequestLogEntity.total_tokens,
                        RequestLogEntity.total_cost_usd,
                    )
                    .where(*day_filters)
                    .where(RequestLogEntity.success == 1)
                    .where(RequestLogEntity.channel_id.is_not(None))
                    .order_by(RequestLogEntity.created_at.asc())
                )
            ).all()

            dimension_rows = (
                await session.execute(
                    select(
                        RequestLogEntity.created_at,
                        RequestLogEntity.channel_id,
                        RequestLogEntity.channel_name,
                        RequestLogEntity.upstream_model_name,
                        RequestLogEntity.gateway_key_id,
                        RequestLogEntity.success,
                        RequestLogEntity.latency_ms,
                        RequestLogEntity.first_token_latency_ms,
                        RequestLogEntity.input_tokens,
                        RequestLogEntity.cache_read_input_tokens,
                        RequestLogEntity.cache_write_input_tokens,
                        RequestLogEntity.output_tokens,
                        RequestLogEntity.total_tokens,
                        RequestLogEntity.input_cost_usd,
                        RequestLogEntity.output_cost_usd,
                        RequestLogEntity.total_cost_usd,
                        RequestLogEntity.attempts_json,
                    )
                    .where(*day_filters)
                    .order_by(RequestLogEntity.created_at.asc())
                )
            ).all()

            if not (daily_rows or model_rows or channel_rows or dimension_rows):
                return

            daily_buckets = self._daily_stats_by_local_bucket(daily_rows, time_zone)
            model_buckets = self._model_rows_by_local_bucket(
                model_rows, "%Y%m%d", time_zone
            )
            channel_buckets = self._channel_rows_by_local_bucket(
                channel_rows, "%Y%m%d", time_zone
            )
            dimension_gateway_key_names = await self._gateway_key_display_names_by_id(
                session, [row.gateway_key_id for row in dimension_rows]
            )
            dimension_buckets = self._dimension_rows_by_local_bucket(
                dimension_rows,
                "%Y%m%d",
                time_zone,
                gateway_key_names=dimension_gateway_key_names,
            )

            # Load existing aggregate rows before adding new ones so no query
            # triggers a premature autoflush.
            daily_entities = {
                entity.date: entity
                for entity in (
                    await session.scalars(
                        select(RequestLogDailyStatsEntity).where(
                            RequestLogDailyStatsEntity.date == day_key
                        )
                    )
                ).all()
            }
            model_entities = {
                (entity.date, entity.model): entity
                for entity in (
                    await session.scalars(
                        select(OverviewModelDailyStatsEntity).where(
                            OverviewModelDailyStatsEntity.date == day_key
                        )
                    )
                ).all()
            }
            channel_entities = {
                (entity.date, entity.channel_id): entity
                for entity in (
                    await session.scalars(
                        select(OverviewChannelDailyStatsEntity).where(
                            OverviewChannelDailyStatsEntity.date == day_key
                        )
                    )
                ).all()
            }
            dimension_entities = {
                (entity.date, entity.dimension_type, entity.dimension_id): entity
                for entity in (
                    await session.scalars(
                        select(OverviewDimensionDailyStatsEntity).where(
                            OverviewDimensionDailyStatsEntity.date == day_key
                        )
                    )
                ).all()
            }

            daily_values = daily_buckets.get(day_key)
            if daily_values is not None:
                entity = daily_entities.get(day_key)
                if entity is None:
                    entity = RequestLogDailyStatsEntity(
                        date=day_key,
                        request_count=0,
                        successful_requests=0,
                        failed_requests=0,
                        wait_time_ms=0,
                        input_tokens=0,
                        cache_read_input_tokens=0,
                        cache_write_input_tokens=0,
                        output_tokens=0,
                        total_tokens=0,
                        input_cost_usd=0.0,
                        output_cost_usd=0.0,
                        total_cost_usd=0.0,
                    )
                    session.add(entity)
                entity.request_count += int(daily_values["request_count"])
                entity.successful_requests += int(daily_values["successful_requests"])
                entity.failed_requests += int(daily_values["failed_requests"])
                entity.wait_time_ms += int(daily_values["wait_time_ms"])
                entity.input_tokens += int(daily_values["input_tokens"])
                entity.cache_read_input_tokens += int(
                    daily_values["cache_read_input_tokens"]
                )
                entity.cache_write_input_tokens += int(
                    daily_values["cache_write_input_tokens"]
                )
                entity.output_tokens += int(daily_values["output_tokens"])
                entity.total_tokens += int(daily_values["total_tokens"])
                entity.input_cost_usd += float(daily_values["input_cost_usd"])
                entity.output_cost_usd += float(daily_values["output_cost_usd"])
                entity.total_cost_usd += float(daily_values["total_cost_usd"])

            for _, model, requests, total_tokens, total_cost in model_buckets:
                key = (day_key, model)
                entity = model_entities.get(key)
                if entity is None:
                    entity = OverviewModelDailyStatsEntity(
                        date=day_key,
                        model=model,
                        requests=0,
                        total_tokens=0,
                        total_cost_usd=0.0,
                    )
                    session.add(entity)
                entity.requests += int(requests)
                entity.total_tokens += int(total_tokens)
                entity.total_cost_usd += float(total_cost)

            for (
                _,
                channel_id,
                channel_name,
                requests,
                total_tokens,
                total_cost,
            ) in channel_buckets:
                key = (day_key, channel_id)
                entity = channel_entities.get(key)
                if entity is None:
                    entity = OverviewChannelDailyStatsEntity(
                        date=day_key,
                        channel_id=channel_id,
                        channel_name=channel_name,
                        requests=0,
                        total_tokens=0,
                        total_cost_usd=0.0,
                    )
                    session.add(entity)
                entity.requests += int(requests)
                entity.total_tokens += int(total_tokens)
                entity.total_cost_usd += float(total_cost)
                if channel_name and not entity.channel_name:
                    entity.channel_name = channel_name

            for values in dimension_buckets:
                key = (
                    day_key,
                    str(values["dimension_type"]),
                    str(values["dimension_id"]),
                )
                entity = dimension_entities.get(key)
                if entity is None:
                    entity = OverviewDimensionDailyStatsEntity(
                        date=day_key,
                        dimension_type=str(values["dimension_type"]),
                        dimension_id=str(values["dimension_id"]),
                        dimension_name=str(values["dimension_name"]),
                        request_count=0,
                        successful_requests=0,
                        failed_requests=0,
                        latency_ms_sum=0,
                        first_token_latency_ms_sum=0,
                        input_tokens=0,
                        cache_read_input_tokens=0,
                        cache_write_input_tokens=0,
                        output_tokens=0,
                        total_tokens=0,
                        input_cost_usd=0.0,
                        output_cost_usd=0.0,
                        total_cost_usd=0.0,
                    )
                    session.add(entity)
                if values["dimension_name"] and (
                    not entity.dimension_name
                    or entity.dimension_name == entity.dimension_id
                ):
                    entity.dimension_name = str(values["dimension_name"])
                entity.request_count += int(values["request_count"])
                entity.successful_requests += int(values["successful_requests"])
                entity.failed_requests += int(values["failed_requests"])
                entity.latency_ms_sum += int(values["latency_ms_sum"])
                entity.first_token_latency_ms_sum += int(
                    values["first_token_latency_ms_sum"]
                )
                entity.input_tokens += int(values["input_tokens"])
                entity.cache_read_input_tokens += int(values["cache_read_input_tokens"])
                entity.cache_write_input_tokens += int(
                    values["cache_write_input_tokens"]
                )
                entity.output_tokens += int(values["output_tokens"])
                entity.total_tokens += int(values["total_tokens"])
                entity.input_cost_usd += float(values["input_cost_usd"])
                entity.output_cost_usd += float(values["output_cost_usd"])
                entity.total_cost_usd += float(values["total_cost_usd"])

            await session.execute(
                update(RequestLogEntity).where(*day_filters).values(stats_archived=1)
            )
            await session.commit()

    async def create_pending_request_log(
        self,
        *,
        protocol: str,
        user_agent: str,
        requested_group_name: str | None,
        resolved_group_name: str | None,
        upstream_model_name: str | None,
        channel_id: str | None,
        channel_name: str | None,
        gateway_key_id: str | None,
        is_stream: bool,
        request_id: str | None = None,
        request_content: str | None = None,
        request_headers: str | None = None,
    ) -> RequestLogItem:
        return await self.create_request_log(
            protocol=protocol,
            user_agent=user_agent,
            request_id=request_id,
            requested_group_name=requested_group_name,
            resolved_group_name=resolved_group_name,
            upstream_model_name=upstream_model_name,
            channel_id=channel_id,
            channel_name=channel_name,
            gateway_key_id=gateway_key_id,
            status_code=None,
            success=False,
            lifecycle_status=RequestLogLifecycleStatus.CONNECTING,
            is_stream=is_stream,
            first_token_latency_ms=0,
            latency_ms=0,
            input_tokens=0,
            cache_read_input_tokens=0,
            cache_write_input_tokens=0,
            output_tokens=0,
            total_tokens=0,
            input_cost_usd=0.0,
            output_cost_usd=0.0,
            total_cost_usd=0.0,
            request_content=request_content,
            client_request_content=request_content,
            request_headers=request_headers,
            response_content=None,
            attempts=[],
            error_message=None,
        )

    async def create_request_log(
        self,
        *,
        protocol: str,
        user_agent: str,
        requested_group_name: str | None,
        resolved_group_name: str | None,
        upstream_model_name: str | None,
        channel_id: str | None,
        channel_name: str | None,
        gateway_key_id: str | None,
        status_code: int | None,
        success: bool,
        lifecycle_status: RequestLogLifecycleStatus,
        is_stream: bool,
        first_token_latency_ms: int,
        latency_ms: int,
        input_tokens: int,
        output_tokens: int,
        total_tokens: int,
        input_cost_usd: float,
        output_cost_usd: float,
        total_cost_usd: float,
        request_id: str | None = None,
        cache_read_input_tokens: int = 0,
        cache_write_input_tokens: int = 0,
        request_content: str | None = None,
        client_request_content: str | None = None,
        upstream_request_content: str | None = None,
        request_headers: str | None = None,
        upstream_headers: str | None = None,
        upstream_response_headers: str | None = None,
        response_content: str | None = None,
        upstream_response_content: str | None = None,
        upstream_response_distilled: str | None = None,
        client_response_raw_content: str | None = None,
        client_response_headers: str | None = None,
        upstream_protocol: str | None = None,
        attempts: list[dict[str, Any]] | None = None,
        error_message: str | None = None,
    ) -> RequestLogItem:
        item: RequestLogItem
        lifecycle_value = lifecycle_status.value
        async with self._session_factory() as session:
            entity = RequestLogEntity(
                request_id=(request_id or uuid.uuid4().hex).strip()[:64],
                protocol=protocol,
                user_agent=user_agent.strip()[:300],
                requested_group_name=requested_group_name,
                resolved_group_name=resolved_group_name,
                upstream_model_name=upstream_model_name,
                channel_id=channel_id,
                protocol_config_id=_protocol_config_id_for_channel(channel_id),
                channel_name=channel_name,
                gateway_key_id=gateway_key_id,
                status_code=status_code,
                success=1 if success else 0,
                lifecycle_status=lifecycle_value,
                is_stream=1 if is_stream else 0,
                first_token_latency_ms=max(first_token_latency_ms, 0),
                latency_ms=latency_ms,
                input_tokens=max(input_tokens, 0),
                cache_read_input_tokens=max(cache_read_input_tokens, 0),
                cache_write_input_tokens=max(cache_write_input_tokens, 0),
                output_tokens=max(output_tokens, 0),
                total_tokens=max(total_tokens, 0),
                input_cost_usd=max(input_cost_usd, 0.0),
                output_cost_usd=max(output_cost_usd, 0.0),
                total_cost_usd=max(total_cost_usd, 0.0),
                request_content=redact_sensitive_log_content(request_content),
                client_request_content=redact_sensitive_log_content(
                    client_request_content
                    if client_request_content is not None
                    else request_content
                ),
                upstream_request_content=redact_sensitive_log_content(
                    upstream_request_content
                ),
                request_headers=redact_sensitive_header_json(request_headers),
                upstream_headers=redact_sensitive_header_json(upstream_headers),
                upstream_response_headers=redact_sensitive_header_json(
                    upstream_response_headers
                ),
                response_content=redact_sensitive_log_content(response_content),
                upstream_response_content=redact_sensitive_log_content(
                    upstream_response_content
                ),
                upstream_response_distilled=redact_sensitive_log_content(
                    upstream_response_distilled
                ),
                client_response_raw_content=redact_sensitive_log_content(
                    client_response_raw_content
                ),
                client_response_headers=redact_sensitive_header_json(
                    client_response_headers
                ),
                upstream_protocol=upstream_protocol,
                attempts_json=json.dumps(attempts or [], ensure_ascii=True),
                attempt_count=len(attempts or []),
                reasoning_effort=(
                    # The attempt carries the effort the gateway actually
                    # resolved; request_content may have its input stripped by
                    # log filtering, which hides configuration_update items.
                    self._clean_reasoning_effort(
                        _primary_attempt_field(attempts, "reasoning_effort")
                    )
                    or self._extract_reasoning_effort(request_content)
                ),
                primary_credential_id=_primary_attempt_field(attempts, "credential_id"),
                primary_credential_name=_primary_attempt_field(
                    attempts, "credential_name"
                ),
                primary_attempt_channel_id=_primary_attempt_field(
                    attempts, "channel_id"
                ),
                primary_attempt_channel_name=_primary_attempt_field(
                    attempts, "channel_name"
                ),
                error_message=error_message,
                stats_archived=(
                    0 if lifecycle_value in REQUEST_LOG_TERMINAL_STATUSES else 1
                ),
            )
            session.add(entity)
            await self._gateway_key_repo._adjust_gateway_key_spend(
                session,
                gateway_key_id,
                self._gateway_key_spend_contribution(
                    gateway_key_id,
                    lifecycle_value,
                    total_cost_usd,
                ),
            )
            usage_tokens, usage_cost = self._protocol_usage_contribution(
                entity.protocol_config_id,
                lifecycle_value,
                total_tokens,
                total_cost_usd,
            )
            await self._adjust_protocol_usage(
                session,
                entity.protocol_config_id,
                usage_tokens,
                usage_cost,
            )
            await session.commit()
            await session.refresh(entity)
            item = self._to_request_log(entity)
        return item

    async def update_request_log(
        self,
        log_id: int,
        *,
        protocol: str,
        user_agent: str,
        requested_group_name: str | None,
        resolved_group_name: str | None,
        upstream_model_name: str | None,
        channel_id: str | None,
        channel_name: str | None,
        gateway_key_id: str | None,
        status_code: int | None,
        success: bool,
        lifecycle_status: RequestLogLifecycleStatus,
        is_stream: bool,
        first_token_latency_ms: int,
        latency_ms: int,
        input_tokens: int = 0,
        cache_read_input_tokens: int = 0,
        cache_write_input_tokens: int = 0,
        output_tokens: int = 0,
        total_tokens: int = 0,
        input_cost_usd: float = 0.0,
        output_cost_usd: float = 0.0,
        total_cost_usd: float = 0.0,
        request_content: str | None = None,
        client_request_content: str | None = None,
        upstream_request_content: str | None = None,
        response_content: str | None = None,
        upstream_headers: str | None = None,
        upstream_response_headers: str | None = None,
        upstream_response_content: str | None = None,
        upstream_response_distilled: str | None = None,
        client_response_raw_content: str | None = None,
        client_response_headers: str | None = None,
        upstream_protocol: str | None = None,
        attempts: list[dict[str, Any]] | None = None,
        error_message: str | None = None,
    ) -> RequestLogItem | None:
        lifecycle_value = lifecycle_status.value
        async with self._session_factory() as session:
            entity = await session.get(RequestLogEntity, log_id)
            if entity is None:
                return None
            previous_gateway_key_id = entity.gateway_key_id
            previous_spend = self._gateway_key_spend_contribution(
                previous_gateway_key_id,
                entity.lifecycle_status,
                entity.total_cost_usd,
            )
            previous_protocol_config_id = entity.protocol_config_id
            previous_usage_tokens, previous_usage_cost = (
                self._protocol_usage_contribution(
                    previous_protocol_config_id,
                    entity.lifecycle_status,
                    entity.total_tokens,
                    entity.total_cost_usd,
                )
            )
            entity.protocol = protocol
            entity.user_agent = user_agent.strip()[:300]
            entity.requested_group_name = requested_group_name
            entity.resolved_group_name = resolved_group_name
            entity.upstream_model_name = upstream_model_name
            entity.channel_id = channel_id
            entity.protocol_config_id = _protocol_config_id_for_channel(channel_id)
            entity.channel_name = channel_name
            entity.gateway_key_id = gateway_key_id
            entity.status_code = status_code
            entity.success = 1 if success else 0
            entity.lifecycle_status = lifecycle_value
            entity.is_stream = 1 if is_stream else 0
            entity.first_token_latency_ms = max(first_token_latency_ms, 0)
            entity.latency_ms = max(latency_ms, 0)
            entity.input_tokens = max(input_tokens, 0)
            entity.cache_read_input_tokens = max(cache_read_input_tokens, 0)
            entity.cache_write_input_tokens = max(cache_write_input_tokens, 0)
            entity.output_tokens = max(output_tokens, 0)
            entity.total_tokens = max(total_tokens, 0)
            entity.input_cost_usd = max(input_cost_usd, 0.0)
            entity.output_cost_usd = max(output_cost_usd, 0.0)
            entity.total_cost_usd = max(total_cost_usd, 0.0)
            entity.request_content = redact_sensitive_log_content(request_content)
            if client_request_content is not None:
                entity.client_request_content = redact_sensitive_log_content(
                    client_request_content
                )
            if upstream_request_content is not None:
                entity.upstream_request_content = redact_sensitive_log_content(
                    upstream_request_content
                )
            entity.response_content = redact_sensitive_log_content(response_content)
            if upstream_headers is not None:
                entity.upstream_headers = redact_sensitive_header_json(upstream_headers)
            if upstream_response_headers is not None:
                entity.upstream_response_headers = redact_sensitive_header_json(
                    upstream_response_headers
                )
            if upstream_response_content is not None:
                entity.upstream_response_content = redact_sensitive_log_content(
                    upstream_response_content
                )
            if upstream_response_distilled is not None:
                entity.upstream_response_distilled = redact_sensitive_log_content(
                    upstream_response_distilled
                )
            if client_response_raw_content is not None:
                entity.client_response_raw_content = redact_sensitive_log_content(
                    client_response_raw_content
                )
            if client_response_headers is not None:
                entity.client_response_headers = redact_sensitive_header_json(
                    client_response_headers
                )
            if upstream_protocol is not None:
                entity.upstream_protocol = upstream_protocol
            entity.attempts_json = json.dumps(attempts or [], ensure_ascii=True)
            entity.attempt_count = len(attempts or [])
            entity.reasoning_effort = self._clean_reasoning_effort(
                _primary_attempt_field(attempts, "reasoning_effort")
            ) or self._extract_reasoning_effort(request_content)
            entity.error_message = error_message
            entity.stats_archived = (
                0 if lifecycle_value in REQUEST_LOG_TERMINAL_STATUSES else 1
            )
            next_spend = self._gateway_key_spend_contribution(
                gateway_key_id,
                lifecycle_value,
                total_cost_usd,
            )
            if previous_gateway_key_id == gateway_key_id:
                await self._gateway_key_repo._adjust_gateway_key_spend(
                    session,
                    gateway_key_id,
                    next_spend - previous_spend,
                )
            else:
                await self._gateway_key_repo._adjust_gateway_key_spend(
                    session,
                    previous_gateway_key_id,
                    -previous_spend,
                )
                await self._gateway_key_repo._adjust_gateway_key_spend(
                    session,
                    gateway_key_id,
                    next_spend,
                )
            next_usage_tokens, next_usage_cost = self._protocol_usage_contribution(
                entity.protocol_config_id,
                lifecycle_value,
                total_tokens,
                total_cost_usd,
            )
            if previous_protocol_config_id == entity.protocol_config_id:
                await self._adjust_protocol_usage(
                    session,
                    entity.protocol_config_id,
                    next_usage_tokens - previous_usage_tokens,
                    next_usage_cost - previous_usage_cost,
                )
            else:
                await self._adjust_protocol_usage(
                    session,
                    previous_protocol_config_id,
                    -previous_usage_tokens,
                    -previous_usage_cost,
                )
                await self._adjust_protocol_usage(
                    session,
                    entity.protocol_config_id,
                    next_usage_tokens,
                    next_usage_cost,
                )
            await session.commit()
            await session.refresh(entity)
            return self._to_request_log(entity)

    async def update_request_log_runtime(
        self,
        log_id: int,
        *,
        first_token_latency_ms: int | None = None,
        latency_ms: int | None = None,
    ) -> None:
        async with self._session_factory() as session:
            entity = await session.get(RequestLogEntity, log_id)
            if entity is None:
                return
            if first_token_latency_ms is not None:
                entity.first_token_latency_ms = max(first_token_latency_ms, 0)
            if latency_ms is not None:
                entity.latency_ms = max(latency_ms, 0)
            await session.commit()

    async def clear_request_logs(self) -> None:
        await self.persist_request_log_stats(force=True)
        async with self._session_factory() as session:
            await session.execute(delete(RequestLogEntity))
            await session.commit()

    async def prune_request_logs(self) -> None:
        runtime = await self._settings_repo.get_runtime_settings()
        if not runtime["relay_log_keep_enabled"]:
            return
        await self.persist_request_log_stats()
        keep_days = int(runtime["relay_log_keep_period"])
        cutoff = self._request_log_prune_cutoff(
            keep_days=keep_days,
            time_zone=self._runtime_time_zone(runtime),
        )
        async with self._session_factory() as session:
            await session.execute(
                delete(RequestLogEntity).where(RequestLogEntity.created_at < cutoff)
            )
            await session.commit()

    @staticmethod
    def _protocol_usage_contribution(
        protocol_config_id: str | None,
        lifecycle_status: RequestLogLifecycleStatus | str,
        total_tokens: int,
        total_cost_usd: float,
    ) -> tuple[int, float]:
        if not protocol_config_id:
            return 0, 0.0
        lifecycle_value = (
            lifecycle_status.value
            if isinstance(lifecycle_status, RequestLogLifecycleStatus)
            else str(lifecycle_status)
        )
        if lifecycle_value not in REQUEST_LOG_TERMINAL_STATUSES:
            return 0, 0.0
        return max(int(total_tokens), 0), max(float(total_cost_usd), 0.0)

    @staticmethod
    async def _adjust_protocol_usage(
        session: AsyncSession,
        protocol_config_id: str | None,
        token_delta: int,
        cost_delta: float,
    ) -> None:
        if not protocol_config_id or (token_delta == 0 and cost_delta == 0):
            return
        next_tokens = SiteProtocolConfigEntity.spent_tokens + int(token_delta)
        next_cost = SiteProtocolConfigEntity.spent_cost_usd + float(cost_delta)
        await session.execute(
            update(SiteProtocolConfigEntity)
            .where(SiteProtocolConfigEntity.id == protocol_config_id)
            .values(
                spent_tokens=case((next_tokens < 0, 0), else_=next_tokens),
                spent_cost_usd=case((next_cost < 0, 0.0), else_=next_cost),
            )
        )

    @staticmethod
    def _gateway_key_spend_contribution(
        gateway_key_id: str | None,
        lifecycle_status: RequestLogLifecycleStatus | str,
        total_cost_usd: float,
    ) -> float:
        if not gateway_key_id:
            return 0.0
        lifecycle_value = (
            lifecycle_status.value
            if isinstance(lifecycle_status, RequestLogLifecycleStatus)
            else str(lifecycle_status)
        )
        if lifecycle_value not in REQUEST_LOG_TERMINAL_STATUSES:
            return 0.0
        return max(float(total_cost_usd), 0.0)

    async def fail_running_request_logs(
        self, *, interrupted_latency_cap_ms: int | None = None
    ) -> None:
        now = datetime.now(UTC).replace(tzinfo=None)
        latency_cap_ms = (
            max(interrupted_latency_cap_ms, 0)
            if interrupted_latency_cap_ms is not None
            else None
        )
        async with self._session_factory() as session:
            rows = (
                (
                    await session.execute(
                        select(RequestLogEntity).where(
                            RequestLogEntity.lifecycle_status.in_(
                                REQUEST_LOG_RUNNING_STATUSES
                            )
                        )
                    )
                )
                .scalars()
                .all()
            )
            for entity in rows:
                created_at = entity.created_at
                if created_at.tzinfo is not None:
                    created_at = created_at.astimezone(UTC).replace(tzinfo=None)
                elapsed_ms = max(int((now - created_at).total_seconds() * 1000), 0)
                if latency_cap_ms is not None:
                    elapsed_ms = min(elapsed_ms, latency_cap_ms)
                entity.lifecycle_status = RequestLogLifecycleStatus.FAILED.value
                entity.success = 0
                entity.status_code = None
                entity.latency_ms = max(entity.latency_ms, elapsed_ms)
                if not (entity.error_message or "").strip():
                    entity.error_message = (
                        "Request interrupted while the service was not running"
                    )
                entity.stats_archived = 0
            await session.commit()
