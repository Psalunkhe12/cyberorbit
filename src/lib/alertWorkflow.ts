import { ROLE_PERMISSIONS, UserRole } from '../context/AuthContext';
import {
  AlertNoteItem,
  AlertStatusHistoryItem,
  AlertStatusType,
  AnomalyEvent,
  CyberIncident,
  SecurityRule,
  SeverityLevel,
} from '../types';
import { NetworkEvent } from '../types/network';
import { classifySupabaseError, SupabaseClientLike } from './realtimeStream';

export const ALERT_STATUS_TRANSITIONS: Record<AlertStatusType, AlertStatusType[]> = {
  UNREVIEWED: ['CONFIRMED', 'MITIGATED', 'DISMISSED'],
  CONFIRMED: ['MITIGATED', 'DISMISSED', 'UNREVIEWED'],
  MITIGATED: ['UNREVIEWED'],
  DISMISSED: ['UNREVIEWED'],
};

export interface AlertActorContext {
  role: UserRole;
  email?: string | null;
  name?: string | null;
}

export type AlertMutationErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_TRANSITION'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'OFFLINE'
  | 'DATABASE_ERROR';

export interface AlertTransitionResult {
  ok: boolean;
  alert?: AnomalyEvent;
  code?: AlertMutationErrorCode;
  error?: string;
}

export interface AlertNoteResult {
  ok: boolean;
  note?: AlertNoteItem;
  code?: AlertMutationErrorCode;
  error?: string;
}

export interface AlertDetailContextData {
  history: AlertStatusHistoryItem[];
  notes: AlertNoteItem[];
  relatedEvents: NetworkEvent[];
  relatedIncident: CyberIncident | null;
  matchedRule: SecurityRule | null;
  warnings: string[];
  errors: Partial<Record<'history' | 'notes' | 'events' | 'incident' | 'rule', string>>;
}

export function getAllowedNextAlertStatuses(currentStatus: AlertStatusType): AlertStatusType[] {
  return ALERT_STATUS_TRANSITIONS[currentStatus] || [];
}

export function isValidAlertTransition(
  fromStatus: AlertStatusType,
  toStatus: AlertStatusType
): boolean {
  if (fromStatus === toStatus) return false;
  return getAllowedNextAlertStatuses(fromStatus).includes(toStatus);
}

export function normalizeAlertRow(row: Record<string, any>): AnomalyEvent {
  const rawStatus = String(row.status || 'UNREVIEWED').toUpperCase();
  let status: AlertStatusType = 'UNREVIEWED';

  if (rawStatus === 'ACKNOWLEDGED' || rawStatus === 'INVESTIGATING' || rawStatus === 'CONFIRMED') {
    status = 'CONFIRMED';
  } else if (rawStatus === 'CONTAINED' || rawStatus === 'RESOLVED' || rawStatus === 'MITIGATED') {
    status = 'MITIGATED';
  } else if (rawStatus === 'FALSE_POSITIVE' || rawStatus === 'DISMISSED') {
    status = 'DISMISSED';
  }

  return {
    id: String(row.id || ''),
    severity: (row.severity || 'MEDIUM') as SeverityLevel,
    event: row.event || 'Security Anomaly',
    ip: row.ip || row.source_ip || '0.0.0.0',
    destIp: row.dest_ip ?? null,
    sourcePort: typeof row.source_port === 'number' ? row.source_port : null,
    destinationPort: typeof row.destination_port === 'number' ? row.destination_port : null,
    protocol: row.protocol ?? null,
    asset: row.asset || row.target_asset || 'unknown-asset',
    timestamp: row.detected_at || row.timestamp || row.created_at || new Date(0).toISOString(),
    detectedAt: row.detected_at ?? row.timestamp ?? undefined,
    createdAt: row.created_at ?? undefined,
    updatedAt: row.updated_at ?? undefined,
    status,
    confidence: typeof row.confidence === 'number' ? row.confidence : 80,
    payloadSnippet: row.payload_snippet || row.payloadSnippet || 'N/A',
    geoOrigin: row.geo_origin || row.geoOrigin || 'UNKNOWN',
    cveId: row.cve_id || row.cveId || undefined,
    attackVector: row.attack_vector || row.attackVector || undefined,
    ruleId: row.rule_id ?? null,
    ruleName: row.rule_name ?? null,
    source: row.source ?? null,
    rawEvent:
      row.raw_event && typeof row.raw_event === 'object'
        ? (row.raw_event as Record<string, unknown>)
        : null,
    incidentId: row.incident_id ?? null,
    assignedTo: row.assigned_to ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    updatedBy: row.updated_by ?? null,
    version: typeof row.version === 'number' && row.version >= 1 ? row.version : 1,
  };
}

