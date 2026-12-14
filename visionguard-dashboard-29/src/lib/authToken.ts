import { supabase } from '@/lib/supabase';
import { buildApiUrl } from '@/config/api';

/**
 * Supabase access token for calling the FastAPI backend.
 *
 * supabase-js refreshes the session automatically; `getAccessToken()` always
 * returns the current (refreshed) token. A synchronous copy is kept for places
 * that must build a URL during render (<img>, <video>), which cannot send headers.
 */
let cachedToken: string | null = null;

supabase.auth.getSession().then(({ data }) => {
  cachedToken = data.session?.access_token ?? null;
});
supabase.auth.onAuthStateChange((_event, session) => {
  cachedToken = session?.access_token ?? null;
});

export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  cachedToken = data.session?.access_token ?? null;
  return cachedToken;
}

export function getCachedAccessToken(): string | null {
  return cachedToken;
}

function appendParams(url: string, params: Record<string, string>): string {
  const query = new URLSearchParams(params).toString();
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

/** Adds the access token to a backend URL for <img>/<video>/EventSource. */
export function withAccessToken(url: string, token: string | null = cachedToken): string {
  return token ? appendParams(url, { access_token: token }) : url;
}

/**
 * Full URL for incident media. Cloudinary URLs are returned unchanged; backend
 * paths (/detections/...) get the signed-in user's token, or the public link's
 * event id + token on the public incident page.
 */
export function mediaUrl(
  url: string | null | undefined,
  publicLink?: { eventId: string; token: string },
): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('http')) return url;
  const full = buildApiUrl(url);
  if (publicLink) return appendParams(full, { event_id: publicLink.eventId, token: publicLink.token });
  return withAccessToken(full);
}
