"""lista de espera do evento (liga/desliga)

Revision ID: a41c7d2e9b30
Revises: ed5d85431fb7
Create Date: 2026-12-17 12:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = 'a41c7d2e9b30'
down_revision: str | None = 'ed5d85431fb7'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('events', sa.Column('waitlist_enabled', sa.Boolean(), server_default='1', nullable=False))


def downgrade() -> None:
    op.drop_column('events', 'waitlist_enabled')
