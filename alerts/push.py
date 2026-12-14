"""
VisionGuard AI - Firebase Cloud Messaging (mobile push)

Sends every alert-worthy incident to an FCM topic that the VGAI-mobile app
subscribes to after an approved user signs in.

Env vars:
  VG_FCM_CREDENTIALS  path to the Firebase service-account JSON
                      (push is disabled when unset or missing)
  VG_FCM_TOPIC        topic name, default "visionguard_alerts"
                      (must match FCM_TOPIC in the app's env.json)
"""

import asyncio
import logging
import os
from typing import Any, Dict

logger = logging.getLogger(__name__)

_LABELS = {"weapon": "Weapon", "fire": "Fire", "fall": "Fall"}


def _label(event_type: str) -> str:
    t = (event_type or "").lower()
    for key, label in _LABELS.items():
        if key in t:
            return label
    return t.replace("_", " ").title() or "Incident"


class PushNotifier:
    def __init__(self) -> None:
        self.topic = os.getenv("VG_FCM_TOPIC", "visionguard_alerts")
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
            logger.info(f"FCM push enabled (topic: {self.topic})")
        except Exception as e:  # bad JSON, missing package, ...
            logger.error(f"FCM push disabled: {e}")

    def _build(self, event: Dict[str, Any], camera_label: str):
        m = self._messaging
        severity = str(event.get("severity", "medium")).lower()
        label = _label(str(event.get("event_type", "")))
        try:
            conf = f" ({round(float(event.get('confidence', 0)) * 100)}%)"
        except (TypeError, ValueError):
            conf = ""

        return m.Message(
            topic=self.topic,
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
                    color="#E5484D" if severity in ("critical", "high") else "#2F6BFF",
                ),
            ),
            apns=m.APNSConfig(payload=m.APNSPayload(aps=m.Aps(sound="default"))),
        )

    async def send_incident(self, event: Dict[str, Any], camera_label: str) -> bool:
        """Publish one incident to the topic. Never raises."""
        if not self.enabled:
            return False
        try:
            message = self._build(event, camera_label)
            msg_id = await asyncio.to_thread(self._messaging.send, message)
            logger.info(f"FCM push sent for event {event.get('event_id')}: {msg_id}")
            return True
        except Exception as e:
            logger.error(f"FCM push failed for event {event.get('event_id')}: {e}")
            return False