function classifyWorkflowError(err: any): { code: AlertMutationErrorCode; message: string } {
  const classified = classifySupabaseError(err);
  const pgCode = String(err?.code || '');
  const msg = classified.message || 'Database request failed.';
  const lower = msg.toLowerCase();

  if (
    pgCode === '40001' ||
    lower.includes('conflict') ||
    lower.includes('concurrent') ||
    lower.includes('version mismatch')
  ) {
    return { code: 'CONFLICT', message: msg };
  }
  if (
    pgCode === '42501' ||
    classified.isPermissionError ||
    lower.includes('unauthorized') ||
    lower.includes('permission denied') ||
    lower.includes('row-level security')
  ) {
    return { code: 'UNAUTHORIZED', message: msg };
  }
  if (
    pgCode === '22023' &&
    (lower.includes('invalid_transition') || lower.includes('transition'))
  ) {
    return { code: 'INVALID_TRANSITION', message: msg };
  }
  if (pgCode === '22023' || lower.includes('validation_error')) {
    return { code: 'VALIDATION_ERROR', message: msg };
  }
  if (pgCode === 'P0002' || lower.includes('not_found') || lower.includes('does not exist')) {
    return { code: 'NOT_FOUND', message: msg };
  }
  if (classified.isOffline) {
    return { code: 'OFFLINE', message: msg };
  }
  return { code: 'DATABASE_ERROR', message: msg };
}

function isMissingRpcError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
}

function isMissingRelationError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('relation') && msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}

async function verifyAuthorizedActor(
  client: SupabaseClientLike | null | undefined,
  actor?: AlertActorContext
): Promise<{ ok: true; actorEmail: string; actorName: string; role: UserRole } | { ok: false; code: AlertMutationErrorCode; error: string }> {
  const role: UserRole = actor?.role || 'VIEWER';
  const perms = ROLE_PERMISSIONS[role];
  if (!perms || !perms.canTriageAlerts) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      error: `Unauthorized: Role '${role}' is read-only and cannot modify alerts or notes.`,
    };
  }

  if (!client) {
    return {
      ok: false,
      code: 'OFFLINE',
      error: 'Database client is offline. Changes cannot be persisted.',
    };
  }

  if (client.auth?.getSession) {
    const sessionRes = await client.auth.getSession();
    if (!sessionRes?.data?.session) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Authentication required: Sign in with a Supabase session before modifying alerts.',
      };
    }
  }

  const actorEmail = actor?.email?.trim() || 'authenticated@cyberorbit.sec';
  const actorName = actor?.name?.trim() || actorEmail;
  return { ok: true, actorEmail, actorName, role };
}

