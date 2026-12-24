"""
VisionGuard AI - Application Lifecycle Management

Startup and shutdown hooks for the FastAPI application.
Manages graceful initialization and cleanup of all services.
"""

import asyncio
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from fastapi import FastAPI

from .config import get_settings
from ..services.ecs_manager import get_ecs_manager
from ..services.camera_manager import get_camera_manager
from ..utils.logging import setup_logging, get_logger
from ..utils.metrics_utils import MetricsReporter
from ..core.config import get_redis_config
from ..workers.storage_cleaner import get_storage_cleaner
import redis

logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    Application lifespan context manager.

    Handles:
    - Startup: Initialize logging, validate config, warm up services
    - Shutdown: Stop ECS, stop cameras, cleanup resources

    Does NOT auto-start ECS or cameras - that's done via API calls.
    """
    settings = get_settings()

    # ========== STARTUP ==========
    logger.info("="*60)
    logger.info(f"Starting {settings.app_name} v{settings.app_version}")
    logger.info(f"Environment: {settings.environment}")
    logger.info("="*60)

    # Initialize logging
    setup_logging(
        level=settings.log_level,
        format_type=settings.log_format
    )

    # Initialize service managers (lazy - don't start anything)
    ecs_manager = get_ecs_manager()
    camera_manager = get_camera_manager()

    # Initialize metrics reporter
    try:
        redis_config = get_redis_config()
        redis_client = redis.Redis(**redis_config)
        app.state.metrics_reporter = MetricsReporter(redis_client, "backend")
        app.state.metrics_reporter.start()
        logger.info("Project metrics heartbeat started")
    except Exception as e:
        logger.warning(f"Failed to start metrics heartbeat: {e}")

    # Ensure system_settings table exists (auto-migration)
    try:
        from .database import db
        await db.connect()
        await db.execute("""
            CREATE TABLE IF NOT EXISTS system_settings (
                id          SERIAL PRIMARY KEY,
                data        JSONB NOT NULL DEFAULT '{}'::jsonb,
                updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
            )
        """)
        # Seed a default row if the table is empty
        existing = await db.fetch_one("SELECT id FROM system_settings LIMIT 1")
        if not existing:
            await db.execute("INSERT INTO system_settings (data) VALUES ('{}'::jsonb)")
        logger.info("system_settings table ready")

        # Create incident notes table if it doesn't exist
        await db.execute("""
            CREATE TABLE IF NOT EXISTS incident_notes (
                id          TEXT PRIMARY KEY,
                event_id    TEXT NOT NULL,
                content     TEXT NOT NULL,
                created_at  DOUBLE PRECISION NOT NULL,
                user_name   TEXT DEFAULT 'Security Operator',
                CONSTRAINT fk_incident_event
                    FOREIGN KEY(event_id) 
                    REFERENCES events(id)
                    ON DELETE CASCADE
            )
        """)
        await db.execute("""
            CREATE INDEX IF NOT EXISTS idx_incident_notes_event_id ON incident_notes(event_id)
        """)
        logger.info("incident_notes table ready")

        # Mobile push tokens (see app/api/push.py)
        await db.execute("""
            CREATE TABLE IF NOT EXISTS push_devices (
                token       TEXT PRIMARY KEY,
                user_id     TEXT NOT NULL,
                platform    TEXT NOT NULL,
                created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
                last_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
            )
        """)
        await db.execute("""
            CREATE INDEX IF NOT EXISTS idx_push_devices_user_id ON push_devices(user_id)
        """)
        logger.info("push_devices table ready")

        # Migrate events table to add status columns if they do not exist
        await db.execute("""
            ALTER TABLE events ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
            ALTER TABLE events ADD COLUMN IF NOT EXISTS acknowledged_by TEXT;
            ALTER TABLE events ADD COLUMN IF NOT EXISTS acknowledged_at DOUBLE PRECISION;
            ALTER TABLE events ADD COLUMN IF NOT EXISTS resolved_by TEXT;
            ALTER TABLE events ADD COLUMN IF NOT EXISTS resolved_at DOUBLE PRECISION;
            ALTER TABLE events ADD COLUMN IF NOT EXISTS resolution TEXT;
        """)
        logger.info("events table status columns verified")

        # Migrate cameras table to add loop_video column if it does not exist
        await db.execute("""
            ALTER TABLE cameras ADD COLUMN IF NOT EXISTS loop_video BOOLEAN DEFAULT TRUE;
        """)
        logger.info("cameras table loop_video column verified")

        # PostgreSQL is the single source of truth for cameras. Refresh the
        # in-memory registry from it so cameras added via the UI survive backend
        # restarts (fixes "Camera <id> not found" after a restart), then mirror
        # the DB back to cameras.json for the camera container's fallback path.
        await camera_manager.load_from_database()
        await camera_manager.sync_db_to_json()

        # Sync system settings to Redis on boot
        try:
            from ..api.settings import sync_settings_to_redis
            await sync_settings_to_redis()
        except Exception as se:
            logger.warning(f"Failed to sync settings on boot: {se}")

    except Exception as e:
        logger.warning(f"Failed to ensure system_settings table: {e}")

    # Start the storage cleaner background worker
    storage_cleaner = get_storage_cleaner()
    storage_cleaner.start()
    app.state.storage_cleaner = storage_cleaner

    logger.info("Service managers initialized")
    logger.info(f"Backend ready at http://{settings.host}:{settings.port}")

    # Yield control to application
    yield

    # ========== SHUTDOWN ==========
    logger.info("Shutting down application...")

    if not settings.allow_local_process_control:
        logger.info(
            "Docker runtime mode detected; skipping local process shutdown hooks")
        logger.info("Shutdown complete")
        return

    # Stop ECS if running
    if ecs_manager.is_running():
        logger.info("Stopping ECS...")
        await ecs_manager.stop()

    # Stop all cameras
    camera_status = camera_manager.get_all_status()
    if camera_status["running"] > 0:
        logger.info(f"Stopping {camera_status['running']} cameras...")
        await camera_manager.stop_all()

    # Stop metrics reporter
    if hasattr(app.state, "metrics_reporter"):
        app.state.metrics_reporter.stop()
        logger.info("Project metrics heartbeat stopped")

    # Stop storage cleaner
    if hasattr(app.state, "storage_cleaner"):
        await app.state.storage_cleaner.stop()

    logger.info("Shutdown complete")


async def check_dependencies() -> dict:
    """
    Check all external dependencies.

    Returns dict with status of each dependency.
    """
    import redis
    from .config import get_redis_config

    results = {"redis": False, "ecs_module": False, "camera_module": False}

    # Check Redis
    try:
        config = get_redis_config()
        client = redis.Redis(**config, socket_connect_timeout=2)
        client.ping()
        client.close()
        results["redis"] = True
    except Exception as e:
        logger.warning(f"Redis not available: {e}")

    # Check ECS module
    try:
        from event_classification import ECSConfig
        results["ecs_module"] = True
    except ImportError:
        logger.warning("ECS module not available")

    # Check camera module
    try:
        from camera_capture import CaptureConfig
        results["camera_module"] = True
    except ImportError:
        logger.warning("Camera module not available")

    return results
