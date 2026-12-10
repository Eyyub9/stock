"""Add nullable ownership and tenant-scoped uniqueness without reassigning legacy rows."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

revision = "0002_user_isolation_admin"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

OWNED_TABLES = (
    "categories", "warehouses", "customers", "products", "inventory", "checks",
    "check_items", "payments", "stock_movements", "sync_receipts",
)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())
    if "users" not in tables:
        raise RuntimeError("The users table must exist before ownership can be added.")

    # Preserve existing records as unassigned (NULL). They remain invisible to all accounts
    # until a deliberate, audited ownership process is implemented.
    for table in OWNED_TABLES:
        if table not in tables:
            continue
        columns = {col["name"] for col in inspect(bind).get_columns(table)}
        if "user_id" not in columns:
            op.add_column(table, sa.Column("user_id", sa.Uuid(), nullable=True))
            op.create_foreign_key(f"fk_{table}_user_id_users", table, "users", ["user_id"], ["id"])
        indexes = inspect(bind).get_indexes(table)
        for index in indexes:
            if not index.get("unique") or index.get("duplicates_constraint"):
                continue
            cols = tuple(index.get("column_names") or ())
            if cols in {
                ("name",), ("code",), ("barcode",), ("check_number",), ("idempotency_key",),
            }:
                op.drop_index(index["name"], table_name=table)
        for constraint in inspect(bind).get_unique_constraints(table):
            cols = tuple(constraint.get("column_names") or ())
            old = {
                "inventory": {("product_id", "warehouse_id")},
                "check_items": {("check_id", "product_id", "warehouse_id")},
            }.get(table, set())
            if cols in old and constraint.get("name"):
                op.drop_constraint(constraint["name"], table, type_="unique")

    # Include the already-owned device table and index, if an older database lacks them.
    if "devices" in tables:
        device_columns = {col["name"] for col in inspect(bind).get_columns("devices")}
        if "user_id" not in device_columns:
            op.add_column("devices", sa.Column("user_id", sa.Uuid(), nullable=True))
            op.create_foreign_key("fk_devices_user_id_users", "devices", "users", ["user_id"], ["id"])

    desired = (
        ("categories", ("user_id", "name")),
        ("warehouses", ("user_id", "code")),
        ("products", ("user_id", "code")),
        ("products", ("user_id", "barcode")),
        ("inventory", ("user_id", "product_id", "warehouse_id")),
        ("checks", ("user_id", "check_number")),
        ("checks", ("user_id", "idempotency_key")),
        ("check_items", ("user_id", "check_id", "product_id", "warehouse_id")),
    )
    for real, columns in desired:
        if real in tables and not any(tuple(idx.get("column_names") or ()) == columns and idx.get("unique") for idx in inspect(bind).get_indexes(real)) and not any(tuple(c.get("column_names") or ()) == columns for c in inspect(bind).get_unique_constraints(real)):
            op.create_index(f"uq_{real}_{'_'.join(columns)}", real, list(columns), unique=True)

    for table in ("payments", "stock_movements", "sync_receipts"):
        if table not in tables:
            continue
        columns = ("user_id", "idempotency_key")
        existing = inspect(bind)
        if not any(tuple(idx.get("column_names") or ()) == columns and idx.get("unique") for idx in existing.get_indexes(table)) and not any(tuple(c.get("column_names") or ()) == columns for c in existing.get_unique_constraints(table)):
            op.create_index(f"uq_{table}_user_idempotency", table, list(columns), unique=True)

    for table in (*OWNED_TABLES, "devices"):
        if table not in tables:
            continue
        index_name = f"ix_{table}_user_id"
        if not any(index.get("name") == index_name for index in inspect(bind).get_indexes(table)):
            op.create_index(index_name, table, ["user_id"], unique=False)

    if "admin_audit_logs" not in tables:
        op.create_table(
            "admin_audit_logs",
            sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
            sa.Column("actor_user_id", sa.Uuid(), nullable=False),
            sa.Column("target_user_id", sa.Uuid(), nullable=False),
            sa.Column("action", sa.String(length=40), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_admin_audit_logs_actor_user_id", "admin_audit_logs", ["actor_user_id"])
        op.create_index("ix_admin_audit_logs_target_user_id", "admin_audit_logs", ["target_user_id"])


def downgrade() -> None:
    # Ownership backfills and tenant-scoped indexes are intentionally forward-only. A data-
    # preserving downgrade requires an explicit operator migration for this installation.
    raise RuntimeError("This migration is forward-only to protect tenant ownership data.")
