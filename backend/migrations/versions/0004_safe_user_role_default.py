"""Default newly inserted users to the least privileged role."""
from alembic import op
import sqlalchemy as sa

revision = "0004_safe_user_role_default"
down_revision = "0003_warehouse_transfers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("users", "role", existing_type=sa.String(length=20), server_default="staff")


def downgrade() -> None:
    raise RuntimeError("User roles are security sensitive; this migration is forward-only.")
