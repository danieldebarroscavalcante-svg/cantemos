"""Lista de espera: fila por ordem de chegada; vaga liberada fica guardada por 24 h
para quem foi chamado, e passa para o próximo se não for usada."""

import logging
from datetime import timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import sign_waitlist_token, verify_waitlist_token
from app.core.timezone import utc_to_local
from app.db.base import utcnow
from app.modules.auth.service import normalize_email
from app.modules.events.models import Event, EventStatus
from app.modules.events.service import main_session
from app.modules.messages.models import MessageKind
from app.modules.notifications.email import EmailError, OutgoingEmail, send_email
from app.modules.tickets.models import TicketKind, TicketType
from app.modules.waitlist.models import WaitlistEntry, WaitlistStatus
from app.modules.waitlist.schemas import WaitlistIn

logger = logging.getLogger("eventmer.waitlist")
HOLD_HOURS = 24
ACTIVE = (WaitlistStatus.WAITING, WaitlistStatus.NOTIFIED)
# Situações do evento em que existe a fila: lotado (aberto) ou com as inscrições encerradas.
WAITLIST_STATUSES = (EventStatus.OPEN, EventStatus.CLOSED)


def raw_remaining(db: Session, event: Event) -> int:
    """Vagas da inscrição pública (geral + prioridade), sem considerar a lista de espera."""
    session = main_session(db, event)
    row = db.execute(
        select(func.coalesce(func.sum(TicketType.quantity - TicketType.reserved_count), 0)).where(
            TicketType.session_id == session.id,
            TicketType.kind.in_((TicketKind.GENERAL, TicketKind.PRIORITY)),
        )
    ).scalar_one()
    return max(0, int(row))


def active_holds(db: Session, event: Event, exclude_id: int | None = None) -> int:
    query = select(func.coalesce(func.sum(WaitlistEntry.quantity), 0)).where(
        WaitlistEntry.event_id == event.id,
        WaitlistEntry.status == WaitlistStatus.NOTIFIED,
        WaitlistEntry.hold_until > utcnow(),
    )
    if exclude_id is not None:
        query = query.where(WaitlistEntry.id != exclude_id)
    return int(db.execute(query).scalar_one())


def available_for_public(db: Session, event: Event, exclude_id: int | None = None) -> int:
    return max(0, raw_remaining(db, event) - active_holds(db, event, exclude_id))


def expire_holds(db: Session, event: Event) -> int:
    expired = db.scalars(
        select(WaitlistEntry).where(
            WaitlistEntry.event_id == event.id,
            WaitlistEntry.status == WaitlistStatus.NOTIFIED,
            WaitlistEntry.hold_until <= utcnow(),
        )
    ).all()
    for entry in expired:
        entry.status = WaitlistStatus.EXPIRED
    if expired:
        db.commit()
    return len(expired)


def position_of(db: Session, entry: WaitlistEntry) -> int:
    return int(
        db.execute(
            select(func.count()).where(
                WaitlistEntry.event_id == entry.event_id,
                WaitlistEntry.status == WaitlistStatus.WAITING,
                WaitlistEntry.id <= entry.id,
            )
        ).scalar_one()
    )


def entry_from_token(db: Session, event: Event, token: str | None) -> WaitlistEntry | None:
    public_id = verify_waitlist_token(token) if token else None
    if not public_id:
        return None
    entry = db.scalar(select(WaitlistEntry).where(WaitlistEntry.public_id == public_id))
    if (
        entry is None
        or entry.event_id != event.id
        or entry.status != WaitlistStatus.NOTIFIED
        or entry.hold_until is None
        or entry.hold_until <= utcnow()
    ):
        return None
    return entry


def mark_registered(db: Session, event: Event, email: str, invited: WaitlistEntry | None) -> None:
    entries = list(
        db.scalars(
            select(WaitlistEntry).where(
                WaitlistEntry.event_id == event.id,
                WaitlistEntry.email == normalize_email(email),
                WaitlistEntry.status.in_(ACTIVE),
            )
        )
    )
    if invited is not None and invited not in entries:
        entries.append(invited)
    for entry in entries:
        entry.status = WaitlistStatus.REGISTERED


