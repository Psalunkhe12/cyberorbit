import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTrafficAnalytics,
  TRAFFIC_RANGE_CONFIGS,
  TrafficTimeRange,
} from '../trafficAnalytics';
import { AnomalyEvent } from '../../types';
import { NetworkEvent, TrafficMetric } from '../../types/network';

const NOW_MS = Date.parse('2026-10-30T12:30:25Z');

function makeEvent(overrides: Partial<NetworkEvent> & { id: string }): NetworkEvent {
  return {
    timestamp: '2026-10-30T12:29:15Z',
    source_ip: '192.168.1.10',
    source_port: 51234,
    destination_ip: '93.184.216.34',
    destination_port: 443,
    protocol: 'TCP',
    event_type: 'flow',
    bytes_in: 0,
    bytes_out: 0,
    packets_in: 0,
    packets_out: 0,
    duration: 1,
    application: 'tls',
    source: 'suricata',
    raw_event: null,
    created_at: '2026-10-30T12:29:15Z',
    ...overrides,
  };
}

function makeMetric(overrides: Partial<TrafficMetric> & { id: string }): TrafficMetric {
  return {
    timestamp: '2026-10-30T12:29:15Z',
    throughput_mbps: 10,
    packets_per_second: 100,
    active_connections: 5,
    inbound_bytes: 300000,
    outbound_bytes: 200000,
    inbound_packets: 600,
    outbound_packets: 400,
    threat_count: 0,
    source: 'suricata-stats',
    created_at: '2026-10-30T12:29:15Z',
    ...overrides,
  };
}

function makeAlert(overrides: Partial<AnomalyEvent> & { id: string }): AnomalyEvent {
  return {
    severity: 'HIGH',
    event: 'Suricata ET SCAN',
    ip: '198.51.100.77',
    asset: 'edge-fw-01',
    timestamp: '2026-10-30T12:29:20Z',
    status: 'UNREVIEWED',
    confidence: 92,
    payloadSnippet: 'SYN probe',
    geoOrigin: 'UNKNOWN',
    ...overrides,
  };
}

test('1. Produces exact fixed UTC buckets and keeps empty intervals strictly null (no interpolation)', () => {
  const ranges: TrafficTimeRange[] = ['5m', '1h', '24h'];

  for (const range of ranges) {
    const cfg = TRAFFIC_RANGE_CONFIGS[range];
    const res = computeTrafficAnalytics({
      range,
      trafficMetrics: [],
      networkEvents: [],
      alerts: [],
      nowMs: NOW_MS,
    });

    assert.equal(res.timezone, 'UTC');
    assert.equal(res.dataSource, 'none');
    assert.equal(res.buckets.length, cfg.bucketCount);
    assert.equal(res.totals.activeBuckets, 0);
    assert.equal(res.totals.missingBuckets, cfg.bucketCount);
    assert.equal(res.totals.peakThroughputMbps, null);
    assert.equal(res.totals.avgThroughputMbps, null);
    assert.equal(res.totals.totalPackets, 0);
    assert.equal(res.totals.totalFlowRecords, 0);
    assert.equal(res.totals.totalEveEvents, 0);

    for (const bucket of res.buckets) {
      assert.equal(bucket.hasData, false);
      assert.equal(bucket.throughputMbps, null);
      assert.equal(bucket.packetCount, null);
      assert.equal(bucket.packetsPerSecond, null);
      assert.equal(bucket.flowCount, null);
      assert.equal(bucket.eveEventCount, null);
      assert.equal(bucket.alertCount, null);
      assert.equal(bucket.bytesTotal, null);
    }
  }
});

test('2. Strictly distinguishes packet counts, flow records, EVE event counts, and alerts', () => {
  const events: NetworkEvent[] = [
    makeEvent({
      id: 'ev-flow-1',
      event_type: 'flow',
      timestamp: '2026-10-30T12:29:05Z',
      bytes_in: 6_000_000,
      bytes_out: 1_500_000,
      packets_in: 12,
      packets_out: 8,
    }),
    makeEvent({
      id: 'ev-http-1',
      event_type: 'http',
      timestamp: '2026-10-30T12:29:30Z',
      bytes_in: 0,
      bytes_out: 0,
      packets_in: 0,
      packets_out: 0,
    }),
  ];
  const alerts: AnomalyEvent[] = [
    makeAlert({
      id: 'al-1',
      timestamp: '2026-10-30T12:29:45Z',
    }),
  ];

  const res = computeTrafficAnalytics({
    range: '1h',
    trafficMetrics: [],
    networkEvents: events,
    alerts,
    nowMs: NOW_MS,
  });

  assert.equal(res.dataSource, 'network_events');
  assert.equal(res.totals.activeBuckets, 1);
  assert.equal(res.totals.missingBuckets, 59);
  assert.equal(res.totals.totalPackets, 20);
  assert.equal(res.totals.totalFlowRecords, 1);
  assert.equal(res.totals.totalEveEvents, 3); // flow + http + alert
  assert.equal(res.totals.totalAlerts, 1);
  assert.equal(res.totals.totalBytes, 7_500_000);
  // 7,500,000 bytes * 8 bits / (60s * 1,000,000) = 1.0 Mbps
  assert.equal(res.totals.peakThroughputMbps, 1);

  const active = res.buckets.find((b) => b.hasData)!;
  assert.equal(active.label, '12:29');
  assert.equal(active.packetCount, 20);
  assert.equal(active.flowCount, 1);
  assert.equal(active.eveEventCount, 3);
  assert.equal(active.alertCount, 1);
  assert.equal(active.throughputMbps, 1);
});

