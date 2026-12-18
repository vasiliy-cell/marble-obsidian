from fastapi.testclient import TestClient

from marble_server.app import app

client = TestClient(app)


def test_health_returns_200_ok():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "name": "marble"}
