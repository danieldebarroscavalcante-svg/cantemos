"""Lista de espera no painel: acompanhar a fila, chamar, incluir, remover e ligar/desligar."""

import csv
import io
import logging

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.core.deps import get_current_user
from app.db.session import get_db
from app.modules.auth.models import User
from app.modules.events.router import EDIT_ROLES, VIEW_ROLES, _event_for
from app.modules.waitlist import service
from app.modules.waitlist.schemas import (
    NotifyOut,
    WaitlistAddIn,
    WaitlistEnabledIn,
    WaitlistIn,
    WaitlistOverview,
    WaitlistRow,
)

logger = logging.getLogger("eventmer.waitlist")
router = APIRouter(prefix="/org/events/{slug}/waitlist", tags=["organizador · lista de espera"])

STATUS_PT = {
    "waiting": "Na fila",
    "notified": "Chamado",
    "registered": "Inscrito",
    "expired": "Não usou a vaga",
    "left": "Saiu da fila",
}


@router.get("", response_model=list[WaitlistRow])
def list_waitlist(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    event = _event_for(db, user, slug, VIEW_ROLES)
    service.expire_holds(db, event)
    return service.rows(db, event)


@router.get("/overview", response_model=WaitlistOverview)
def overview(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    event = _event_for(db, user, slug, VIEW_ROLES)
    service.expire_holds(db, event)
    return WaitlistOverview(
        enabled=event.waitlist_enabled,
        event_status=event.status.value,
        free_seats=service.available_for_public(db, event),
        hold_hours=service.HOLD_HOURS,
        rows=service.rows(db, event),
    )


@router.put("/enabled", response_model=WaitlistOverview)
def set_enabled(
    slug: str,
    payload: WaitlistEnabledIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Liga ou desliga a fila na página pública (quem já está nela continua)."""
    event = _event_for(db, user, slug, EDIT_ROLES)
    event.waitlist_enabled = payload.enabled
    db.commit()
    return overview(slug, user, db)


@router.post("/notify", response_model=NotifyOut)
def notify_waitlist(
    slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """Chama os próximos da fila para as vagas livres, também com as inscrições encerradas."""
    event = _event_for(db, user, slug, EDIT_ROLES)
    notified, free = service.notify_next(db, event, manual=True)
    return NotifyOut(notified=notified, free_seats=free)


@router.post("", response_model=WaitlistOverview, status_code=201)
def add_to_waitlist(
    slug: str,
    payload: WaitlistAddIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """A equipe inclui alguém na fila (ex.: pediu por telefone ou WhatsApp)."""
    event = _event_for(db, user, slug, EDIT_ROLES)
    data = WaitlistIn(**payload.model_dump(), consent=True)
    service.join(db, event, data, by_staff=True)
    logger.info("Lista de espera: %s incluído(a) por %s", payload.email, user.email)
    return overview(slug, user, db)


@router.post("/{entry_id}/notify", response_model=WaitlistOverview)
def notify_one(
    slug: str,
    entry_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Chama uma pessoa específica (ou renova o prazo e reenvia o aviso de quem já foi chamado)."""
    event = _event_for(db, user, slug, EDIT_ROLES)
    service.invite_entry(db, event, service.entry_by_public_id(db, event, entry_id))
    return overview(slug, user, db)


@router.delete("/{entry_id}", response_model=WaitlistOverview)
def remove_from_waitlist(
    slug: str,
    entry_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    event = _event_for(db, user, slug, EDIT_ROLES)
    service.remove_entry(db, service.entry_by_public_id(db, event, entry_id))
    service.notify_next(db, event)  # se a vaga guardada voltou, o próximo da fila é chamado
    return overview(slug, user, db)


@router.get(".csv")
def waitlist_csv(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    event = _event_for(db, user, slug, VIEW_ROLES)
    buffer = io.StringIO()
    buffer.write("﻿")  # BOM: acentos corretos ao abrir no Excel
    writer = csv.writer(buffer, delimiter=";")
    writer.writerow(["Posição", "Nome", "E-mail", "Telefone", "Pessoas", "Situação", "Entrou em"])
    for r in service.rows(db, event):
        writer.writerow(
            [
                r["position"] or "",
                r["name"],
                r["email"],
                r["phone"] or "",
                r["quantity"],
                STATUS_PT[r["status"].value],
                f"{r['created_at']:%d/%m/%Y %H:%M}",
            ]
        )
    return StreamingResponse(
        iter([buffer.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="lista-de-espera-{slug}.csv"'},
    )
