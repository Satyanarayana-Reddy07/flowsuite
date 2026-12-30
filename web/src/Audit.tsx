import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { Card, input, Pager, Problem } from './ui';

type Entry = { actor_id: number | null; actor: string | null; action: string; target: string; at: string };
const actions = ['INVITE', 'INVITE_ACCEPTED', 'INVITE_CANCEL', 'ROLE_CHANGE', 'REMOVE', 'PASSWORD_RESET_ISSUED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET', 'PROJECT_CUSTOMER', 'PLAN_CHANGE'];

export default function Audit() {
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [page, setPage] = useState(1);
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<{ id: number; name: string }[]>('/members') });
  const list = useQuery({
    queryKey: ['audit', action, actor, page],
    queryFn: () => api<Entry[]>('/audit?' + new URLSearchParams({ action, actor, page: String(page) })),
  });
  return (
    <Card title="Audit log">
      <div className="mb-3 flex gap-2">
        <select aria-label="Action" className={input} value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
          <option value="">All actions</option>
          {actions.map((a) => <option key={a}>{a}</option>)}
        </select>
        <select aria-label="Member" className={input} value={actor} onChange={(e) => { setActor(e.target.value); setPage(1); }}>
          <option value="">All members</option>
          {members.data?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      <Problem error={list.error} />
      {list.data?.map((e, i) => (
        <p key={i} className="border-t py-1 text-sm">
          {new Date(e.at).toLocaleString()} · <b>{e.actor ?? 'System'}</b> · {e.action} · {e.target}
        </p>
      ))}
      <Pager page={page} count={list.data?.length ?? 0} set={setPage} />
    </Card>
  );
}
