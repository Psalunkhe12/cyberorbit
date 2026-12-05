import { AnomalyEvent } from '../types';
import { NetworkEvent, TrafficMetric } from '../types/network';

export type TrafficTimeRange = '5m' | '1h' | '24h';
export type TrafficWindowAnchor = 'live' | 'latest_telemetry';

export interface TrafficRangeConfig {
  range: TrafficTimeRange;
  label: string;
  windowSeconds: number;
  bucketSeconds: number;
  bucketCount: number;
}

export const TRAFFIC_RANGE_CONFIGS: Record<TrafficTimeRange, TrafficRangeConfig> = {
  '5m': {
    range: '5m',
    label: 'Last 5 Minutes (10s buckets)',
    windowSeconds: 5 * 60,
    bucketSeconds: 10,
    bucketCount: 30,
  },
  '1h': {
    range: '1h',
    label: 'Last 1 Hour (1m buckets)',
    windowSeconds: 60 * 60,
    bucketSeconds: 60,
    bucketCount: 60,
  },
  '24h': {
    range: '24h',
    label: 'Last 24 Hours (1h buckets)',
    windowSeconds: 24 * 60 * 60,
    bucketSeconds: 3600,
    bucketCount: 24,
  },
};

export interface TrafficAnalyticsBucket {
  bucketStartIso: string;
  label: string;
  hasData: boolean;
  throughputMbps: number | null;
  packetCount: number | null;
  packetsPerSecond: number | null;
  flowCount: number | null;
  eveEventCount: number | null;
  alertCount: number | null;
  bytesTotal: number | null;
}

export interface TrafficAnalyticsResult {
  range: TrafficTimeRange;
  config: TrafficRangeConfig;
  anchorMode: TrafficWindowAnchor;
  windowStartIso: string;
  windowEndIso: string;
  timezone: 'UTC';
  dataSource: 'traffic_metrics' | 'network_events' | 'combined' | 'none';
  buckets: TrafficAnalyticsBucket[];
  totals: {
    totalPackets: number;
    totalFlowRecords: number;
    totalEveEvents: number;
    totalAlerts: number;
    totalBytes: number;
    peakThroughputMbps: number | null;
    avgThroughputMbps: number | null;
    activeBuckets: number;
    missingBuckets: number;
  };
  quality: {
    duplicateRecordsIgnored: number;
    malformedRecordsIgnored: number;
    latestPersistedTimestamp: string | null;
    hasDataOutsideLiveWindow: boolean;
  };
}

