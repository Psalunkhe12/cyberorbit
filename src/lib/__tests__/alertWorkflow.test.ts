import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createAlertNote,
  executeAlertStatusTransition,
  fetchAlertDetailContext,
  getAllowedNextAlertStatuses,
  isValidAlertTransition,
  normalizeAlertRow,
} from '../alertWorkflow';
import { SupabaseClientLike } from '../realtimeStream';
import { AuthProvider } from '../../context/AuthContext';
import { AlertDetailDrawer } from '../../components/AlertDetailDrawer';
import { AlertsConsoleView } from '../../views/AlertsConsoleView';
import { AnomalyEvent } from '../../types';

function createWorkflowMockClient(options?: {
  sessionPresent?: boolean;
  actorRole?: string;
  initialRow?: Record<string, any>;
  rejectRls?: boolean;
}) {
  const sessionPresent = options?.sessionPresent ?? true;
  const actorRole = options?.actorRole ?? 'ANALYST';
  const state = {
    alert: {
      id: 'al-uuid-1',
      severity: 'CRITICAL',
      event: 'ET EXPLOIT SQL Injection Attempt',
      ip: '203.0.113.55',
      dest_ip: '10.0.1.20',
      source_port: 54122,
      destination_port: 443,
      protocol: 'TCP',
      asset: 'auth-gateway-01',
      timestamp: '2026-10-30T01:00:00Z',
      detected_at: '2026-10-30T01:00:00Z',
      created_at: '2026-10-30T01:00:01Z',
      updated_at: '2026-10-30T01:00:01Z',
      status: 'UNREVIEWED',
      confidence: 94,
      payload_snippet: "' OR 1=1 --",
      geo_origin: 'UNKNOWN',
      attack_vector: 'Web Application Attack',
      rule_id: 'RL-1001',
      rule_name: 'SQL Injection Guard',
      source: 'suricata',
      raw_event: { event_type: 'alert', flow_id: 99812 },
      incident_id: 'inc-uuid-1',
      version: 1,
      reviewed_by: null as string | null,
      reviewed_at: null as string | null,
      updated_by: null as string | null,
      ...(options?.initialRow || {}),
    },
    history: [] as Record<string, any>[],
    notes: [] as Record<string, any>[],
    rpcCalls: [] as Array<{ fn: string; params: Record<string, any> }>,
    updateCalls: 0,
  };

  const client: SupabaseClientLike = {
    auth: {
      async getSession() {
        return {
          data: {
            session: sessionPresent
              ? { user: { id: 'u-1', email: 'alex.mercer@cyberorbit.sec' } }
              : null,
          },
          error: null,
        };
      },
    },
    async rpc(fn: string, params: Record<string, any> = {}) {
      state.rpcCalls.push({ fn, params });
      if (options?.rejectRls || !['ADMIN', 'SOC_LEAD', 'ANALYST'].includes(actorRole)) {
        return {
          data: null,
          error: {
            code: '42501',
            message: `UNAUTHORIZED: Role ${actorRole} cannot perform ${fn}`,
          },
        };
      }

      if (fn === 'transition_alert_status') {
        if (params.p_alert_id !== state.alert.id) {
          return { data: null, error: { code: 'P0002', message: 'NOT_FOUND: Alert missing' } };
        }
        if (params.p_expected_version !== state.alert.version) {
          return {
            data: null,
            error: {
              code: '40001',
              message: `CONFLICT: Alert modified concurrently (current v${state.alert.version}, expected v${params.p_expected_version}).`,
            },
          };
        }
        if (!isValidAlertTransition(state.alert.status as any, params.p_new_status)) {
          return {
            data: null,
            error: {
              code: '22023',
              message: `INVALID_TRANSITION: ${state.alert.status} -> ${params.p_new_status}`,
            },
          };
        }

        const prevStatus = state.alert.status;
        const now = '2026-10-30T01:05:00Z';
        state.alert = {
          ...state.alert,
          status: params.p_new_status,
          version: state.alert.version + 1,
          reviewed_by: 'alex.mercer@cyberorbit.sec',
          reviewed_at: now,
          updated_by: 'alex.mercer@cyberorbit.sec',
          updated_at: now,
        };
        state.history.unshift({
          id: `hist-${state.history.length + 1}`,
          alert_id: state.alert.id,
          previous_status: prevStatus,
          new_status: state.alert.status,
          changed_by: 'alex.mercer@cyberorbit.sec',
          changed_by_role: actorRole,
          reason: params.p_reason || null,
          version_after: state.alert.version,
          created_at: now,
        });
        return { data: state.alert, error: null };
      }

      if (fn === 'add_alert_note') {
        const noteText = String(params.p_note || '').trim();
        if (!noteText) {
          return { data: null, error: { code: '22023', message: 'VALIDATION_ERROR: Empty note' } };
        }
        const rec = {
          id: `note-${state.notes.length + 1}`,
          alert_id: params.p_alert_id,
          author_email: 'alex.mercer@cyberorbit.sec',
          author_name: 'Alex Mercer',
          author_role: actorRole,
          note: noteText,
          created_at: '2026-10-30T01:06:00Z',
        };
        state.notes.unshift(rec);
        return { data: rec, error: null };
      }

      return { data: null, error: { code: 'PGRST202', message: 'Unknown RPC' } };
    },
    from(table: string) {
      const filters: Array<[string, any]> = [];
      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          filters.push([col, val]);
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        update() {
          state.updateCalls += 1;
          return builder;
        },
        insert() {
          return builder;
        },
        then(resolve: any) {
          if (table === 'alerts') {
            return Promise.resolve({ data: [state.alert], error: null }).then(resolve);
          }
          if (table === 'alert_status_history') {
            return Promise.resolve({ data: state.history, error: null }).then(resolve);
          }
          if (table === 'alert_notes') {
            return Promise.resolve({ data: state.notes, error: null }).then(resolve);
          }
          if (table === 'network_events') {
            return Promise.resolve({
              data: [
                {
                  id: 'ev-1',
                  timestamp: '2026-10-30T00:59:58Z',
                  source_ip: '203.0.113.55',
                  destination_ip: '10.0.1.20',
                  protocol: 'TCP',
                  event_type: 'flow',
                  bytes_in: 1200,
                  bytes_out: 400,
                  packets_in: 8,
                  packets_out: 4,
                  created_at: '2026-10-30T00:59:59Z',
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'incidents') {
            return Promise.resolve({
              data: [
                {
                  id: 'inc-uuid-1',
                  title: 'SQL Injection Probe on Auth Gateway',
                  severity: 'CRITICAL',
                  status: 'INVESTIGATING',
                  source_ip: '203.0.113.55',
                  target_asset: 'auth-gateway-01',
                  attack_vector: 'Web Application Attack',
                  confidence: 94,
                  risk_score: 90,
                  first_seen_at: '2026-10-30T01:00:00Z',
                  last_seen_at: '2026-10-30T01:00:00Z',
                  created_at: '2026-10-30T01:00:00Z',
                  updated_at: '2026-10-30T01:00:00Z',
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'security_rules') {
            return Promise.resolve({
              data: [
                {
                  id: 'rule-uuid-1',
                  rule_code: 'RL-1001',
                  name: 'SQL Injection Guard',
                  pattern: 'union select',
                  action: 'BLOCK',
                  status: 'ACTIVE',
                  matches_count: 14,
                  priority: 1,
                  category: 'WAF',
                  last_triggered: '2026-10-30T01:00:00Z',
                },
              ],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return builder;
    },
    channel() {
      return {
        on() {
          return this;
        },
        subscribe() {
          return this;
        },
      };
    },
    removeChannel() {
      return Promise.resolve('ok');
    },
  };

  return { client, state };
}

test('1. Executes valid transitions atomically with analyst attribution and version increment', async () => {
  const { client, state } = createWorkflowMockClient();

  assert.deepEqual(getAllowedNextAlertStatuses('UNREVIEWED'), [
    'CONFIRMED',
    'MITIGATED',
    'DISMISSED',
  ]);
  assert.deepEqual(getAllowedNextAlertStatuses('MITIGATED'), ['UNREVIEWED']);

  // UNREVIEWED (v1) -> CONFIRMED (v2)
  const r1 = await executeAlertStatusTransition({
    client,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'CONFIRMED',
    expectedVersion: 1,
    reason: 'Verified SQLi payload against /login',
    actor: { role: 'ANALYST', email: 'alex.mercer@cyberorbit.sec' },
  });

  assert.equal(r1.ok, true);
  assert.equal(r1.alert?.status, 'CONFIRMED');
  assert.equal(r1.alert?.version, 2);
  assert.equal(r1.alert?.reviewedBy, 'alex.mercer@cyberorbit.sec');

  // CONFIRMED (v2) -> MITIGATED (v3)
  const r2 = await executeAlertStatusTransition({
    client,
    alertId: 'al-uuid-1',
    currentStatus: 'CONFIRMED',
    newStatus: 'MITIGATED',
    expectedVersion: 2,
    reason: 'Edge WAF rule enabled',
    actor: { role: 'SOC_LEAD', email: 'sarah.chen@cyberorbit.sec' },
  });

  assert.equal(r2.ok, true);
  assert.equal(r2.alert?.status, 'MITIGATED');
  assert.equal(r2.alert?.version, 3);
  assert.equal(state.history.length, 2);
  assert.equal(state.history[0].previous_status, 'CONFIRMED');
  assert.equal(state.history[0].new_status, 'MITIGATED');
});

test('2. Rejects invalid state transitions without invoking backend mutation', async () => {
  const { client, state } = createWorkflowMockClient({
    initialRow: { status: 'MITIGATED', version: 3 },
  });

  // MITIGATED cannot jump directly to DISMISSED or CONFIRMED or no-op MITIGATED
  for (const invalidTarget of ['DISMISSED', 'CONFIRMED', 'MITIGATED'] as const) {
    const res = await executeAlertStatusTransition({
      client,
      alertId: 'al-uuid-1',
      currentStatus: 'MITIGATED',
      newStatus: invalidTarget,
      expectedVersion: 3,
      actor: { role: 'ADMIN', email: 'admin@cyberorbit.sec' },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INVALID_TRANSITION');
  }

  assert.equal(state.rpcCalls.length, 0);
  assert.equal(state.updateCalls, 0);
});

test('3. Prevents concurrent updates from silently overwriting one another', async () => {
  const { client } = createWorkflowMockClient({
    initialRow: { status: 'UNREVIEWED', version: 1 },
  });

  // Analyst A succeeds with version 1 -> advances DB row to version 2
  const firstUpdate = await executeAlertStatusTransition({
    client,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'CONFIRMED',
    expectedVersion: 1,
    actor: { role: 'ANALYST', email: 'alex.mercer@cyberorbit.sec' },
  });
  assert.equal(firstUpdate.ok, true);
  assert.equal(firstUpdate.alert?.version, 2);

  // Analyst B still holds stale v1 and tries to dismiss
  const staleUpdate = await executeAlertStatusTransition({
    client,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'DISMISSED',
    expectedVersion: 1,
    actor: { role: 'SOC_LEAD', email: 'sarah.chen@cyberorbit.sec' },
  });

  assert.equal(staleUpdate.ok, false);
  assert.equal(staleUpdate.code, 'CONFLICT');
  assert.match(staleUpdate.error || '', /concurrently/i);
});

test('4. Blocks unauthorized VIEWER role, unauthenticated sessions, and RLS denials', async () => {
  const { client: viewerClient, state: viewerState } = createWorkflowMockClient({
    actorRole: 'VIEWER',
  });

  const viewerRes = await executeAlertStatusTransition({
    client: viewerClient,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'CONFIRMED',
    expectedVersion: 1,
    actor: { role: 'VIEWER', email: 'auditor@cyberorbit.sec' },
  });
  assert.equal(viewerRes.ok, false);
  assert.equal(viewerRes.code, 'UNAUTHORIZED');
  assert.equal(viewerState.rpcCalls.length, 0);

  const viewerNote = await createAlertNote({
    client: viewerClient,
    alertId: 'al-uuid-1',
    note: 'Should be blocked',
    actor: { role: 'VIEWER', email: 'auditor@cyberorbit.sec' },
  });
  assert.equal(viewerNote.ok, false);
  assert.equal(viewerNote.code, 'UNAUTHORIZED');

  // Unauthenticated session check
  const { client: noSessionClient } = createWorkflowMockClient({ sessionPresent: false });
  const unauthRes = await executeAlertStatusTransition({
    client: noSessionClient,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'CONFIRMED',
    expectedVersion: 1,
    actor: { role: 'ANALYST', email: 'alex@cyberorbit.sec' },
  });
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.code, 'UNAUTHORIZED');

  // Database RLS enforcement failure even if client thinks role is ANALYST
  const { client: rlsBlockedClient } = createWorkflowMockClient({ rejectRls: true });
  const rlsRes = await executeAlertStatusTransition({
    client: rlsBlockedClient,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'CONFIRMED',
    expectedVersion: 1,
    actor: { role: 'ANALYST', email: 'alex@cyberorbit.sec' },
  });
  assert.equal(rlsRes.ok, false);
  assert.equal(rlsRes.code, 'UNAUTHORIZED');
});

test('5. Validates investigation notes, correlates detail context, and avoids fake GeoIP attribution', async () => {
  const { client, state } = createWorkflowMockClient();

  const emptyNote = await createAlertNote({
    client,
    alertId: 'al-uuid-1',
    note: '   ',
    actor: { role: 'ANALYST', email: 'alex.mercer@cyberorbit.sec' },
  });
  assert.equal(emptyNote.ok, false);
  assert.equal(emptyNote.code, 'VALIDATION_ERROR');

  const validNote = await createAlertNote({
    client,
    alertId: 'al-uuid-1',
    note: 'Confirmed malicious union select against login handler.',
    actor: { role: 'ANALYST', email: 'alex.mercer@cyberorbit.sec' },
  });
  assert.equal(validNote.ok, true);
  assert.equal(validNote.note?.author_email, 'alex.mercer@cyberorbit.sec');

  const normalizedAlert: AnomalyEvent = normalizeAlertRow(state.alert);
  const ctx = await fetchAlertDetailContext({ client, alert: normalizedAlert });

  assert.equal(ctx.notes.length, 1);
  assert.equal(ctx.relatedEvents.length, 1);
  assert.equal(ctx.relatedIncident?.id, 'inc-uuid-1');
  assert.equal(ctx.matchedRule?.name, 'SQL Injection Guard');

  // Render detail drawer markup and verify no fake Frankfurt, DE attribution appears
  const html = renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AlertDetailDrawer, {
        alert: normalizedAlert,
        onClose: () => {},
        onTriggerToast: () => {},
        client,
      })
    )
  );
  assert.doesNotMatch(html, /Frankfurt, DE/);
  assert.match(html, /Unattributed \(No GeoIP\)/);
  assert.match(html, /RL-1001/);
});

test('6. Conditional UPDATE fallback detects concurrent overwrite conflicts and renders AlertsConsoleView controls', async () => {
  const { client } = createWorkflowMockClient({
    initialRow: { status: 'UNREVIEWED', version: 2 },
  });

  // Force RPC missing (pre-migration fallback) + conditional update returns [] because DB is at v2 while caller sends v1
  const fallbackClient: SupabaseClientLike = {
    ...client,
    async rpc() {
      return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    },
    from(table: string) {
      let mode: 'select' | 'update' = 'select';
      const builder: any = {
        select() {
          return builder;
        },
        update() {
          mode = 'update';
          return builder;
        },
        eq() {
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        then(resolve: any) {
          if (table === 'alerts' && mode === 'update') {
            return Promise.resolve({ data: [], error: null }).then(resolve);
          }
          if (table === 'alerts' && mode === 'select') {
            return Promise.resolve({
              data: [{ id: 'al-uuid-1', status: 'CONFIRMED', version: 2, updated_by: 'other@sec' }],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return builder;
    },
  };

  const res = await executeAlertStatusTransition({
    client: fallbackClient,
    alertId: 'al-uuid-1',
    currentStatus: 'UNREVIEWED',
    newStatus: 'DISMISSED',
    expectedVersion: 1,
    actor: { role: 'ANALYST', email: 'alex@cyberorbit.sec' },
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'CONFLICT');
  assert.match(res.error || '', /v2/);

  const consoleHtml = renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AlertsConsoleView, {
        onTriggerToast: () => {},
        client: null,
      })
    )
  );
  assert.match(consoleHtml, /Alerts Management Console/);
  assert.match(consoleHtml, /Search event, IP, asset, or attack vector/);
  assert.match(consoleHtml, /ALL STATUSES/);
  assert.match(consoleHtml, /Alerts Service Offline/);
});
