from uuid import uuid4
from decimal import Decimal
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.database import session as db_session
import app.main as api_main
from app.main import app
from app.models import Base


def make_client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db_session.SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    api_main.SessionLocal = db_session.SessionLocal
    return TestClient(app), engine


def token_for(client: TestClient) -> str:
    response = client.post("/api/auth/login", json={"username": "admin", "password": "test-password-123"})
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


DEVICE_ID = uuid4()


def post_event(client: TestClient, token: str, entity_type: str, entity_id: str, payload: dict, key: str | None = None, device_id=None):
    return client.post("/api/sync/events", headers={"Authorization": f"Bearer {token}"}, json={
        "idempotencyKey": key or str(uuid4()), "entityType": entity_type, "entityId": entity_id,
        "operation": "create", "payload": payload, "deviceId": str(device_id or DEVICE_ID),
    })


def test_login_authentication_and_idempotent_product_sync():
    client, engine = make_client()
    try:
        with client:
            assert client.get("/api/products").status_code == 401
            token = token_for(client)
            warehouse_id = uuid4(); category_id = uuid4(); product_id = uuid4()
            assert post_event(client, token, "warehouse", str(warehouse_id), {"name": "Main", "code": "MAIN"}).status_code == 200
            assert post_event(client, token, "category", str(category_id), {"name": "Tools"}).status_code == 200
            payload = {"id": str(product_id), "name": "Drill", "code": "D-1", "barcode": "HW:DRILL", "barcodeType": "qr", "category": "Tools", "unit": "Adet", "purchasePrice": 10.25, "salePrice": 15.5, "minStock": 1}
            first = post_event(client, token, "product", str(product_id), payload, "product-create-1")
            again = post_event(client, token, "product", str(product_id), payload, "product-create-1")
            assert first.status_code == 200 and again.json()["duplicate"] is True
            assert client.get("/api/products", headers={"Authorization": f"Bearer {token}"}).json()[0]["code"] == "D-1"
    finally:
        engine.dispose()


def test_sale_stock_conflict_is_not_acknowledged_and_payment_is_idempotent():
    client, engine = make_client()
    try:
        with client:
            token = token_for(client)
            warehouse_id = uuid4(); category_id = uuid4(); product_id = uuid4(); customer_id = uuid4(); check_id = uuid4(); item_id = uuid4()
            assert post_event(client, token, "warehouse", str(warehouse_id), {"name": "Main", "code": "MAIN"}).status_code == 200
            assert post_event(client, token, "category", str(category_id), {"name": "Tools"}).status_code == 200
            assert post_event(client, token, "customer", str(customer_id), {"name": "A Customer", "phone": ""}).status_code == 200
            assert post_event(client, token, "product", str(product_id), {"name": "Bolt", "code": "B-1", "category": "Tools", "unit": "Adet", "salePrice": 10}).status_code == 200
            stock = post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(product_id), "warehouseId": str(warehouse_id), "type": "in", "quantity": 2}, "stock-in-1")
            assert stock.status_code == 200
            check_payload = {"id": str(check_id), "checkNumber": "C-1", "status": "completed", "customerId": str(customer_id), "totalMinor": 1000, "initialPaymentType": "credit", "paymentStatus": "unpaid", "idempotencyKey": "check-1", "items": [{"id": str(item_id), "productId": str(product_id), "warehouseId": str(warehouse_id), "name": "Bolt", "unit": "Adet", "quantity": 1, "unitPriceMinor": 1000, "lineTotalMinor": 1000}]}
            assert post_event(client, token, "check", str(check_id), check_payload, "check-1").status_code == 200
            payment_id = uuid4(); payment_payload = {"id": str(payment_id), "checkId": str(check_id), "amountMinor": 500, "method": "cash"}
            paid = post_event(client, token, "payment", str(payment_id), payment_payload, "payment-1")
            duplicate = post_event(client, token, "payment", str(payment_id), payment_payload, "payment-1")
            assert paid.status_code == 200 and duplicate.json()["duplicate"] is True
            assert Decimal(client.get("/api/customers", headers={"Authorization": f"Bearer {token}"}).json()[0]["balance"]) == Decimal("5.00")
            conflict = post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(product_id), "warehouseId": str(warehouse_id), "checkId": str(check_id), "type": "sale", "quantity": -3}, "sale-conflict")
            assert conflict.status_code == 409
            assert "conflict" in conflict.json()["detail"].lower()
    finally:
        engine.dispose()


