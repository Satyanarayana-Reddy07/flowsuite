import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';

export const input = 'rounded border border-slate-300 px-2 py-1 text-sm';
export const btn = 'rounded bg-indigo-600 px-3 py-1 text-sm text-white disabled:opacity-50';
export const link = 'text-sm text-indigo-700 hover:underline';

// a write request; refreshes every list when it succeeds
export function useAct<T>(fn: (v: T) => Promise<unknown>) {
  const cache = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => cache.invalidateQueries() });
}

export const Problem = ({ error }: { error: Error | null }) =>
  error ? <p role="alert" className="my-2 text-sm text-red-600">{error.message}</p> : null;

export const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mb-4 rounded-lg bg-white p-4 shadow">
    <h2 className="mb-3 font-semibold">{title}</h2>
    {children}
  </section>
);

type Option = { value: string | number; label: string };
export type Input = { name: string; label: string; type?: string; required?: boolean; options?: Option[] };

export function AddForm({ inputs, button, onSubmit }: {
  inputs: Input[];
  button: string;
  onSubmit: (v: Record<string, string>) => Promise<unknown>;
}) {
  const { register, handleSubmit, reset } = useForm<Record<string, string>>();
  const act = useAct(onSubmit);
  return (
    <form className="mb-3 flex flex-wrap gap-2" onSubmit={handleSubmit((v) => act.mutate(v, { onSuccess: () => reset() }))}>
      {inputs.map((i) =>
        i.options ? (
          <select key={i.name} aria-label={i.label} className={input} {...register(i.name, { required: i.required })}>
            <option value="">{i.label}</option>
            {i.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : (
          <input key={i.name} aria-label={i.label} placeholder={i.label} type={i.type ?? 'text'} className={input}
            {...register(i.name, { required: i.required })} />
        ),
      )}
      <button className={btn} disabled={act.isPending}>{button}</button>
      <Problem error={act.error} />
    </form>
  );
}

export const Pager = ({ page, count, set }: { page: number; count: number; set: (p: number) => void }) => (
  <div className="mt-3 flex gap-3">
    {page > 1 && <button className={link} onClick={() => set(page - 1)}>Previous</button>}
    {count === 50 && <button className={link} onClick={() => set(page + 1)}>Next</button>}
  </div>
);
