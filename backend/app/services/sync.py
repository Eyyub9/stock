from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from uuid import UUID, uuid4
from fastapi import HTTPException
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.models.entities import Category, Check, CheckItem, Customer, Device, Inventory, Payment, Product, StockMovement, SyncReceipt, User, Warehouse, WarehouseTransfer
from app.schemas.api import SyncEvent


def as_uuid(value: str, label: str) -> UUID:
    try:
        return UUID(value)
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(status_code=422, detail=f"{label} must be a UUID.") from exc


def as_decimal(value: object, label: str) -> Decimal:
    try:
        result = Decimal(str(value))
        if not result.is_finite():
            raise InvalidOperation
        return result
    except (InvalidOperation, ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"{label} must be a finite number.") from exc


def as_money(minor: object, label: str) -> Decimal:
    amount = as_decimal(minor, label)
    if amount < 0:
        raise HTTPException(status_code=422, detail=f"{label} cannot be negative.")
    return (amount / Decimal(100)).quantize(Decimal("0.01"))


def parse_datetime(value: object, fallback: datetime | None = None) -> datetime:
    if not value:
        return fallback or datetime.now(timezone.utc)
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return fallback or datetime.now(timezone.utc)


def _upsert_category(session: Session, name: str, user: User) -> Category:
    normalized = (name or "Genel").strip() or "Genel"
    category = session.scalar(select(Category).where(Category.user_id == user.id, func.lower(Category.name) == normalized.lower()))
    if category is None:
        category = Category(user_id=user.id, name=normalized)
        session.add(category)
        session.flush()
    return category


