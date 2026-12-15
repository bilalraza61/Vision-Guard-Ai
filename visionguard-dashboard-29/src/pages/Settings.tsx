import { useMemo, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Header } from '@/components/layout/Header';
import { useSettings, getCachedSettings } from '@/hooks/useSettings';
import { cn } from '@/lib/utils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Loader2, RefreshCw, Save, RotateCcw, Bell, ShieldCheck, Mail, Phone, Plus, Trash2, Download, FileJson, Camera, Activity } from 'lucide-react';
import { apiService } from '@/services/api.service';
import { connectAuthedSse } from '@/lib/authedEventSource';
import { formatTimeString } from '@/lib/utils';
import type {
  AlertSettings,
  GeneralSettings,
  ModelSettings,
  PrivacySettings,
  QueueManagementSettings,
  StorageSettings,
  SystemInfo,
  SystemSettings,
  WorkerThreadsSettings,
} from '@/types';

type SettingsTab = 'general' | 'alerts' | 'cameras' | 'preprocessing' | 'performance' | 'storage' | 'models' | 'privacy' | 'system' | 'queue';

interface TabItem {
  id: SettingsTab;
  label: string;
}

const tabs: TabItem[] = [
  { id: 'general', label: 'General' },
  { id: 'alerts', label: 'Alert Rules' },
  { id: 'cameras', label: 'Camera Rules' },
  { id: 'preprocessing', label: 'Preprocessing' },
  { id: 'performance', label: 'Performance' },
  { id: 'storage', label: 'Storage' },
  { id: 'models', label: 'Models' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'queue', label: 'Queue Management' },
  { id: 'system', label: 'System' },
];

// Settings are now persisted in PostgreSQL via /api/v1/settings

const defaultSettings: SystemSettings = {
  general: {
    siteName: 'VisionGuard AI',
    timezone: 'Asia/Karachi',
    language: 'en',
  },
  alerts: {
    emailNotifications: true,
    smsNotifications: true,
    pushNotifications: true,
    alertThreshold: 'low',
  },
  storage: {
    retentionDays: 30,
    autoDelete: false,
    maxStorage: 50,
    maxSecuredSnapshotBuffer: 200,
    maxClips: 100,
  },
  models: {
    detectionModel: 'yolo-edge-v2',
    confidenceThreshold: 0.7,
    processingMode: 'realtime',
  },
  privacy: {
    maskFaces: false,
    anonymizeData: false,
    gdprCompliant: false,
  },
  cameras: {
    globalFpsTarget: 15,
    targetLatencyMs: 500,
    targetMemoryGb: 8.0,
    targetFalsePositiveRate: 5,
  },
  workers: {
    thresholds: {
      weapon: 0.70,
      fire: 0.40,
      fall: 0.80,
    },
    imageSaveThreshold: 0.30,
    maxSnapshotBuffer: 100,
    onnxIntraOpThreads: 2,
    onnxInterOpThreads: 1,
    intraOpThreads: {
      weapon: 2,
      fire: 1,
      fall: 2,
    },
    interOpThreads: {
      weapon: 1,
      fire: 1,
      fall: 1,
    },
  },
  ecs: {
    thresholds: {
      weapon: 0.30,
      fire: 0.30,
      fall: 0.30,
    },
    correlationWindowMs: 400,
    hardTtlSeconds: 2.0,
    enableAlerts: true,
    enableDatabase: true,
    enableFrontend: true,
    maxSourceLagSec: 20,
    resumeFromLatest: true,
    weaponPersistence: { minDetections: 3, windowSec: 5, cooldownSec: 30 },
    firePersistence: { minDetections: 3, windowSec: 8, cooldownSec: 60 },
    fallPersistence: { minDetections: 3, windowSec: 6, cooldownSec: 30 },
  },
  cameraCapture: {
    defaultFps: 5,
    motionThreshold: 0.02,
    opencvThreads: 0,
    motionDetectionWidth: 0,
  },
  clips: {
    preSeconds: 0,
    postSeconds: 10,
    fps: 10,
    enableBackgroundBuffer: false,
    maxBgBufferSeconds: 60,
  },
  system: {
    version: '-',
    build: '-',
    uptime: '-',
  },
  systemOverrides: {
    memoryTotalGbOverride: 0.0,
  },
  notifications: {
    recipients: [],
  },
  queueManagement: {
    maxQueueSize: 1000,
    taskTtlSeconds: 300,
  }
};

/** Stable JSON stringify (object keys sorted at every level) so two equal
 *  settings objects compare the same regardless of key order. Used to detect
 *  no-change saves. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.keys(val as Record<string, unknown>)
            .sort()
            .map((k) => [k, (val as Record<string, unknown>)[k]]),
        )
      : val,
  );
}

/** Deep-merge API settings into defaults so nested keys (workers/ecs) never go missing. */
function mergeSettingsFromApi(data: Partial<SystemSettings>): SystemSettings {
  return {
    ...defaultSettings,
    ...data,
    general: { ...defaultSettings.general, ...data.general },
    alerts: { ...defaultSettings.alerts, ...data.alerts },
    storage: { ...defaultSettings.storage, ...data.storage },
    models: { ...defaultSettings.models, ...data.models },
    privacy: { ...defaultSettings.privacy, ...data.privacy },
    cameras: { ...defaultSettings.cameras, ...data.cameras },
    workers: {
      ...defaultSettings.workers,
      ...data.workers,
      thresholds: {
        ...defaultSettings.workers.thresholds,
        ...data.workers?.thresholds,
      },
      intraOpThreads: {
        weapon: data.workers?.intraOpThreads?.weapon ?? data.workers?.onnxThreads?.intra?.weapon ?? 2,
        fire: data.workers?.intraOpThreads?.fire ?? data.workers?.onnxThreads?.intra?.fire ?? 1,
        fall: data.workers?.intraOpThreads?.fall ?? data.workers?.onnxThreads?.intra?.fall ?? 2,
      },
      interOpThreads: {
        weapon: data.workers?.interOpThreads?.weapon ?? data.workers?.onnxThreads?.inter?.weapon ?? 1,
        fire: data.workers?.interOpThreads?.fire ?? data.workers?.onnxThreads?.inter?.fire ?? 1,
        fall: data.workers?.interOpThreads?.fall ?? data.workers?.onnxThreads?.inter?.fall ?? 1,
      },
      onnxIntraOpThreads: data.workers?.onnxIntraOpThreads ?? data.workers?.onnxThreads?.intraOpNumThreads ?? 2,
      onnxInterOpThreads: data.workers?.onnxInterOpThreads ?? data.workers?.onnxThreads?.interOpNumThreads ?? 1,
    },
    ecs: {
      ...defaultSettings.ecs,
      ...data.ecs,
      thresholds: {
        ...defaultSettings.ecs.thresholds,
        ...data.ecs?.thresholds,
      },
      weaponPersistence: {
        ...defaultSettings.ecs.weaponPersistence,
        ...data.ecs?.weaponPersistence,
      },
      firePersistence: {
        ...defaultSettings.ecs.firePersistence,
        ...data.ecs?.firePersistence,
      },
      fallPersistence: {
        ...defaultSettings.ecs.fallPersistence,
        ...data.ecs?.fallPersistence,
      },
    },
    cameraCapture: { ...defaultSettings.cameraCapture, ...data.cameraCapture },
    clips: { ...defaultSettings.clips, ...data.clips },
    systemOverrides: { ...defaultSettings.systemOverrides, ...data.systemOverrides },
    notifications: {
      ...defaultSettings.notifications,
      ...data.notifications,
      recipients: data.notifications?.recipients ?? defaultSettings.notifications.recipients,
    },
    queueManagement: { ...defaultSettings.queueManagement, ...data.queueManagement },
  };
}

interface HealthResponse {
  status: string;
  timestamp: string;
  version: string;
}

interface StatusResponse {
  status: string;
  timestamp: string;
  uptime_seconds: number;
  components: Record<string, { name: string; status: string }>;
  memory_total_gb?: number;
  memory_used_gb?: number;
}

interface MetricsResponse {
  timestamp: string;
  system?: {
    uptime_seconds?: number;
    environment?: string;
    version?: string;
  };
  ecs?: {
    state?: string;
    uptime_seconds?: number;
    restart_count?: number;
  };
  cameras?: {
    total?: number;
    running?: number;
    stopped?: number;
  };
  redis?: {
    status?: string;
    version?: string;
  };
  workers?: Array<{
    name: string;
    instance: string;
    cpu: number;
    memory: number;
    last_seen: number;
    status: 'online' | 'offline';
  }>;
}

