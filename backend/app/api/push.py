"""
VisionGuard AI - mobile push device registration.

The VGAI-mobile app registers its Firebase (FCM) token here after an approved
user signs in, and removes it on sign-out. The alert worker sends incident
push notifications only to these registered tokens, never to a public topic,
so nobody can receive alerts just by extracting the app's Firebase config.

Safety rules:
  * Registering needs a signed-in, approved account (get_current_user).
  * A token belongs to one user; registering it again moves it to the caller.
  * Each user keeps at most MAX_DEVICES_PER_USER tokens (oldest dropped).
  * Devices that have not checked in for DEVICE_TTL_DAYS stop receiving push
    (the app checks in on every launch), and the worker deletes tokens that
    FCM reports as invalid.
  * When a disabled account calls the API, its tokens are deleted (see auth).
"""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..auth import CurrentUser, get_current_user
from ..core.database import db
from ..utils.logging import get_logger

router = APIRouter(prefix="/api/v1/push", tags=["Push"])
logger = get_logger(__name__)

MAX_DEVICES_PER_USER = 10
DEVICE_TTL_DAYS = 7


class DeviceRegistration(BaseModel):
    token: str = Field(min_length=20, max_length=4096)
    platform: Literal["android", "ios"]


class DeviceRemoval(BaseModel):
    token: str = Field(min_length=20, max_length=4096)


@router.post("/devices", status_code=204)
async def register_device(body: DeviceRegistration, user: CurrentUser = Depends(get_current_user)):
    if user.id in ("service", "dev"):
        raise HTTPException(status_code=403, detail="Only user accounts can register devices")
    try:
        await db.execute(
            """
            INSERT INTO push_devices (token, user_id, platform, created_at, last_seen)
            VALUES ($1, $2, $3, now(), now())
            ON CONFLICT (token) DO UPDATE
               SET user_id = EXCLUDED.user_id,
                   platform = EXCLUDED.platform,
                   last_seen = now()
            """,
            body.token, user.id, body.platform,
        )
        await db.execute(
            """
            DELETE FROM push_devices
             WHERE user_id = $1
               AND token NOT IN (
                   SELECT token FROM push_devices
                    WHERE user_id = $1
                    ORDER BY last_seen DESC
                    LIMIT $2)
            """,
            user.id, MAX_DEVICES_PER_USER,
        )
    except Exception as e:
        logger.error(f"Push device registration failed: {e}")
        raise HTTPException(status_code=500, detail="Could not register device")


@router.post("/devices/unregister", status_code=204)
async def unregister_device(body: DeviceRemoval, user: CurrentUser = Depends(get_current_user)):
    try:
        await db.execute(
            "DELETE FROM push_devices WHERE token = $1 AND user_id = $2",
            body.token, user.id,
        )
    except Exception as e:
        logger.error(f"Push device removal failed: {e}")
        raise HTTPException(status_code=500, detail="Could not remove device")


async def remove_user_devices(user_id: str) -> None:
    """Delete every push token of a user. Never raises."""
    try:
        await db.execute("DELETE FROM push_devices WHERE user_id = $1", user_id)
    except Exception as e:
        logger.warning(f"Could not remove push devices for a disabled account: {e}")
