import { useTranslation } from 'react-i18next';
import { formatDistanceToNow } from 'date-fns';
import { CloudOff, RefreshCw } from 'lucide-react';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { cn } from '@/lib/utils';

/**
 * Slim strip shown above every dashboard page while the backend is unreachable,
 * so operators know the numbers on screen may be stale.
 */
export function ConnectionBanner() {
  const { t } = useTranslation();
  const { isOffline, isChecking, lastOnlineAt, serverUrl, recheck } = useBackendStatus();

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-severity-high/30 bg-severity-high/10 px-4 py-2 text-sm backdrop-blur-sm md:px-6"
    >
      <CloudOff className="h-4 w-4 shrink-0 text-severity-high" />
      <span className="font-medium text-foreground">{t('connection.bannerTitle', 'Backend offline')}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {lastOnlineAt
          ? t('connection.bannerStale', {
              defaultValue: 'Last connected {{when}}. Reconnecting to {{url}}…',
              when: formatDistanceToNow(lastOnlineAt, { addSuffix: true }),
              url: serverUrl,
            })
          : t('connection.bannerNever', {
              defaultValue: 'Unable to reach {{url}}. Reconnecting…',
              url: serverUrl,
            })}
      </span>
      <button
        type="button"
        onClick={() => recheck()}
        disabled={isChecking}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-severity-high transition-colors hover:bg-severity-high/15 disabled:opacity-60"
      >
        <RefreshCw className={cn('h-3.5 w-3.5', isChecking && 'animate-spin')} />
        {isChecking ? t('connection.checking', 'Checking…') : t('connection.checkNow', 'Check now')}
      </button>
    </div>
  );
}
