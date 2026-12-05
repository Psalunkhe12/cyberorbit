import { supabase } from '../lib/supabase';

export async function getNetworkEvents(limit = 100) {
  if (!supabase) {
    throw new Error('Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }

  const boundedLimit = Math.min(200, Math.max(1, limit));
  const { data, error } = await supabase
    .from('network_events')
    .select('*')
    .order('timestamp', { ascending: false })
    .limit(boundedLimit);

  if (error) {
    throw error;
  }

  return data;
}

export async function getTrafficMetrics(limit = 100) {
  if (!supabase) {
    throw new Error('Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }

  const boundedLimit = Math.min(200, Math.max(1, limit));
  const { data, error } = await supabase
    .from('traffic_metrics')
    .select('*')
    .order('timestamp', { ascending: false })
    .limit(boundedLimit);

  if (error) {
    throw error;
  }

  return data;
}