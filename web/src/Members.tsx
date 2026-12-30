import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, Me } from './api';
import { AddForm, Card, input, link, Problem, useAct } from './ui';

type Member = { id: number; name: string; email: string; role: string };
type Invite = { email: string; role: string; token: string };
const roles = ['Admin', 'Manager', 'Member'];

export default function Members({ me }: { me: Me }) {
  const [token, setToken] = useState('');
  const list = useQuery({ queryKey: ['members'], queryFn: () => api<Member[]>('/members') });
  const act = useAct((v: { path: string; method: string; body?: unknown }) => api(v.path, v.method, v.body));
  const manage = me.role === 'Owner' || me.role === 'Admin';
  const pending = useQuery({ queryKey: ['invites'], queryFn: () => api<Invite[]>('/invites'), enabled: manage });
  return (
    <Card title="Members">
      {manage && <AddForm button="Invite" inputs={[
        { name: 'email', label: 'Email', type: 'email', required: true },
        { name: 'role', label: 'Role', required: true, options: roles.map((r) => ({ value: r, label: r })) },
      ]} onSubmit={async (v) => {
        const r = await api<{ token: string }>('/invites', 'POST', v);
        setToken(`${location.origin}/invite?token=${r.token}`);
      }} />}
      {token && <p className="mb-3 break-all rounded bg-amber-50 p-2 text-sm">Share this link: {token}</p>}
      <Problem error={list.error || pending.error || act.error} />
      {list.data?.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center gap-3 border-t py-2">
          <span className="grow">{m.name} <span className="text-sm text-slate-500">{m.email}</span></span>
          {me.role === 'Owner' && m.id !== me.id ? (
            <>
              <select aria-label="Role" className={input} value={m.role}
                onChange={(e) => act.mutate({ path: '/members/' + m.id, method: 'PATCH', body: { role: e.target.value } })}>
                {roles.map((r) => <option key={r}>{r}</option>)}
              </select>
              <button className={link} onClick={() => {
                if (confirm('Remove ' + m.name + '?')) act.mutate({ path: '/members/' + m.id, method: 'DELETE' });
              }}>Remove</button>
            </>
          ) : <span className="text-sm">{m.role}</span>}
          {manage && m.id !== me.id && (me.role === 'Owner' || m.role === 'Manager' || m.role === 'Member') && (
            <button className={link} onClick={async () => {
              try {
                const r = await api<{ token: string }>(`/members/${m.id}/reset`, 'POST');
                setToken(`${location.origin}/reset?token=${r.token}`);
              } catch (e) { alert((e as Error).message); }
            }}>Reset link</button>
          )}
        </div>
      ))}
      {manage && pending.data?.map((i) => (
        <div key={i.email} className="flex flex-wrap items-center gap-3 border-t py-2">
          <span className="grow">{i.email} <span className="text-sm text-slate-500">Pending invite</span></span>
          <span className="text-sm">{i.role}</span>
          <button className={link} onClick={() => setToken(`${location.origin}/invite?token=${i.token}`)}>Show link</button>
          <button className={link} onClick={() => {
            if (!confirm('Cancel invite for ' + i.email + '?')) return;
            setToken('');
            act.mutate({ path: '/invites/' + encodeURIComponent(i.email), method: 'DELETE' });
          }}>Cancel</button>
        </div>
      ))}
    </Card>
  );
}
