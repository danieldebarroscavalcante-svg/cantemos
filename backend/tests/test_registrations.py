import pytest

from app.modules.notifications.email import EmailError
from app.modules.organizations.models import Role
from app.modules.tickets import org_router
from app.modules.tickets import router as tickets_router
from app.modules.waitlist import service as waitlist_service
from tests.conftest import auth_headers, make_member
from tests.test_orders import ORDERS, SLUG, counts, make_event, payload

REGS = f"/api/v1/org/events/{SLUG}/registrations"


@pytest.fixture
def mails(monkeypatch):
    sent = []
    monkeypatch.setattr(tickets_router, "send_email", lambda m: None)
    monkeypatch.setattr(org_router, "send_email", sent.append)
    monkeypatch.setattr(waitlist_service, "send_email", lambda m: None)
    tickets_router.order_limiter.reset()
    return sent


def register(client, email="maria@example.com", people=("Maria Silva", "João Silva")):
    return client.post(ORDERS, json=payload(email=email, people=people)).json()


def test_lists_registrations_grouped_by_family_newest_first(client, db, org, admin, mails):
    make_event(db, org)
    first = register(client)
    second = register(client, email="ana@example.com", people=("Ana Souza",))
    regs = client.get(REGS, headers=auth_headers(client)).json()
    assert [r["code"] for r in regs] == [second["code"], first["code"]]
    maria = regs[1]
    assert (maria["buyer_email"], maria["buyer_phone"], maria["status"]) == (
        "maria@example.com", "(11) 99999-0000", "confirmed",
    )  # fmt: skip
    assert [t["attendee_name"] for t in maria["tickets"]] == ["Maria Silva", "João Silva"]
    assert maria["tickets"][0]["status"] == "valid" and maria["is_test"] is False


