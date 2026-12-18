def test_health(client):
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_db_queries_database(client):
    response = client.get("/api/v1/health/db")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}


def test_health_site_shows_link_base(client):
    response = client.get("/api/v1/health/site")
    assert response.status_code == 200
    assert set(response.json()) == {"site_url", "email_backend"}


def test_health_routes_accept_head_for_uptime_monitors(client):
    # O UptimeRobot (plano gratuito) testa com HEAD; antes disso a API respondia 405.
    for path in ("/api/v1/health", "/api/v1/health/db", "/api/v1/health/site"):
        assert client.head(path).status_code == 200, path