export function parseValidTimestampMs(ts?: string | null): number | null {
  if (!ts || typeof ts !== 'string') return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

export function toValidNonNegativeNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export function formatUtcBucketLabel(epochMs: number, range: TrafficTimeRange): string {
  const d = new Date(epochMs);
  const hh = d.getUTCHours().toString().padStart(2, '0');
  const mm = d.getUTCMinutes().toString().padStart(2, '0');
  if (range === '5m') {
    const ss = d.getUTCSeconds().toString().padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${hh}:${mm}`;
}

export function getRangeStartIso(range: TrafficTimeRange, nowMs = Date.now()): string {
  const cfg = TRAFFIC_RANGE_CONFIGS[range];
  return new Date(nowMs - cfg.windowSeconds * 1000).toISOString();
}

export function computeTrafficAnalytics(params: {
  range: TrafficTimeRange;
  trafficMetrics: TrafficMetric[];
  networkEvents: NetworkEvent[];
  alerts: AnomalyEvent[];
  anchorMode?: TrafficWindowAnchor;
  nowMs?: number;
}): TrafficAnalyticsResult {
  const {
    range,
    trafficMetrics,
    networkEvents,
    alerts,
    anchorMode = 'live',
    nowMs = Date.now(),
  } = params;

  const config = TRAFFIC_RANGE_CONFIGS[range];
  const bucketMs = config.bucketSeconds * 1000;

  let duplicateRecordsIgnored = 0;
  let malformedRecordsIgnored = 0;
  let latestPersistedMs: number | null = null;

  // 1. Deduplicate and validate incoming records
  const seenMetricIds = new Set<string>();
  const validMetrics: Array<{ row: TrafficMetric; tsMs: number }> = [];

  for (const m of trafficMetrics) {
    if (!m || typeof m !== 'object' || !m.id) {
      malformedRecordsIgnored += 1;
      continue;
    }
    if (seenMetricIds.has(m.id)) {
      duplicateRecordsIgnored += 1;
      continue;
    }
    seenMetricIds.add(m.id);

    const tsMs = parseValidTimestampMs(m.timestamp || m.created_at);
    const mbps = toValidNonNegativeNumber(m.throughput_mbps);
    const pps = toValidNonNegativeNumber(m.packets_per_second);
    const activeConns = toValidNonNegativeNumber(m.active_connections);
    const inBytes = toValidNonNegativeNumber(m.inbound_bytes);
    const outBytes = toValidNonNegativeNumber(m.outbound_bytes);
    const inPkts = toValidNonNegativeNumber(m.inbound_packets);
    const outPkts = toValidNonNegativeNumber(m.outbound_packets);

    const hasAnyValidNumeric =
      mbps !== null ||
      pps !== null ||
      activeConns !== null ||
      inBytes !== null ||
      outBytes !== null ||
      inPkts !== null ||
      outPkts !== null;

    if (tsMs === null || !hasAnyValidNumeric) {
      malformedRecordsIgnored += 1;
      continue;
    }

    if (latestPersistedMs === null || tsMs > latestPersistedMs) {
      latestPersistedMs = tsMs;
    }
    validMetrics.push({ row: m, tsMs });
  }

  const seenEventIds = new Set<string>();
  const validEvents: Array<{ row: NetworkEvent; tsMs: number }> = [];

  for (const ev of networkEvents) {
    if (!ev || typeof ev !== 'object' || !ev.id) {
      malformedRecordsIgnored += 1;
      continue;
    }
    if (seenEventIds.has(ev.id)) {
      duplicateRecordsIgnored += 1;
      continue;
    }
    seenEventIds.add(ev.id);

    const tsMs = parseValidTimestampMs(ev.timestamp || ev.created_at);
    if (tsMs === null) {
      malformedRecordsIgnored += 1;
      continue;
    }

    const bytesIn = toValidNonNegativeNumber(ev.bytes_in);
    const bytesOut = toValidNonNegativeNumber(ev.bytes_out);
    const pktsIn = toValidNonNegativeNumber(ev.packets_in);
    const pktsOut = toValidNonNegativeNumber(ev.packets_out);

    // Reject records whose explicit numeric fields are invalid/negative/NaN
    const rawAnyInvalid =
      (ev.bytes_in !== null && ev.bytes_in !== undefined && bytesIn === null) ||
      (ev.bytes_out !== null && ev.bytes_out !== undefined && bytesOut === null) ||
      (ev.packets_in !== null && ev.packets_in !== undefined && pktsIn === null) ||
      (ev.packets_out !== null && ev.packets_out !== undefined && pktsOut === null);

    if (rawAnyInvalid) {
      malformedRecordsIgnored += 1;
      continue;
    }

    if (latestPersistedMs === null || tsMs > latestPersistedMs) {
      latestPersistedMs = tsMs;
    }
    validEvents.push({ row: ev, tsMs });
  }

  const seenAlertIds = new Set<string>();
  const validAlerts: Array<{ row: AnomalyEvent; tsMs: number }> = [];

  for (const alt of alerts) {
    if (!alt || typeof alt !== 'object' || !alt.id) {
      malformedRecordsIgnored += 1;
      continue;
    }
    if (seenAlertIds.has(alt.id)) {
      duplicateRecordsIgnored += 1;
      continue;
    }
    seenAlertIds.add(alt.id);

    const tsMs = parseValidTimestampMs(alt.timestamp);
    if (tsMs === null) {
      malformedRecordsIgnored += 1;
      continue;
    }

    if (latestPersistedMs === null || tsMs > latestPersistedMs) {
      latestPersistedMs = tsMs;
    }
    validAlerts.push({ row: alt, tsMs });
  }

  // 2. Determine fixed UTC bucket boundaries for the selected window
  const anchorTimeMs =
    anchorMode === 'latest_telemetry' && latestPersistedMs !== null
      ? latestPersistedMs
      : nowMs;

  const endBucketStartMs = Math.floor(anchorTimeMs / bucketMs) * bucketMs;
  const startBucketStartMs = endBucketStartMs - (config.bucketCount - 1) * bucketMs;
  const windowEndExclusiveMs = endBucketStartMs + bucketMs;

  interface BucketAccumulator {
    metricSamples: number;
    metricMbpsSum: number;
    metricPpsSum: number;
    metricConnectionsSum: number;
    metricPacketsSum: number;
    metricBytesSum: number;
    metricAlertsSum: number;
    eventPacketSum: number;
    eventBytesSum: number;
    flowRecordCount: number;
    eveEventCount: number;
    alertRecordCount: number;
  }

  const bucketMap = new Map<number, BucketAccumulator>();
  for (let i = 0; i < config.bucketCount; i++) {
    const bStart = startBucketStartMs + i * bucketMs;
    bucketMap.set(bStart, {
      metricSamples: 0,
      metricMbpsSum: 0,
      metricPpsSum: 0,
      metricConnectionsSum: 0,
      metricPacketsSum: 0,
      metricBytesSum: 0,
      metricAlertsSum: 0,
      eventPacketSum: 0,
      eventBytesSum: 0,
      flowRecordCount: 0,
      eveEventCount: 0,
      alertRecordCount: 0,
    });
  }

  let usedMetrics = false;
  let usedEvents = false;

  for (const { row, tsMs } of validMetrics) {
    if (tsMs < startBucketStartMs || tsMs >= windowEndExclusiveMs) continue;
    const bStart = Math.floor(tsMs / bucketMs) * bucketMs;
    const acc = bucketMap.get(bStart);
    if (!acc) continue;

    usedMetrics = true;
    acc.metricSamples += 1;
    acc.metricMbpsSum += toValidNonNegativeNumber(row.throughput_mbps) ?? 0;
    acc.metricPpsSum += toValidNonNegativeNumber(row.packets_per_second) ?? 0;
    acc.metricConnectionsSum += toValidNonNegativeNumber(row.active_connections) ?? 0;
    acc.metricPacketsSum +=
      (toValidNonNegativeNumber(row.inbound_packets) ?? 0) +
      (toValidNonNegativeNumber(row.outbound_packets) ?? 0);
    acc.metricBytesSum +=
      (toValidNonNegativeNumber(row.inbound_bytes) ?? 0) +
      (toValidNonNegativeNumber(row.outbound_bytes) ?? 0);
    acc.metricAlertsSum += toValidNonNegativeNumber(row.threat_count) ?? 0;
  }

  for (const { row, tsMs } of validEvents) {
    if (tsMs < startBucketStartMs || tsMs >= windowEndExclusiveMs) continue;
    const bStart = Math.floor(tsMs / bucketMs) * bucketMs;
    const acc = bucketMap.get(bStart);
    if (!acc) continue;

    usedEvents = true;
    acc.eveEventCount += 1;
    if (String(row.event_type || '').toLowerCase() === 'flow') {
      acc.flowRecordCount += 1;
    }
    acc.eventPacketSum +=
      (toValidNonNegativeNumber(row.packets_in) ?? 0) +
      (toValidNonNegativeNumber(row.packets_out) ?? 0);
    acc.eventBytesSum +=
      (toValidNonNegativeNumber(row.bytes_in) ?? 0) +
      (toValidNonNegativeNumber(row.bytes_out) ?? 0);
  }

  for (const { tsMs } of validAlerts) {
    if (tsMs < startBucketStartMs || tsMs >= windowEndExclusiveMs) continue;
    const bStart = Math.floor(tsMs / bucketMs) * bucketMs;
    const acc = bucketMap.get(bStart);
    if (!acc) continue;

    acc.alertRecordCount += 1;
    acc.eveEventCount += 1;
  }

  // 3. Finalize bucket values without fabricating or interpolating empty intervals
  const buckets: TrafficAnalyticsBucket[] = [];
  let totalPackets = 0;
  let totalFlowRecords = 0;
  let totalEveEvents = 0;
  let totalAlerts = 0;
  let totalBytes = 0;
  let peakThroughputMbps: number | null = null;
  let throughputSum = 0;
  let activeBuckets = 0;
  let missingBuckets = 0;

  for (let i = 0; i < config.bucketCount; i++) {
    const bStart = startBucketStartMs + i * bucketMs;
    const acc = bucketMap.get(bStart)!;
    const hasData = acc.metricSamples > 0 || acc.eveEventCount > 0;

    if (!hasData) {
      missingBuckets += 1;
      buckets.push({
        bucketStartIso: new Date(bStart).toISOString(),
        label: formatUtcBucketLabel(bStart, range),
        hasData: false,
        throughputMbps: null,
        packetCount: null,
        packetsPerSecond: null,
        flowCount: null,
        eveEventCount: null,
        alertCount: null,
        bytesTotal: null,
      });
      continue;
    }

    activeBuckets += 1;

    const bytesTotal =
      acc.metricSamples > 0 && acc.metricBytesSum > 0
        ? acc.metricBytesSum
        : acc.eventBytesSum;

    const packetCount =
      acc.metricSamples > 0 && acc.metricPacketsSum > 0
        ? acc.metricPacketsSum
        : acc.eventPacketSum;

    const throughputMbps =
      acc.metricSamples > 0
        ? parseFloat((acc.metricMbpsSum / acc.metricSamples).toFixed(4))
        : parseFloat(((bytesTotal * 8) / (config.bucketSeconds * 1_000_000)).toFixed(4));

    const packetsPerSecond =
      acc.metricSamples > 0 && acc.metricPpsSum > 0
        ? parseFloat((acc.metricPpsSum / acc.metricSamples).toFixed(2))
        : parseFloat((packetCount / config.bucketSeconds).toFixed(2));

    const flowCount =
      acc.flowRecordCount > 0
        ? acc.flowRecordCount
        : acc.metricSamples > 0
        ? Math.round(acc.metricConnectionsSum / acc.metricSamples)
        : 0;

    const eveEventCount = acc.eveEventCount;
    const alertCount =
      acc.alertRecordCount > 0 ? acc.alertRecordCount : acc.metricAlertsSum;

    totalPackets += packetCount;
    totalFlowRecords += flowCount;
    totalEveEvents += eveEventCount;
    totalAlerts += alertCount;
    totalBytes += bytesTotal;
    throughputSum += throughputMbps;
    if (peakThroughputMbps === null || throughputMbps > peakThroughputMbps) {
      peakThroughputMbps = throughputMbps;
    }

    buckets.push({
      bucketStartIso: new Date(bStart).toISOString(),
      label: formatUtcBucketLabel(bStart, range),
      hasData: true,
      throughputMbps,
      packetCount,
      packetsPerSecond,
      flowCount,
      eveEventCount,
      alertCount,
      bytesTotal,
    });
  }

  const dataSource: TrafficAnalyticsResult['dataSource'] =
    usedMetrics && usedEvents
      ? 'combined'
      : usedMetrics
      ? 'traffic_metrics'
      : usedEvents
      ? 'network_events'
      : 'none';

  const hasDataOutsideLiveWindow =
    anchorMode === 'live' &&
    activeBuckets === 0 &&
    latestPersistedMs !== null &&
    latestPersistedMs < startBucketStartMs;

  return {
    range,
    config,
    anchorMode,
    windowStartIso: new Date(startBucketStartMs).toISOString(),
    windowEndIso: new Date(windowEndExclusiveMs).toISOString(),
    timezone: 'UTC',
    dataSource,
    buckets,
    totals: {
      totalPackets,
      totalFlowRecords,
      totalEveEvents,
      totalAlerts,
      totalBytes,
      peakThroughputMbps,
      avgThroughputMbps:
        activeBuckets > 0 ? parseFloat((throughputSum / activeBuckets).toFixed(4)) : null,
      activeBuckets,
      missingBuckets,
    },
    quality: {
      duplicateRecordsIgnored,
      malformedRecordsIgnored,
      latestPersistedTimestamp:
        latestPersistedMs !== null ? new Date(latestPersistedMs).toISOString() : null,
      hasDataOutsideLiveWindow,
    },
  };
}
