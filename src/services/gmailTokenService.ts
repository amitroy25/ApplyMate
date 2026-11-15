import { FunctionsHttpError } from '@supabase/supabase-js';
import { requireSupabase } from './supabaseClient';

interface GmailTokenResponse {
  access_token: string;
}

async function invokeGmailTokenFunction(
  action: 'connect' | 'disconnect' | 'refresh',
  refreshToken?: string
): Promise<string | null> {
  const { data, error } = await requireSupabase().functions.invoke<GmailTokenResponse>('gmail-token', {
    body: { action, refreshToken }
  });

  if (error) {
    if (error instanceof FunctionsHttpError) {
      const response = error.context as Response;
      const details = await response.json().catch(() => null) as { error?: string } | null;
      if (details?.error) throw new Error(details.error);
    }
    throw new Error(`Could not ${action} Gmail authorization: ${error.message}`);
  }

  if (action === 'disconnect') return null;
  if (!data?.access_token) {
    throw new Error('The Gmail authorization service did not return an access token.');
  }
  return data.access_token;
}

export async function connectGmailRefreshToken(refreshToken: string): Promise<string> {
  if (!refreshToken) {
    throw new Error('Google did not provide a refresh token. Reconnect Google and grant Gmail access.');
  }
  const accessToken = await invokeGmailTokenFunction('connect', refreshToken);
  if (!accessToken) throw new Error('Gmail authorization was not connected.');
  return accessToken;
}

export async function refreshGmailAccessToken(): Promise<string> {
  const accessToken = await invokeGmailTokenFunction('refresh');
  if (!accessToken) throw new Error('Gmail authorization could not be refreshed.');
  return accessToken;
}

export async function disconnectGmailRefreshToken(): Promise<void> {
  await invokeGmailTokenFunction('disconnect');
}
