"""
VisionGuard AI - Firebase Cloud Messaging (mobile push)

Sends every alert-worthy incident to the VGAI-mobile phones registered in the
push_devices table (see backend/app/api/push.py). Only phones of signed-in,
approved users are registered, so there is no public topic to subscribe to.

Env vars:
  VG_FCM_CREDENTIALS  path to the Firebase service-account JSON
                      (push is disabled when unset or missing)
"""

import asyncio
import logging
import os
from typing import Any, Dict, List

logger = logging.getLogger(__name__)

DEVICE_TTL_DAYS = 7  # keep in step with backend/app/api/push.py

_LABELS = {"weapon": "Weapon", "fire": "Fire", "fall": "Fall"}


def _label(event_type: str) -> str:
    t = (event_type or "").lower()
    for key, label in _LABELS.items():
        if key in t:
            return label
    return t.replace("_", " ").title() or "Incident"


class PushNotifier:
    def __init__(self) -> None:
        self.enabled = False
        self._messaging = None

        cred_path = os.getenv("VG_FCM_CREDENTIALS")
        if not cred_path:
            logger.info("FCM push disabled (VG_FCM_CREDENTIALS not set)")
            return
        if not os.path.isfile(cred_path):
            logger.warning(f"FCM push disabled: credentials file not found at {cred_path}")
            return
        try:
            import firebase_admin
            from firebase_admin import credentials, messaging

            if not firebase_admin._apps:
                firebase_admin.initialize_app(credentials.Certificate(cred_path))
            self._messaging = messaging
            self.enabled = True
            logger.info("FCM push enabled (registered devices only)")
        except Exception as e:  # bad JSON, missing package, ...
            logger.error(f"FCM push disabled: {e}")

    def _build(self, event: Dict[str, Any], camera_label: str, tokens: List[str]):
        m = self._messaging
        severity = str(event.get("severity", "medium")).lower()
        label = _label(str(event.get("event_type", "")))
        try:
            conf = f" ({round(float(event.get('confidence', 0)) * 100)}%)"
        except (TypeError, ValueError):
            conf = ""
        urgent = severity in ("critical", "high")

        return m.MulticastMessage(
            tokens=tokens,
            notification=m.Notification(
                title=f"{severity.upper()}: {label} detected",
                body=f"Camera {camera_label}{conf}. Tap to review.",
            ),
            # Strings only: the app opens /incident/<event_id> when tapped.
            data={
                "event_id": str(event.get("event_id", "")),
                "event_type": str(event.get("event_type", "")),
                "severity": severity,
                "camera_id": camera_label,
            },
            android=m.AndroidConfig(
                priority="high",
                notification=m.AndroidNotification(
                    tag=str(event.get("event_id", "")),
                    channel_id="incident_alerts",
                    color="#E5484D" if urgent else "#2F6BFF",
                ),
            ),
            apns=m.APNSConfig(
                headers={"apns-priority": "10", "apns-push-type": "alert"},
                payload=m.APNSPayload(
                    aps=m.Aps(
                        sound="default",
                        thread_id="incidents",
                        # Time Sensitive breaks through Focus modes (iOS 15+).
                        custom_data={"interruption-level": "time-sensitive" if urgent else "active"},
                    )
                ),
            ),
        )

    async def _active_tokens(self) -> List[str]:
        from backend.app.core.database import db

        rows = await db.fetch_all(
            f"SELECT token FROM push_devices WHERE last_seen > now() - interval '{DEVICE_TTL_DAYS} days'"
        )
        return [r["token"] for r in rows]

    async def _forget(self, tokens: List[str]) -> None:
        from backend.app.core.database import db

        await db.execute("DELETE FROM push_devices WHERE token = ANY($1::text[])", tokens)

    async def send_incident(self, event: Dict[str, Any], camera_label: str) -> bool:
        """Send one incident to every registered phone. Never raises."""
        if not self.enabled:
            return False
        try:
            tokens = await self._active_tokens()
            if not tokens:
                return False
            sent, dead = 0, []
            for i in range(0, len(tokens), 500):  # FCM limit per multicast
                batch = tokens[i:i + 500]
                message = self._build(event, camera_label, batch)
                result = await asyncio.to_thread(self._messaging.send_each_for_multicast, message)
                sent += result.success_count
                for token, resp in zip(batch, result.responses):
                    if not resp.success and _is_dead_token(resp.exception):
                        dead.append(token)
            if dead:
                await self._forget(dead)
            logger.info(
                f"FCM push for event {event.get('event_id')}: {sent}/{len(tokens)} delivered, "
                f"{len(dead)} invalid tokens removed"
            )
            return sent > 0
        except Exception as e:
            logger.error(f"FCM push failed for event {event.get('event_id')}: {e}")
            return False


def _is_dead_token(exc: Any) -> bool:
    """Tokens FCM will never accept again (app uninstalled, token deleted)."""
    name = type(exc).__name__ if exc is not None else ""
    return name in ("UnregisteredError", "SenderIdMismatchError") or "registration-token-not-registered" in str(exc)
