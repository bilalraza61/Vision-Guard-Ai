import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  CloudOff,
  Copy,
  Loader2,
  LockKeyhole,
  RefreshCw,
  SearchX,
  ServerCrash,
  ShieldAlert,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { errorKind, friendlyMessage, type ApiErrorKind } from '@/lib/apiError';
import { cn } from '@/lib/utils';

const START_COMMAND = 'docker compose up -d';

const KIND_ICON: Record<ApiErrorKind, LucideIcon> = {
  offline: CloudOff,
  timeout: Timer,
  unauthorized: LockKeyhole,
  forbidden: ShieldAlert,
  not_found: SearchX,
  server: ServerCrash,
  client: AlertTriangle,
  unknown: AlertTriangle,
};

/** Connection problems are amber (recoverable); everything else is red. */
const KIND_TONE: Partial<Record<ApiErrorKind, string>> = {
  offline: 'text-severity-high bg-severity-high/10 ring-severity-high/20',
  timeout: 'text-severity-high bg-severity-high/10 ring-severity-high/20',
  not_found: 'text-muted-foreground bg-muted ring-border',
};
const DEFAULT_TONE = 'text-severity-critical bg-severity-critical/10 ring-severity-critical/20';

interface ErrorStateProps {
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  /** Heading for non-connection errors, e.g. "Couldn't load incidents". */
  title?: string;
  /** Smaller variant for use inside a card or panel. */
  compact?: boolean;
  className?: string;
}

export function ErrorState({ error, onRetry, retrying, title, compact, className }: ErrorStateProps) {
  const { t } = useTranslation();
  const { logout } = useAuth();
  const { isOffline: healthOffline, serverUrl } = useBackendStatus();
  const [copied, setCopied] = useState(false);

  const kind = errorKind(error);
  const Icon = KIND_ICON[kind];
  const isConnection = kind === 'offline' || kind === 'timeout';

  const heading =
    kind === 'offline'
      ? t('connection.offlineTitle', "Can't reach VisionGuard")
      : kind === 'timeout'
        ? t('connection.timeoutTitle', 'VisionGuard is not responding')
        : kind === 'unauthorized'
          ? t('connection.sessionTitle', 'Session expired')
          : kind === 'forbidden'
            ? t('connection.forbiddenTitle', 'Access restricted')
            : title ?? t('connection.genericTitle', 'Something went wrong');

  const body =
    kind === 'offline'
      ? t(
          'connection.offlineBody',
          "The backend server isn't responding. It may be stopped, still starting, or unreachable from this network.",
        )
      : friendlyMessage(error);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(START_COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable (e.g. non-secure origin): the command is still visible */
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'gap-3 py-8' : 'min-h-[50vh] gap-4 py-12',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-center rounded-2xl ring-1',
          compact ? 'h-12 w-12' : 'h-16 w-16',
          KIND_TONE[kind] ?? DEFAULT_TONE,
        )}
      >
        <Icon className={compact ? 'h-6 w-6' : 'h-8 w-8'} />
      </div>

      <div className="max-w-md space-y-1.5">
        <h2 className={cn('font-semibold text-foreground', compact ? 'text-base' : 'text-xl')}>{heading}</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">{body}</p>
      </div>

      {kind === 'offline' && !compact && (
        <div className="w-full max-w-md space-y-2 rounded-xl border border-border bg-card/60 p-4 text-left">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('connection.howToFix', 'To start it')}
          </p>
          <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 font-mono text-sm text-foreground">
            <span className="select-none text-muted-foreground">$</span>
            <span className="flex-1 truncate">{START_COMMAND}</span>
            <button
              type="button"
              onClick={copyCommand}
              className="text-muted-foreground transition-colors hover:text-foreground"
              aria-label={t('connection.copyCommand', 'Copy command')}
            >
              {copied ? <Check className="h-4 w-4 text-status-online" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('connection.runFrom', 'Run it in the VisionGuard project folder, then wait about 30 seconds.')}
          </p>
          <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
            {t('connection.server', 'Server')}:
            <code className="rounded bg-muted/60 px-1.5 py-0.5 text-foreground">{serverUrl}</code>
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-2">
        {kind === 'unauthorized' ? (
          <Button onClick={() => logout()}>{t('connection.signInAgain', 'Sign in again')}</Button>
        ) : (
          onRetry && (
            <Button
              variant={isConnection ? 'default' : 'outline'}
              className="gap-2"
              disabled={retrying}
              onClick={onRetry}
            >
              <RefreshCw className={cn('h-4 w-4', retrying && 'animate-spin')} />
              {retrying ? t('connection.retrying', 'Retrying…') : t('common.retry', 'Retry')}
            </Button>
          )
        )}
      </div>

      {isConnection && healthOffline && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('connection.autoReconnect', 'Reconnecting automatically. This page will refresh when the server is back.')}
        </p>
      )}
    </div>
  );
}
