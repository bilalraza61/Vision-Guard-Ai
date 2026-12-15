import { buildApiUrl } from '@/config/api';
import { getAccessToken, withAccessToken } from '@/lib/authToken';

interface SseHandlers {
  onMessage: (event: MessageEvent) => void;
  onError?: (event: Event) => void;
}

/**
 * Opens an authenticated Server-Sent Events stream to the backend.
 *
 * EventSource cannot send headers, so the token goes in the query string.
 * On any error the stream is closed and reopened with a freshly fetched token
 * (tokens expire after about an hour), with exponential backoff.
 *
 * Returns a function that closes the stream for good.
 */
export function connectAuthedSse(
  path: string,
  handlers: SseHandlers,
  { reconnect = true }: { reconnect?: boolean } = {},
): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 2000;

  const open = async () => {
    const token = await getAccessToken();
    if (closed) return;
    source = new EventSource(withAccessToken(buildApiUrl(path), token));
    source.onopen = () => {
      delay = 2000;
    };
    source.onmessage = handlers.onMessage;
    source.onerror = (event) => {
      handlers.onError?.(event);
      source?.close();
      if (reconnect && !closed) {
        timer = setTimeout(open, delay);
        delay = Math.min(delay * 2, 30000);
      }
    };
  };

  void open();

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    source?.close();
  };
}
