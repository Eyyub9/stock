from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4
import logging
import shutil
from fastapi import Depends, FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.core.config import get_settings
from app.core.security import decode_access_token, hash_password, make_access_token, verify_password
from app.database.session import SessionLocal, get_session
from app.models.entities import AdminAuditLog, Category, Check, CheckItem, Customer, Device, Inventory, Payment, Product, StockMovement, SyncReceipt, User, Warehouse, WarehouseTransfer
from app.schemas.api import AdminUserCreate, CustomerCreate, LoginRequest, ProductCreate, SyncEvent, TokenResponse
from app.services.sync import apply_event

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("stock-api")
settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info("Starting Stock Warehouse API.")
    if len(settings.jwt_secret_key) < 32:
        raise RuntimeError("JWT_SECRET_KEY must contain at least 32 characters.")
    Path(settings.upload_dir).mkdir(parents=True, exist_ok=True)
    logger.info("Private upload storage is ready.")
    if settings.initial_admin_password:
        logger.info("Checking initial admin bootstrap state.")
        with SessionLocal() as session:
            admin = session.scalar(select(User).where(User.username == settings.initial_admin_username))
            if admin is None:
                session.add(User(username=settings.initial_admin_username, password_hash=hash_password(settings.initial_admin_password), role="admin", active=True))
                session.commit()
                logger.info("Initial admin account created.")
    yield


app = FastAPI(title="Stock Warehouse API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origin_list, allow_credentials=True, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Device-ID"])
Path(settings.upload_dir).mkdir(parents=True, exist_ok=True)
bearer = HTTPBearer(auto_error=False)


def current_user(credentials: HTTPAuthorizationCredentials | None = Depends(bearer), session: Session = Depends(get_session)) -> User:
    if credentials is None:
        raise HTTPException(status_code=401, detail="Bearer token required.", headers={"WWW-Authenticate": "Bearer"})
    try:
        subject = decode_access_token(credentials.credentials).get("sub")
        user = session.get(User, UUID(subject)) if subject else None
    except Exception as exc:
        logger.info("Rejected invalid authentication token: %s", type(exc).__name__)
        user = None
    if not user or not user.active:
        raise HTTPException(status_code=401, detail="Invalid or expired token.", headers={"WWW-Authenticate": "Bearer"})
    return user


def require_manager(user: User = Depends(current_user)) -> User:
    if user.role not in {"admin", "manager"}:
        raise HTTPException(status_code=403, detail="Manager role required.")
    return user


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin role required.")
    return user


def login(request: LoginRequest, session: Session) -> TokenResponse:
    user = session.scalar(select(User).where(func.lower(User.username) == request.username.lower()))
    if not user or not user.active or not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Username or password is incorrect.")
    return TokenResponse(access_token=make_access_token(str(user.id)))


@app.get("/health")
def health(session: Session = Depends(get_session)) -> dict[str, str]:
    try:
        session.execute(text("SELECT 1"))
        return {"status": "ok", "database": "ok"}
    except Exception as exc:
        logger.error("Database health check failed: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail={"status": "unavailable", "database": "error"}) from exc


@app.post("/api/auth/login", response_model=TokenResponse)
def auth_login(request: LoginRequest, session: Session = Depends(get_session)) -> TokenResponse:
    return login(request, session)


@app.get("/api/auth/me")
def auth_me(user: User = Depends(current_user)) -> dict[str, str]:
    return {"id": str(user.id), "username": user.username, "role": user.role}


@app.get("/api/admin/users")
def admin_list_users(session: Session = Depends(get_session), _: User = Depends(require_admin)) -> list[dict[str, object]]:
    users = session.scalars(select(User).order_by(User.created_at.desc())).all()
    return [{"id": str(row.id), "username": row.username, "role": row.role, "active": row.active, "createdAt": row.created_at} for row in users]


@app.post("/api/admin/users", status_code=201)
def admin_create_user(body: AdminUserCreate, session: Session = Depends(get_session), actor: User = Depends(require_admin)) -> dict[str, str]:
    if body.role == "admin":
        raise HTTPException(status_code=422, detail="Use the protected bootstrap process to create another administrator.")
    row = User(username=body.username.strip(), password_hash=hash_password(body.password), role=body.role, active=True)
    session.add(row)
    session.flush()
    session.add(AdminAuditLog(actor_user_id=actor.id, target_user_id=row.id, action="user_created"))
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="Username already exists.") from exc
    return {"id": str(row.id)}