def test_multi_item_sale_rolls_back_check_and_all_stock_on_one_conflict():
    client, engine = make_client()
    try:
        with client:
            token = token_for(client)
            warehouse_id = uuid4(); category_id = uuid4(); customer_id = uuid4()
            first_product = uuid4(); second_product = uuid4()
            first_movement = uuid4(); second_movement = uuid4(); check_id = uuid4()
            assert post_event(client, token, "warehouse", str(warehouse_id), {"name": "Main", "code": "MAIN"}).status_code == 200
            assert post_event(client, token, "category", str(category_id), {"name": "Tools"}).status_code == 200
            assert post_event(client, token, "customer", str(customer_id), {"name": "A Customer"}).status_code == 200
            for product_id, code in ((first_product, "P-1"), (second_product, "P-2")):
                assert post_event(client, token, "product", str(product_id), {"name": code, "code": code, "category": "Tools", "unit": "Adet", "salePrice": 10}).status_code == 200
            assert post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(first_product), "warehouseId": str(warehouse_id), "type": "in", "quantity": 2}).status_code == 200
            assert post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(second_product), "warehouseId": str(warehouse_id), "type": "in", "quantity": 0.5}).status_code == 200
            payload = {
                "id": str(check_id), "checkNumber": "C-ATOMIC", "status": "completed",
                "customerId": str(customer_id), "totalMinor": 2000, "initialPaymentType": "credit",
                "paymentStatus": "unpaid", "idempotencyKey": "check-atomic", "items": [
                    {"id": str(uuid4()), "movementId": str(first_movement), "productId": str(first_product), "warehouseId": str(warehouse_id), "name": "P-1", "unit": "Adet", "quantity": 1, "unitPriceMinor": 1000, "lineTotalMinor": 1000},
                    {"id": str(uuid4()), "movementId": str(second_movement), "productId": str(second_product), "warehouseId": str(warehouse_id), "name": "P-2", "unit": "Adet", "quantity": 1, "unitPriceMinor": 1000, "lineTotalMinor": 1000},
                ],
            }
            conflict = post_event(client, token, "check", str(check_id), payload, "check-atomic")
            assert conflict.status_code == 409
            assert client.get("/api/checks", headers={"Authorization": f"Bearer {token}"}).json() == []
            inventory = client.get("/api/inventory", headers={"Authorization": f"Bearer {token}"}).json()
            quantities = {row["productId"]: float(row["quantity"]) for row in inventory}
            assert quantities[str(first_product)] == 2
            assert quantities[str(second_product)] == 0.5
    finally:
        engine.dispose()


def test_warehouse_with_same_code_resolves_to_existing_server_id():
    client, engine = make_client()
    try:
        with client:
            token = token_for(client)
            first_id = uuid4(); second_device_id = uuid4()
            first = post_event(client, token, "warehouse", str(first_id), {"name": "Main", "code": "MAIN"}, "warehouse-device-1")
            second = client.post("/api/sync/events", headers={"Authorization": f"Bearer {token}"}, json={
                "idempotencyKey": "warehouse-device-2", "entityType": "warehouse", "entityId": str(second_device_id),
                "operation": "create", "payload": {"name": "Main", "code": "main"}, "deviceId": str(uuid4()),
            })
            assert first.status_code == 200 and second.status_code == 200
            assert second.json()["serverId"] == first.json()["serverId"]
            assert len(client.get("/api/warehouses", headers={"Authorization": f"Bearer {token}"}).json()) == 1
    finally:
        engine.dispose()


