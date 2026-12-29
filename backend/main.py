from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.config import settings
from backend.db.connection import init_db
from backend.routers import auth, entries, guide, reading, search_rag, settings as settings_router, shelves, sources, transfer
from backend.services.scheduler import start_scheduler, stop_scheduler
from backend.services.translator import translation_manager


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    start_scheduler()
    try:
        yield
    finally:
        await translation_manager.shutdown()
        await stop_scheduler()


app = FastAPI(title="SmartLibrary", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(settings_router.router)
app.include_router(shelves.router)
app.include_router(sources.router)
app.include_router(entries.router)
app.include_router(reading.router)
app.include_router(search_rag.router)
app.include_router(transfer.router)
app.include_router(guide.router)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


# Serve built React SPA when frontend/dist exists (single-command local & Docker mode)
if settings.frontend_dist_dir.exists() and (settings.frontend_dist_dir / "index.html").exists():
    dist_root = settings.frontend_dist_dir.resolve()
    index_html = dist_root / "index.html"
    assets_dir = dist_root / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        if full_path:
            candidate = (dist_root / full_path).resolve()
            if candidate.is_relative_to(dist_root) and candidate.exists() and candidate.is_file():
                return FileResponse(str(candidate))
        return FileResponse(str(index_html), headers={"Cache-Control": "no-cache"})