def test_fix_contact_and_names(client, db, org, admin, mails):
    make_event(db, org)
    order = register(client)
    headers = auth_headers(client)
    joao = order["tickets"][1]["id"]
    body = {
        "buyer_name": "  Maria   da Silva ",
        "buyer_email": "Maria.Nova@Example.com",
        "buyer_phone": "",
        "attendees": [{"id": joao, "name": "João Pedro Silva"}],
    }
    response = client.put(f"{REGS}/{order['code']}", json=body, headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert (data["buyer_name"], data["buyer_email"], data["buyer_phone"]) == (
        "Maria da Silva", "maria.nova@example.com", None,
    )  # fmt: skip
    assert data["tickets"][1]["attendee_name"] == "João Pedro Silva"

    # o e-mail novo vale para a regra de uma inscrição por e-mail
    other = register(client, email="ana@example.com", people=("Ana Souza",))
    body["buyer_email"] = "ana@example.com"
    response = client.put(f"{REGS}/{order['code']}", json=body, headers=headers)
    assert response.status_code == 409 and other["code"] in response.json()["detail"]


def test_resend_and_cancel_one_person_then_all(client, db, org, admin, mails):
    make_event(db, org)
    order = register(client)
    headers = auth_headers(client)
    response = client.post(f"{REGS}/{order['code']}/resend", headers=headers)
    assert response.status_code == 200 and mails[0].to == "maria@example.com"

    joao = order["tickets"][1]["id"]
    response = client.post(f"{REGS}/{order['code']}/cancel", json={"ticket_ids": [joao]},
                           headers=headers)  # fmt: skip
    assert [t["status"] for t in response.json()["tickets"]] == ["valid", "cancelled"]
    response = client.post(f"{REGS}/{order['code']}/cancel", json={"ticket_ids": []},
                           headers=headers)  # fmt: skip
    assert response.json()["status"] == "cancelled"
    resp = client.post(f"{REGS}/{order['code']}/resend", headers=headers)
    assert resp.status_code == 409


def test_resend_reports_email_failure(client, db, org, admin, mails, monkeypatch):
    make_event(db, org)
    order = register(client)

    def fail(message):
        raise EmailError("sem conexão")

    monkeypatch.setattr(org_router, "send_email", fail)
    resp = client.post(f"{REGS}/{order['code']}/resend", headers=auth_headers(client))
    assert resp.status_code == 502


def test_permissions_by_level(client, db, org, admin, mails):
    make_event(db, org)
    order = register(client)
    make_member(db, org, "prod@igreja.org", Role.MANAGER)
    make_member(db, org, "porta@igreja.org", Role.CHECKIN)

    prod = auth_headers(client, "prod@igreja.org")
    assert client.get(REGS, headers=prod).status_code == 200
    assert client.post(f"{REGS}/{order['code']}/resend", headers=prod).status_code == 200
    cancel = client.post(f"{REGS}/{order['code']}/cancel", json={"ticket_ids": []}, headers=prod)
    assert cancel.status_code == 403

    porta = auth_headers(client, "porta@igreja.org")
    assert client.get(REGS, headers=porta).status_code == 403  # recepção não vê contatos
    assert client.get(f"{REGS}/XXX-00000", headers=prod).status_code == 405
    resp = client.post(f"{REGS}/XXX-00000/resend", headers=prod)
    assert resp.status_code == 404


def staff_body(email="nova@example.com", people=("Nara Lopes", "Davi Lopes"), **extra):
    return {
        "buyer_name": "Nara Lopes",
        "buyer_email": email,
        "buyer_phone": "(11) 98888-0000",
        "attendees": [{"name": n, "age_group": "adulto"} for n in people],
        **extra,
    }


def test_admin_registers_family_while_registrations_are_closed(client, db, org, admin, mails):
    make_event(db, org, status="closed")
    headers = auth_headers(client)
    # o público continua barrado
    assert client.post(ORDERS, json=payload()).status_code == 409

    resp = client.post(REGS, json=staff_body(), headers=headers)
    assert resp.status_code == 201, resp.text
    created = resp.json()
    assert created["status"] == "confirmed" and created["source"] == "equipe"
    assert [t["attendee_name"] for t in created["tickets"]] == ["Nara Lopes", "Davi Lopes"]
    assert created["email_sent"] is True and len(mails) == 1
    assert mails[0].to == "nova@example.com"
    # aparece na lista e ocupa as vagas
    assert [r["code"] for r in client.get(REGS, headers=headers).json()] == [created["code"]]
    types, session = counts(db)
    assert session == 2


def test_admin_registration_without_email_and_with_priority(client, db, org, admin, mails):
    make_event(db, org, status="closed")
    body = staff_body(send_email=False)
    body["attendees"][1] = {"name": "Davi Lopes", "age_group": "idoso", "priority": True}
    resp = client.post(REGS, json=body, headers=auth_headers(client))
    assert resp.status_code == 201
    assert resp.json()["email_sent"] is False and mails == []
    assert resp.json()["tickets"][1]["priority"] is True


def test_admin_registration_respects_capacity_and_duplicate_email(client, db, org, admin, mails):
    make_event(db, org, capacity=3, status="closed", priority=0)
    headers = auth_headers(client)
    assert client.post(REGS, json=staff_body(), headers=headers).status_code == 201
    dup = client.post(REGS, json=staff_body(people=("Outra Pessoa",)), headers=headers)
    assert dup.status_code == 409 and "Já existe a inscrição" in dup.json()["detail"]
    full = client.post(
        REGS, json=staff_body(email="b@example.com", people=("A Silva", "B Silva")), headers=headers
    )
    assert full.status_code == 409 and "Restam apenas 1 vaga" in full.json()["detail"]
    one = client.post(
        REGS, json=staff_body(email="b@example.com", people=("A Silva",)), headers=headers
    )
    assert one.status_code == 201


def test_admin_registration_marks_matching_waitlist_entry_as_registered(
    client, db, org, admin, mails
):
    make_event(db, org, status="closed")
    client.post(
        f"/api/v1/public/events/{SLUG}/waitlist",
        json={"name": "Nara Lopes", "email": "nova@example.com", "quantity": 2, "consent": True},
    )
    headers = auth_headers(client)
    assert client.post(REGS, json=staff_body(), headers=headers).status_code == 201
    overview = client.get(f"/api/v1/org/events/{SLUG}/waitlist/overview", headers=headers).json()
    assert [r["status"] for r in overview["rows"]] == ["registered"]


def test_only_event_admins_can_register_people_by_hand(client, db, org, admin, mails):
    make_event(db, org, status="closed")
    make_member(db, org, "prod@igreja.org", Role.MANAGER)
    make_member(db, org, "porta@igreja.org", Role.CHECKIN)
    for who in ("prod@igreja.org", "porta@igreja.org"):
        resp = client.post(REGS, json=staff_body(), headers=auth_headers(client, who))
        assert resp.status_code == 403
    assert client.post(REGS, json=staff_body()).status_code == 401


def test_staff_registration_has_no_consent_and_failed_email_keeps_registration(
    client, db, org, admin, mails, monkeypatch
):
    make_event(db, org, status="closed")

    def boom(_message):
        raise EmailError("sem conexão")

    monkeypatch.setattr(org_router, "send_email", boom)
    resp = client.post(REGS, json=staff_body(), headers=auth_headers(client))
    assert resp.status_code == 201 and resp.json()["email_sent"] is False
    from app.modules.tickets.models import Order

    assert db.query(Order).one().consent_at is None


def test_registrations_expose_qr_for_valid_tickets_only(client, db, org, admin, mails):
    make_event(db, org)
    order = register(client)
    headers = auth_headers(client)
    joao = order["tickets"][1]["id"]
    client.post(f"{REGS}/{order['code']}/cancel", json={"ticket_ids": [joao]}, headers=headers)
    reg = client.get(REGS, headers=headers).json()[0]
    maria, joao_row = reg["tickets"]
    assert maria["qr"] == order["tickets"][0]["qr"]  # o mesmo conteúdo do e-mail do participante
    assert joao_row["status"] == "cancelled" and joao_row["qr"] is None
    assert (
        client.get(reg["ticket_path"].replace("/ingresso/", "/api/v1/public/orders/")).status_code
        == 200
    )