@app.get("/api/admin/users/{user_id}")
def admin_user_detail(user_id: str, session: Session = Depends(get_session), _: User = Depends(require_admin)) -> dict[str, object]:
    try:
        target = session.get(User, UUID(user_id))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="User ID must be a UUID.") from exc
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"id": str(target.id), "username": target.username, "role": target.role, "active": target.active, "createdAt": target.created_at}


@app.patch("/api/admin/users/{user_id}/active")
def admin_set_user_active(user_id: str, active: bool = Query(...), session: Session = Depends(get_session), actor: User = Depends(require_admin)) -> dict[str, object]:
    try:
        target = session.scalar(select(User).where(User.id == UUID(user_id)).with_for_update())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="User ID must be a UUID.") from exc
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if not active and target.id == actor.id:
        raise HTTPException(status_code=409, detail="You cannot suspend your own account.")
    if not active and target.role == "admin" and target.active:
        active_admins = session.scalar(select(func.count()).select_from(User).where(User.role == "admin", User.active.is_(True))) or 0
        if active_admins <= 1:
            raise HTTPException(status_code=409, detail="The last active administrator cannot be suspended.")
    target.active = active
    target.updated_at = datetime.now(timezone.utc)
    session.add(AdminAuditLog(actor_user_id=actor.id, target_user_id=target.id, action="user_activated" if active else "user_suspended"))
    session.commit()
    return {"id": str(target.id), "active": target.active}


@app.delete("/api/admin/users/{user_id}", status_code=204)
def admin_delete_user(user_id: str, session: Session = Depends(get_session), actor: User = Depends(require_admin)) -> None:
    try:
        target = session.scalar(select(User).where(User.id == UUID(user_id)).with_for_update())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="User ID must be a UUID.") from exc
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if target.id == actor.id:
        raise HTTPException(status_code=409, detail="You cannot delete your own account.")
    if target.role == "admin" and target.active:
        active_admins = session.scalar(select(func.count()).select_from(User).where(User.role == "admin", User.active.is_(True))) or 0
        if active_admins <= 1:
            raise HTTPException(status_code=409, detail="The last active administrator cannot be deleted.")
    target_id = target.id
    session.add(AdminAuditLog(actor_user_id=actor.id, target_user_id=target_id, action="user_deleted"))
    # Delete only rows explicitly owned by the target. Legacy NULL-owned rows remain untouched.
    for model in (CheckItem, Payment, StockMovement, WarehouseTransfer, Inventory, Check, Product, Customer, Warehouse, Category, Device, SyncReceipt):
        session.execute(delete(model).where(model.user_id == target_id))
    session.delete(target)
    session.commit()
    upload_root = Path(settings.upload_dir).resolve()
    user_uploads = (upload_root / str(target_id)).resolve()
    if user_uploads.parent == upload_root and user_uploads.is_dir():
        try:
            shutil.rmtree(user_uploads)
        except OSError as exc:
            logger.warning("Could not remove a user's private upload directory: %s", type(exc).__name__)


@app.post("/api/sync/events")
def sync_event(event: SyncEvent, session: Session = Depends(get_session), user: User = Depends(require_manager)) -> dict[str, object]:
    try:
        return apply_event(session, event, user)
    except HTTPException:
        session.rollback()
        raise
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="A unique value conflicts with an existing server record.") from exc
    except Exception:
        session.rollback()
        logger.exception("Sync event failed for %s/%s", event.entity_type, event.entity_id)
        raise HTTPException(status_code=500, detail="Sync event could not be applied.")


@app.get("/api/categories")
def list_categories(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, str]]:
    return [{"id": str(row.id), "name": row.name} for row in session.scalars(select(Category).where(Category.user_id == user.id).order_by(Category.name)).all()]