function formatDuration(seconds: number | undefined): string {
  if (!seconds || Number.isNaN(seconds)) return '-';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

// Settings are fetched from the backend API on mount

export default function Settings() {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<SettingsTab>('system');
  const [settings, setSettings] = useState<SystemSettings>(() => getCachedSettings() ? mergeSettingsFromApi(getCachedSettings()!) : defaultSettings);
  const [saveMessage, setSaveMessage] = useState<string>('');
  const [settingsLoading, setSettingsLoading] = useState(true);
  // Snapshot of the settings last known to be persisted on the server, so a
  // Save click that changed nothing can skip the write entirely.
  const lastSavedRef = useRef<SystemSettings | null>(null);

  // Clear save messages when changing tabs
  useEffect(() => {
    setSaveMessage('');
  }, [activeTab]);

  // Fetch settings from backend API on mount
  useEffect(() => {
    let cancelled = false;
    const fetchSettings = async () => {
      try {
        const data = await apiService.getData<SystemSettings>('/api/v1/settings');
        if (!cancelled) {
          const merged = mergeSettingsFromApi(data);
          lastSavedRef.current = merged;
          setSettings((prev: SystemSettings) => ({
            ...merged,
            system: prev.system,
          }));
          try { localStorage.setItem('vg:settings:cache', JSON.stringify(merged)); } catch {}
          // Sync i18n with loaded setting
          if (data?.general?.language) {
            i18n.changeLanguage(data.general.language);
          }
        }
      } catch (err) {
        console.warn('Failed to fetch settings from API, using defaults', err);
      } finally {
        if (!cancelled) setSettingsLoading(false);
      }
    };
    fetchSettings();
    return () => { cancelled = true; };
  }, []);

  const {
    data: health,
    isLoading: healthLoading,
    isFetching: healthFetching,
    error: healthError,
    refetch: refetchHealth,
  } = useQuery({
    queryKey: ['settings-health'],
    queryFn: () => apiService.getData<HealthResponse>('/health'),
    refetchInterval: 30000,
  });

  const {
    data: status,
    isLoading: statusLoading,
    isFetching: statusFetching,
    error: statusError,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ['settings-status'],
    queryFn: () => apiService.getData<StatusResponse>('/status'),
  });

  const {
    data: metrics,
    isLoading: metricsLoading,
    isFetching: metricsFetching,
    error: metricsError,
    refetch: refetchMetrics,
  } = useQuery({
    queryKey: ['settings-metrics'],
    queryFn: () => apiService.getData<MetricsResponse>('/metrics'),
  });

  const queryClient = useQueryClient();

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (data.status) {
          queryClient.setQueryData(['settings-status'], data.status);
        }
        if (data.metrics) {
          queryClient.setQueryData(['settings-metrics'], data.metrics);
        }
      } catch (err) {
        console.error("SSE parse error", err);
      }
    };

    return connectAuthedSse('/stream', {
      onMessage,
      onError: (error) => console.error("SSE Connection Error", error),
    });
  }, [queryClient]);

  const isSystemLoading = healthLoading || statusLoading || metricsLoading;
  const hasSystemError = healthError || statusError || metricsError;

  const systemInfo: SystemInfo = useMemo(() => {
    return {
      version: metrics?.system?.version || health?.version || '-',
      build: status?.timestamp || '-',
      uptime: formatDuration(status?.uptime_seconds || metrics?.system?.uptime_seconds),
    };
  }, [health?.version, metrics?.system?.uptime_seconds, metrics?.system?.version, status?.timestamp, status?.uptime_seconds]);

  const persistSettings = async () => {
    try {
      const payload: Partial<SystemSettings> = {};
      if (activeTab === 'general') payload.general = settings.general;
      else if (activeTab === 'alerts') payload.alerts = settings.alerts;
      else if (activeTab === 'storage') {
        payload.storage = settings.storage;
        payload.clips = settings.clips;
      }
      else if (activeTab === 'models') {
        const weaponIntra = settings.workers?.intraOpThreads?.weapon ?? 2;
        const fireIntra = settings.workers?.intraOpThreads?.fire ?? 1;
        const fallIntra = settings.workers?.intraOpThreads?.fall ?? 2;
        payload.models = settings.models;
        payload.workers = {
          ...settings.workers,
          intraOpThreads: {
            weapon: weaponIntra,
            fire: fireIntra,
            fall: fallIntra,
          },
          interOpThreads: {
            weapon: settings.workers?.interOpThreads?.weapon ?? 1,
            fire: settings.workers?.interOpThreads?.fire ?? 1,
            fall: settings.workers?.interOpThreads?.fall ?? 1,
          },
          onnxIntraOpThreads: settings.workers?.onnxIntraOpThreads ?? 2,
          onnxInterOpThreads: settings.workers?.onnxInterOpThreads ?? 1,
          onnxThreads: {
            intraOpNumThreads: settings.workers?.onnxIntraOpThreads ?? 2,
            interOpNumThreads: settings.workers?.onnxInterOpThreads ?? 1,
            intra: {
              weapon: weaponIntra,
              fire: fireIntra,
              fall: fallIntra,
            },
            inter: {
              weapon: settings.workers?.interOpThreads?.weapon ?? 1,
              fire: settings.workers?.interOpThreads?.fire ?? 1,
              fall: settings.workers?.interOpThreads?.fall ?? 1,
            },
          },
        };
        payload.ecs = settings.ecs;
      }
      else if (activeTab === 'cameras') {
        payload.cameras = settings.cameras;
        payload.cameraCapture = settings.cameraCapture;
      }
      else if (activeTab === 'preprocessing') payload.cameraCapture = settings.cameraCapture;
      else if (activeTab === 'performance') payload.cameras = settings.cameras;
      else if (activeTab === 'privacy') payload.privacy = settings.privacy;
      else if (activeTab === 'queue') payload.queueManagement = settings.queueManagement;
      else if (activeTab === 'system') {
        payload.ecs = settings.ecs;
        payload.systemOverrides = settings.systemOverrides;
      } else return;

      // If the outgoing values match what's already saved, don't hit the
      // backend at all — just tell the user there was nothing to write.
      const baseline = lastSavedRef.current;
      if (baseline) {
        const p = payload as unknown as Record<string, unknown>;
        const b = baseline as unknown as Record<string, unknown>;
        const unchanged =
          Object.keys(p).length > 0 &&
          Object.keys(p).every(
            (k) => stableStringify(p[k]) === stableStringify(b[k]),
          );
        if (unchanged) {
          setSaveMessage('No changes to save');
          setTimeout(() => setSaveMessage(''), 2500);
          return;
        }
      }

      const saved = await apiService.putData<SystemSettings>('/api/v1/settings', payload);
      const merged = mergeSettingsFromApi(saved);
      lastSavedRef.current = merged;
      setSettings((prev: SystemSettings) => ({
        ...merged,
        system: prev.system,
      }));
      const tabName = activeTab.charAt(0).toUpperCase() + activeTab.slice(1);
      setSaveMessage(`Save ${tabName} settings Successful`);
      i18n.changeLanguage(saved.general?.language || settings.general.language);
      queryClient.setQueryData(['system-settings'], merged);
      try { localStorage.setItem('vg:settings:cache', JSON.stringify(merged)); } catch {}
    } catch (err) {
      console.error('Failed to save settings', err);
      // Surface the real backend reason (401 / 422 / timeout / connection
      // refused) instead of a generic message, so the cause is visible in the UI.
      const reason = err instanceof Error && err.message ? err.message : 'unknown error';
      setSaveMessage(`Failed to save settings — ${reason}`);
    }
    // Slightly longer so a bottom-right toast can actually be noticed after a
    // click that happens while the user is scrolled deep in a long tab.
    setTimeout(() => setSaveMessage(''), 4000);
  };

  const [exportingData, setExportingData] = useState(false);

  const handleGdprExport = async () => {
    setExportingData(true);
    setSaveMessage('Preparing GDPR Portable Data Profile...');
    try {
      const data = await apiService.getData<any>('/api/v1/settings/gdpr/export');
      const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute("href", dataStr);
      downloadAnchor.setAttribute("download", "visionguard_gdpr_export.json");
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      setSaveMessage('GDPR Data Profile downloaded successfully!');
    } catch (err) {
      console.error('Failed to export GDPR data', err);
      setSaveMessage('Failed to compile GDPR data export');
    } finally {
      setExportingData(false);
      setTimeout(() => setSaveMessage(''), 3000);
    }
  };

  const resetSettings = async () => {
    try {
      // Prefer backend section-reset endpoint so Reset is a true REPLACE back to .env defaults.
      // Fallback to defaults+PUT if the backend is not yet updated.
      const sectionByTab: Record<string, string[]> = {
        general: ['general'],
        alerts: ['alerts'],
        storage: ['storage', 'clips'],
        models: ['models', 'workers', 'ecs'],
        cameras: ['cameras', 'cameraCapture'],
        preprocessing: ['cameraCapture'],
        performance: ['cameras'],
        privacy: ['privacy'],
        queue: ['queueManagement'],
        system: ['ecs', 'systemOverrides'],
      };

      const sections = sectionByTab[activeTab] ?? [];
      if (sections.length === 0) return;

      let saved: SystemSettings | null = null;
      try {
        if (sections.length > 1) {
          saved = await apiService.postData<SystemSettings>('/api/v1/settings/reset-sections', {
            sections,
          });
        } else if (sections.length === 1) {
          saved = await apiService.postData<SystemSettings>(`/api/v1/settings/reset/${sections[0]}`);
        }
      } catch (sectionResetErr) {
        console.warn('Section reset endpoint unavailable, falling back to defaults+PUT', sectionResetErr);
        const defaults = await apiService.getData<SystemSettings>('/api/v1/settings/defaults');
        const payload: Partial<SystemSettings> = {};
        if (activeTab === 'general') payload.general = defaults.general;
        else if (activeTab === 'alerts') payload.alerts = defaults.alerts;
        else if (activeTab === 'storage') {
          payload.storage = defaults.storage;
          payload.clips = defaults.clips;
        } else if (activeTab === 'models') {
          payload.models = defaults.models;
          payload.workers = defaults.workers;
          payload.ecs = defaults.ecs;
        } else if (activeTab === 'cameras') {
          payload.cameras = defaults.cameras;
          payload.cameraCapture = defaults.cameraCapture;
        } else if (activeTab === 'preprocessing') payload.cameraCapture = defaults.cameraCapture;
        else if (activeTab === 'performance') payload.cameras = defaults.cameras;
        else if (activeTab === 'privacy') payload.privacy = defaults.privacy;
        else if (activeTab === 'queue') payload.queueManagement = defaults.queueManagement;
        else if (activeTab === 'system') {
          payload.ecs = defaults.ecs;
          payload.systemOverrides = defaults.systemOverrides;
        }
        saved = await apiService.putData<SystemSettings>('/api/v1/settings', payload);
      }
      if (!saved) return;

      const mergedReset = mergeSettingsFromApi(saved);
      lastSavedRef.current = mergedReset;
      setSettings((prev: SystemSettings) => ({
        ...mergedReset,
        system: prev.system,
      }));
      const tabName = activeTab.charAt(0).toUpperCase() + activeTab.slice(1);
      setSaveMessage(`Reset ${tabName} settings Successful`);
      i18n.changeLanguage(saved.general.language);
      queryClient.setQueryData(['system-settings'], saved);
      // Also persist to localStorage so timezone/siteName are instant on next render
      try { localStorage.setItem('vg:settings:cache', JSON.stringify(saved)); } catch {}
    } catch (err) {
      console.error('Failed to reset settings', err);
      const reason = err instanceof Error && err.message ? err.message : 'unknown error';
      setSaveMessage(`Failed to reset settings — ${reason}`);
    }
    setTimeout(() => setSaveMessage(''), 4000);
  };

  const updateGeneral = (patch: Partial<GeneralSettings>) => {
    setSettings((prev) => ({ ...prev, general: { ...prev.general, ...patch } }));
  };

  const updateAlerts = (patch: Partial<AlertSettings>) => {
    setSettings((prev) => ({ ...prev, alerts: { ...prev.alerts, ...patch } }));
  };

  const updateStorage = (patch: Partial<StorageSettings>) => {
    setSettings((prev) => ({ ...prev, storage: { ...prev.storage, ...patch } }));
  };

  const updateModels = (patch: Partial<ModelSettings>) => {
    setSettings((prev) => ({ ...prev, models: { ...prev.models, ...patch } }));
  };

  const updatePrivacy = (patch: Partial<PrivacySettings>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, privacy: { ...prev.privacy, ...patch } }));
  };

  const updateCameras = (patch: Partial<SystemSettings['cameras']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, cameras: { ...prev.cameras, ...patch } }));
  };
  // Provider credentials (Twilio/Gmail/etc.) are intentionally NOT editable from the dashboard.

  const updateEcs = (patch: Partial<SystemSettings['ecs']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, ecs: { ...prev.ecs, ...patch } as any }));
  };

  const updateWorkerThresholds = (patch: Partial<SystemSettings['workers']['thresholds']>) => {
    setSettings((prev: SystemSettings) => ({
      ...prev,
      workers: {
        ...defaultSettings.workers,
        ...prev.workers,
        thresholds: { ...defaultSettings.workers.thresholds, ...prev.workers?.thresholds, ...patch },
      },
    }));
  };

  const updateWorkers = (patch: Partial<SystemSettings['workers']>) => {
    setSettings((prev: SystemSettings) => ({
      ...prev,
      workers: { ...defaultSettings.workers, ...prev.workers, ...patch } as SystemSettings['workers'],
    }));
  };

  const updateWorkerIntraThreads = (patch: Partial<WorkerThreadsSettings>) => {
    setSettings((prev: SystemSettings) => ({
      ...prev,
      workers: {
        ...defaultSettings.workers,
        ...prev.workers,
        intraOpThreads: {
          ...defaultSettings.workers.intraOpThreads,
          ...prev.workers?.intraOpThreads,
          ...patch,
        },
      } as SystemSettings['workers'],
    }));
  };

  // Critical model settings removed from frontend - configured via environment variables

  const updateEcsPersistence = (
    kind: 'weaponPersistence' | 'firePersistence' | 'fallPersistence',
    patch: Partial<SystemSettings['ecs']['weaponPersistence']>
  ) => {
    setSettings((prev: SystemSettings) => ({
      ...prev,
      ecs: {
        ...defaultSettings.ecs,
        ...prev.ecs,
        [kind]: { ...defaultSettings.ecs[kind], ...prev.ecs?.[kind], ...patch },
      } as SystemSettings['ecs'],
    }));
  };

  const updateEcsThresholds = (patch: Partial<SystemSettings['ecs']['thresholds']>) => {
    setSettings((prev: SystemSettings) => ({
      ...prev,
      ecs: {
        ...defaultSettings.ecs,
        ...prev.ecs,
        thresholds: { ...defaultSettings.ecs.thresholds, ...prev.ecs?.thresholds, ...patch },
      },
    }));
  };

  const updateCameraCapture = (patch: Partial<SystemSettings['cameraCapture']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, cameraCapture: { ...prev.cameraCapture, ...patch } }));
  };

  const updateClips = (patch: Partial<SystemSettings['clips']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, clips: { ...prev.clips, ...patch } }));
  };

  const updateSystemOverrides = (patch: Partial<SystemSettings['systemOverrides']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, systemOverrides: { ...prev.systemOverrides, ...patch } }));
  };

  const updateQueueManagement = (patch: Partial<SystemSettings['queueManagement']>) => {
    setSettings((prev: SystemSettings) => ({ ...prev, queueManagement: { ...prev.queueManagement, ...patch } }));
  };

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 64px)' }}>
      <Header title={t('settings.title', 'Settings')} showDateNav={false} />
      <div className="p-6 flex-1 overflow-hidden flex flex-col">
        <div className="dashboard-card flex flex-col flex-1 overflow-hidden">
          <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
            {/* Sidebar Navigation – scrollable vertically on small screens */}
            <div className="w-full md:w-48 border-b md:border-b-0 md:border-r border-border p-4 shrink-0 overflow-y-auto">
              <nav className="flex md:flex-col gap-1.5 overflow-x-auto md:overflow-x-visible">
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      'px-4 py-2.5 text-sm font-medium rounded-lg text-left whitespace-nowrap transition-colors duration-150',
                      activeTab === tab.id
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-muted-foreground hover:bg-secondary/30 hover:text-foreground'
                    )}
                  >
                    {t(`settings.tabs.${tab.id}`, tab.label)}
                  </button>
                ))}
              </nav>
            </div>

            {/* Content Area – only this scrolls */}
            <div className="flex-1 overflow-y-auto min-h-0">
              <div className="sticky top-0 z-20 bg-card px-6 pt-4 pb-4 border-b border-border/40 flex items-center justify-between gap-3 flex-wrap">
                <div className="text-sm text-muted-foreground">
                  {t('settings.syncedMessage', 'Settings are synced with the VisionGuard backend.')}
                </div>
                {/* Save/Reset feedback lives inside the sticky header so it is
                    always on-screen — never clipped by the scrolling panel or a
                    transform ancestor below it. */}
                {saveMessage && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={cn(
                      'basis-full order-first rounded-md border px-3 py-1.5 text-sm font-medium',
                      saveMessage.toLowerCase().includes('fail')
                        ? 'border-destructive/40 bg-destructive/15 text-destructive'
                        : saveMessage.toLowerCase().includes('no changes')
                          ? 'border-border bg-secondary text-secondary-foreground'
                          : 'border-primary/40 bg-primary/15 text-primary',
                    )}
                  >
                    {saveMessage}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    className="gap-2"
                    onClick={resetSettings}
                  >
                    <RotateCcw className="h-4 w-4" />
                    {t('settings.buttons.reset', 'Reset')}
                  </Button>
                  <Button
                    className="gap-2"
                    onClick={persistSettings}
                  >
                    <Save className="h-4 w-4" />
                    {t('settings.buttons.save', 'Save')}
                  </Button>
                </div>
              </div>

              <div className="px-6 pb-6">

              {activeTab === 'system' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">System Information</h2>
                  {isSystemLoading ? (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading backend system status...
                    </div>
                  ) : hasSystemError ? (
                    <div className="space-y-3">
                      <p className="text-severity-critical">Failed to load system status from backend.</p>
                      <Button
                        variant="outline"
                        className="gap-2"
                        disabled={healthLoading || healthFetching || statusLoading || statusFetching || metricsLoading || metricsFetching}
                        onClick={() => {
                          refetchHealth();
                          refetchStatus();
                          refetchMetrics();
                        }}
                      >
                        <RefreshCw className={cn("h-4 w-4", (healthLoading || healthFetching || statusLoading || statusFetching || metricsLoading || metricsFetching) && "animate-spin")} /> Retry
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-1">Version</p>
                          <p className="text-xl font-semibold">{systemInfo.version}</p>
                        </div>
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-1">Build Timestamp</p>
                          <p className="text-sm font-semibold break-words">{systemInfo.build}</p>
                        </div>
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-1">Uptime</p>
                          <p className="text-xl font-semibold">{systemInfo.uptime}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-2">Overall Status</p>
                          <p className="font-semibold capitalize">{status?.status ?? '-'}</p>
                        </div>
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-2">Environment</p>
                          <p className="font-semibold">{metrics?.system?.environment ?? '-'}</p>
                        </div>
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-2">ECS State</p>
                          <p className="font-semibold">{metrics?.ecs?.state ?? '-'}</p>
                        </div>
                        <div className="rounded-xl bg-secondary/30 p-4">
                          <p className="text-sm text-muted-foreground mb-2">Redis</p>
                          <p className="font-semibold">{metrics?.redis?.status ?? '-'}</p>
                        </div>
                      </div>

                      {/* AI Workers Heartbeats */}
                      <div className="mt-8">
                        <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
                          <ShieldCheck className="h-5 w-5 text-primary" />
                          AI Worker Heartbeats
                        </h3>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {metrics?.workers?.map((w) => (
                            <div key={w.name + w.instance} className="rounded-xl border border-white/5 bg-secondary/20 p-4">
                              <div className="flex items-center justify-between mb-3">
                                <span className="font-bold">
  {w.name === 'backend' ? 'Backend Supervisor' :
   w.name === 'alert-worker' ? 'Alert Dispatcher' :
   w.name === 'camera' ? 'Camera Capture Pipeline' :
   w.name === 'ecs' ? 'ECS Classification Engine' :
   w.name === 'redis' ? 'Redis Message Bus' :
   w.name === 'worker-weapon' ? 'Weapon Detection Worker' :
   w.name === 'worker-fire' ? 'Fire Detection Worker' :
   w.name === 'worker-fall' ? 'Fall Detection Worker' :
   w.name === 'clip-recorder' ? 'Clip Recorder & Cloud Storage' :
   w.name.replace(/[-_]/g, ' ').toUpperCase()}
</span>
                                <div className={cn(
                                  "flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase",
                                  w.status === 'online' ? "bg-status-online/10 text-status-online" : "bg-severity-critical/10 text-severity-critical"
                                )}>
                                  <div className={cn("h-1.5 w-1.5 rounded-full animate-pulse", w.status === 'online' ? "bg-status-online" : "bg-severity-critical")} />
                                  {w.status}
                                </div>
                              </div>
                              <div className="space-y-1 text-xs text-muted-foreground">
                                <div className="flex justify-between">
                                  <span>Instance</span>
                                  <span className="font-mono">{w.instance.slice(0, 12)}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span>CPU Usage</span>
                                  <span>{w.cpu}%</span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Memory</span>
                                  <span>{(w.memory * 1024).toFixed(0)} MB</span>
                                </div>
                                <div className="flex justify-between pt-1 border-t border-white/5 mt-1">
                                  <span>Last Seen</span>
                                  <span>{formatTimeString(w.last_seen * 1000, settings.general.timezone)}</span>
                                </div>
                              </div>
                            </div>
                          ))}
                          {(!metrics?.workers || metrics.workers.length === 0) && (
                            <div className="col-span-full py-8 text-center rounded-xl border border-dashed border-white/10 text-muted-foreground text-sm">
                              No AI workers detected in the last 60 seconds.
                            </div>
                          )}
                        </div>
                      </div>

                      {/* ECS + System Overrides (dashboard-managed tuning knobs) */}
                      <div className="mt-10 max-w-3xl">
                        <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
                          <Activity className="h-5 w-5 text-primary" />
                          ECS & System Tuning
                        </h3>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-3">
                            <Label className="text-base font-semibold">Correlation Window (ms)</Label>
                            <Input
                              type="number"
                              min={50}
                              max={5000}
                              value={settings.ecs?.correlationWindowMs ?? 400}
                              onChange={(e) =>
                                updateEcs({ correlationWindowMs: Math.max(50, Math.min(5000, Number(e.target.value) || 50)) })
                              }
                              className="bg-background/50 font-mono text-sm w-40"
                            />
                            <p className="text-xs text-muted-foreground">
                              Time window to correlate multiple detections into a single event (default: 400).
                            </p>
                          </div>

                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-3">
                            <Label className="text-base font-semibold">Hard TTL (seconds)</Label>
                            <Input
                              type="number"
                              min={0.1}
                              max={30}
                              step={0.1}
                              value={settings.ecs?.hardTtlSeconds ?? 2.0}
                              onChange={(e) =>
                                updateEcs({ hardTtlSeconds: Math.max(0.1, Math.min(30, Number(e.target.value) || 0.1)) })
                              }
                              className="bg-background/50 font-mono text-sm w-40"
                            />
                            <p className="text-xs text-muted-foreground">
                              Upper bound on how long ECS will wait before finalizing an event (default: 2.0).
                            </p>
                          </div>

                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 flex items-start justify-between gap-4">
                            <div className="space-y-1">
                              <Label className="text-base font-semibold">Enable Alerts</Label>
                              <p className="text-xs text-muted-foreground">Allow ECS to generate alerts.</p>
                            </div>
                            <Switch
                              checked={settings.ecs?.enableAlerts ?? true}
                              onCheckedChange={(checked) => updateEcs({ enableAlerts: checked })}
                            />
                          </div>

                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 flex items-start justify-between gap-4">
                            <div className="space-y-1">
                              <Label className="text-base font-semibold">Enable Database</Label>
                              <p className="text-xs text-muted-foreground">Allow ECS to write events to DB.</p>
                            </div>
                            <Switch
                              checked={settings.ecs?.enableDatabase ?? true}
                              onCheckedChange={(checked) => updateEcs({ enableDatabase: checked })}
                            />
                          </div>

                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 flex items-start justify-between gap-4">
                            <div className="space-y-1">
                              <Label className="text-base font-semibold">Enable Frontend</Label>
                              <p className="text-xs text-muted-foreground">Allow ECS to publish updates for UI.</p>
                            </div>
                            <Switch
                              checked={settings.ecs?.enableFrontend ?? true}
                              onCheckedChange={(checked) => updateEcs({ enableFrontend: checked })}
                            />
                          </div>

                          <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-3">
                            <Label className="text-base font-semibold">Memory Total Override (GB)</Label>
                            <Input
                              type="number"
                              min={0}
                              max={2048}
                              step={0.1}
                              value={settings.systemOverrides?.memoryTotalGbOverride ?? 0}
                              onChange={(e) =>
                                updateSystemOverrides({
                                  memoryTotalGbOverride: Math.max(0, Math.min(2048, Number(e.target.value) || 0)),
                                })
                              }
                              className="bg-background/50 font-mono text-sm w-40"
                            />
                            <p className="text-xs text-muted-foreground">
                              Set to 0 to auto-detect. Useful when Docker reports incorrect host RAM.
                            </p>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {activeTab === 'queue' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">Queue Management</h2>
                  <div className="space-y-6 max-w-3xl">
                    <div>
                      <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
                        <Activity className="h-5 w-5 text-primary" />
                        Task Queue Limits
                      </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-3">
                          <Label className="text-base font-semibold">Max Queue Size</Label>
                          <Input
                            type="number"
                            min={100}
                            max={10000}
                            value={settings.queueManagement?.maxQueueSize ?? 1000}
                            onChange={(e) =>
                              updateQueueManagement({
                                maxQueueSize: Math.max(100, Math.min(10000, Number(e.target.value) || 1000))
                              })
                            }
                            className="bg-background/50 font-mono text-sm w-40"
                          />
                          <p className="text-xs text-muted-foreground">
                            Maximum tasks per queue (default: 1000). Applies to vg:critical, vg:high, vg:medium. Oldest tasks removed when exceeded.
                          </p>
                        </div>

                        <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-3">
                          <Label className="text-base font-semibold">Task TTL (seconds)</Label>
                          <Input
                            type="number"
                            min={0}
                            max={3600}
                            value={settings.queueManagement?.taskTtlSeconds ?? 300}
                            onChange={(e) =>
                              updateQueueManagement({
                                taskTtlSeconds: Math.max(0, Math.min(3600, Number(e.target.value) || 300))
                              })
                            }
                            className="bg-background/50 font-mono text-sm w-40"
                          />
                          <p className="text-xs text-muted-foreground">
                            Task TTL in seconds (default: 300). Auto-cleanup tasks older than this. Prevents orphans when camera restarts.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'general' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">{t('settings.tabs.general', 'General Settings')}</h2>
                  <div className="space-y-5 max-w-xl">
                    <div className="space-y-2">
                      <Label htmlFor="siteName">{t('settings.general.siteName', 'Site Name')}</Label>
                      <Input
                        id="siteName"
                        value={settings.general.siteName}
                        onChange={(e) => updateGeneral({ siteName: e.target.value })}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label>{t('settings.general.timezone', 'Timezone')}</Label>
                      <Select
                        value={settings.general.timezone}
                        onValueChange={(value) => updateGeneral({ timezone: value })}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="UTC">UTC</SelectItem>
                          <SelectItem value="Asia/Karachi">Asia/Karachi</SelectItem>
                          <SelectItem value="Asia/Dubai">Asia/Dubai</SelectItem>
                          <SelectItem value="Europe/London">Europe/London</SelectItem>
                          <SelectItem value="America/New_York">America/New_York</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-2">
                      <Label>{t('settings.general.language', 'Language')}</Label>
                      <Select
                        value={settings.general.language}
                        onValueChange={(value) => updateGeneral({ language: value })}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="en">{t('settings.general.english', 'English')}</SelectItem>
                          <SelectItem value="es">{t('settings.general.spanish', 'Spanish')}</SelectItem>
                          <SelectItem value="ur">Urdu</SelectItem>
                          <SelectItem value="ar">Arabic</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'alerts' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">Alert Settings</h2>
                  <div className="space-y-5 max-w-xl">
                    <div className="flex items-center justify-between rounded-lg bg-secondary/30 px-4 py-3">
                      <Label htmlFor="emailNotifications">Email Notifications</Label>
                      <Switch
                        id="emailNotifications"
                        checked={settings.alerts.emailNotifications}
                        onCheckedChange={(checked) => updateAlerts({ emailNotifications: checked })}
                      />
                    </div>

                    {/* SMS Notifications disabled for now as it's not fully implemented */}
                    {/*
                    <div className="flex items-center justify-between rounded-lg bg-secondary/30 px-4 py-3">
                      <Label htmlFor="smsNotifications">SMS Notifications</Label>
                      <Switch
                        id="smsNotifications"
                        checked={settings.alerts.smsNotifications}
                        onCheckedChange={(checked) => updateAlerts({ smsNotifications: checked })}
                      />
                    </div>
                    */}

                    <div className="flex items-center justify-between rounded-lg bg-secondary/30 px-4 py-3">
                      <Label htmlFor="pushNotifications">WhatsApp Notifications</Label>
                      <Switch
                        id="pushNotifications"
                        checked={settings.alerts.pushNotifications}
                        onCheckedChange={(checked) => updateAlerts({ pushNotifications: checked })}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label>Alert Severity Threshold</Label>
                      <Select
                        value={settings.alerts.alertThreshold}
                        onValueChange={(value) => updateAlerts({ alertThreshold: value as AlertSettings['alertThreshold'] })}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="critical">Critical</SelectItem>
                          <SelectItem value="high">High</SelectItem>
                          <SelectItem value="medium">Medium</SelectItem>
                          <SelectItem value="low">Low</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'storage' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">Storage Settings</h2>
                  <div className="space-y-5 max-w-xl">
                    <div className="space-y-2">
                      <Label htmlFor="retentionDays">Retention Days</Label>
                      <Input
                        id="retentionDays"
                        type="number"
                        min={1}
                        max={365}
                        value={settings.storage.retentionDays}
                        onChange={(e) =>
                          updateStorage({
                            retentionDays: Math.max(1, Math.min(365, Number(e.target.value) || 1)),
                          })
                        }
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="maxStorage">Max Storage (GB)</Label>
                      <Input
                        id="maxStorage"
                        type="number"
                        min={1}
                        max={2000}
                        value={settings.storage.maxStorage}
                        onChange={(e) =>
                          updateStorage({
                            maxStorage: Math.max(1, Math.min(2000, Number(e.target.value) || 1)),
                          })
                        }
                      />
                    </div>

                    <div className="flex items-center justify-between rounded-lg bg-secondary/30 px-4 py-3">
                      <div className="space-y-0.5">
                        <Label htmlFor="autoDelete">Enable Scheduled Cleanup</Label>
                        <p className="text-xs text-muted-foreground">
                          Master switch. When ON, the system runs a hourly cleanup job that enforces the Retention Days and Max Storage limits above.
                        </p>
                      </div>
                      <Switch
                        id="autoDelete"
                        checked={settings.storage.autoDelete}
                        onCheckedChange={(checked) => updateStorage({ autoDelete: checked })}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="maxSecuredSnapshotBuffer">
                        Max Secured Snapshots ({settings.storage.maxSecuredSnapshotBuffer ?? 200} files)
                      </Label>
                      <Input
                        id="maxSecuredSnapshotBuffer"
                        type="number"
                        min={0}
                        max={5000}
                        value={settings.storage.maxSecuredSnapshotBuffer ?? 200}
                        onChange={(e) =>
                          updateStorage({
                            maxSecuredSnapshotBuffer: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                          })
                        }
                      />
                      <p className="text-xs text-muted-foreground">
                        Safety cap for the recorder's temporary "secured" snapshot copies. They are normally deleted right after a
                        successful cloud upload; the hourly cleanup keeps at most this many of the newest ones if uploads fail or
                        Cloudinary is off. Only touches "snapshot_secured_*" files — never original detections or clips. Requires
                        Scheduled Cleanup (above) to be ON.
                      </p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="maxClips">
                        Max Clips ({settings.storage.maxClips ?? 100} files)
                      </Label>
                      <Input
                        id="maxClips"
                        type="number"
                        min={0}
                        max={5000}
                        value={settings.storage.maxClips ?? 100}
                        onChange={(e) =>
                          updateStorage({
                            maxClips: Math.max(0, Math.min(5000, Number(e.target.value) || 0)),
                          })
                        }
                      />
                      <p className="text-xs text-muted-foreground">
                        Cap for locally-stored video clip files. Clips are kept on disk after upload for quick playback.
                        When the count exceeds this limit, the hourly cleanup removes the oldest clips first.
                        Set to 0 to disable clip trimming. Requires Scheduled Cleanup (above) to be ON.
                      </p>
                    </div>

                    <div className="pt-6 border-t border-white/5">
                      <h3 className="text-lg font-semibold mb-3">Clip Recording Policy</h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label htmlFor="clipPreSeconds">Pre Seconds</Label>
                          <Input
                            id="clipPreSeconds"
                            type="number"
                            min={0}
                            max={60}
                            value={settings.clips?.preSeconds ?? 0}
                            onChange={(e) =>
                              updateClips({ preSeconds: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })
                            }
                            className="bg-background/50 font-mono text-sm w-40"
                          />
                          <p className="text-xs text-muted-foreground">
                            Pre seconds requires Background Buffer.
                          </p>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="clipPostSeconds">Post Seconds</Label>
                          <Input
                            id="clipPostSeconds"
                            type="number"
                            min={0}
                            max={120}
                            value={settings.clips?.postSeconds ?? 10}
                            onChange={(e) =>
                              updateClips({ postSeconds: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })
                            }
                            className="bg-background/50 font-mono text-sm w-40"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="clipFps">Target FPS</Label>
                          <Input
                            id="clipFps"
                            type="number"
                            min={1}
                            max={60}
                            value={settings.clips?.fps ?? 15}
                            onChange={(e) =>
                              updateClips({ fps: Math.max(1, Math.min(60, Number(e.target.value) || 15)) })
                            }
                            className="bg-background/50 font-mono text-sm w-40"
                          />
                          <p className="text-xs text-muted-foreground">
                            Frames per second for generated clips.
                          </p>
                        </div>
                        <div className="md:col-span-2 flex items-center justify-between rounded-lg bg-secondary/30 px-4 py-3">
                          <div className="space-y-0.5">
                            <Label htmlFor="clipBackgroundBuffer">Background Buffer</Label>
                            <p className="text-xs text-muted-foreground">
                              Keeps a rolling buffer so clips can include a few seconds before the event.
                            </p>
                          </div>
                          <Switch
                            id="clipBackgroundBuffer"
                            checked={settings.clips?.enableBackgroundBuffer ?? false}
                            onCheckedChange={(checked) => updateClips({ enableBackgroundBuffer: checked })}
                          />
                        </div>
                        {settings.clips?.enableBackgroundBuffer && (
                          <div className="md:col-span-2 space-y-2 mt-2">
                            <Label htmlFor="maxBgBufferSeconds">Max Background Buffer (Seconds)</Label>
                            <Input
                              id="maxBgBufferSeconds"
                              type="number"
                              min={10}
                              max={300}
                              value={settings.clips?.maxBgBufferSeconds ?? 60}
                              onChange={(e) =>
                                updateClips({ maxBgBufferSeconds: Math.max(10, Math.min(300, Number(e.target.value) || 60)) })
                              }
                              className="bg-background/50 font-mono text-sm w-40"
                            />
                            <p className="text-xs text-muted-foreground">
                              Maximum amount of video history to store in server RAM for this camera.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'models' && (
                <div className="animate-fade-in">
                  <h2 className="text-2xl font-bold mb-6">AI Model Settings</h2>
                  <div className="space-y-5 max-w-xl">
                    <div>
                      <h3 className="text-lg font-semibold mb-1">AI Worker Thresholds</h3>
                      <p className="text-xs text-muted-foreground mb-3">
                        Minimum model confidence before a worker publishes a detection. Applied live via Redis after Save.
                      </p>

                      {/* How a detection becomes an event — clarifies which gate actually controls things */}
                      <div className="mb-4 rounded-xl border border-white/5 bg-secondary/10 p-4">
                        <p className="text-xs font-medium text-foreground mb-2">
                          How a detection becomes an event (in order):
                        </p>
                        <ol className="text-[11px] text-muted-foreground space-y-1 list-decimal list-inside">
                          <li>
                            <span className="text-foreground/90">Worker gate (sliders below)</span> — the model must reach this confidence or the detection is dropped and never published.
                          </li>
                          <li>
                            <span className="text-foreground/90">Image save</span> — a JPEG is written to disk only above the <em>Image save threshold</em> (further down this tab).
                          </li>
                          <li>
                            <span className="text-foreground/90">ECS floor</span> — the detection must also clear the per-type <em>ECS floor</em> (under “ECS persistence”) to count toward an event.
                          </li>
                          <li>
                            <span className="text-foreground/90">Persistence</span> — needs <em>≥ min detections</em> within the <em>window</em> before an incident is created.
                          </li>
                          <li>
                            <span className="text-foreground/90">Cooldown</span> — further repeats are then suppressed for the cooldown seconds.
                          </li>
                        </ol>
                        <p className="text-[11px] text-muted-foreground mt-2">
                          The effective gate is the <span className="text-foreground/90">higher</span> of the Worker gate and the ECS floor. By default the ECS floor (30%) is below the worker gate, so the <span className="text-foreground/90">worker sliders are in full control</span>.
                        </p>
                      </div>

                      <div className="space-y-5">
                        <div className="space-y-2">
                          <Label>Weapon Worker ({Math.round((settings.workers?.thresholds?.weapon ?? 0.70) * 100)}%)</Label>
                          <Slider
                            value={[(settings.workers?.thresholds?.weapon ?? 0.70) * 100]}
                            min={10}
                            max={99}
                            step={1}
                            onValueChange={(value) => updateWorkerThresholds({ weapon: value[0] / 100 })}
                          />
                        </div>

                        <div className="space-y-2">
                          <Label>Fire Worker ({Math.round((settings.workers?.thresholds?.fire ?? 0.40) * 100)}%)</Label>
                          <Slider
                            value={[(settings.workers?.thresholds?.fire ?? 0.40) * 100]}
                            min={10}
                            max={99}
                            step={1}
                            onValueChange={(value) => updateWorkerThresholds({ fire: value[0] / 100 })}
                          />
                        </div>

                        <div className="space-y-2">
                          <Label>Fall Worker ({Math.round((settings.workers?.thresholds?.fall ?? 0.80) * 100)}%)</Label>
                          <Slider
                            value={[(settings.workers?.thresholds?.fall ?? 0.80) * 100]}
                            min={10}
                            max={99}
                            step={1}
                            onValueChange={(value) => updateWorkerThresholds({ fall: value[0] / 100 })}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="pt-6 border-t border-white/5">
                      <div className="flex items-center justify-between mb-1">
                        <h3 className="text-lg font-semibold">ONNX Runtime & Worker Thread Allocation</h3>
                        {(() => {
                          const w = settings.workers?.intraOpThreads?.weapon ?? 2;
                          const f = settings.workers?.intraOpThreads?.fire ?? 1;
                          const l = settings.workers?.intraOpThreads?.fall ?? 2;
                          const total = w + f + l;
                          const isOptimal = total <= 6;
                          return (
                            <span className={cn(
                              "text-xs px-2.5 py-1 rounded-full font-mono font-medium border",
                              isOptimal 
                                ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                                : "bg-amber-500/10 border-amber-500/20 text-amber-400"
                            )}>
                              {w} + {f} + {l} = {total} / 8 CPU Threads {isOptimal ? "(Optimal)" : "(High Load)"}
                            </span>
                          );
                        })()}
                      </div>
                      <p className="text-xs text-muted-foreground mb-4">
                        Allocate intra-op CPU threads individually per AI model worker. Setting heavier models (Weapon/Fall) to <strong>2</strong> and lighter models (Fire) to <strong>1</strong> or <strong>2</strong> keeps CPU usage within 8 logical threads without lock contention.
                      </p>

                      <div className="space-y-4 rounded-xl border border-white/5 bg-secondary/10 p-4">
                        {/* Weapon Worker Intra Threads */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">
                              Weapon Worker Intra-Op Threads ({settings.workers?.intraOpThreads?.weapon ?? 2} threads)
                            </Label>
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-secondary text-foreground">
                              Recommended: 2
                            </span>
                          </div>
                          <Slider
                            value={[settings.workers?.intraOpThreads?.weapon ?? 2]}
                            min={1}
                            max={6}
                            step={1}
                            onValueChange={(val) => updateWorkerIntraThreads({ weapon: val[0] })}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Runs ~640px YOLOv8 inference. 2 threads provide optimal speedup without hogging the CPU.
                          </p>
                        </div>

                        {/* Fire Worker Intra Threads */}
                        <div className="space-y-2 pt-3 border-t border-white/5">
                          <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">
                              Fire Worker Intra-Op Threads ({settings.workers?.intraOpThreads?.fire ?? 1} thread)
                            </Label>
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-secondary text-foreground">
                              Recommended: 1 or 2
                            </span>
                          </div>
                          <Slider
                            value={[settings.workers?.intraOpThreads?.fire ?? 1]}
                            min={1}
                            max={6}
                            step={1}
                            onValueChange={(val) => updateWorkerIntraThreads({ fire: val[0] })}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Runs ~416px lightweight YOLOv8 inference. 1 thread is fast (~120ms) and saves CPU for weapon/fall detection.
                          </p>
                        </div>

                        {/* Fall Worker Intra Threads */}
                        <div className="space-y-2 pt-3 border-t border-white/5">
                          <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">
                              Fall Worker Intra-Op Threads ({settings.workers?.intraOpThreads?.fall ?? 2} threads)
                            </Label>
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-secondary text-foreground">
                              Recommended: 2
                            </span>
                          </div>
                          <Slider
                            value={[settings.workers?.intraOpThreads?.fall ?? 2]}
                            min={1}
                            max={6}
                            step={1}
                            onValueChange={(val) => updateWorkerIntraThreads({ fall: val[0] })}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Runs ~640px YOLOv8 pose/fall inference. 2 threads provide smooth ~180ms latency.
                          </p>
                        </div>

                        {/* Global Inter-Op Threads */}
                        <div className="space-y-2 pt-3 border-t border-white/5">
                          <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">
                              Inter-Op Threads ({settings.workers?.onnxInterOpThreads ?? 1} thread per worker)
                            </Label>
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-secondary text-foreground">
                              Default: 1
                            </span>
                          </div>
                          <Slider
                            value={[settings.workers?.onnxInterOpThreads ?? 1]}
                            min={1}
                            max={4}
                            step={1}
                            onValueChange={(val) => updateWorkers({ onnxInterOpThreads: val[0] })}
                          />
                          <p className="text-[11px] text-muted-foreground">
                            Sequential YOLO models execute node-by-node. Keeping this at 1 minimizes OS thread context-switching.
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="pt-6 border-t border-white/5">
                      <h3 className="text-lg font-semibold mb-1">Detection image save</h3>
                      <p className="text-xs text-muted-foreground mb-3">
                        Minimum confidence to write a JPEG to disk (for clips/UI). Often lower than the worker publish gate so evidence exists for ECS incidents. Applied via Redis pub/sub at runtime.
                      </p>
                      <div className="space-y-4 max-w-md">
                        <div className="space-y-2">
                          <Label>Image save threshold ({Math.round((settings.workers?.imageSaveThreshold ?? 0.30) * 100)}%)</Label>
                          <Slider
                            value={[(settings.workers?.imageSaveThreshold ?? 0.30) * 100]}
                            min={5}
                            max={99}
                            step={1}
                            onValueChange={(value) => updateWorkers({ imageSaveThreshold: value[0] / 100 })}
                          />
                        </div>
                        <div className="space-y-2">
                          <Label>Max Snapshot Buffer ({settings.workers?.maxSnapshotBuffer ?? 100} images)</Label>
                          <Slider
                            value={[settings.workers?.maxSnapshotBuffer ?? 100]}
                            min={10}
                            max={500}
                            step={5}
                            onValueChange={(value) => updateWorkers({ maxSnapshotBuffer: value[0] })}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="pt-6 border-t border-white/5">
                      <h3 className="text-lg font-semibold mb-1">ECS persistence & deduplication</h3>
                      <p className="text-xs text-muted-foreground mb-4">
                        The <em>ECS floor</em> is the minimum confidence a detection needs to count at all; then how many qualifying detections within a window are required before an incident is created, and how long to suppress repeats. Applied live via Redis (~10s).
                      </p>
                      {(
                        [
                          ['weaponPersistence', 'weapon', 'Weapon', settings.ecs?.weaponPersistence] as const,
                          ['firePersistence', 'fire', 'Fire', settings.ecs?.firePersistence] as const,
                          ['fallPersistence', 'fall', 'Fall', settings.ecs?.fallPersistence] as const,
                        ]
                      ).map(([key, tkey, label, p]) => (
                        <div key={key} className="mb-4 rounded-xl border border-white/5 bg-secondary/10 p-4">
                          <h4 className="font-semibold text-sm mb-3">{label}</h4>
                          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <div className="space-y-1">
                              <Label className="text-xs">ECS floor (%)</Label>
                              <Input
                                type="number"
                                min={0}
                                max={99}
                                value={Math.round((settings.ecs?.thresholds?.[tkey] ?? 0.30) * 100)}
                                onChange={(e) =>
                                  updateEcsThresholds({ [tkey]: Math.min(99, Math.max(0, Number(e.target.value) || 0)) / 100 } as Partial<SystemSettings['ecs']['thresholds']>)
                                }
                                className="font-mono text-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Min detections</Label>
                              <Input
                                type="number"
                                min={1}
                                max={20}
                                value={p?.minDetections ?? 3}
                                onChange={(e) =>
                                  updateEcsPersistence(key, { minDetections: Math.max(1, Number(e.target.value) || 1) })
                                }
                                className="font-mono text-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Window (sec)</Label>
                              <Input
                                type="number"
                                min={1}
                                max={120}
                                step={0.5}
                                value={p?.windowSec ?? 5}
                                onChange={(e) =>
                                  updateEcsPersistence(key, { windowSec: Math.max(1, Number(e.target.value) || 1) })
                                }
                                className="font-mono text-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Cooldown (sec)</Label>
                              <Input
                                type="number"
                                min={0}
                                max={600}
                                value={p?.cooldownSec ?? 30}
                                onChange={(e) =>
                                  updateEcsPersistence(key, { cooldownSec: Math.max(0, Number(e.target.value) || 0) })
                                }
                                className="font-mono text-sm"
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl mt-2">
                        <div className="space-y-2">
                          <Label>Max source lag (sec)</Label>
                          <Input
                            type="number"
                            min={0}
                            max={600}
                            value={settings.ecs?.maxSourceLagSec ?? 20}
                            onChange={(e) => updateEcs({ maxSourceLagSec: Math.max(0, Number(e.target.value) || 0) })}
                            className="font-mono text-sm w-28"
                          />
                          <p className="text-xs text-muted-foreground">Fallback timing when camera timestamps lag.</p>
                        </div>
                        <div className="flex items-center justify-between rounded-lg border border-white/5 p-4">
                          <div>
                            <Label>Resume from latest</Label>
                            <p className="text-xs text-muted-foreground">On ECS restart, skip Redis stream backlog.</p>
                          </div>
                          <Switch
                            checked={settings.ecs?.resumeFromLatest ?? true}
                            onCheckedChange={(checked) => updateEcs({ resumeFromLatest: checked })}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'privacy' && (
                <div className="animate-fade-in space-y-6">
                  <div>
                    <h2 className="text-2xl font-bold mb-1 flex items-center gap-2">
                      <ShieldCheck className="h-6 w-6 text-primary" />
                      Privacy Settings
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Configure data protection, obfuscation levels, and GDPR regulatory compliance.
                    </p>
                  </div>

                  <div className="space-y-4 max-w-xl">
                    {/* Mask Faces */}
                    <div className="flex items-start justify-between rounded-xl border border-white/5 bg-secondary/10 p-5 transition-all hover:bg-secondary/20">
                      <div className="space-y-1">
                        <Label htmlFor="maskFaces" className="text-base font-semibold cursor-pointer">Mask Faces</Label>
                        <p className="text-xs text-muted-foreground max-w-sm">
                          Automatically blurs and covers detected faces in all saved snapshot evidence and stitched video clips before storage.
                        </p>
                      </div>
                      <Switch
                        id="maskFaces"
                        checked={settings.privacy.maskFaces}
                        onCheckedChange={(checked) => updatePrivacy({ maskFaces: checked })}
                      />
                    </div>

                    {/* Anonymize Data */}
                    <div className="flex items-start justify-between rounded-xl border border-white/5 bg-secondary/10 p-5 transition-all hover:bg-secondary/20">
                      <div className="space-y-1">
                        <Label htmlFor="anonymizeData" className="text-base font-semibold cursor-pointer">Anonymize Data</Label>
                        <p className="text-xs text-muted-foreground max-w-sm">
                          Obfuscates camera names and masks recipient contact details (phone numbers and emails) in the event database, notification logs, and alerts.
                        </p>
                      </div>
                      <Switch
                        id="anonymizeData"
                        checked={settings.privacy.anonymizeData}
                        onCheckedChange={(checked) => updatePrivacy({ anonymizeData: checked })}
                      />
                    </div>

                    {/* GDPR Compliance */}
                    <div className="flex items-start justify-between rounded-xl border border-white/5 bg-secondary/10 p-5 transition-all hover:bg-secondary/20">
                      <div className="space-y-1">
                        <Label htmlFor="gdprCompliant" className="text-base font-semibold cursor-pointer">GDPR Compliance Mode</Label>
                        <p className="text-xs text-muted-foreground max-w-sm">
                          Enforces strict right-to-be-forgotten and caps the data retention policy at a maximum of 30 days, actively auto-deleting old data automatically.
                        </p>
                      </div>
                      <Switch
                        id="gdprCompliant"
                        checked={settings.privacy.gdprCompliant}
                        onCheckedChange={(checked) => updatePrivacy({ gdprCompliant: checked })}
                      />
                    </div>
                  </div>

                  {/* GDPR Data Portability Audit Section */}
                  <div className="pt-6 max-w-xl border-t border-white/5">
                    <div className="rounded-xl border border-primary/20 bg-primary/5 p-5">
                      <h3 className="text-lg font-semibold text-primary mb-2 flex items-center gap-2">
                        <FileJson className="h-5 w-5" />
                        Right to Data Portability (GDPR Article 20)
                      </h3>
                      <p className="text-xs text-muted-foreground mb-4">
                        Download a secure, standardized JSON profile of your active security configurations, alert contacts, camera records, and incident histories.
                      </p>
                      <Button
                        onClick={handleGdprExport}
                        disabled={exportingData}
                        className="gap-2 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold"
                      >
                        {exportingData ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Compiling Data Export...
                          </>
                        ) : (
                          <>
                            <Download className="h-4 w-4" />
                            Export Portable Data Profile
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'cameras' && (
                <div className="animate-fade-in space-y-6">
                  <div>
                    <h2 className="text-2xl font-bold mb-1 flex items-center gap-2">
                      <Camera className="h-6 w-6 text-primary" />
                      Camera Rules
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Manage system-wide defaults for camera streams, recording policies, and detection zones.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl bg-secondary/20 border border-white/5 p-4">
                      <p className="text-xs text-muted-foreground mb-1">Total Configured Cameras</p>
                      <p className="text-2xl font-bold text-foreground">
                        {metrics?.cameras?.total ?? 0}
                      </p>
                    </div>
                    <div className="rounded-xl bg-secondary/20 border border-white/5 p-4">
                      <p className="text-xs text-muted-foreground mb-1">Active AI Streams</p>
                      <p className="text-2xl font-bold text-status-online">
                        {metrics?.cameras?.running ?? 0}
                      </p>
                    </div>
                    <div className="rounded-xl bg-secondary/20 border border-white/5 p-4">
                      <p className="text-xs text-muted-foreground mb-1">Avg. Target FPS Per Stream</p>
                      <p className="text-2xl font-bold text-primary">
                        {metrics?.cameras?.running && metrics.cameras.running > 0
                          ? ((settings.cameras?.globalFpsTarget || 15) / metrics.cameras.running).toFixed(1)
                          : (settings.cameras?.globalFpsTarget || 15).toFixed(1)}{' '}
                        FPS
                      </p>
                    </div>
                  </div>

                  <div className="space-y-4 max-w-xl">
                    {/* Global Target FPS */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="globalFpsTarget" className="text-base font-semibold">
                          Global Target FPS (Total System Capacity)
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {settings.cameras?.globalFpsTarget || 15} FPS
                        </span>
                      </div>
                      
                      <div className="py-2">
                        <Slider
                          value={[settings.cameras?.globalFpsTarget || 15]}
                          min={1}
                          max={120}
                          step={1}
                          onValueChange={(value) =>
                            updateCameras({ globalFpsTarget: value[0] })
                          }
                        />
                      </div>

                      <div className="flex gap-4 items-center">
                        <span className="text-xs text-muted-foreground">1 FPS</span>
                        <div className="flex-1" />
                        <span className="text-xs text-muted-foreground">120 FPS</span>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="globalFpsTargetInput" className="text-xs text-muted-foreground">
                          Or enter precise FPS target
                        </Label>
                        <Input
                          id="globalFpsTargetInput"
                          type="number"
                          min={1}
                          max={120}
                          value={settings.cameras?.globalFpsTarget || 15}
                          onChange={(e) =>
                            updateCameras({
                              globalFpsTarget: Math.max(1, Math.min(120, Number(e.target.value) || 1)),
                            })
                          }
                          className="w-24 bg-background/50 font-mono text-sm"
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        This limits the total combined frames the AI will process per second across all cameras, preventing CPU/GPU resource exhaustion and stabilizing system performance.
                      </p>
                    </div>

                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="cameraDefaultFps" className="text-base font-semibold">
                          Default Camera FPS
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {settings.cameraCapture?.defaultFps ?? 5} FPS
                        </span>
                      </div>

                      <div className="py-2">
                        <Slider
                          value={[settings.cameraCapture?.defaultFps ?? 5]}
                          min={1}
                          max={60}
                          step={1}
                          onValueChange={(value) => updateCameraCapture({ defaultFps: value[0] })}
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Default stream FPS used when registering new cameras (unless overridden per-camera).
                      </p>
                    </div>

                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="cameraMotionThreshold" className="text-base font-semibold">
                          Motion Threshold
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {(settings.cameraCapture?.motionThreshold ?? 0.02).toFixed(2)}
                        </span>
                      </div>

                      <div className="py-2">
                        <Slider
                          value={[Math.round((settings.cameraCapture?.motionThreshold ?? 0.02) * 100)]}
                          min={0}
                          max={20}
                          step={1}
                          onValueChange={(value) => updateCameraCapture({ motionThreshold: value[0] / 100 })}
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Higher values reduce motion sensitivity (fewer frames processed in low-motion scenes).
                      </p>
                    </div>

                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="cameraOpenCvThreads" className="text-base font-semibold">
                          Camera OpenCV Threads
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {(settings.cameraCapture?.opencvThreads ?? 0) === 0 ? "Auto (all cores)" : `${settings.cameraCapture?.opencvThreads} cores`}
                        </span>
                      </div>

                      <div className="py-2">
                        <Slider
                          value={[settings.cameraCapture?.opencvThreads ?? 0]}
                          min={0}
                          max={8}
                          step={1}
                          onValueChange={(value) => updateCameraCapture({ opencvThreads: value[0] })}
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Caps how many CPU cores the camera process may use for motion detection and resizing. 0 = OpenCV default (grabs every core and competes with the AI workers). Set 1-2 on small machines. Does not limit video decoding.
                      </p>
                    </div>

                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="cameraMotionWidth" className="text-base font-semibold">
                          Motion Detection Width
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {(settings.cameraCapture?.motionDetectionWidth ?? 0) === 0 ? "Full-res" : `${settings.cameraCapture?.motionDetectionWidth}px`}
                        </span>
                      </div>

                      <div className="py-2">
                        <Slider
                          value={[settings.cameraCapture?.motionDetectionWidth ?? 0]}
                          min={0}
                          max={1280}
                          step={32}
                          onValueChange={(value) => updateCameraCapture({ motionDetectionWidth: value[0] })}
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Downscale frames to this width before the motion check to cut CPU. Motion is coarse, so accuracy barely changes and the full-res frame sent to AI is untouched. 0 = no downscale.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'preprocessing' && (
                <div className="animate-fade-in space-y-6">
                  <div>
                    <h2 className="text-2xl font-bold mb-1 flex items-center gap-2">
                      <Camera className="h-6 w-6 text-primary" />
                      Frame Preprocessing
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Configure on-the-fly frame compression, resizing, and image enhancement to save memory and improve detection accuracy.
                    </p>
                  </div>

                  <div className="space-y-4 max-w-xl">
                    {/* ── Compression Card ── */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label htmlFor="cameraEnableCompression" className="text-base font-semibold">
                            Enable Frame Preprocessing
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            Significantly reduces RAM usage and Worker CPU overhead by preprocessing frames before sending to workers.
                          </p>
                        </div>
                        <Switch
                          id="cameraEnableCompression"
                          checked={settings.cameraCapture?.enableFrameCompression ?? false}
                          onCheckedChange={(checked) => updateCameraCapture({ enableFrameCompression: checked })}
                        />
                      </div>

                      {settings.cameraCapture?.enableFrameCompression && (
                        <div className="pt-4 border-t border-white/5 space-y-6 animate-fade-in">
                          <div className="space-y-4">
                            <div className="flex items-center justify-between">
                              <Label className="text-sm font-semibold">Compression Quality</Label>
                              <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                                {settings.cameraCapture?.compressionQuality ?? 95}%
                              </span>
                            </div>
                            <Slider
                              value={[settings.cameraCapture?.compressionQuality ?? 95]}
                              min={10}
                              max={100}
                              step={1}
                              onValueChange={(value) => updateCameraCapture({ compressionQuality: value[0] })}
                            />
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="space-y-2">
                              <Label className="text-sm font-semibold">Compression Format</Label>
                              <Select
                                value={settings.cameraCapture?.compressionFormat ?? 'jpeg'}
                                onValueChange={(value) => updateCameraCapture({ compressionFormat: value })}
                              >
                                <SelectTrigger className="bg-background/50">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="jpeg">JPEG (Faster)</SelectItem>
                                  <SelectItem value="webp">WebP (Smaller)</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>

                            <div className="space-y-2">
                              <Label className="text-sm font-semibold">Pre-Resize Dimensions</Label>
                              <Input
                                value={settings.cameraCapture?.preResizeDimensions ?? '640,416'}
                                onChange={(e) => updateCameraCapture({ preResizeDimensions: e.target.value })}
                                placeholder="e.g. 640,416"
                                className="bg-background/50 font-mono"
                              />
                              <p className="text-[10px] text-muted-foreground">Comma-separated widths to generate</p>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── CLAHE Card ── */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5">
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label htmlFor="cameraEnableClahe" className="text-base font-semibold">
                            CLAHE Contrast Enhancement
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            Improves detection in dark or unevenly-lit scenes by enhancing local contrast.
                            Applied once in shared preprocessing — all AI models benefit automatically.
                          </p>
                        </div>
                        <Switch
                          id="cameraEnableClahe"
                          checked={settings.cameraCapture?.enableClahe ?? false}
                          onCheckedChange={(checked) => updateCameraCapture({ enableClahe: checked })}
                        />
                      </div>
                    </div>

                    {/* ── Denoising Card ── */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5">
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label htmlFor="cameraEnableDenoising" className="text-base font-semibold">
                            Gaussian Denoising
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            Reduces sensor noise and grain from cameras using a fast Gaussian blur.
                            Helpful for cheap or grainy camera feeds. Applied once before all workers.
                          </p>
                        </div>
                        <Switch
                          id="cameraEnableDenoising"
                          checked={settings.cameraCapture?.enableDenoising ?? false}
                          onCheckedChange={(checked) => updateCameraCapture({ enableDenoising: checked })}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}


              {activeTab === 'performance' && (
                <div className="animate-fade-in space-y-6">
                  <div>
                    <h2 className="text-2xl font-bold mb-1 flex items-center gap-2">
                      <Activity className="h-6 w-6 text-primary" />
                      System Performance Target Limits
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Manage resource limits and target processing thresholds to keep the system stable.
                    </p>
                  </div>

                  <div className="space-y-4 max-w-xl">
                    {/* End-to-end Latency Target */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="targetLatencyMs" className="text-base font-semibold">
                          Target End-to-End Latency Threshold
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {settings.cameras?.targetLatencyMs || 500} ms
                        </span>
                      </div>
                      
                      <div className="py-2">
                        <Slider
                          value={[settings.cameras?.targetLatencyMs || 500]}
                          min={100}
                          max={5000}
                          step={50}
                          onValueChange={(value) =>
                            updateCameras({ targetLatencyMs: value[0] })
                          }
                        />
                      </div>

                      <div className="flex gap-4 items-center">
                        <span className="text-xs text-muted-foreground">100 ms</span>
                        <div className="flex-1" />
                        <span className="text-xs text-muted-foreground">5000 ms</span>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="targetLatencyMsInput" className="text-xs text-muted-foreground">
                          Or enter precise Latency target (ms)
                        </Label>
                        <Input
                          id="targetLatencyMsInput"
                          type="number"
                          min={100}
                          max={5000}
                          value={settings.cameras?.targetLatencyMs || 500}
                          onChange={(e) =>
                            updateCameras({
                              targetLatencyMs: Math.max(100, Math.min(5000, Number(e.target.value) || 100)),
                            })
                          }
                          className="w-24 bg-background/50 font-mono text-sm"
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Defines the maximum acceptable delay between camera event occurrences and notification delivery before it's marked Critical.
                      </p>
                    </div>

                    {/* Target Memory GB */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="space-y-0.5">
                          <Label htmlFor="targetMemoryGb" className="text-base font-semibold">
                            Target Memory Limit Threshold
                          </Label>
                          {status?.memory_total_gb && (
                            <p className="text-xs text-muted-foreground">
                              Detected System Memory: {status.memory_total_gb.toFixed(1)} GB
                            </p>
                          )}
                        </div>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {settings.cameras?.targetMemoryGb || 8.0} GB
                        </span>
                      </div>
                      
                      <div className="py-2">
                        <Slider
                          value={[settings.cameras?.targetMemoryGb || 8.0]}
                          min={1.0}
                          max={status?.memory_total_gb ? Math.ceil(status.memory_total_gb) : 16.0}
                          step={0.5}
                          onValueChange={(value) =>
                            updateCameras({ targetMemoryGb: value[0] })
                          }
                        />
                      </div>

                      <div className="flex gap-4 items-center">
                        <span className="text-xs text-muted-foreground">1 GB</span>
                        <div className="flex-1" />
                        <span className="text-xs text-muted-foreground">
                          {status?.memory_total_gb ? Math.ceil(status.memory_total_gb) : 16} GB
                        </span>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="targetMemoryGbInput" className="text-xs text-muted-foreground">
                          Or enter precise Memory limit (GB)
                        </Label>
                        <Input
                          id="targetMemoryGbInput"
                          type="number"
                          min={1}
                          max={status?.memory_total_gb ? Math.ceil(status.memory_total_gb) : 16.0}
                          step={0.1}
                          value={settings.cameras?.targetMemoryGb || 8.0}
                          onChange={(e) =>
                            updateCameras({
                              targetMemoryGb: Math.max(1, Math.min(status?.memory_total_gb ? Math.ceil(status.memory_total_gb) : 16.0, Number(e.target.value) || 1)),
                            })
                          }
                          className="w-24 bg-background/50 font-mono text-sm"
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Sets the RAM usage ceiling for model execution. Exceeding this triggers warnings or critical alerts.
                      </p>
                    </div>

                    {/* False Positive Rate Target */}
                    <div className="rounded-xl border border-white/5 bg-secondary/10 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="targetFalsePositiveRate" className="text-base font-semibold">
                          Target False Positive Rate Threshold
                        </Label>
                        <span className="text-sm font-mono bg-secondary px-2 py-0.5 rounded text-primary font-bold">
                          {settings.cameras?.targetFalsePositiveRate || 5.0}%
                        </span>
                      </div>
                      
                      <div className="py-2">
                        <Slider
                          value={[settings.cameras?.targetFalsePositiveRate || 5.0]}
                          min={0.5}
                          max={30.0}
                          step={0.5}
                          onValueChange={(value) =>
                            updateCameras({ targetFalsePositiveRate: value[0] })
                          }
                        />
                      </div>

                      <div className="flex gap-4 items-center">
                        <span className="text-xs text-muted-foreground">0.5%</span>
                        <div className="flex-1" />
                        <span className="text-xs text-muted-foreground">30.0%</span>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="targetFalsePositiveRateInput" className="text-xs text-muted-foreground">
                          Or enter precise False Positive Rate (%)
                        </Label>
                        <Input
                          id="targetFalsePositiveRateInput"
                          type="number"
                          min={0.5}
                          max={30}
                          step={0.1}
                          value={settings.cameras?.targetFalsePositiveRate || 5.0}
                          onChange={(e) =>
                            updateCameras({
                              targetFalsePositiveRate: Math.max(0.5, Math.min(30, Number(e.target.value) || 0.5)),
                            })
                          }
                          className="w-24 bg-background/50 font-mono text-sm"
                        />
                      </div>

                      <p className="text-xs text-muted-foreground">
                        Defines the target maximum proportion of system events classified as false positives.
                      </p>
                    </div>
                  </div>
                </div>
              )}
              </div>{/* end px-6 pb-6 */}
            </div>{/* end content scroll area */}
          </div>
        </div>
      </div>
    </div>
  );
}
