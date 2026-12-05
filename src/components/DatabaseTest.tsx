import { useAlerts } from '../hooks/useAlerts';
import { RealtimeStatusBadge, RealtimeStatusBanner } from './RealtimeStatusBanner';

export default function DatabaseTest() {
  const {
    alerts,
    loading,
    error,
    connectionState,
    stale,
    lastSyncedAt,
    reload,
  } = useAlerts();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2>Database Alerts</h2>
        <RealtimeStatusBadge connectionState={connectionState} stale={stale} />
      </div>

      <RealtimeStatusBanner
        connectionState={connectionState}
        error={error}
        stale={stale}
        lastSyncedAt={lastSyncedAt}
        onRetry={reload}
        sourceName="Alerts Feed"
      />

      {loading && alerts.length === 0 ? (
        <div>Loading alerts...</div>
      ) : alerts.length === 0 && !error && connectionState === 'connected' ? (
        <div>No alerts recorded in database.</div>
      ) : (
        alerts.map((alert) => (
          <div key={alert.id}>
            <strong>{alert.severity}</strong>
            {' - '}
            {alert.event}
          </div>
        ))
      )}
    </div>
  );
}
