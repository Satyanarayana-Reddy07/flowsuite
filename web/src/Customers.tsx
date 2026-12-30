import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { AddForm, Card, link, Pager, Problem, useAct } from './ui';

type Customer = { id: number; name: string; email: string | null };

export default function Customers() {
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ['customers', page], queryFn: () => api<Customer[]>('/customers?page=' + page) });
  const act = useAct((v: { id: number; name?: string }) =>
    api('/customers/' + v.id, v.name ? 'PATCH' : 'DELETE', v.name ? { name: v.name } : undefined));
  return (
    <Card title="Customers">
      <AddForm button="Add customer" onSubmit={(v) => api('/customers', 'POST', v)} inputs={[
        { name: 'name', label: 'Customer name', required: true },
        { name: 'email', label: 'Email', type: 'email' },
      ]} />
      <Problem error={list.error || act.error} />
      {list.data?.map((c) => (
        <div key={c.id} className="flex gap-3 border-t py-2">
          <span className="grow">{c.name} <span className="text-sm text-slate-500">{c.email}</span></span>
          <button className={link} onClick={() => {
            const name = prompt('New name', c.name);
            if (name) act.mutate({ id: c.id, name });
          }}>Rename</button>
          <button className={link} onClick={() => { if (confirm('Archive ' + c.name + '?')) act.mutate({ id: c.id }); }}>Archive</button>
        </div>
      ))}
      <Pager page={page} count={list.data?.length ?? 0} set={setPage} />
    </Card>
  );
}
