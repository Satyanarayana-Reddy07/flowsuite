export type Tokens = { access: string; refresh: string };
export type Me = { id: number; name: string; role: 'Owner' | 'Admin' | 'Manager' | 'Member' };

const KEY = 'flowsuite.tokens';
const read = (): Tokens | null => JSON.parse(localStorage.getItem(KEY) || 'null');
export const signedIn = () => read() !== null;
export const save = (t: Tokens) => localStorage.setItem(KEY, JSON.stringify(t));
export const clear = () => localStorage.removeItem(KEY);

const send = (path: string, method: string, body?: unknown) =>
  fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (read()?.access ?? '') },
    body: body ? JSON.stringify(body) : undefined,
  });

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res = await send(path, method, body);
  const refresh = read()?.refresh;
  // access token expired: renew it once, then repeat the request
  if (res.status === 401 && refresh && path !== '/auth/login') {
    const renewed = await send('/auth/refresh', 'POST', { refresh });
    if (renewed.ok) {
      save(await renewed.json());
      res = await send(path, method, body);
    } else clear();
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || 'Request failed');
  return data as T;
}
