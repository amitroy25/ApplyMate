import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

interface RequestBody {
  action?: string;
  refreshToken?: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const authorization = request.headers.get('Authorization');
  const accessToken = authorization?.replace(/^Bearer\s+/i, '');
  if (!accessToken) return jsonResponse({ error: 'Sign in to connect Gmail.' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Supabase is not configured for Gmail token storage.' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const { data: { user }, error: authError } = await admin.auth.getUser(accessToken);
  if (authError || !user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);

  let body: RequestBody;
  try {
    const parsedBody: unknown = await request.json();
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      return jsonResponse({ error: 'The request body must be a JSON object.' }, 400);
    }
    body = parsedBody as RequestBody;
  } catch {
    return jsonResponse({ error: 'The request body must be valid JSON.' }, 400);
  }

  if (body.action === 'disconnect') {
    const { error } = await admin.from('gmail_oauth_tokens').delete().eq('user_id', user.id);
    if (error) return jsonResponse({ error: 'Could not remove the saved Gmail authorization.' }, 500);
    return jsonResponse({});
  }

  const googleClientId = Deno.env.get('GOOGLE_CLIENT_ID');
  const googleClientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET');
  if (!googleClientId || !googleClientSecret) {
    return jsonResponse({ error: 'Gmail token refresh is not configured on the server.' }, 500);
  }

  let refreshToken = '';
  if (body.action === 'connect') {
    if (typeof body.refreshToken !== 'string' || !body.refreshToken || body.refreshToken.length > 4096) {
      return jsonResponse({ error: 'Google did not provide a valid refresh token. Reconnect Google and grant Gmail access.' }, 400);
    }
    refreshToken = body.refreshToken;
  } else if (body.action === 'refresh') {
    const { data, error } = await admin
      .from('gmail_oauth_tokens')
      .select('refresh_token')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) return jsonResponse({ error: 'Could not load the saved Gmail authorization.' }, 500);
    if (!data?.refresh_token) {
      return jsonResponse({ error: 'Gmail is not connected for token refresh. Reconnect Google and grant Gmail access.' }, 409);
    }
    refreshToken = data.refresh_token;
  } else {
    return jsonResponse({ error: 'Unsupported Gmail token action.' }, 400);
  }

  let googleResponse: Response;
  try {
    googleResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: googleClientId,
        client_secret: googleClientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken
      })
    });
  } catch {
    return jsonResponse({ error: 'Google could not be reached to refresh the Gmail authorization.' }, 502);
  }
  const tokenResult = await googleResponse.json().catch(() => null) as GoogleTokenResponse | null;
  if (!googleResponse.ok || !tokenResult?.access_token) {
    const isInvalidGrant = tokenResult?.error === 'invalid_grant';
    const googleError = tokenResult?.error || `HTTP ${googleResponse.status}`;
    const googleDescription = tokenResult?.error_description
      ?.replace(/[\r\n]/g, ' ')
      .slice(0, 200);
    return jsonResponse({
      error: isInvalidGrant
        ? 'Google no longer accepts this Gmail authorization. Reconnect Google and grant Gmail access.'
        : `Google token refresh failed (${googleError})${googleDescription ? `: ${googleDescription}` : '.'}`
    }, isInvalidGrant ? 401 : 502);
  }

  const updatedRefreshToken = tokenResult.refresh_token || refreshToken;
  const { error: saveError } = await admin.from('gmail_oauth_tokens').upsert({
    user_id: user.id,
    refresh_token: updatedRefreshToken,
    updated_at: new Date().toISOString()
  });
  if (saveError) return jsonResponse({ error: 'Could not save the Gmail authorization.' }, 500);

  return jsonResponse({
    access_token: tokenResult.access_token,
    expires_in: tokenResult.expires_in
  });
});
