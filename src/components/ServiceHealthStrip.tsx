import React from 'react';
import { Database, Radio, Cpu, Clock } from 'lucide-react';
import { SocServiceHealth, formatRelativeAge } from '../lib/socMetrics';

interface ServiceHealthStripProps {
  health: SocServiceHealth;
}

export const ServiceHealthStrip: React.FC<ServiceHealthStripProps> = ({ health }) => {
  const dbBadge =
    health.database === 'CONNECTED'
      ? 'bg-[#e8f5e9] text-[#1b5e20] border-[#a5d6a7]'
      : health.database === 'CHECKING'
      ? 'bg-[#e3f2fd] text-[#0d47a1] border-[#90caf9]'
      : health.database === 'OFFLINE'
      ? 'bg-[#fdf3e1] text-[#8a5d0b] border-[#f0cf8e]'
      : 'bg-[#fde8e8] text-[#a61b1b] border-[#f5b4b4]';

  const rtBadge =
    health.realtime === 'SUBSCRIBED'
      ? 'bg-[#e8f5e9] text-[#1b5e20] border-[#a5d6a7]'
      : health.realtime === 'RECONNECTING'
      ? 'bg-[#fdf3e1] text-[#8a5d0b] border-[#f0cf8e]'
      : health.realtime === 'OFFLINE'
      ? 'bg-[#fdf3e1] text-[#8a5d0b] border-[#f0cf8e]'
      : 'bg-[#fde8e8] text-[#a61b1b] border-[#f5b4b4]';

  const colBadge =
    health.collector === 'ACTIVE'
      ? 'bg-[#e8f5e9] text-[#1b5e20] border-[#a5d6a7]'
      : health.collector === 'IDLE'
      ? 'bg-[#e3f2fd] text-[#0d47a1] border-[#90caf9]'
      : health.collector === 'STALE'
      ? 'bg-[#fdf3e1] text-[#8a5d0b] border-[#f0cf8e]'
      : 'bg-[#edf2f0] text-[#334d4a] border-[#d4deda]';

  const freshBadge =
    health.freshness === 'LIVE'
      ? 'bg-[#e8f5e9] text-[#1b5e20] border-[#a5d6a7]'
      : health.freshness === 'AGING'
      ? 'bg-[#e3f2fd] text-[#0d47a1] border-[#90caf9]'
      : health.freshness === 'STALE'
      ? 'bg-[#fdf3e1] text-[#8a5d0b] border-[#f0cf8e]'
      : 'bg-[#edf2f0] text-[#334d4a] border-[#d4deda]';

  const ageLabel = formatRelativeAge(health.latestEventAgeSeconds);

  return (
    <section
      aria-label="Service connectivity and telemetry freshness"
      className="bg-white rounded-2xl px-4 py-3 border border-[#d4deda] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <div className="flex items-center gap-2 text-xs text-[#6c8582] font-semibold">
          <Database className="w-4 h-4 text-[#334d4a]" aria-hidden="true" />
          <span>Database</span>
        </div>
        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${dbBadge}`}>
          {health.database}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <div className="flex items-center gap-2 text-xs text-[#6c8582] font-semibold">
          <Radio className="w-4 h-4 text-[#334d4a]" aria-hidden="true" />
          <span>Realtime</span>
        </div>
        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${rtBadge}`}>
          {health.realtime}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <div className="flex items-center gap-2 text-xs text-[#6c8582] font-semibold">
          <Cpu className="w-4 h-4 text-[#334d4a]" aria-hidden="true" />
          <span>
            Collector
            {health.latestCollectorSource ? ` (${health.latestCollectorSource})` : ''}
          </span>
        </div>
        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${colBadge}`}>
          {health.collector}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <div className="flex items-center gap-2 text-xs text-[#6c8582] font-semibold">
          <Clock className="w-4 h-4 text-[#334d4a]" aria-hidden="true" />
          <span>Freshness</span>
        </div>
        <span
          title={health.latestEventTimestamp || 'No persisted events'}
          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${freshBadge}`}
        >
          {health.freshness} · {ageLabel}
        </span>
      </div>
    </section>
  );
};
