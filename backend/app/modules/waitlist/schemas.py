from datetime import datetime

from pydantic import BaseModel, EmailStr, Field

from app.modules.waitlist.models import WaitlistStatus


class WaitlistIn(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    email: EmailStr
    phone: str | None = Field(default=None, max_length=30)
    quantity: int = Field(ge=1, le=50)
    consent: bool
    website: str | None = None  # honeypot


class WaitlistJoinOut(BaseModel):
    position: int
    quantity: int
    already: bool


class WaitlistRow(BaseModel):
    id: str
    position: int | None
    name: str
    email: str
    phone: str | None
    quantity: int
    status: WaitlistStatus
    created_at: datetime
    hold_until: datetime | None


class NotifyOut(BaseModel):
    notified: int
    free_seats: int


class WaitlistOverview(BaseModel):
    enabled: bool  # a página pública oferece a fila
    event_status: str
    free_seats: int  # vagas livres agora, sem as guardadas para quem já foi chamado
    hold_hours: int
    rows: list[WaitlistRow]


class WaitlistEnabledIn(BaseModel):
    enabled: bool


class WaitlistAddIn(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    email: EmailStr
    phone: str | None = Field(default=None, max_length=30)
    quantity: int = Field(ge=1, le=50)
