"""widen aggregate stats columns to bigint

Revision ID: b7c1d3e5a9f2
Revises: a2d4f6b8c0e1
Create Date: 2026-12-23 14:20:00.000000

"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.types import TypeEngine

revision: str = "b7c1d3e5a9f2"
down_revision: Union[str, Sequence[str], None] = "a2d4f6b8c0e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

BIGINT_COLUMNS: dict[str, tuple[str, ...]] = {
    "request_log_daily_stats": (
        "wait_time_ms",
        "input_tokens",
        "cache_read_input_tokens",
        "cache_write_input_tokens",
        "output_tokens",
        "total_tokens",
    ),
    "overview_dimension_daily_stats": (
        "latency_ms_sum",
        "first_token_latency_ms_sum",
        "input_tokens",
        "cache_read_input_tokens",
        "cache_write_input_tokens",
        "output_tokens",
        "total_tokens",
    ),
    "overview_model_daily_stats": ("total_tokens",),
    "overview_channel_daily_stats": ("total_tokens",),
    "imported_stats_daily": ("input_token", "output_token", "wait_time"),
    "imported_stats_total": ("input_token", "output_token", "wait_time"),
}


def _alter(existing_type: TypeEngine, column_type: TypeEngine, cast_type: str) -> None:
    for table_name, column_names in BIGINT_COLUMNS.items():
        with op.batch_alter_table(table_name) as batch_op:
            for column_name in column_names:
                batch_op.alter_column(
                    column_name,
                    existing_type=existing_type,
                    type_=column_type,
                    existing_nullable=False,
                    postgresql_using=f"{column_name}::{cast_type}",
                )


def upgrade() -> None:
    _alter(sa.Integer(), sa.BigInteger(), "bigint")


def downgrade() -> None:
    # Requires shrinking data first: current values already exceed int32.
    _alter(sa.BigInteger(), sa.Integer(), "integer")
