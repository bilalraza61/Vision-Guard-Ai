"""
VisionGuard AI - System API Routes

Endpoints for system health, status, and metrics.
GET  /health
GET  /status
GET  /metrics
"""

import time
import os
import json
import psutil
from datetime import datetime
from typing import Dict, Any

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
import redis
import asyncio

from ..core.config import get_settings, get_redis_config, Settings
from ..services.ecs_manager import get_ecs_manager, ECSManager
from ..services.camera_manager import get_camera_manager, CameraManager
from ..models.system import HealthResponse, StatusResponse, MetricsResponse, ComponentStatus
from ..utils.logging import get_logger
from ..utils.metrics_utils import aggregate_project_metrics
from ..auth import get_current_user

router = APIRouter(tags=["System"])
logger = get_logger(__name__)

# Application start time for uptime calculation
_start_time = time.time()


def check_redis_health() -> Dict[str, Any]:
    """Check Redis connectivity and return status safely."""
    try:
        config = get_redis_config()
        client = redis.Redis(**config, socket_connect_timeout=2)
        info = client.info("server")
        
        queue_lengths = {}
        for q in ["vg:critical", "vg:high", "vg:medium"]:
            try:
                ktype = client.type(q)
                if isinstance(ktype, bytes):
                    ktype = ktype.decode("utf-8")
                if ktype == "zset":
                    queue_lengths[q] = client.zcard(q)
                elif ktype == "list":
                    queue_lengths[q] = client.llen(q)
                else:
                    queue_lengths[q] = 0
            except Exception:
                queue_lengths[q] = 0

        try:
            stream_length = client.xlen("vg:ai:results")
        except Exception:
            stream_length = 0
        
        client.close()
        
        return {
            "status": "connected",
            "version": info.get("redis_version", "unknown"),
            "queues": queue_lengths,
            "stream_length": stream_length
        }
    except redis.ConnectionError as e:
        return {
            "status": "disconnected",
            "error": str(e)
        }
    except Exception as e:
        return {
            "status": "error",
            "error": str(e)
        }


def get_directory_size(path: str) -> float:
    """Calculate total size of a directory in MB."""
    total_size = 0
    if not os.path.exists(path):
        return 0.0
    
    try:
        for dirpath, dirnames, filenames in os.walk(path):
            for f in filenames:
                fp = os.path.join(dirpath, f)
                # skip if it is symbolic link
                if not os.path.islink(fp):
                    total_size += os.path.getsize(fp)
    except Exception:
        pass
        
    # Convert to MB
    return round(total_size / (1024 * 1024), 1)


@router.get("/health", response_model=HealthResponse)
async def health_check(
    settings: Settings = Depends(get_settings)
) -> HealthResponse:
    """
    Liveness check endpoint.
    
    Returns basic health status for load balancers and orchestration.
    Always returns 200 if the API is responding.
    """
    # Fast health check - just check if we're alive
    return HealthResponse(
        status="healthy",
        timestamp=datetime.utcnow().isoformat() + "Z",
        version=settings.app_version
    )


@router.get("/status", dependencies=[Depends(get_current_user)], response_model=StatusResponse)
async def system_status(
    ecs_manager: ECSManager = Depends(get_ecs_manager),
    camera_manager: CameraManager = Depends(get_camera_manager),
    settings: Settings = Depends(get_settings)
) -> StatusResponse:
    """
    Comprehensive system status.
    
    Returns status of all components: ECS, Redis, Cameras.
    Used for monitoring dashboards.
    """
    # Get component statuses
    ecs_status = ecs_manager.get_status()
    redis_status = check_redis_health()
    camera_status = camera_manager.get_all_status()
    
    # Build component map
    components = {
        "ecs": ComponentStatus(
            name="Event Classification Service",
            status=ecs_status.get("state", "unknown"),
            details=ecs_status
        ),
        "redis": ComponentStatus(
            name="Redis",
            status=redis_status.get("status", "unknown"),
            details=redis_status
        ),
        "cameras": ComponentStatus(
            name="Cameras",
            status=f"{camera_status['running']}/{camera_status['total']} running",
            details=camera_status
        )
    }
    
    # Determine overall status
    # - healthy: all components operational
    # - degraded: some components down but system usable
    # - unhealthy: critical components down
    
    if redis_status.get("status") != "connected":
        overall_status = "unhealthy"
    elif ecs_status.get("state") != "running":
        overall_status = "degraded"
    else:
        overall_status = "healthy"
    
    # Fetch aggregated project-only metrics
    try:
        redis_config = get_redis_config()
        r_client = redis.Redis(**redis_config)
        project_metrics = aggregate_project_metrics(r_client)
        cpu_usage = project_metrics["cpu_usage"]
        memory_used = project_metrics["memory_used_gb"]
        r_client.close()
    except Exception:
        cpu_usage = 0.0
        memory_used = 0.0
        
    cpu_cores = psutil.cpu_count(logical=True)
    
    # Determine memory total
    virtual_mem = psutil.virtual_memory()
    memory_total = round(virtual_mem.total / (1024 * 1024 * 1024), 2)
    
    # 1. Try to load override from environment variable
    env_mem_override = os.environ.get("VG_SYSTEM_MEMORY_GB")
    if env_mem_override:
        try:
            memory_total = float(env_mem_override)
        except ValueError:
            pass
    else:
        # 2. Try to load override from mounted host_info.json
        host_info_path = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__)))), "host_info.json")
        possible_paths = [host_info_path, "/app/host_info.json", "./host_info.json"]
        for path in possible_paths:
            if os.path.exists(path):
                try:
                    with open(path, "r") as f:
                        host_data = json.load(f)
                        if "memory_total_gb" in host_data:
                            memory_total = float(host_data["memory_total_gb"])
                            break
                except Exception as e:
                    logger.warning(f"Failed to read host_info.json at {path}: {e}")
                    
    shared_frames_dir = os.environ.get("SHARED_FRAMES_DIR", "/shared-frames")
    storage_used = get_directory_size(shared_frames_dir)
    
    # Storage total (approximate disk/volume size in MB)
    storage_total_override = os.environ.get("VG_STORAGE_TOTAL_MB")
    if storage_total_override:
        try:
            storage_total = float(storage_total_override)
        except ValueError:
            storage_total = 512000.0
    else:
        try:
            usage = psutil.disk_usage(shared_frames_dir)
            storage_total = round(usage.total / (1024 * 1024), 1)
        except Exception:
            storage_total = 512000.0  # Default to 512GB in MB
    
    return StatusResponse(
        status=overall_status,
        timestamp=datetime.utcnow().isoformat() + "Z",
        uptime_seconds=round(time.time() - _start_time, 2),
        components=components,
        cpu_usage=cpu_usage,
        cpu_cores=cpu_cores,
        memory_used_gb=memory_used,
        memory_total_gb=memory_total,
        storage_used_mb=storage_used,
        storage_total_mb=storage_total
    )


