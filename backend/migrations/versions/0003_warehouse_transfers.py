"""Add auditable atomic warehouse transfers."""
from alembic import op
from app.models.entities import WarehouseTransfer

revision = "0003_warehouse_transfers"
down_revision = "0002_user_isolation_admin"
branch_labels = None
depends_on = None


def upgrade() -> None:
    WarehouseTransfer.__table__.create(bind=op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("Warehouse transfer history is retained; this migration is forward-only.")
