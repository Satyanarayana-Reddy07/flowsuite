import { useQuery } from '@tanstack/react-query';
import { api, Me } from './api';
import { btn, Card, link, Problem, useAct } from './ui';

export type Usage = { plan: string; sub_status: string | null; seats: number; projects: number | null; analytics: boolean; seats_used: number; projects_used: number };
type History = {
  changes: { target: string; at: string }[];
  payments: { date: string; amount: number; currency: string; status: string; url: string }[];
};

export default function Billing({ me }: { me: Me }) {
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<Usage>('/usage') });
  const history = useQuery({ queryKey: ['history'], queryFn: () => api<History>('/billing/history'), enabled: me.role === 'Owner' });
  const change = useAct(async (plan: string) => {
    const r = await api<{ url?: string; message?: string }>('/billing/plan', 'POST', { plan });
    if (r.url) location.href = r.url;
    else alert(r.message);
  });
  const u = usage.data;
  return (
    <>
      <Card title="Plan and usage">
        <Problem error={usage.error || change.error} />
        {u && <p className="mb-3">{u.plan} {u.sub_status && `(${u.sub_status})`} · Seats {u.seats_used}/{u.seats} · Projects {u.projects_used}/{u.projects ?? 'Unlimited'}</p>}
        {me.role === 'Owner' && (
          <div className="flex gap-2">
            {['Free', 'Starter', 'Professional'].map((p) => (
              <button key={p} className={btn} disabled={change.isPending || u?.plan === p} onClick={() => change.mutate(p)}>{p}</button>
            ))}
          </div>
        )}
      </Card>
      {me.role === 'Owner' && (
        <Card title="Billing history">
          <Problem error={history.error} />
          {history.data?.payments.map((p) => (
            <p key={p.url} className="border-t py-1 text-sm">
              {new Date(p.date).toLocaleDateString()} · {p.currency} {p.amount} · {p.status} · <a className={link} href={p.url} target="_blank" rel="noreferrer">Invoice</a>
            </p>
          ))}
          {history.data?.changes.map((c) => (
            <p key={c.at} className="border-t py-1 text-sm">{new Date(c.at).toLocaleString()} · {c.target}</p>
          ))}
        </Card>
      )}
    </>
  );
}