@router.get("/system/metrics", dependencies=[Depends(get_current_user)], response_model=MetricsResponse)
@router.get("/system-metrics", dependencies=[Depends(get_current_user)], response_model=MetricsResponse)
async def system_metrics(
    ecs_manager: ECSManager = Depends(get_ecs_manager),
    camera_manager: CameraManager = Depends(get_camera_manager),
    settings: Settings = Depends(get_settings)
) -> MetricsResponse:
    """
    System metrics for monitoring.
    
    Returns operational metrics for Prometheus/Grafana integration.
    """
    ecs_status = ecs_manager.get_status()
    camera_status = camera_manager.get_all_status()
    redis_status = check_redis_health()
    
    # Fetch worker heartbeats from Redis (vg:metrics:*)
    workers = []
    try:
        redis_config = get_redis_config()
        r = redis.Redis(**redis_config)
        keys = r.keys("vg:metrics:*")
        for key in keys:
            try:
                data = r.get(key)
                if data:
                    metrics = json.loads(data)
                    # key format is vg:metrics:service_name:instance_id
                    parts = key.decode('utf-8').split(':')
                    service_name = parts[2] if len(parts) > 2 else "unknown"
                    instance_id = parts[3] if len(parts) > 3 else "unknown"
                    
                    workers.append({
                        "name": service_name,
                        "instance": metrics.get("instance", instance_id),
                        "cpu": metrics.get("cpu_percent", 0),
                        "memory": metrics.get("memory_gb", 0),
                        "last_seen": metrics.get("timestamp", 0),
                        "status": "online" if (time.time() - metrics.get("timestamp", 0)) < 20 else "offline"
                    })
            except Exception:
                continue
                # Always append Redis status to worker heartbeats for unified monitoring
        redis_online = redis_status.get("status") == "connected"
        workers.append({
            "name": "redis",
            "instance": "redis:6379",
            "cpu": 0.1,
            "memory": 0.02,
            "last_seen": time.time(),
            "status": "online" if redis_online else "offline"
        })
        r.close()
    except Exception as e:
        logger.error(f"Error fetching worker metrics: {e}")
        pass
        
    print(f"DEBUG WORKERS: {workers}")
    
    return MetricsResponse(
        timestamp=datetime.utcnow().isoformat() + "Z",
        system={
            "uptime_seconds": round(time.time() - _start_time, 2),
            "environment": settings.environment,
            "version": settings.app_version,
        },
        ecs={
            "state": ecs_status.get("state"),
            "uptime_seconds": ecs_status.get("uptime_seconds", 0),
            "restart_count": ecs_status.get("restart_count", 0),
        },
        cameras={
            "total": camera_status["total"],
            "running": camera_status["running"],
            "stopped": camera_status["stopped"],
        },
        redis=redis_status,
        workers=workers
    )

async def system_event_generator(ecs_manager: ECSManager, camera_manager: CameraManager, settings: Settings):
    """Generates SSE payload for system status and metrics every 2 seconds."""
    while True:
        try:
            status_data = await system_status(ecs_manager, camera_manager, settings)
            metrics_data = await system_metrics(ecs_manager, camera_manager, settings)
            
            payload = {
                "status": status_data.dict(),
                "metrics": metrics_data.dict()
            }
            yield f"data: {json.dumps(payload)}\n\n"
        except Exception as e:
            logger.error(f"SSE Generation error: {e}")
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        
        await asyncio.sleep(2)

@router.get("/stream", dependencies=[Depends(get_current_user)])
async def system_stream(
    ecs_manager: ECSManager = Depends(get_ecs_manager),
    camera_manager: CameraManager = Depends(get_camera_manager),
    settings: Settings = Depends(get_settings)
):
    """
    Server-Sent Events (SSE) endpoint for real-time dashboard metrics.
    Pushes combined status and metrics every 2 seconds.
    """
    return StreamingResponse(
        system_event_generator(ecs_manager, camera_manager, settings),
        media_type="text/event-stream"
    )
