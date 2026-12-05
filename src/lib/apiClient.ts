import { supabase } from './supabase';

/**
 * Wrapper around fetch() that attaches the active Supabase JWT Bearer token
 * so protected Express /api/* endpoints can authenticate and enforce RBAC.
 */
export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  if (supabase?.auth?.getSession) {
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // Proceed without Bearer header if session retrieval fails
    }
  }

  return fetch(input, {
    ...init,
    headers,
  });
}