def test_user_isolation_admin_suspend_resume_and_delete():
    client, engine = make_client()
    try:
        with client:
            admin_token = token_for(client)
            admin_headers = {"Authorization": f"Bearer {admin_token}"}
            self_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
            assert client.patch(f"/api/admin/users/{self_id}/active?active=false", headers=admin_headers).status_code == 409
            assert client.delete(f"/api/admin/users/{self_id}", headers=admin_headers).status_code == 409

            created = client.post("/api/admin/users", headers=admin_headers, json={"username": "second-user", "password": "secure-test-password-123", "role": "manager"})
            assert created.status_code == 201, created.text
            second_token = client.post("/api/auth/login", json={"username": "second-user", "password": "secure-test-password-123"}).json()["access_token"]
            second_headers = {"Authorization": f"Bearer {second_token}"}
            assert client.get("/api/admin/users", headers=second_headers).status_code == 403

            admin_warehouse = uuid4(); admin_product = uuid4()
            assert post_event(client, admin_token, "warehouse", str(admin_warehouse), {"name": "Admin depot", "code": "SAME"}).status_code == 200
            assert post_event(client, admin_token, "product", str(admin_product), {"name": "Admin drill", "code": "SAME-PRODUCT", "barcode": "SAME-BARCODE", "category": "Tools"}).status_code == 200
            other_warehouse = uuid4(); other_product = uuid4()
            second_device = uuid4()
            assert post_event(client, second_token, "warehouse", str(other_warehouse), {"name": "Second depot", "code": "SAME"}, device_id=second_device).status_code == 200
            assert post_event(client, second_token, "product", str(other_product), {"name": "Second drill", "code": "SAME-PRODUCT", "barcode": "SAME-BARCODE", "category": "Tools"}, device_id=second_device).status_code == 200
            assert [row["id"] for row in client.get("/api/products", headers=admin_headers).json()] == [str(admin_product)]
            assert [row["id"] for row in client.get("/api/products", headers=second_headers).json()] == [str(other_product)]
            assert len(client.get("/api/sync/changes", headers=admin_headers).json()["products"]) == 1
            assert len(client.get("/api/sync/changes", headers=second_headers).json()["products"]) == 1

            suspended = client.patch(f"/api/admin/users/{created.json()['id']}/active?active=false", headers=admin_headers)
            assert suspended.status_code == 200 and suspended.json()["active"] is False
            assert client.get("/api/products", headers=second_headers).status_code == 401
            assert client.post("/api/auth/login", json={"username": "second-user", "password": "secure-test-password-123"}).status_code == 401
            assert client.patch(f"/api/admin/users/{created.json()['id']}/active?active=true", headers=admin_headers).status_code == 200
            assert client.get("/api/products", headers=second_headers).status_code == 200

            assert client.delete(f"/api/admin/users/{created.json()['id']}", headers=admin_headers).status_code == 204
            assert client.get("/api/products", headers=second_headers).status_code == 401
    finally:
        engine.dispose()


def test_warehouse_transfer_is_atomic_and_idempotent():
    client, engine = make_client()
    try:
        with client:
            token = token_for(client)
            headers = {"Authorization": f"Bearer {token}"}
            source = uuid4(); destination = uuid4(); product = uuid4()
            assert post_event(client, token, "warehouse", str(source), {"name": "Source", "code": "SRC"}).status_code == 200
            assert post_event(client, token, "warehouse", str(destination), {"name": "Destination", "code": "DST"}).status_code == 200
            assert post_event(client, token, "product", str(product), {"name": "Wire", "code": "WIRE", "unit": "Metre"}).status_code == 200
            assert post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(product), "warehouseId": str(source), "type": "in", "quantity": 10}, "transfer-stock-in").status_code == 200
            transfer_id = uuid4(); out_id = uuid4(); in_id = uuid4()
            payload = {"id": str(transfer_id), "productId": str(product), "sourceWarehouseId": str(source), "destinationWarehouseId": str(destination), "quantity": 3.5, "sourceMovementId": str(out_id), "destinationMovementId": str(in_id)}
            transfer = client.post("/api/sync/events", headers=headers, json={"idempotencyKey": "transfer-1", "entityType": "warehouse_transfer", "entityId": str(transfer_id), "operation": "create", "payload": payload})
            repeated = client.post("/api/sync/events", headers=headers, json={"idempotencyKey": "transfer-1", "entityType": "warehouse_transfer", "entityId": str(transfer_id), "operation": "create", "payload": payload})
            assert transfer.status_code == 200, transfer.text
            assert repeated.json()["duplicate"] is True
            stock = client.get("/api/inventory", headers=headers).json()
            by_warehouse = {row["warehouseId"]: Decimal(row["quantity"]) for row in stock}
            assert by_warehouse[str(source)] == Decimal("6.500")
            assert by_warehouse[str(destination)] == Decimal("3.500")
            assert len(client.get("/api/warehouse-transfers", headers=headers).json()) == 1
            movements = client.get("/api/stock-movements", headers=headers).json()
            assert sum(row["note"].startswith("Depo transferi") for row in movements) == 2
    finally:
        engine.dispose()