@app.get("/api/warehouses")
def list_warehouses(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Warehouse).where(Warehouse.user_id == user.id, Warehouse.active.is_(True)).order_by(Warehouse.name)).all()
    return [{"id": str(row.id), "name": row.name, "code": row.code, "address": row.address, "description": row.description} for row in rows]


@app.get("/api/products")
def list_products(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Product).where(Product.user_id == user.id, Product.deleted_at.is_(None), Product.active.is_(True)).order_by(Product.name)).all()
    return [{"id": str(p.id), "name": p.name, "code": p.code, "barcode": p.barcode, "barcodeType": p.barcode_type, "category": p.category, "purchasePrice": p.purchase_price, "salePrice": p.sale_price, "unit": p.unit, "imageUri": p.image_uri, "updatedAt": p.updated_at} for p in rows]


@app.post("/api/products")
def create_product(body: ProductCreate, session: Session = Depends(get_session), user: User = Depends(require_manager)) -> dict[str, str]:
    category_name = body.category.strip() or "Genel"
    category = session.scalar(select(Category).where(Category.user_id == user.id, func.lower(Category.name) == category_name.lower()))
    if category is None:
        category = Category(user_id=user.id, name=category_name)
        session.add(category)
        session.flush()
    product_data = body.model_dump(exclude={"category"})
    product_data["name"] = body.name.strip()
    product_data["code"] = body.code.strip()
    product = Product(id=uuid4(), user_id=user.id, category_id=category.id, category=category_name, **product_data)
    session.add(product)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="Product code or barcode already exists.") from exc
    return {"id": str(product.id)}