test('3. Ignores duplicate records across metrics, network_events, and alerts without double-counting', () => {
  const metric = makeMetric({
    id: 'm-dup',
    timestamp: '2026-10-30T12:29:10Z',
    throughput_mbps: 12.5,
    inbound_packets: 500,
    outbound_packets: 250,
    active_connections: 4,
  });
  const ev = makeEvent({
    id: 'e-dup',
    timestamp: '2026-10-30T12:29:12Z',
    event_type: 'flow',
    packets_in: 10,
    packets_out: 5,
  });
  const alt = makeAlert({
    id: 'a-dup',
    timestamp: '2026-10-30T12:29:18Z',
  });

  const res = computeTrafficAnalytics({
    range: '5m',
    trafficMetrics: [metric, { ...metric }],
    networkEvents: [ev, { ...ev }],
    alerts: [alt, { ...alt }],
    nowMs: NOW_MS,
  });

  assert.equal(res.quality.duplicateRecordsIgnored, 3);
  assert.equal(res.totals.totalPackets, 750);
  assert.equal(res.totals.totalFlowRecords, 1);
  assert.equal(res.totals.totalEveEvents, 2); // 1 event + 1 alert
  assert.equal(res.totals.totalAlerts, 1);
  assert.equal(res.totals.peakThroughputMbps, 12.5);
});

test('4. Rejects malformed measurements (NaN, negative values, invalid timestamps) safely', () => {
  const validEv = makeEvent({
    id: 'ev-valid',
    timestamp: '2026-10-30T12:28:10Z',
    packets_in: 30,
    packets_out: 10,
    bytes_in: 1500,
    bytes_out: 500,
  });

  const badEvents = [
    makeEvent({ id: 'ev-bad-ts', timestamp: 'not-a-timestamp', created_at: 'invalid' }),
    makeEvent({ id: 'ev-neg-bytes', bytes_in: -100, packets_in: 5 }),
    makeEvent({ id: 'ev-nan-pkts', packets_out: Number.NaN }),
  ];

  const badMetrics = [
    makeMetric({
      id: 'm-neg-mbps',
      throughput_mbps: -5,
      packets_per_second: Number.NaN,
      active_connections: -1,
      inbound_bytes: -1,
      outbound_bytes: -1,
      inbound_packets: -1,
      outbound_packets: -1,
    }),
    makeMetric({ id: 'm-bad-ts', timestamp: 'invalid-date', created_at: '' }),
  ];

  const badAlerts = [
    makeAlert({ id: 'al-bad-ts', timestamp: 'bad-ts' }),
  ];

  const res = computeTrafficAnalytics({
    range: '1h',
    trafficMetrics: badMetrics,
    networkEvents: [validEv, ...badEvents],
    alerts: badAlerts,
    nowMs: NOW_MS,
  });

  assert.equal(res.quality.malformedRecordsIgnored, 6);
  assert.equal(res.totals.activeBuckets, 1);
  assert.equal(res.totals.totalPackets, 40);
  assert.equal(res.totals.totalFlowRecords, 1);
  assert.equal(res.totals.totalEveEvents, 1);
  assert.equal(res.totals.totalAlerts, 0);
});

test('5. Places delayed telemetry in historical UTC buckets and supports latest_telemetry anchor', () => {
  // Persisted telemetry from an older PCAP replay outside the 5m live window
  const oldMetric = makeMetric({
    id: 'pcap-m-1',
    timestamp: '2026-10-29T08:15:10Z',
    created_at: '2026-10-30T12:30:00Z',
    throughput_mbps: 4.2,
    inbound_packets: 120,
    outbound_packets: 80,
    active_connections: 2,
  });
  const delayedEvent = makeEvent({
    id: 'pcap-ev-1',
    timestamp: '2026-10-29T08:15:40Z',
    created_at: '2026-10-30T12:30:05Z',
    event_type: 'dns',
    packets_in: 2,
    packets_out: 2,
  });

  const liveRes = computeTrafficAnalytics({
    range: '5m',
    trafficMetrics: [oldMetric],
    networkEvents: [delayedEvent],
    alerts: [],
    anchorMode: 'live',
    nowMs: NOW_MS,
  });

  assert.equal(liveRes.totals.activeBuckets, 0);
  assert.equal(liveRes.quality.hasDataOutsideLiveWindow, true);
  assert.equal(liveRes.quality.latestPersistedTimestamp, '2026-10-29T08:15:40.000Z');

  const anchoredRes = computeTrafficAnalytics({
    range: '5m',
    trafficMetrics: [oldMetric],
    networkEvents: [delayedEvent],
    alerts: [],
    anchorMode: 'latest_telemetry',
    nowMs: NOW_MS,
  });

  assert.equal(anchoredRes.quality.hasDataOutsideLiveWindow, false);
  assert.equal(anchoredRes.totals.activeBuckets, 2); // 08:15:10 and 08:15:40
  assert.equal(anchoredRes.totals.totalPackets, 204); // 200 metric pkts + 4 dns pkts
  assert.equal(anchoredRes.totals.totalEveEvents, 1);
  assert.equal(anchoredRes.dataSource, 'combined');
});
