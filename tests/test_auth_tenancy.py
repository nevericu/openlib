from __future__ import annotations

from tests.conftest import register_and_headers


def test_first_user_admin_and_hybrid_tenancy(client):
    # First registered user is admin
    admin, admin_h = register_and_headers(client, "alice_admin")
    assert admin["role"] == "admin"

    # Second user is regular user
    bob, bob_h = register_and_headers(client, "bob_user")
    assert bob["role"] == "user"

    # Admin closes registration -> third user blocked
    r = client.put("/api/auth/registration", json={"allow_registration": False}, headers=admin_h)
    assert r.status_code == 200
    r = client.post("/api/auth/register", json={"username": "charlie", "password": "secret123"})
    assert r.status_code == 403

    # Admin can still manually create user
    r = client.post("/api/auth/users", json={"username": "charlie", "password": "secret123", "role": "user"}, headers=admin_h)
    assert r.status_code == 200

    # Nested Public Shelf: Admin can create, Bob cannot
    r = client.post("/api/shelves", json={"name": "哲学", "scope": "public"}, headers=bob_h)
    assert r.status_code == 403

    r = client.post("/api/shelves", json={"name": "哲学", "scope": "public"}, headers=admin_h)
    assert r.status_code == 200
    phil_id = r.json()["shelf"]["id"]

    r = client.post("/api/shelves", json={"name": "德国古典哲学", "scope": "public", "parent_id": phil_id}, headers=admin_h)
    assert r.status_code == 200
    child_id = r.json()["shelf"]["id"]

    # Prevent cycle when moving parent under child
    r = client.put(f"/api/shelves/{phil_id}", json={"parent_id": child_id}, headers=admin_h)
    assert r.status_code == 400

    # Admin creates a public offline source, Bob creates a personal offline source
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "shelf_id": child_id, "title": "Public Ethics"},
        files={"file": ("ethics.md", b"# Ethics\n\nKant wrote about duty.", "text/markdown")},
        headers=admin_h,
    )
    assert r.status_code == 200
    pub_src_id = r.json()["source"]["id"]

    # Bob cannot upload to public library
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "public", "title": "Forbidden"},
        files={"file": ("a.md", b"Hello", "text/markdown")},
        headers=bob_h,
    )
    assert r.status_code == 403

    # Bob uploads personal source
    r = client.post(
        "/api/sources/offline/upload",
        data={"scope": "personal", "title": "Bob Secret Notes"},
        files={"file": ("secret.md", b"# Secret\n\nMy private draft.", "text/markdown")},
        headers=bob_h,
    )
    assert r.status_code == 200
    bob_src_id = r.json()["source"]["id"]

    # Bob can read public source, cannot delete it
    assert client.get(f"/api/sources/{pub_src_id}", headers=bob_h).status_code == 200
    assert client.delete(f"/api/sources/{pub_src_id}", headers=bob_h).status_code == 403

    # Admin cannot read Bob's personal source
    assert client.get(f"/api/sources/{bob_src_id}", headers=admin_h).status_code == 403

    # System LLM default + Personal LLM override resolution
    r = client.put(
        "/api/settings/system-llm",
        json={"translation": {"base_url": "https://sys.example/v1", "api_key": "sk-system-12345678", "model": "sys-model"}},
        headers=admin_h,
    )
    assert r.status_code == 200
    assert r.json()["system_llm"]["translation"]["api_key_masked"] == "sk-s...5678"

    # Bob sees effective system model before override
    s = client.get("/api/settings", headers=bob_h).json()
    assert s["system_llm"] is None
    assert s["effective_llm"]["translation"]["model"] == "sys-model"

    # Bob overrides with personal model
    client.put(
        "/api/settings/user-llm",
        json={"translation": {"model": "bob-custom-model", "api_key": "sk-bob-99999999"}},
        headers=bob_h,
    )
    s2 = client.get("/api/settings", headers=bob_h).json()
    assert s2["effective_llm"]["translation"]["model"] == "bob-custom-model"
