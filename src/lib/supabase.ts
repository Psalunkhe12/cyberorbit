/// <reference types="vite/client" />

import { createClient, SupabaseClient } from '@supabase/supabase-js';

const metaEnv =
  (typeof import.meta !== 'undefined'
    ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    : undefined) ?? {};

const rawUrl = metaEnv.VITE_SUPABASE_URL || '';
const supabaseUrl = rawUrl.trim().replace(/\.cos$/, '.co');
const supabaseAnonKey = (
  metaEnv.VITE_SUPABASE_ANON_KEY ||
  metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
  ''
).trim();

export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey) : null;

