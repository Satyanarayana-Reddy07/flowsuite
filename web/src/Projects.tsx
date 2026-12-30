import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, Me } from './api';
import { AddForm, Card, input, link, Pager, Problem, useAct } from './ui';

type Project = { id: number; name: string; customer_id: number | null };
type Task = { id: number; project_id: number; title: string; assignee_id: number | null; status: string; due: string | null };
type Named = { id: number; name: string };

export default function Projects({ me }: { me: Me }) {
  const staff = me.role !== 'Member';
  const [page, setPage] = useState(1);
  const [taskPage, setTaskPage] = useState(1);
  const projects = useQuery({ queryKey: ['projects', page], queryFn: () => api<Project[]>('/projects?page=' + page) });
  const tasks = useQuery({ queryKey: ['tasks', taskPage], queryFn: () => api<Task[]>('/tasks?page=' + taskPage) });
  const customers = useQuery({ queryKey: ['customers', 1], queryFn: () => api<Named[]>('/customers'), enabled: staff });
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<Named[]>('/members'), enabled: staff });
  const act = useAct((v: { path: string; method: string; body?: unknown }) => api(v.path, v.method, v.body));
  const who = (id: number | null) => members.data?.find((m) => m.id === id)?.name ?? (id === me.id ? me.name : '—');

  return (
    <>
      <Problem error={projects.error || tasks.error || act.error} />
      <Card title="Projects">
        {staff && <AddForm button="Add project" inputs={[{ name: 'name', label: 'Project name', required: true }]}
          onSubmit={(v) => api('/projects', 'POST', v)} />}
        {projects.data?.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-3 border-t py-2">
            <span className="grow">{p.name}</span>
            {staff && (
              <>
                <select aria-label="Customer" className={input} value={p.customer_id ?? ''}
                  onChange={(e) => act.mutate({ path: `/projects/${p.id}/customer`, method: 'PATCH', body: { customer_id: e.target.value || null } })}>
                  <option value="">No customer</option>
                  {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <button className={link} onClick={() => {
                  const name = prompt('New name', p.name);
                  if (name) act.mutate({ path: '/projects/' + p.id, method: 'PATCH', body: { name } });
                }}>Rename</button>
                <button className={link} onClick={() => {
                  if (confirm('Archive ' + p.name + '?')) act.mutate({ path: '/projects/' + p.id, method: 'DELETE' });
                }}>Archive</button>
              </>
            )}
          </div>
        ))}
        <Pager page={page} count={projects.data?.length ?? 0} set={setPage} />
      </Card>
      <Card title="Tasks">
        {staff && <AddForm button="Add task" onSubmit={(v) => api('/tasks', 'POST', v)} inputs={[
          { name: 'project_id', label: 'Project', required: true, options: projects.data?.map((p) => ({ value: p.id, label: p.name })) ?? [] },
          { name: 'title', label: 'Task title', required: true },
          { name: 'assignee_id', label: 'Assignee', options: members.data?.map((m) => ({ value: m.id, label: m.name })) ?? [] },
          { name: 'due', label: 'Due date', type: 'date' },
        ]} />}
        {tasks.data?.map((t) => (
          <div key={t.id} className="flex flex-wrap items-center gap-3 border-t py-2">
            <span className="grow">{t.title}</span>
            <span className="text-sm text-slate-500">{who(t.assignee_id)} · {t.due ?? 'no due date'}</span>
            <select aria-label="Status" className={input} value={t.status}
              onChange={(e) => act.mutate({ path: '/tasks/' + t.id, method: 'PATCH', body: { status: e.target.value } })}>
              {['To Do', 'In Progress', 'Done'].map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
        ))}
        <Pager page={taskPage} count={tasks.data?.length ?? 0} set={setTaskPage} />
      </Card>
    </>
  );
}
