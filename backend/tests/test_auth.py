import re

import pytest

from app.modules.auth import router as auth_router
from app.modules.auth import service as auth_service
from app.modules.auth.router import REFRESH_COOKIE
from tests.conftest import PASSWORD


def login(client, email="admin@igreja.org", password=PASSWORD):
    return client.post("/api/v1/auth/login", json={"email": email, "password": password})


def test_login_returns_access_token_and_refresh_cookie(client, admin):
    response = login(client, email="ADMIN@igreja.org")
    assert response.status_code == 200
    assert response.json()["access_token"]
    assert REFRESH_COOKIE in response.cookies


def test_login_with_wrong_password_is_rejected(client, admin):
    assert login(client, password="errada").status_code == 401


def test_login_with_unknown_email_is_rejected(client, admin):
    assert login(client, email="ninguem@igreja.org").status_code == 401


def test_me_requires_token(client):
    assert client.get("/api/v1/auth/me").status_code == 401


def test_me_returns_user_and_role(client, admin):
    token = login(client).json()["access_token"]
    response = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    body = response.json()
    assert body["email"] == "admin@igreja.org"
    assert body["memberships"][0]["role"] == "owner"


def test_refresh_rotates_token_and_old_one_stops_working(client, admin):
    old = login(client).cookies[REFRESH_COOKIE]

    client.cookies.set(REFRESH_COOKIE, old, path="/api/v1/auth")
    first = client.post("/api/v1/auth/refresh")
    assert first.status_code == 200
    new = first.cookies[REFRESH_COOKIE]
    assert new != old

    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, old, path="/api/v1/auth")
    assert client.post("/api/v1/auth/refresh").status_code == 401


def test_logout_revokes_refresh_token(client, admin):
    token = login(client).cookies[REFRESH_COOKIE]
    client.cookies.set(REFRESH_COOKIE, token, path="/api/v1/auth")
    assert client.post("/api/v1/auth/logout").status_code == 204

    client.cookies.set(REFRESH_COOKIE, token, path="/api/v1/auth")
    assert client.post("/api/v1/auth/refresh").status_code == 401


def test_update_profile_name(client, admin):
    headers = {"Authorization": f"Bearer {login(client).json()['access_token']}"}
    body = client.put("/api/v1/auth/me", json={"name": "  Daniel   Cavalcante "}, headers=headers)
    assert body.status_code == 200
    assert body.json()["name"] == "Daniel Cavalcante"
    assert client.put("/api/v1/auth/me", json={"name": "D"}, headers=headers).status_code == 422


def test_change_password_requires_current_and_logs_out_other_devices(client, admin):
    other_device = login(client).cookies[REFRESH_COOKIE]
    current = login(client)
    headers = {"Authorization": f"Bearer {current.json()['access_token']}"}
    wrong = client.post(
        "/api/v1/auth/password",
        json={"current_password": "errada", "new_password": "nova-senha-123"},
        headers=headers,
    )
    assert wrong.status_code == 400
    changed = client.post(
        "/api/v1/auth/password",
        json={"current_password": PASSWORD, "new_password": "nova-senha-123"},
        headers=headers,
    )
    assert changed.status_code == 204
    assert REFRESH_COOKIE in changed.cookies  # este aparelho continua logado

    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, other_device, path="/api/v1/auth")
    assert client.post("/api/v1/auth/refresh").status_code == 401  # outro aparelho saiu
    assert login(client).status_code == 401  # senha antiga não vale mais
    assert login(client, password="nova-senha-123").status_code == 200


def test_new_password_must_have_8_chars(client, admin):
    headers = {"Authorization": f"Bearer {login(client).json()['access_token']}"}
    short = client.post(
        "/api/v1/auth/password",
        json={"current_password": PASSWORD, "new_password": "curta"},
        headers=headers,
    )
    assert short.status_code == 422


# ---------------------------------------------------------------- esqueci minha senha

FORGOT = "/api/v1/auth/forgot-password"
RESET = "/api/v1/auth/reset-password"


@pytest.fixture
def reset_mails(monkeypatch):
    sent = []
    monkeypatch.setattr(auth_service, "send_email", sent.append)
    auth_router.forgot_ip_limiter.reset()
    auth_router.forgot_email_limiter.reset()
    auth_router.reset_limiter.reset()
    return sent


def reset_token_from(message) -> str:
    match = re.search(r"/redefinir-senha/([\w.\-]+)", message.text)
    assert match, message.text
    return match.group(1)


def test_forgot_password_sends_link_and_hides_unknown_emails(client, admin, reset_mails):
    known = client.post(FORGOT, json={"email": "Admin@Igreja.org"})
    unknown = client.post(FORGOT, json={"email": "ninguem@igreja.org"})
    assert known.status_code == unknown.status_code == 202
    assert known.json() == unknown.json()  # a resposta não revela quem tem conta
    assert [m.to for m in reset_mails] == ["admin@igreja.org"]
    assert "nova senha" in reset_mails[0].subject.lower()


def test_reset_password_logs_in_and_link_is_single_use(client, admin, reset_mails):
    client.post(FORGOT, json={"email": "admin@igreja.org"})
    token = reset_token_from(reset_mails[0])
    info = client.get(f"{RESET}/{token}")
    assert info.status_code == 200 and info.json()["email"] == "admin@igreja.org"

    done = client.post(f"{RESET}/{token}", json={"password": "uma-senha-nova-123"})
    assert done.status_code == 200 and done.json()["access_token"]
    assert REFRESH_COOKIE in done.cookies
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {done.json()['access_token']}"}
    )
    assert me.status_code == 200

    login = client.post(
        "/api/v1/auth/login", json={"email": "admin@igreja.org", "password": "uma-senha-nova-123"}
    )
    old = client.post(
        "/api/v1/auth/login", json={"email": "admin@igreja.org", "password": PASSWORD}
    )
    assert login.status_code == 200 and old.status_code == 401
    # segunda vez com o mesmo link: recusado
    again = client.post(f"{RESET}/{token}", json={"password": "outra-senha-456"})
    assert again.status_code == 400 and "expirou ou já foi usado" in again.json()["detail"]


def test_reset_password_rejects_bad_tokens_and_short_passwords(client, admin, reset_mails):
    assert client.get(f"{RESET}/lixo").status_code == 400
    client.post(FORGOT, json={"email": "admin@igreja.org"})
    token = reset_token_from(reset_mails[0])
    assert client.post(f"{RESET}/{token}", json={"password": "curta"}).status_code == 422
    # um convite de equipe não serve como link de nova senha
    from app.core.security import create_invite_token

    invite = create_invite_token(1, None)
    assert (
        client.post(f"{RESET}/{invite}", json={"password": "uma-senha-nova-123"}).status_code == 400
    )


def test_reset_password_ends_other_sessions(client, admin, reset_mails):
    login = client.post(
        "/api/v1/auth/login", json={"email": "admin@igreja.org", "password": PASSWORD}
    )
    old_cookie = login.cookies[REFRESH_COOKIE]
    client.post(FORGOT, json={"email": "admin@igreja.org"})
    token = reset_token_from(reset_mails[0])
    client.post(f"{RESET}/{token}", json={"password": "uma-senha-nova-123"})
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, old_cookie, path="/api/v1/auth")
    assert client.post("/api/v1/auth/refresh").status_code == 401


def test_forgot_password_is_rate_limited_per_email(client, admin, reset_mails):
    codes = [client.post(FORGOT, json={"email": "admin@igreja.org"}).status_code for _ in range(4)]
    assert codes == [202, 202, 202, 429]
    assert len(reset_mails) == 3