@app.post("/api/products/{product_id}/photo")
async def upload_product_photo(product_id: str, file: UploadFile = File(...), session: Session = Depends(get_session), user: User = Depends(require_manager)) -> dict[str, str]:
    try:
        product_uuid = UUID(product_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Product ID must be a UUID.") from exc
    product = session.scalar(select(Product).where(Product.id == product_uuid, Product.user_id == user.id))
    if product is None:
        raise HTTPException(status_code=404, detail="Product not found.")
    if file.content_type not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(status_code=415, detail="Only JPEG, PNG and WebP photos are supported.")
    content = await file.read(8 * 1024 * 1024 + 1)
    if len(content) > 8 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Photo must be 8 MB or smaller.")
    extension = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[file.content_type]
    valid_signature = (
        (extension == ".jpg" and content.startswith(b"\xff\xd8\xff"))
        or (extension == ".png" and content.startswith(b"\x89PNG\r\n\x1a\n"))
        or (extension == ".webp" and len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP")
    )
    if not valid_signature:
        raise HTTPException(status_code=415, detail="Uploaded content does not match its image type.")
    user_directory = Path(settings.upload_dir) / str(user.id)
    user_directory.mkdir(parents=True, exist_ok=True)
    destination = user_directory / f"{product.id}{extension}"
    destination.write_bytes(content)
    product.image_uri = f"/api/products/{product.id}/photo"
    product.updated_at = datetime.now(timezone.utc)
    session.commit()
    return {"imageUri": product.image_uri}


@app.get("/api/products/{product_id}/photo")
def get_product_photo(product_id: str, session: Session = Depends(get_session), user: User = Depends(current_user)) -> FileResponse:
    try:
        product_uuid = UUID(product_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Product ID must be a UUID.") from exc
    product = session.scalar(select(Product).where(Product.id == product_uuid, Product.user_id == user.id))
    if product is None or not product.image_uri:
        raise HTTPException(status_code=404, detail="Product photo not found.")
    path = Path(settings.upload_dir) / str(user.id) / f"{product.id}"
    for extension, media_type in ((".jpg", "image/jpeg"), (".png", "image/png"), (".webp", "image/webp")):
        candidate = path.with_suffix(extension)
        if candidate.is_file():
            return FileResponse(candidate, media_type=media_type)
    raise HTTPException(status_code=404, detail="Product photo not found.")


@app.get("/api/customers")
def list_customers(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Customer).where(Customer.user_id == user.id, Customer.deleted_at.is_(None)).order_by(Customer.name)).all()
    result = []
    for customer in rows:
        total = session.scalar(select(func.coalesce(func.sum(Check.grand_total), 0)).where(Check.user_id == user.id, Check.customer_id == customer.id, Check.status == "completed")) or Decimal("0")
        paid = session.scalar(select(func.coalesce(func.sum(Payment.amount), 0)).join(Check, Payment.check_id == Check.id).where(Payment.user_id == user.id, Check.user_id == user.id, Check.customer_id == customer.id, Check.status == "completed")) or Decimal("0")
        result.append({"id": str(customer.id), "name": customer.name, "phone": customer.phone, "notes": customer.notes, "balance": max(Decimal("0"), total - paid)})
    return result


@app.post("/api/customers")
def create_customer(body: CustomerCreate, session: Session = Depends(get_session), user: User = Depends(require_manager)) -> dict[str, str]:
    row = Customer(user_id=user.id, name=body.name.strip(), phone=body.phone.strip(), notes=body.notes.strip())
    session.add(row)
    session.commit()
    return {"id": str(row.id)}


@app.get("/api/inventory")
def list_inventory(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Inventory).where(Inventory.user_id == user.id).order_by(Inventory.warehouse_id, Inventory.product_id)).all()
    return [{"productId": str(row.product_id), "warehouseId": str(row.warehouse_id), "quantity": row.quantity, "baselineAt": row.baseline_at, "updatedAt": row.updated_at} for row in rows]


@app.get("/api/stock-movements")
def list_stock_movements(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(StockMovement).where(StockMovement.user_id == user.id).order_by(StockMovement.created_at.desc()).limit(500)).all()
    return [{"id": str(row.id), "productId": str(row.product_id), "warehouseId": str(row.warehouse_id), "checkId": str(row.check_id) if row.check_id else None, "type": row.type, "quantity": row.quantity, "note": row.note, "createdAt": row.created_at} for row in rows]


@app.get("/api/warehouse-transfers")
def list_warehouse_transfers(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(WarehouseTransfer).where(WarehouseTransfer.user_id == user.id).order_by(WarehouseTransfer.created_at.desc()).limit(500)).all()
    return [{"id": str(row.id), "productId": str(row.product_id), "sourceWarehouseId": str(row.source_warehouse_id), "destinationWarehouseId": str(row.destination_warehouse_id), "quantity": row.quantity, "createdAt": row.created_at} for row in rows]


@app.get("/api/checks")
def list_checks(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Check).where(Check.user_id == user.id).order_by(Check.created_at.desc()).limit(500)).all()
    return [{"id": str(row.id), "checkNumber": row.check_number, "status": row.status, "grandTotal": row.grand_total, "paymentStatus": row.payment_status, "customerId": str(row.customer_id) if row.customer_id else None, "createdAt": row.created_at} for row in rows]


@app.get("/api/payments")
def list_payments(session: Session = Depends(get_session), user: User = Depends(current_user)) -> list[dict[str, object]]:
    rows = session.scalars(select(Payment).where(Payment.user_id == user.id).order_by(Payment.created_at.desc()).limit(1000)).all()
    return [{"id": str(row.id), "checkId": str(row.check_id), "amount": row.amount, "paymentMethod": row.payment_method, "createdAt": row.created_at} for row in rows]