export async function executeAlertStatusTransition(params: {
  client: SupabaseClientLike | null | undefined;
  alertId: string;
  currentStatus: AlertStatusType;
  newStatus: AlertStatusType;
  expectedVersion: number;
  reason?: string;
  assignedTo?: string;
  actor?: AlertActorContext;
}): Promise<AlertTransitionResult> {
  const {
    client,
    alertId,
    currentStatus,
    newStatus,
    expectedVersion,
    reason,
    assignedTo,
    actor,
  } = params;

  const authCheck = await verifyAuthorizedActor(client, actor);
  if (authCheck.ok === false) {
    return { ok: false, code: authCheck.code, error: authCheck.error };
  }

  if (!alertId || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Invalid alert identifier or concurrency version token.',
    };
  }

  if (!isValidAlertTransition(currentStatus, newStatus)) {
    const allowed = getAllowedNextAlertStatuses(currentStatus);
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      error: `Invalid transition from '${currentStatus}' to '${newStatus}'. Allowed next states: ${allowed.join(', ') || 'None'}.`,
    };
  }

  const activeClient = client!;
  const trimmedReason = reason?.trim() || null;
  const trimmedAssigned = assignedTo?.trim() || null;

  try {
    // 1. Prefer atomic database RPC (enforces server-side RBAC, transition matrix, version lock, history, audit)
    if (typeof activeClient.rpc === 'function') {
      const rpcRes = await activeClient.rpc('transition_alert_status', {
        p_alert_id: alertId,
        p_new_status: newStatus,
        p_expected_version: expectedVersion,
        p_reason: trimmedReason,
        p_assigned_to: trimmedAssigned,
      });

      if (!rpcRes.error && rpcRes.data) {
        const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
        if (row) {
          return { ok: true, alert: normalizeAlertRow(row) };
        }
      }

      if (rpcRes.error && !isMissingRpcError(rpcRes.error)) {
        const mapped = classifyWorkflowError(rpcRes.error);
        return { ok: false, code: mapped.code, error: mapped.message };
      }
    }

    // 2. Fallback conditional optimistic-locked UPDATE (for pre-RPC mocks or partially migrated instances)
    const nowIso = new Date().toISOString();
    const updatePayload: Record<string, any> = {
      status: newStatus,
      reviewed_by: authCheck.actorEmail,
      reviewed_at: nowIso,
      updated_by: authCheck.actorEmail,
      updated_at: nowIso,
    };
    if (trimmedAssigned) {
      updatePayload.assigned_to = trimmedAssigned;
    }

    const updateRes = await activeClient
      .from('alerts')
      .update(updatePayload)
      .eq('id', alertId)
      .eq('version', expectedVersion)
      .select();

    if (updateRes.error) {
      const mapped = classifyWorkflowError(updateRes.error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }

    const rows = updateRes.data;
    if (!rows || rows.length === 0) {
      // Distinguish concurrent version mismatch vs missing record vs RLS denial
      const probe = await activeClient
        .from('alerts')
        .select('id, status, version, updated_by')
        .eq('id', alertId);

      if (!probe.error && Array.isArray(probe.data) && probe.data.length > 0) {
        const latestRow = probe.data[0];
        if (typeof latestRow.version === 'number' && latestRow.version !== expectedVersion) {
          return {
            ok: false,
            code: 'CONFLICT',
            error: `Concurrent update conflict: alert is now at version v${latestRow.version} (status: ${latestRow.status}). Reload and retry.`,
          };
        }
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Alert update blocked by Row Level Security policy.',
        };
      }

      return {
        ok: false,
        code: 'NOT_FOUND',
        error: `Alert '${alertId}' not found or inaccessible under current permissions.`,
      };
    }

    const updatedAlert = normalizeAlertRow(rows[0]);

    // Record status history when executing fallback path
    try {
      await activeClient.from('alert_status_history').insert([
        {
          alert_id: alertId,
          previous_status: currentStatus,
          new_status: updatedAlert.status,
          changed_by: authCheck.actorEmail,
          changed_by_name: authCheck.actorName,
          changed_by_role: authCheck.role,
          reason: trimmedReason,
          version_after: updatedAlert.version ?? expectedVersion + 1,
        },
      ]);
    } catch {
      // Non-fatal if history table is pending migration 002
    }

    return { ok: true, alert: updatedAlert };
  } catch (err) {
    const mapped = classifyWorkflowError(err);
    return { ok: false, code: mapped.code, error: mapped.message };
  }
}

export async function createAlertNote(params: {
  client: SupabaseClientLike | null | undefined;
  alertId: string;
  note: string;
  actor?: AlertActorContext;
}): Promise<AlertNoteResult> {
  const { client, alertId, note, actor } = params;

  const authCheck = await verifyAuthorizedActor(client, actor);
  if (authCheck.ok === false) {
    return { ok: false, code: authCheck.code, error: authCheck.error };
  }

  const trimmed = note.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Investigation note cannot be empty.',
    };
  }
  if (trimmed.length > 2000) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Investigation note exceeds 2,000 character limit.',
    };
  }

  const activeClient = client!;

  try {
    if (typeof activeClient.rpc === 'function') {
      const rpcRes = await activeClient.rpc('add_alert_note', {
        p_alert_id: alertId,
        p_note: trimmed,
      });

      if (!rpcRes.error && rpcRes.data) {
        const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
        if (row) {
          return { ok: true, note: row as AlertNoteItem };
        }
      }

      if (rpcRes.error && !isMissingRpcError(rpcRes.error)) {
        const mapped = classifyWorkflowError(rpcRes.error);
        return { ok: false, code: mapped.code, error: mapped.message };
      }
    }

    const insertRes = await activeClient
      .from('alert_notes')
      .insert([
        {
          alert_id: alertId,
          author_email: authCheck.actorEmail,
          author_name: authCheck.actorName,
          author_role: authCheck.role,
          note: trimmed,
        },
      ])
      .select();

    if (insertRes.error) {
      const mapped = classifyWorkflowError(insertRes.error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }

    const row = Array.isArray(insertRes.data) ? insertRes.data[0] : insertRes.data;
    if (!row) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Note creation blocked by Row Level Security policy.',
      };
    }

    return { ok: true, note: row as AlertNoteItem };
  } catch (err) {
    const mapped = classifyWorkflowError(err);
    return { ok: false, code: mapped.code, error: mapped.message };
  }
}

