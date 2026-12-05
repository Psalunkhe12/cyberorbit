import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Radio,
  RefreshCw,
  WifiOff,
  Clock,
} from 'lucide-react';
import { RealtimeConnectionState } from '../lib/realtimeStream';

interface RealtimeStatusBadgeProps {
  connectionState: RealtimeConnectionState;
  stale?: boolean;
  label?: string;
}

export const RealtimeStatusBadge: React.FC<RealtimeStatusBadgeProps> = ({
  connectionState,
  stale = false,
  label,
}) => {
  if (connectionState === 'connected' && !stale) {
    return (
      <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#e8f5e9] text-[#2d9d78] border border-[#a5d6a7]">
        <Radio className="w-3.5 h-3.5 animate-pulse" />
        <span>{label || 'REALTIME CONNECTED'}</span>
      </span>
    );
  }

  if (connectionState === 'loading') {
    return (
      <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#e3f2fd] text-[#1976d2] border border-[#90caf9]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>{label || 'LOADING TELEMETRY'}</span>
      </span>
    );
  }

  if (connectionState === 'reconnecting') {
    return (
      <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#fdf3e1] text-[#b8821a] border border-[#f6d79b]">
        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
        <span>{label || (stale ? 'RECONNECTING · STALE' : 'RECONNECTING')}</span>
      </span>
    );
  }

  if (connectionState === 'offline') {
    return (
      <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#fdf3e1] text-[#b8821a] border border-[#f6d79b]">
        <WifiOff className="w-3.5 h-3.5" />
        <span>{label || (stale ? 'OFFLINE · STALE DATA' : 'DATABASE OFFLINE')}</span>
      </span>
    );
  }

  if (connectionState === 'stale' || stale) {
    return (
      <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#fdf3e1] text-[#b8821a] border border-[#f6d79b]">
        <Clock className="w-3.5 h-3.5" />
        <span>{label || 'STALE TELEMETRY'}</span>
      </span>
    );
  }

  return (
    <span className="text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1.5 bg-[#fde8e8] text-[#d94b4b] border border-[#f8b4b4]">
      <AlertTriangle className="w-3.5 h-3.5" />
      <span>{label || 'QUERY ERROR'}</span>
    </span>
  );
};

interface RealtimeStatusBannerProps {
  connectionState: RealtimeConnectionState;
  error: string | null;
  stale: boolean;
  lastSyncedAt?: string | null;
  pendingNewCount?: number;
  onRetry?: () => void;
  onJumpToLatest?: () => void;
  sourceName?: string;
}

export const RealtimeStatusBanner: React.FC<RealtimeStatusBannerProps> = ({
  connectionState,
  error,
  stale,
  lastSyncedAt,
  pendingNewCount = 0,
  onRetry,
  onJumpToLatest,
  sourceName = 'Supabase Realtime',
}) => {
  if (connectionState === 'connected' && !error && !stale && pendingNewCount === 0) {
    return null;
  }

  if (connectionState === 'connected' && !error && !stale && pendingNewCount > 0) {
    return (
      <div className="bg-[#e3f2fd] border border-[#90caf9] text-[#1976d2] rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            {pendingNewCount} new {pendingNewCount === 1 ? 'record' : 'records'} arrived while viewing an older page.
          </span>
        </div>
        {onJumpToLatest && (
          <button
            onClick={onJumpToLatest}
            className="bg-[#1976d2] hover:bg-[#1565c0] text-white px-3.5 py-1 rounded-full text-[11px] font-bold border-none cursor-pointer"
          >
            Jump to Page 1
          </button>
        )}
      </div>
    );
  }

  if (connectionState === 'loading') {
    return null;
  }

  const isError = connectionState === 'error';
  const isOffline = connectionState === 'offline';

  return (
    <div
      className={`rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs border ${
        isError
          ? 'bg-[#fde8e8] border-[#f8b4b4] text-[#b71c1c]'
          : 'bg-[#fdf3e1] border-[#f6d79b] text-[#8d6110]'
      }`}
    >
      <div className="flex items-center gap-2.5">
        {isOffline ? (
          <WifiOff className="w-4 h-4 shrink-0" />
        ) : connectionState === 'reconnecting' ? (
          <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
        ) : (
          <AlertTriangle className="w-4 h-4 shrink-0" />
        )}
        <div>
          <span className="font-extrabold uppercase tracking-wide mr-1.5">
            {isOffline
              ? `${sourceName} Offline`
              : connectionState === 'reconnecting'
              ? `${sourceName} Reconnecting`
              : isError
              ? `${sourceName} Error`
              : `${sourceName} Stale`}
            :
          </span>
          <span>
            {error || 'Connection interrupted. Displayed records may not reflect latest state.'}
          </span>
          {stale && lastSyncedAt && (
            <span className="ml-2 opacity-80 font-mono-code text-[11px]">
              (Last synced: {new Date(lastSyncedAt).toLocaleTimeString()})
            </span>
          )}
        </div>
      </div>

      {onRetry && (
        <button
          onClick={onRetry}
          className={`px-3.5 py-1.5 rounded-full text-[11px] font-bold border-none cursor-pointer flex items-center gap-1.5 ${
            isError
              ? 'bg-[#d94b4b] hover:bg-[#b71c1c] text-white'
              : 'bg-[#d49b28] hover:bg-[#b8821a] text-white'
          }`}
        >
          <RefreshCw className="w-3 h-3" />
          <span>Retry Sync</span>
        </button>
      )}
    </div>
  );
};
