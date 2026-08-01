import type { Setup } from '../game/types';
import type { AccountProfile } from './protocol';
import type { CreatorResult } from '../ui/creator';

export interface RoomInfo {
  setup: Setup;
  started: boolean;
  seatsTaken: number;
}

export async function getSession(): Promise<AccountProfile | null> {
  return (await request<{ profile: AccountProfile | null }>('/api/session')).profile;
}

export async function login(username: string, password: string): Promise<AccountProfile> {
  return (
    await request<{ profile: AccountProfile }>('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
  ).profile;
}

export async function register(
  username: string,
  password: string,
  joinToken: string,
): Promise<AccountProfile> {
  return (
    await request<{ profile: AccountProfile }>('/api/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, joinToken }),
    })
  ).profile;
}

export async function saveProfile(profile: CreatorResult): Promise<AccountProfile> {
  return (
    await request<{ profile: AccountProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    })
  ).profile;
}

export async function createRoom(setup: Setup): Promise<{ token: string; joinUrl: string }> {
  return request('/api/rooms', { method: 'POST', body: JSON.stringify(setup) });
}

export async function getRoom(token: string): Promise<RoomInfo> {
  return request(`/api/rooms/${encodeURIComponent(token)}`);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
  return body;
}