@app.get("/api/sync/changes")
def sync_changes(since: datetime | None = Query(default=None), session: Session = Depends(get_session), user: User = Depends(current_user)) -> dict[str, object]:
    cursor = since or datetime(1970, 1, 1, tzinfo=timezone.utc)
    changed = lambda model: model.updated_at >= cursor
    categories = session.scalars(select(Category).where(Category.user_id == user.id, changed(Category)).limit(5000)).all()
    warehouses = session.scalars(select(Warehouse).where(Warehouse.user_id == user.id, changed(Warehouse)).limit(5000)).all()
    products = session.scalars(select(Product).where(Product.user_id == user.id, changed(Product)).limit(5000)).all()
    customers = session.scalars(select(Customer).where(Customer.user_id == user.id, changed(Customer)).limit(5000)).all()
    inventory = session.scalars(select(Inventory).where(Inventory.user_id == user.id, changed(Inventory)).limit(5000)).all()
    checks = session.scalars(select(Check).where(Check.user_id == user.id, changed(Check)).limit(5000)).all()
    check_ids = [row.id for row in checks]
    check_items = session.scalars(select(CheckItem).where(CheckItem.user_id == user.id, (CheckItem.updated_at >= cursor) | (CheckItem.check_id.in_(check_ids) if check_ids else False)).limit(10000)).all()
    payments = session.scalars(select(Payment).where(Payment.user_id == user.id, changed(Payment)).limit(10000)).all()
    movements = session.scalars(select(StockMovement).where(StockMovement.user_id == user.id, changed(StockMovement)).limit(10000)).all()
    return {
        "serverTime": datetime.now(timezone.utc),
        "categories": [{"id": str(r.id), "name": r.name} for r in categories],
        "warehouses": [{"id": str(r.id), "name": r.name, "code": r.code, "address": r.address, "description": r.description, "active": r.active, "updatedAt": r.updated_at} for r in warehouses],
        "products": [{"id": str(r.id), "name": r.name, "code": r.code, "barcode": r.barcode, "barcodeType": r.barcode_type, "categoryId": str(r.category_id) if r.category_id else None, "category": r.category, "brand": r.brand, "description": r.description, "unit": r.unit, "purchasePrice": r.purchase_price, "salePrice": r.sale_price, "minStock": r.min_stock, "imageUri": r.image_uri, "active": r.active, "createdAt": r.created_at, "updatedAt": r.updated_at, "deletedAt": r.deleted_at} for r in products],
        "customers": [{"id": str(r.id), "name": r.name, "phone": r.phone, "notes": r.notes, "createdAt": r.created_at, "updatedAt": r.updated_at, "deletedAt": r.deleted_at} for r in customers],
        "inventory": [{"productId": str(r.product_id), "warehouseId": str(r.warehouse_id), "quantity": r.quantity, "updatedAt": r.updated_at} for r in inventory],
        "checks": [{"id": str(r.id), "checkNumber": r.check_number, "status": r.status, "subtotal": r.subtotal, "grandTotal": r.grand_total, "initialPaymentType": r.initial_payment_type, "paymentStatus": r.payment_status, "customerId": str(r.customer_id) if r.customer_id else None, "createdAt": r.created_at, "updatedAt": r.updated_at, "completedAt": r.completed_at, "idempotencyKey": r.idempotency_key} for r in checks],
        "checkItems": [{"id": str(r.id), "checkId": str(r.check_id), "productId": str(r.product_id), "warehouseId": str(r.warehouse_id), "productName": r.product_name_snapshot, "barcode": r.barcode_snapshot, "unit": r.unit_snapshot, "quantity": r.quantity, "unitPrice": r.unit_price, "lineTotal": r.line_total, "createdAt": r.created_at, "updatedAt": r.updated_at} for r in check_items],
        "payments": [{"id": str(r.id), "checkId": str(r.check_id), "amount": r.amount, "method": r.payment_method, "createdAt": r.created_at, "updatedAt": r.updated_at, "idempotencyKey": r.idempotency_key} for r in payments],
        "stockMovements": [{"id": str(r.id), "idempotencyKey": r.idempotency_key, "productId": str(r.product_id), "warehouseId": str(r.warehouse_id), "checkId": str(r.check_id) if r.check_id else None, "type": r.type, "quantity": r.quantity, "note": r.note, "userName": r.user_name, "createdAt": r.created_at, "updatedAt": r.updated_at} for r in movements],
        "warehouseTransfers": [{"id": str(r.id), "productId": str(r.product_id), "sourceWarehouseId": str(r.source_warehouse_id), "destinationWarehouseId": str(r.destination_warehouse_id), "quantity": r.quantity, "createdAt": r.created_at} for r in session.scalars(select(WarehouseTransfer).where(WarehouseTransfer.user_id == user.id, WarehouseTransfer.created_at >= cursor).limit(5000)).all()],
    }