# ---------------------------------------------------------------- e-mails


def _event_link(event: Event, entry: WaitlistEntry | None = None) -> str:
    base = f"{get_settings().frontend_url.rstrip('/')}/e/{event.slug}"
    return f"{base}?lista={sign_waitlist_token(entry.public_id)}" if entry else base


def _send(message: OutgoingEmail) -> None:
    try:
        send_email(message)
    except EmailError:
        logger.exception("Falha ao enviar e-mail da lista de espera para %s", message.to)


def _joined_email(db: Session, event: Event, entry: WaitlistEntry, position: int) -> OutgoingEmail:
    return _waitlist_email(db, event, entry, MessageKind.WAITLIST_JOINED, position=position)


def _invite_email(db: Session, event: Event, entry: WaitlistEntry) -> OutgoingEmail:
    until = utc_to_local(entry.hold_until)
    return _waitlist_email(
        db, event, entry, MessageKind.WAITLIST_INVITE,
        deadline=f"{until:%d/%m} às {until:%H:%M}", link=_event_link(event, entry),
    )  # fmt: skip


def _waitlist_email(db, event, entry, kind, *, position=None, deadline=None, link=None):
    from app.modules.messages import service as messages
    from app.modules.tickets.service import email_logo, public_event_out

    subject, parts, attachments = messages.waitlist_parts(
        messages.get_texts(db, event, kind),
        kind,
        public_event_out(db, event),
        name=entry.name,
        quantity=entry.quantity,
        position=position,
        deadline=deadline,
        link=link or _event_link(event),
        logo=email_logo(db, event),
    )
    return messages.to_email(entry.email, subject, parts, attachments)


# ---------------------------------------------------------------- operações


def join(
    db: Session, event: Event, data: WaitlistIn, *, by_staff: bool = False
) -> tuple[WaitlistEntry, int, bool]:
    """Entra na fila. O público entra com o evento lotado ou com as inscrições encerradas;
    a equipe pode incluir alguém a qualquer momento (by_staff), sem o aceite dos termos."""
    if not by_staff:
        if not event.waitlist_enabled:
            raise HTTPException(status.HTTP_409_CONFLICT, "A lista de espera está desativada.")
        if event.status not in WAITLIST_STATUSES:
            raise HTTPException(status.HTTP_409_CONFLICT, "As inscrições não estão abertas.")
    if not by_staff and not data.consent:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "É preciso aceitar os termos de uso e a política de privacidade.",
        )
    if data.quantity > event.max_tickets_per_order:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Máximo de {event.max_tickets_per_order} pessoas por inscrição.",
        )
    email = normalize_email(str(data.email))
    existing = db.scalar(
        select(WaitlistEntry).where(
            WaitlistEntry.event_id == event.id,
            WaitlistEntry.email == email,
            WaitlistEntry.status.in_(ACTIVE),
        )
    )
    if existing:
        return existing, position_of(db, existing), True

    expire_holds(db, event)
    if (
        not by_staff
        and event.status == EventStatus.OPEN
        and available_for_public(db, event) >= data.quantity
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Ainda há vagas! Recarregue a página e faça sua inscrição."
        )
    entry = WaitlistEntry(
        event_id=event.id,
        name=" ".join(data.name.split()),
        email=email,
        phone=(data.phone or "").strip() or None,
        quantity=data.quantity,
        consent_at=None if by_staff else utcnow(),
    )
    db.add(entry)
    db.commit()
    position = position_of(db, entry)
    _send(_joined_email(db, event, entry, position))
    return entry, position, False