def apply_event(session: Session, event: SyncEvent, user: User) -> dict[str, object]:
    prior = session.scalar(select(SyncReceipt).where(SyncReceipt.user_id == user.id, SyncReceipt.idempotency_key == event.idempotency_key))
    if prior:
        return {"status": "synced", "serverId": str(prior.entity_id), "duplicate": True}
    entity_id = as_uuid(event.entity_id, "entityId")
    data = event.payload
    now = datetime.now(timezone.utc)
    if event.device_id:
        device_id = as_uuid(event.device_id, "deviceId")
        device = session.get(Device, device_id)
        if device and device.user_id != user.id:
            raise HTTPException(status_code=403, detail="Device is registered to another user.")
        if not device:
            device = Device(id=device_id, user_id=user.id, name="Stock mobile")
            session.add(device)
        device.last_seen_at = now
    if event.operation not in {"create", "update", "delete", "snapshot"}:
        raise HTTPException(status_code=422, detail="Unsupported sync operation.")

    if event.entity_type == "warehouse":
        if event.operation == "delete":
            row = session.scalar(select(Warehouse).where(Warehouse.id == entity_id, Warehouse.user_id == user.id))
            if row is not None:
                row.active = False
                row.updated_at = now
        else:
            name = str(data.get("name", "")).strip()
            code = str(data.get("code", "")).strip().upper()
            row = session.scalar(select(Warehouse).where(Warehouse.id == entity_id, Warehouse.user_id == user.id))
            if row is None:
                row = session.scalar(select(Warehouse).where(Warehouse.user_id == user.id, func.upper(Warehouse.code) == code))
                if row is not None:
                    entity_id = row.id
                else:
                    row = Warehouse(id=entity_id, user_id=user.id, name="", code="")
            if row.user_id not in {None, user.id}:
                raise HTTPException(status_code=404, detail="Warehouse not found.")
            row.name = name
            row.code = code
            row.address = str(data.get("address", ""))
            row.description = str(data.get("description", ""))
            row.active = bool(data.get("active", True))
            if not row.name or not row.code:
                raise HTTPException(status_code=422, detail="Warehouse name and code are required.")
            row.updated_at = now
            session.add(row)

    elif event.entity_type == "category":
        name = str(data.get("name", "")).strip()
        if not name:
            raise HTTPException(status_code=422, detail="Category name is required.")
        category = session.scalar(select(Category).where(Category.id == entity_id, Category.user_id == user.id))
        same_name = session.scalar(select(Category).where(Category.user_id == user.id, func.lower(Category.name) == name.lower()))
        if same_name and same_name.id != entity_id:
            # The mobile SQLite category and server category IDs may differ; resolve by name.
            entity_id = same_name.id
        else:
            category = category or Category(id=entity_id, user_id=user.id, name=name)
            if category is not None and category.user_id not in {None, user.id}:
                raise HTTPException(status_code=404, detail="Category not found.")
            category.name = name
            category.updated_at = now
            session.add(category)

    elif event.entity_type == "customer":
        row = session.scalar(select(Customer).where(Customer.id == entity_id, Customer.user_id == user.id)) or Customer(id=entity_id, user_id=user.id, name="")
        if event.operation == "delete":
            row.deleted_at = now
        else:
            row.name = str(data.get("name", "")).strip()
            row.phone = str(data.get("phone", ""))
            row.notes = str(data.get("notes", ""))
            if not row.name:
                raise HTTPException(status_code=422, detail="Customer name is required.")
            session.add(row)
        row.updated_at = now

    elif event.entity_type == "product":
        row = session.scalar(select(Product).where(Product.id == entity_id, Product.user_id == user.id)) or Product(id=entity_id, user_id=user.id, name="", code="")
        if event.operation == "delete":
            row.active = False
            row.deleted_at = parse_datetime(data.get("deletedAt"), now)
        else:
            name = str(data.get("name", "")).strip()
            code = str(data.get("code", "")).strip()
            barcode = data.get("barcode")
            if not name or not code:
                raise HTTPException(status_code=422, detail="Product name and code are required.")
            category = _upsert_category(session, str(data.get("category", "Genel")), user)
            row.name = name
            row.code = code
            row.barcode = str(barcode) if barcode else None
            row.barcode_type = data.get("barcodeType")
            row.category_id = category.id
            row.category = category.name
            row.brand = str(data.get("brand", ""))
            row.description = str(data.get("description", ""))
            row.unit = str(data.get("unit", "Adet"))
            row.purchase_price = as_decimal(data.get("purchasePrice", 0), "purchasePrice")
            row.sale_price = as_decimal(data.get("salePrice", 0), "salePrice")
            row.min_stock = as_decimal(data.get("minStock", 0), "minStock")
            image_uri = data.get("imageUri")
            if isinstance(image_uri, str) and (image_uri.startswith("https://") or image_uri.startswith("/uploads/")):
                row.image_uri = image_uri
            row.active = bool(data.get("active", True))
            if row.purchase_price < 0 or row.sale_price < 0 or row.min_stock < 0:
                raise HTTPException(status_code=422, detail="Product prices and minimum stock cannot be negative.")
            row.deleted_at = None
            session.add(row)
        row.updated_at = now

    elif event.entity_type == "check":
        row = session.scalar(select(Check).where(Check.id == entity_id, Check.user_id == user.id).with_for_update())
        if event.operation == "update" and row is not None:
            if data.get("paymentStatus") in {"unpaid", "partial", "paid"}:
                row.payment_status = str(data["paymentStatus"])
                row.updated_at = now
        elif event.operation == "delete":
            if row and row.status == "active":
                row.status = "cancelled"
        else:
            incoming_check_key = str(data.get("idempotencyKey") or event.idempotency_key)
            if row is not None and row.status == "completed" and row.idempotency_key != incoming_check_key:
                raise HTTPException(status_code=409, detail="Check ID already exists with a different idempotency key.")
            row = row or Check(id=entity_id, user_id=user.id, check_number="", idempotency_key=event.idempotency_key)
            customer_value = data.get("customerId")
            row.check_number = str(data.get("checkNumber", "")).strip()
            row.status = str(data.get("status", "completed"))
            if row.status != "completed":
                raise HTTPException(status_code=422, detail="Only completed checks can be synchronized.")
            total_minor = as_decimal(data.get("totalMinor", 0), "totalMinor")
            if total_minor != total_minor.to_integral_value():
                raise HTTPException(status_code=422, detail="Check total must be expressed in whole minor units.")
            row.subtotal = as_money(total_minor, "totalMinor")
            row.discount_total = Decimal("0.00")
            row.grand_total = row.subtotal
            row.initial_payment_type = data.get("initialPaymentType")
            row.payment_status = str(data.get("paymentStatus", "unpaid"))
            row.customer_id = as_uuid(str(customer_value), "customerId") if customer_value else None
            if row.customer_id and session.scalar(select(Customer.id).where(Customer.id == row.customer_id, Customer.user_id == user.id)) is None:
                raise HTTPException(status_code=409, detail="Check customer does not belong to this account.")
            row.created_at = parse_datetime(data.get("createdAt"), event.created_at or now)
            row.completed_at = parse_datetime(data.get("completedAt"), now)
            row.updated_at = now
            row.idempotency_key = incoming_check_key
            if row.payment_status not in {"unpaid", "partial", "paid"}:
                raise HTTPException(status_code=422, detail="Check payment status is invalid.")
            if row.initial_payment_type not in {"cash", "card", "credit"}:
                raise HTTPException(status_code=422, detail="Check payment type is invalid.")
            if row.initial_payment_type == "credit" and row.payment_status != "paid" and row.customer_id is None:
                raise HTTPException(status_code=422, detail="Unpaid credit checks require a customer.")
            session.add(row)
            session.flush()
            line_total_minor = 0
            for item in data.get("items", []):
                product_id = as_uuid(str(item.get("productId")), "productId")
                warehouse_id = as_uuid(str(item.get("warehouseId")), "warehouseId")
                if session.scalar(select(Product.id).where(Product.id == product_id, Product.user_id == user.id)) is None or session.scalar(select(Warehouse.id).where(Warehouse.id == warehouse_id, Warehouse.user_id == user.id)) is None:
                    raise HTTPException(status_code=409, detail="Check item product or warehouse does not belong to this account.")
                old = session.scalar(select(CheckItem).where(CheckItem.user_id == user.id, CheckItem.check_id == entity_id, CheckItem.product_id == product_id, CheckItem.warehouse_id == warehouse_id))
                if old:
                    continue
                quantity = as_decimal(item.get("quantity"), "quantity")
                unit_price_minor = as_decimal(item.get("unitPriceMinor", 0), "unitPriceMinor")
                line_minor = as_decimal(item.get("lineTotalMinor", 0), "lineTotalMinor")
                if quantity <= 0 or unit_price_minor < 0 or line_minor < 0:
                    raise HTTPException(status_code=422, detail="Check item quantities and prices are invalid.")
                if quantity.quantize(Decimal("0.001")) != quantity or unit_price_minor != unit_price_minor.to_integral_value() or line_minor != line_minor.to_integral_value():
                    raise HTTPException(status_code=422, detail="Check item quantity and minor-unit prices must use supported precision.")
                expected_line_minor = (quantity * unit_price_minor).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                if line_minor != expected_line_minor:
                    raise HTTPException(status_code=422, detail="Check item line total does not match its quantity and price.")
                line_total_minor += int(line_minor)
                session.add(CheckItem(
                    id=UUID(str(item.get("id"))) if item.get("id") else uuid4(),
                    user_id=user.id, check_id=entity_id, product_id=product_id, warehouse_id=warehouse_id,
                    product_name_snapshot=str(item.get("name", "")), barcode_snapshot=item.get("barcode"),
                    unit_snapshot=str(item.get("unit", "Adet")), quantity=quantity,
                    unit_price=(unit_price_minor / Decimal(100)).quantize(Decimal("0.01")),
                    line_total=(line_minor / Decimal(100)).quantize(Decimal("0.01")),
                    created_at=parse_datetime(item.get("createdAt"), now), updated_at=now,
                ))
                movement_value = item.get("movementId")
                if movement_value:
                    movement_id = as_uuid(str(movement_value), "movementId")
                    prior_movement = session.scalar(select(StockMovement).where(StockMovement.id == movement_id, StockMovement.user_id == user.id))
                    if prior_movement is None:
                        inventory = session.scalar(select(Inventory).where(
                            Inventory.user_id == user.id, Inventory.product_id == product_id,
                            Inventory.warehouse_id == warehouse_id,
                        ).with_for_update())
                        if inventory is None or inventory.quantity < quantity:
                            raise HTTPException(status_code=409, detail=f"Stock conflict: server inventory is lower than this offline sale ({item.get('name', 'product')}).")
                        inventory.quantity -= quantity
                        inventory.updated_at = now
                        session.add(StockMovement(
                            id=movement_id, user_id=user.id, idempotency_key=str(movement_id), product_id=product_id,
                            warehouse_id=warehouse_id, check_id=entity_id, type="sale", quantity=-quantity,
                            note=f"Satış {row.check_number}", user_name=str(item.get("userName", "")),
                            created_at=parse_datetime(item.get("movementCreatedAt"), now), updated_at=now,
                        ))
                    receipt_exists = session.scalar(select(SyncReceipt).where(SyncReceipt.user_id == user.id, SyncReceipt.idempotency_key == str(movement_id)))
                    if receipt_exists is None:
                        session.add(SyncReceipt(user_id=user.id, idempotency_key=str(movement_id), entity_type="stock_movement", entity_id=movement_id))
            if line_total_minor != int(total_minor):
                raise HTTPException(status_code=422, detail="Check total does not match its item snapshots.")
            initial_payments: list[tuple[UUID, str, Decimal, str, datetime]] = []
            paid_minor = 0
            cash_minor = 0
            card_minor = 0
            for payment in data.get("payments", []):
                payment_id = as_uuid(str(payment.get("id")), "paymentId")
                amount_minor = as_decimal(payment.get("amountMinor", 0), "amountMinor")
                method = str(payment.get("method", ""))
                payment_key = str(payment.get("idempotencyKey", ""))
                if amount_minor != amount_minor.to_integral_value() or amount_minor <= 0 or method not in {"cash", "card"} or not payment_key:
                    raise HTTPException(status_code=422, detail="Initial payment data is invalid.")
                paid_minor += int(amount_minor)
                if method == "cash":
                    cash_minor += int(amount_minor)
                else:
                    card_minor += int(amount_minor)
                initial_payments.append((payment_id, method, as_money(amount_minor, "amountMinor"), payment_key, parse_datetime(payment.get("createdAt"), now)))
            if paid_minor > int(total_minor):
                raise HTTPException(status_code=422, detail="Initial payments exceed the check total.")
            expected_status = "paid" if paid_minor == int(total_minor) else "partial" if paid_minor > 0 else "unpaid"
            if row.payment_status != expected_status:
                raise HTTPException(status_code=422, detail="Check payment status does not match its payment records.")
            if row.initial_payment_type == "cash" and (cash_minor != int(total_minor) or card_minor != 0):
                raise HTTPException(status_code=422, detail="Cash checks must be paid fully in cash.")
            if row.initial_payment_type == "card" and (card_minor != int(total_minor) or cash_minor != 0):
                raise HTTPException(status_code=422, detail="Card checks must be paid fully by card.")
            for payment_id, method, amount, payment_key, payment_created_at in initial_payments:
                session.add(Payment(
                    id=payment_id, user_id=user.id, check_id=entity_id, amount=amount, payment_method=method,
                    idempotency_key=payment_key, created_at=payment_created_at, updated_at=now,
                ))
                if session.scalar(select(SyncReceipt).where(SyncReceipt.user_id == user.id, SyncReceipt.idempotency_key == payment_key)) is None:
                    session.add(SyncReceipt(user_id=user.id, idempotency_key=payment_key, entity_type="payment", entity_id=payment_id))

    elif event.entity_type == "payment":
        row = session.scalar(select(Payment).where(Payment.id == entity_id, Payment.user_id == user.id))
        if row is None:
            check_id = as_uuid(str(data.get("checkId")), "checkId")
            check = session.scalar(select(Check).where(Check.id == check_id, Check.user_id == user.id).with_for_update())
            if not check:
                raise HTTPException(status_code=409, detail="Payment depends on a check that has not synchronized yet.")
            amount = as_money(data.get("amountMinor", 0), "amountMinor")
            method = str(data.get("method", ""))
            paid = session.scalar(select(func.coalesce(func.sum(Payment.amount), 0)).where(Payment.user_id == user.id, Payment.check_id == check_id)) or Decimal("0")
            if amount <= 0 or method not in {"cash", "card"}:
                raise HTTPException(status_code=422, detail="Payment amount or method is invalid.")
            if paid + amount > check.grand_total:
                raise HTTPException(status_code=409, detail="Payment exceeds the check balance.")
            row = Payment(id=entity_id, user_id=user.id, check_id=check_id, amount=amount, payment_method=method, idempotency_key=event.idempotency_key, created_at=parse_datetime(data.get("createdAt"), now), updated_at=now)
            session.add(row)
            session.flush()
            new_paid = paid + amount
            check.payment_status = "paid" if new_paid >= check.grand_total else "partial"
            check.updated_at = now

    elif event.entity_type == "inventory":
        if event.operation != "snapshot":
            raise HTTPException(status_code=422, detail="Inventory accepts snapshot operations only.")
        product_id = as_uuid(str(data.get("productId")), "productId")
        warehouse_id = as_uuid(str(data.get("warehouseId")), "warehouseId")
        quantity = as_decimal(data.get("quantity"), "quantity")
        if quantity < 0:
            raise HTTPException(status_code=422, detail="Inventory snapshot cannot be negative.")
        if session.scalar(select(Product.id).where(Product.id == product_id, Product.user_id == user.id)) is None or session.scalar(select(Warehouse.id).where(Warehouse.id == warehouse_id, Warehouse.user_id == user.id)) is None:
            raise HTTPException(status_code=409, detail="Inventory snapshot dependencies have not synchronized yet.")
        inventory = session.scalar(select(Inventory).where(Inventory.user_id == user.id, Inventory.product_id == product_id, Inventory.warehouse_id == warehouse_id).with_for_update())
        if inventory and inventory.baseline_at is not None:
            raise HTTPException(status_code=409, detail="Inventory already has a server baseline; reconcile this device before importing its opening balance.")
        if inventory and inventory.quantity != 0:
            raise HTTPException(status_code=409, detail="Server inventory already has stock; opening balance was not overwritten.")
        inventory = inventory or Inventory(user_id=user.id, product_id=product_id, warehouse_id=warehouse_id, quantity=Decimal("0"))
        inventory.quantity = quantity
        inventory.baseline_at = parse_datetime(data.get("snapshotAt"), now)
        inventory.updated_at = now
        session.add(inventory)

    elif event.entity_type == "stock_movement":
        if session.scalar(select(StockMovement.id).where(StockMovement.id == entity_id, StockMovement.user_id == user.id)) is None:
            product_id = as_uuid(str(data.get("productId")), "productId")
            warehouse_id = as_uuid(str(data.get("warehouseId")), "warehouseId")
            movement_type = str(data.get("type", ""))
            quantity = as_decimal(data.get("quantity"), "quantity")
            product = session.scalar(select(Product).where(Product.id == product_id, Product.user_id == user.id))
            warehouse = session.scalar(select(Warehouse).where(Warehouse.id == warehouse_id, Warehouse.user_id == user.id, Warehouse.active.is_(True)))
            if not product or not warehouse:
                raise HTTPException(status_code=409, detail="Movement dependency has not synchronized yet.")
            inventory = session.scalar(select(Inventory).where(Inventory.user_id == user.id, Inventory.product_id == product_id, Inventory.warehouse_id == warehouse_id).with_for_update())
            if inventory is None:
                inventory = Inventory(user_id=user.id, product_id=product_id, warehouse_id=warehouse_id, quantity=Decimal("0"))
                session.add(inventory)
                session.flush()
            movement_created_at = parse_datetime(data.get("createdAt"), event.created_at or now)
            is_before_baseline = inventory.baseline_at is not None and movement_created_at <= inventory.baseline_at
            if movement_type not in {"in", "out", "adjustment", "transfer", "sale"}:
                raise HTTPException(status_code=422, detail="Unsupported stock movement type.")
            if movement_type == "adjustment" and quantity < 0:
                raise HTTPException(status_code=422, detail="Adjustment quantity cannot be negative.")
            if movement_type in {"in", "out", "transfer"} and quantity <= 0:
                raise HTTPException(status_code=422, detail="Stock movement amount must be positive.")
            if movement_type == "sale" and quantity >= 0:
                raise HTTPException(status_code=422, detail="Sale movement amount must be negative.")
            if is_before_baseline:
                next_quantity = inventory.quantity
            elif movement_type == "adjustment":
                next_quantity = quantity
            elif movement_type in {"in", "out", "sale"}:
                delta = quantity if movement_type == "sale" else quantity if movement_type == "in" else -quantity
                next_quantity = inventory.quantity + delta
            elif movement_type == "transfer":
                # Legacy transfer rows do not identify a destination warehouse.
                # Keep the event for history without applying an ambiguous stock delta.
                next_quantity = inventory.quantity
            else:
                raise HTTPException(status_code=422, detail="Unsupported stock movement type.")
            if next_quantity < 0:
                raise HTTPException(status_code=409, detail="Stock conflict: server inventory is lower than this offline sale.")
            inventory.quantity = next_quantity
            inventory.updated_at = now
            check_value = data.get("checkId")
            movement_check_id = as_uuid(str(check_value), "checkId") if check_value else None
            if movement_check_id and session.scalar(select(Check.id).where(Check.id == movement_check_id, Check.user_id == user.id)) is None:
                raise HTTPException(status_code=409, detail="Movement check does not belong to this account.")
            session.add(StockMovement(
                id=entity_id, user_id=user.id, idempotency_key=event.idempotency_key, product_id=product_id,
                warehouse_id=warehouse_id, check_id=movement_check_id,
                type=movement_type, quantity=quantity, note=str(data.get("note", "")),
                user_name=str(data.get("userName", "")), created_at=movement_created_at, updated_at=now,
            ))

    elif event.entity_type == "warehouse_transfer":
        if event.operation != "create":
            raise HTTPException(status_code=422, detail="Warehouse transfers are immutable after creation.")
        product_id = as_uuid(str(data.get("productId")), "productId")
        source_id = as_uuid(str(data.get("sourceWarehouseId")), "sourceWarehouseId")
        destination_id = as_uuid(str(data.get("destinationWarehouseId")), "destinationWarehouseId")
        source_movement_id = as_uuid(str(data.get("sourceMovementId")), "sourceMovementId")
        destination_movement_id = as_uuid(str(data.get("destinationMovementId")), "destinationMovementId")
        quantity = as_decimal(data.get("quantity"), "quantity")
        if source_id == destination_id:
            raise HTTPException(status_code=422, detail="Source and destination warehouses must differ.")
        if quantity <= 0 or quantity.quantize(Decimal("0.001")) != quantity:
            raise HTTPException(status_code=422, detail="Transfer quantity must be positive with at most three decimal places.")
        product = session.scalar(select(Product).where(Product.id == product_id, Product.user_id == user.id, Product.active.is_(True)))
        source = session.scalar(select(Warehouse).where(Warehouse.id == source_id, Warehouse.user_id == user.id, Warehouse.active.is_(True)))
        destination = session.scalar(select(Warehouse).where(Warehouse.id == destination_id, Warehouse.user_id == user.id, Warehouse.active.is_(True)))
        if not product or not source or not destination:
            raise HTTPException(status_code=409, detail="Transfer product or warehouse does not belong to this account or is inactive.")
        source_stock = session.scalar(select(Inventory).where(Inventory.user_id == user.id, Inventory.product_id == product_id, Inventory.warehouse_id == source_id).with_for_update())
        if source_stock is None or source_stock.quantity < quantity:
            raise HTTPException(status_code=409, detail="Stock conflict: the source warehouse does not have enough stock.")
        destination_stock = session.scalar(select(Inventory).where(Inventory.user_id == user.id, Inventory.product_id == product_id, Inventory.warehouse_id == destination_id).with_for_update())
        if session.scalar(select(StockMovement.id).where(StockMovement.id.in_([source_movement_id, destination_movement_id]))) is not None:
            raise HTTPException(status_code=409, detail="Transfer movement IDs already exist.")
        source_stock.quantity -= quantity
        source_stock.updated_at = now
        if destination_stock is None:
            destination_stock = Inventory(user_id=user.id, product_id=product_id, warehouse_id=destination_id, quantity=Decimal("0"))
            session.add(destination_stock)
        destination_stock.quantity += quantity
        destination_stock.updated_at = now
        session.add(WarehouseTransfer(
            id=entity_id, user_id=user.id, product_id=product_id,
            source_warehouse_id=source_id, destination_warehouse_id=destination_id,
            source_movement_id=source_movement_id, destination_movement_id=destination_movement_id,
            quantity=quantity, idempotency_key=event.idempotency_key,
            created_at=parse_datetime(data.get("createdAt"), event.created_at or now),
        ))
        transfer_note = f"Depo transferi {source.code} → {destination.code}"
        session.add_all([
            StockMovement(id=source_movement_id, user_id=user.id, idempotency_key=str(source_movement_id), product_id=product_id, warehouse_id=source_id, type="out", quantity=quantity, note=transfer_note, user_name=str(data.get("userName", "")), created_at=now, updated_at=now),
            StockMovement(id=destination_movement_id, user_id=user.id, idempotency_key=str(destination_movement_id), product_id=product_id, warehouse_id=destination_id, type="in", quantity=quantity, note=transfer_note, user_name=str(data.get("userName", "")), created_at=now, updated_at=now),
            SyncReceipt(user_id=user.id, idempotency_key=str(source_movement_id), entity_type="stock_movement", entity_id=source_movement_id),
            SyncReceipt(user_id=user.id, idempotency_key=str(destination_movement_id), entity_type="stock_movement", entity_id=destination_movement_id),
        ])
    else:
        raise HTTPException(status_code=422, detail="Unknown sync entity type.")

    session.flush()
    session.add(SyncReceipt(user_id=user.id, idempotency_key=event.idempotency_key, entity_type=event.entity_type, entity_id=entity_id))
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        existing_receipt = session.scalar(select(SyncReceipt).where(SyncReceipt.user_id == user.id, SyncReceipt.idempotency_key == event.idempotency_key))
        if existing_receipt:
            return {"status": "synced", "serverId": str(existing_receipt.entity_id), "duplicate": True}
        raise HTTPException(status_code=409, detail="A unique value conflicts with an existing server record.") from exc
    return {"status": "synced", "serverId": str(entity_id), "duplicate": False}

