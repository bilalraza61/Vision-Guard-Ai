"""
VisionGuard AI - FastAPI Backend Supervisor

The control plane and orchestrator for the VisionGuard AI system.

This backend:
- Controls ECS lifecycle (start/stop/monitor)
- Manages camera pipelines
- Exposes health, status, and metrics APIs
- Provides event and alert read APIs

This backend does NOT:
- Perform AI inference
- Perform event classification
- Consume Redis streams directly
- Manage shared memory

Usage:
    python main.py
    
    Or with uvicorn:
    uvicorn main:app --host 0.0.0.0 --port 8000
"""

import sys
import os

# Add project root and backend to path for imports
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_ROOT = os.path.dirname(os.path.abspath(__file__))

sys.path.insert(0, PROJECT_ROOT)
sys.path.insert(0, BACKEND_ROOT)

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from prometheus_fastapi_instrumentator import Instrumentator

from app.core.config import get_settings
from app.core.lifecycle import lifespan
from app.api import system, ecs, cameras, events, detections, stream, alerts, zones, push
from app.api.settings import router as settings_router
from app.utils.logging import setup_logging, get_logger
from app.auth import check_auth_configuration

# Initialize logging early
settings = get_settings()
setup_logging(level=settings.log_level, format_type="text")
logger = get_logger(__name__)

# Prometheus metrics are auto-instrumented in create_app() via the FastAPI instrumentator.


# ==================== APPLICATION FACTORY ====================

def create_app() -> FastAPI:
    """
    Create and configure the FastAPI application.
    
    Returns:
        Configured FastAPI instance
    """
    app = FastAPI(
        title=settings.app_name,
        description="""
## VisionGuard AI Backend Supervisor

Control plane for the VisionGuard AI surveillance system.

### Capabilities
- **ECS Control**: Start, stop, and monitor the Event Classification Service
- **Camera Management**: Register, start, stop, and monitor camera pipelines
- **System Status**: Health checks, metrics, and component status
- **Events & Alerts**: Read classified events and alerts

### Architecture
This backend supervises external services - it does NOT perform:
- AI inference (handled by AI Workers)
- Event classification (handled by ECS)
- Frame storage (handled by Camera Capture)
        """,
        version=settings.app_version,
        lifespan=lifespan,
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json"
    )
    
    # (Prometheus metrics wired via Instrumentator() after routes are registered)
    
    # Add CORS middleware
    # Only these browser origins may call the API (the mobile app is not a browser
    # and is unaffected). Comma-separated, e.g. "http://192.168.1.10:5173".
    cors_origins = [
        o.strip()
        for o in os.getenv(
            "VG_CORS_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080",
        ).split(",")
        if o.strip()
    ]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=False,  # auth uses bearer tokens, not cookies
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )
    check_auth_configuration()

    # Include routers
    app.include_router(system.router)
    app.include_router(ecs.router)
    app.include_router(cameras.router)
    app.include_router(events.router)
    app.include_router(detections.router)
    app.include_router(stream.router)
    app.include_router(alerts.router)
    app.include_router(settings_router)
    app.include_router(zones.router)
    app.include_router(push.router)

    # Expose Prometheus metrics — auto-instrumented by prometheus-fastapi-instrumentator.
    # Labels use the route TEMPLATE (e.g. /events/{event_id}), not the raw path, so
    # per-id URLs do not explode metric cardinality.
    Instrumentator().instrument(app).expose(app)
    
    return app


# Create application instance
app = create_app()


# ==================== ROOT ENDPOINT ====================

@app.get("/", tags=["Root"])
async def root():
    """
    Root endpoint - API information.
    """
    return {
        "name": settings.app_name,
        "version": settings.app_version,
        "environment": settings.environment,
        "docs": "/docs",
        "health": "/health",
        "status": "/status"
    }


# ==================== MAIN ENTRY POINT ====================

if __name__ == "__main__":
    import uvicorn
    
    logger.info(f"Starting {settings.app_name} on {settings.host}:{settings.port}")
    
    uvicorn.run(
        "main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.is_development,
        log_level=settings.log_level.lower(),
        access_log=settings.is_development
    )
