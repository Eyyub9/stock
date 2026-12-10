from datetime import datetime
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing import Annotated, Any

NonEmpty = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class LoginRequest(BaseModel):
    username: NonEmpty
    password: Annotated[str, StringConstraints(min_length=1, max_length=512)]


class AdminUserCreate(BaseModel):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=100)]
    password: Annotated[str, StringConstraints(min_length=12, max_length=512)]
    role: Annotated[str, StringConstraints(pattern="^(manager|staff)$")] = "staff"


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class SyncEvent(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")
    idempotency_key: Annotated[str, StringConstraints(min_length=1, max_length=200)] = Field(alias="idempotencyKey")
    entity_type: Annotated[str, StringConstraints(min_length=1, max_length=40)] = Field(alias="entityType")
    entity_id: Annotated[str, StringConstraints(min_length=1, max_length=64)] = Field(alias="entityId")
    operation: Annotated[str, StringConstraints(min_length=1, max_length=20)]
    payload: dict[str, Any]
    created_at: datetime | None = Field(default=None, alias="createdAt")
    device_id: str | None = Field(default=None, alias="deviceId")


class CustomerCreate(BaseModel):
    name: NonEmpty
    phone: str = ""
    notes: str = ""


class ProductCreate(BaseModel):
    name: NonEmpty
    code: NonEmpty
    barcode: str | None = None
    barcode_type: str | None = Field(default=None, alias="barcodeType")
    category: str = "Genel"
    brand: str = ""
    description: str = ""
    unit: str = "Adet"
    purchase_price: Decimal = Field(default=Decimal("0"), ge=0, alias="purchasePrice")
    sale_price: Decimal = Field(default=Decimal("0"), ge=0, alias="salePrice")
    min_stock: Decimal = Field(default=Decimal("0"), ge=0, alias="minStock")
    model_config = ConfigDict(populate_by_name=True)