export async function fetchAlertDetailContext(params: {
  client: SupabaseClientLike | null | undefined;
  alert: AnomalyEvent;
}): Promise<AlertDetailContextData> {
  const { client, alert } = params;
  const result: AlertDetailContextData = {
    history: [],
    notes: [],
    relatedEvents: [],
    relatedIncident: null,
    matchedRule: null,
    warnings: [],
    errors: {},
  };

  if (!client) {
    const offlineMsg = 'Supabase client is offline.';
    result.errors = {
      history: offlineMsg,
      notes: offlineMsg,
      events: offlineMsg,
      incident: offlineMsg,
    };
    return result;
  }

  // Run independent bounded queries in parallel
  const cleanIp = alert.ip && alert.ip !== '0.0.0.0' ? alert.ip.replace(/[,%()]/g, '') : '';
  const cleanDest = alert.destIp ? alert.destIp.replace(/[,%()]/g, '') : '';

  const historyPromise = client
    .from('alert_status_history')
    .select('*')
    .eq('alert_id', alert.id)
    .order('created_at', { ascending: false })
    .limit(50);

  const notesPromise = client
    .from('alert_notes')
    .select('*')
    .eq('alert_id', alert.id)
    .order('created_at', { ascending: false })
    .limit(50);

  const eventsPromise = cleanIp
    ? client
        .from('network_events')
        .select('*')
        .or(
          cleanDest
            ? `source_ip.eq.${cleanIp},destination_ip.eq.${cleanIp},source_ip.eq.${cleanDest},destination_ip.eq.${cleanDest}`
            : `source_ip.eq.${cleanIp},destination_ip.eq.${cleanIp}`
        )
        .order('timestamp', { ascending: false })
        .limit(12)
    : Promise.resolve({ data: [], error: null });

  const incidentPromise = alert.incidentId
    ? client.from('incidents').select('*').eq('id', alert.incidentId).limit(1)
    : client.from('incidents').select('*').eq('alert_id', alert.id).limit(1);

  const rulePromise = alert.ruleId
    ? client
        .from('security_rules')
        .select('*')
        .eq('rule_code', alert.ruleId)
        .limit(1)
    : alert.ruleName
    ? client.from('security_rules').select('*').eq('name', alert.ruleName).limit(1)
    : Promise.resolve({ data: [], error: null });

  const [histRes, notesRes, eventsRes, incRes, ruleRes] = await Promise.allSettled([
    historyPromise,
    notesPromise,
    eventsPromise,
    incidentPromise,
    rulePromise,
  ]);

  if (histRes.status === 'fulfilled') {
    if (histRes.value.error) {
      if (isMissingRelationError(histRes.value.error)) {
        result.warnings.push('Status history table requires migration 002_alert_management_workflow.sql.');
      } else {
        result.errors.history = classifySupabaseError(histRes.value.error).message;
      }
    } else if (Array.isArray(histRes.value.data)) {
      result.history = histRes.value.data as AlertStatusHistoryItem[];
    }
  } else {
    result.errors.history = classifySupabaseError(histRes.reason).message;
  }

  if (notesRes.status === 'fulfilled') {
    if (notesRes.value.error) {
      if (isMissingRelationError(notesRes.value.error)) {
        result.warnings.push('Investigation notes table requires migration 002_alert_management_workflow.sql.');
      } else {
        result.errors.notes = classifySupabaseError(notesRes.value.error).message;
      }
    } else if (Array.isArray(notesRes.value.data)) {
      result.notes = notesRes.value.data as AlertNoteItem[];
    }
  } else {
    result.errors.notes = classifySupabaseError(notesRes.reason).message;
  }

  if (eventsRes.status === 'fulfilled') {
    if (eventsRes.value.error) {
      result.errors.events = classifySupabaseError(eventsRes.value.error).message;
    } else if (Array.isArray(eventsRes.value.data)) {
      result.relatedEvents = eventsRes.value.data as NetworkEvent[];
    }
  } else {
    result.errors.events = classifySupabaseError(eventsRes.reason).message;
  }

  if (incRes.status === 'fulfilled') {
    if (incRes.value.error) {
      result.errors.incident = classifySupabaseError(incRes.value.error).message;
    } else if (Array.isArray(incRes.value.data) && incRes.value.data.length > 0) {
      result.relatedIncident = incRes.value.data[0] as CyberIncident;
    }
  } else {
    result.errors.incident = classifySupabaseError(incRes.reason).message;
  }

  if (ruleRes.status === 'fulfilled') {
    if (ruleRes.value.error) {
      result.errors.rule = classifySupabaseError(ruleRes.value.error).message;
    } else if (Array.isArray(ruleRes.value.data) && ruleRes.value.data.length > 0) {
      const r = ruleRes.value.data[0];
      result.matchedRule = {
        id: String(r.id),
        name: String(r.name || ''),
        pattern: String(r.pattern || ''),
        action: r.action,
        status: r.status,
        matchesCount: Number(r.matches_count || 0),
        priority: Number(r.priority || 1),
        category: String(r.category || ''),
        lastTriggered: r.last_triggered || '',
      };
    }
  } else {
    result.errors.rule = classifySupabaseError(ruleRes.reason).message;
  }

  return result;
}