def test_two_offline_devices_conflict_without_double_spending_stock():
    client, engine = make_client()
    try:
        with client:
            token = token_for(client)
            source = uuid4(); product = uuid4(); device_a = uuid4(); device_b = uuid4()
            assert post_event(client, token, "warehouse", str(source), {"name": "Main", "code": "MAIN"}, device_id=device_a).status_code == 200
            assert post_event(client, token, "product", str(product), {"name": "Rope", "code": "ROPE", "unit": "Metre"}, device_id=device_a).status_code == 200
            assert post_event(client, token, "stock_movement", str(uuid4()), {"productId": str(product), "warehouseId": str(source), "type": "in", "quantity": 10}, "offline-stock-in", device_a).status_code == 200

            def offline_sale(device, quantity, check_number):
                check_id = uuid4(); item_id = uuid4(); movement_id = uuid4(); payment_id = uuid4()
                total_minor = quantity * 100
                payload = {
                    "id": str(check_id), "checkNumber": check_number, "status": "completed",
                    "totalMinor": total_minor, "initialPaymentType": "cash", "paymentStatus": "paid",
                    "idempotencyKey": 'check-' + check_number,
                    "items": [{"id": str(item_id), "movementId": str(movement_id), "productId": str(product), "warehouseId": str(source), "name": "Rope", "unit": "Metre", "quantity": quantity, "unitPriceMinor": 100, "lineTotalMinor": total_minor}],
                    "payments": [{"id": str(payment_id), "amountMinor": total_minor, "method": "cash", "idempotencyKey": 'payment-' + check_number}],
                }
                return post_event(client, token, "check", str(check_id), payload, 'check-' + check_number, device)

            first = offline_sale(device_a, 5, 'DEVICE-A')
            second = offline_sale(device_b, 7, 'DEVICE-B')
            assert first.status_code == 200, first.text
            assert second.status_code == 409 and 'stock conflict' in second.json()['detail'].lower()
            assert len(client.get('/api/checks', headers={"Authorization": f"Bearer {token}"}).json()) == 1
            inventory = client.get('/api/inventory', headers={"Authorization": f"Bearer {token}"}).json()
            assert inventory[0]['quantity'] == '5.000'
    finally:
        engine.dispose()


def test_product_photos_require_owner_auth_and_valid_image_bytes(tmp_path):
    import app.main as api_main

    client, engine = make_client()
    previous_upload_dir = api_main.settings.upload_dir
    api_main.settings.upload_dir = str(tmp_path)
    try:
        with client:
            admin_token = token_for(client)
            admin_headers = {"Authorization": f"Bearer {admin_token}"}
            username = 'photo-user-' + uuid4().hex[:12]
            created = client.post('/api/admin/users', headers=admin_headers, json={"username": username, "password": "photo-test-password-123", "role": "manager"})
            assert created.status_code == 201
            photo_token = client.post('/api/auth/login', json={"username": username, "password": "photo-test-password-123"}).json()['access_token']
            photo_headers = {"Authorization": f"Bearer {photo_token}"}
            product_id = uuid4()
            assert post_event(client, photo_token, 'product', str(product_id), {"name": "Lamp", "code": "LAMP"}, device_id=uuid4()).status_code == 200
            bad = client.post(f'/api/products/{product_id}/photo', headers=photo_headers, files={"file": ("bad.jpg", b"not an image", "image/jpeg")})
            assert bad.status_code == 415
            uploaded_bytes = b"\xff\xd8\xfftest-private-jpeg"
            uploaded = client.post(f'/api/products/{product_id}/photo', headers=photo_headers, files={"file": ("lamp.jpg", uploaded_bytes, "image/jpeg")})
            assert uploaded.status_code == 200, uploaded.text
            assert client.get(f'/api/products/{product_id}/photo', headers=photo_headers).content == uploaded_bytes
            assert client.get(f'/api/products/{product_id}/photo', headers=admin_headers).status_code == 404
            assert client.get('/uploads/' + str(product_id) + '.jpg').status_code == 404
            assert client.delete(f"/api/admin/users/{created.json()['id']}", headers=admin_headers).status_code == 204
            assert not (tmp_path / created.json()['id']).exists()
    finally:
        api_main.settings.upload_dir = previous_upload_dir
        engine.dispose()