def notify_next(db: Session, event: Event, *, manual: bool = False) -> tuple[int, int]:
    """Chama os próximos da fila para as vagas livres. Retorna (avisados, vagas livres).

    Automático (cancelamento, vaga vencida, mais lotação): só com as inscrições abertas.
    Manual (botão da equipe): também com as inscrições encerradas, para chamar a fila
    quando a equipe quiser."""
    expire_holds(db, event)
    allowed = WAITLIST_STATUSES if manual else (EventStatus.OPEN,)
    if event.status not in allowed:
        return 0, available_for_public(db, event)
    free = available_for_public(db, event)
    if free <= 0:
        return 0, 0
    now = utcnow()
    invited: list[WaitlistEntry] = []
    waiting = db.scalars(
        select(WaitlistEntry)
        .where(WaitlistEntry.event_id == event.id, WaitlistEntry.status == WaitlistStatus.WAITING)
        .order_by(WaitlistEntry.id)
    )
    for entry in waiting:
        if free <= 0:
            break
        if entry.quantity > free:
            continue  # grupo maior que as vagas: espera a próxima liberação
        entry.status = WaitlistStatus.NOTIFIED
        entry.notified_at = now
        entry.hold_until = now + timedelta(hours=HOLD_HOURS)
        free -= entry.quantity
        invited.append(entry)
    db.commit()
    for entry in invited:
        _send(_invite_email(db, event, entry))
    if invited:
        logger.info("Lista de espera: %d pessoa(s)/grupo(s) avisados", len(invited))
    return len(invited), free


def entry_by_public_id(db: Session, event: Event, public_id: str) -> WaitlistEntry:
    entry = db.scalar(
        select(WaitlistEntry).where(
            WaitlistEntry.event_id == event.id, WaitlistEntry.public_id == public_id
        )
    )
    if entry is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pessoa não encontrada na lista de espera.")
    return entry


def invite_entry(db: Session, event: Event, entry: WaitlistEntry) -> WaitlistEntry:
    """Chama uma pessoa específica da fila (ou renova o prazo de quem já foi chamado)."""
    if event.status not in WAITLIST_STATUSES:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Abra ou encerre as inscrições para chamar a lista de espera."
        )
    expire_holds(db, event)
    db.refresh(entry)
    if entry.status == WaitlistStatus.WAITING:
        if available_for_public(db, event) < entry.quantity:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Não há {entry.quantity} vaga(s) livre(s) para chamar {entry.name.split()[0]}. "
                "Aumente a lotação em Configurações ou espere um cancelamento.",
            )
    elif entry.status == WaitlistStatus.EXPIRED:
        if available_for_public(db, event) < entry.quantity:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Não há vagas livres para chamar esta pessoa de novo."
            )
    elif entry.status != WaitlistStatus.NOTIFIED:
        raise HTTPException(status.HTTP_409_CONFLICT, "Esta pessoa não está mais na fila.")
    now = utcnow()
    entry.status = WaitlistStatus.NOTIFIED
    entry.notified_at = now
    entry.hold_until = now + timedelta(hours=HOLD_HOURS)
    db.commit()
    _send(_invite_email(db, event, entry))
    return entry


def remove_entry(db: Session, entry: WaitlistEntry) -> WaitlistEntry:
    if entry.status not in ACTIVE:
        raise HTTPException(status.HTTP_409_CONFLICT, "Esta pessoa já não está na fila.")
    entry.status = WaitlistStatus.LEFT
    entry.hold_until = None
    db.commit()
    return entry


def rows(db: Session, event: Event) -> list[dict]:
    entries = db.scalars(
        select(WaitlistEntry).where(WaitlistEntry.event_id == event.id).order_by(WaitlistEntry.id)
    ).all()
    position = 0
    result = []
    for e in entries:
        if e.status == WaitlistStatus.WAITING:
            position += 1
        result.append(
            {
                "id": e.public_id,
                "position": position if e.status == WaitlistStatus.WAITING else None,
                "name": e.name,
                "email": e.email,
                "phone": e.phone,
                "quantity": e.quantity,
                "status": e.status,
                "created_at": utc_to_local(e.created_at),
                "hold_until": utc_to_local(e.hold_until) if e.hold_until else None,
            }
        )
    return result
