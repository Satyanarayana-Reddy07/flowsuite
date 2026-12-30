import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from './api';
import { Card, Problem } from './ui';

type Stats = { status: { status: string; count: number }[]; overdue: number; members: { name: string; open: number; done: number }[] };

export default function Analytics() {
  const stats = useQuery({ queryKey: ['analytics'], queryFn: () => api<Stats>('/analytics'), retry: false });
  if (stats.error) return <Problem error={stats.error} />;
  if (!stats.data) return <p>Loading…</p>;
  return (
    <>
      <Card title={`Tasks by status · ${stats.data.overdue} overdue`}>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={stats.data.status}>
            <XAxis dataKey="status" /><YAxis allowDecimals={false} /><Tooltip /><Bar dataKey="count" fill="#4f46e5" />
          </BarChart>
        </ResponsiveContainer>
      </Card>
      <Card title="Member workload">
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={stats.data.members}>
            <XAxis dataKey="name" /><YAxis allowDecimals={false} /><Tooltip />
            <Bar dataKey="open" fill="#f59e0b" /><Bar dataKey="done" fill="#10b981" />
          </BarChart>
        </ResponsiveContainer>
      </Card>
    </>
  );
}
