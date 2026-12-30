import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';

export type Field = { name: string; label: string; type?: string; value?: string };
type Props = {
  title: string;
  fields: Field[];
  button: string;
  onSubmit: (values: Record<string, string>) => Promise<unknown>;
  children?: ReactNode;
};

export default function AuthForm({ title, fields, button, onSubmit, children }: Props) {
  const { register, handleSubmit, formState } = useForm<Record<string, string>>({
    defaultValues: Object.fromEntries(fields.map((f) => [f.name, f.value ?? ''])),
  });
  const action = useMutation({ mutationFn: onSubmit });
  return (
    <main className="mx-auto mt-16 max-w-sm rounded-lg bg-white p-6 shadow">
      <h1 className="mb-4 text-xl font-semibold">{title}</h1>
      <form className="space-y-3" onSubmit={handleSubmit((v) => action.mutate(v))}>
        {fields.map((f) => (
          <label key={f.name} className="block text-sm">
            {f.label}
            <input
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
              type={f.type ?? 'text'}
              {...register(f.name, {
                required: f.label + ' is required',
                ...(f.name === 'password' ? { minLength: { value: 8, message: 'At least 8 characters' } } : {}),
              })}
            />
            <span className="text-red-600">{formState.errors[f.name]?.message as string}</span>
          </label>
        ))}
        {action.error && <p role="alert" className="text-sm text-red-600">{action.error.message}</p>}
        <button className="w-full rounded bg-indigo-600 py-2 text-white disabled:opacity-50" disabled={action.isPending}>
          {button}
        </button>
      </form>
      <div className="mt-4 text-sm text-indigo-700">{children}</div>
    </main>
  );
}
