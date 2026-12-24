# Security changes (for the VGAI-mobile app)

These changes close the holes that would let anyone on the same Wi-Fi control the system once phones connect to it.

## To finish setup (about 5 minutes)

1. **Supabase:** open the SQL Editor, paste `migrations/003_secure_profiles.sql` and click Run. At the end it lists all profiles. Check that only real admins have `role = admin`.
2. **`.env`:** add the values below. They're the same project as the dashboard's `VITE_SUPABASE_*`.
   ```
   VG_SUPABASE_URL=https://<project>.supabase.co
   VG_SUPABASE_ANON_KEY=<anon key>
   ```
   If your Supabase project still uses the legacy JWT secret, also set `VG_SUPABASE_JWT_SECRET`. Supabase shows which one you have under Settings → JWT Keys.
3. **Rebuild:** `docker-compose up -d --build backend alert-worker`
4. **Check it:**
   - Sign in to the dashboard and confirm it loads.
   - `curl http://localhost:8000/events` should return **401**.
5. **Optional:** to open the dashboard from another device, add its address to `VG_CORS_ORIGINS`.

If something breaks during a demo, `VG_AUTH_DISABLED=true` turns the checks off temporarily. It logs a loud warning, and the API is then open to anyone on the network.

## What changed

| Before | After |
|---|---|
| Almost every API route was open. Settings let a request through as admin if it sent no token. | Every route needs a valid Supabase token from an **approved** account. A test checks that no route is left open (`tests/test_api_auth.py`). |
| Anyone could do anything: start/stop cameras, delete zones, read alert contacts' phone numbers and emails. | Role checks match the dashboard: **viewer** can only read. **officer** can acknowledge and resolve. **manager** can also control cameras, ECS and zones. **admin** can also manage alert contacts and settings. |
| Acknowledge/resolve/notes recorded whatever name the client sent. | The name comes from the verified account. |
| `/api/v1/auth/login` accepted any email with the password `admin` (the file existed but wasn't mounted). | Deleted. |
| Sign-up took `role` from the client, so anyone could register as admin. Users could also set their own `status`/`role` through the anon key. | Migration 003: new accounts are always inactive viewers, and only an active admin can change role or status. |
| Public incident link tokens were `sha256(event_id + default secret)`, which can be guessed. | Random token per event. |
| If Redis was down, any token of 10 or more characters opened a public incident. | Requests are refused (503). |
| Postgres, Redis, Grafana, Prometheus and the debug UI were reachable from the Wi-Fi with default passwords. | Bound to `127.0.0.1`. Only the API (port 8000) is reachable from the network. |
| CORS: `*` with credentials. | An allow-list from `VG_CORS_ORIGINS`. |

## Dashboard changes

The dashboard now sends the Supabase token:
- **API requests:** in the `Authorization` header.
- **Live streams** (EventSource can't set headers): as `?access_token=`. A new token is fetched on every reconnect.
- **Backend-served images and clips:** as `?access_token=`.
- **Public incident page:** its media uses the link's `event_id` and `token`.

## Mobile push: per-device tokens

Push no longer goes to a shared FCM topic, which anyone with the APK's Firebase config could subscribe to.
- The app registers its own token after sign-in: `POST /api/v1/push/devices` (signed-in, approved users only; internal service tokens are refused). Sign-out calls `POST /api/v1/push/devices/unregister` and deletes the token at Firebase.
- The alert worker sends only to tokens in the `push_devices` table that checked in within 7 days, and deletes tokens FCM reports as invalid.
- When a disabled account calls the API, its tokens are deleted.
- At most 10 tokens per user; registering a token again moves it to the caller.

## Known remaining limitations

- **Plain HTTP on the local network:** tokens travel unencrypted, so anyone on the same Wi-Fi could read them. Use HTTPS (a reverse proxy or a tunnel) before exposing the backend beyond the local network.
- **`/metrics` and `/docs` remain public:** they contain no incident data.
- **`scripts/diagnose.py`:** its calls to `/ecs/status` and `/cameras/status` now need a token.
