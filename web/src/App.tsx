import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { api, clear, Me, save, signedIn, Tokens } from './api';
import AuthForm, { Field } from './AuthForm';
import Dashboard from './Dashboard';

const email: Field = { name: 'email', label: 'Email', type: 'email' };
const password: Field = { name: 'password', label: 'Password', type: 'password' };
const name: Field = { name: 'name', label: 'Your name' };

function useSignIn() {
  const go = useNavigate();
  const cache = useQueryClient();
  return async (path: string, body: unknown) => {
    save(await api<Tokens>(path, 'POST', body));
    cache.clear();
    go('/');
  };
}

function Login() {
  const signIn = useSignIn();
  return (
    <AuthForm title="Log in" button="Log in" fields={[email, password]} onSubmit={(v) => signIn('/auth/login', v)}>
      <Link to="/register">Create an organization</Link> · <Link to="/invite">Accept invite</Link> ·{' '}
      <Link to="/forgot">Forgot password?</Link>
    </AuthForm>
  );
}

function Register() {
  const signIn = useSignIn();
  const fields = [{ name: 'organization', label: 'Organization' }, name, email, password];
  return (
    <AuthForm title="Create organization" button="Register" fields={fields} onSubmit={(v) => signIn('/auth/register', v)}>
      <Link to="/login">Back to log in</Link>
    </AuthForm>
  );
}

function Invite() {
  const signIn = useSignIn();
  const [query] = useSearchParams();
  const token = { name: 'token', label: 'Invite token', value: query.get('token') ?? '' };
  return (
    <AuthForm title="Accept invite" button="Join" fields={[token, name, password]} onSubmit={(v) => signIn('/invites/accept', v)}>
      <Link to="/login">Back to log in</Link>
    </AuthForm>
  );
}

function Reset() {
  const go = useNavigate();
  const [query] = useSearchParams();
  const token = { name: 'token', label: 'Reset token', value: query.get('token') ?? '' };
  return (
    <AuthForm
      title="Set a new password"
      button="Save password"
      fields={[token, password]}
      onSubmit={async (v) => {
        await api('/password/reset', 'POST', v);
        clear();
        go('/login');
      }}
    >
      <p>Use the link from your email, or ask your Owner or Admin.</p>
      <Link to="/login">Back to log in</Link>
    </AuthForm>
  );
}

function Forgot() {
  const [sent, setSent] = useState('');
  return (
    <AuthForm
      title="Forgot password"
      button="Send reset link"
      fields={[email]}
      onSubmit={async (v) => setSent((await api<{ message: string }>('/password/forgot', 'POST', v)).message)}
    >
      {sent && <p role="status" className="mb-2 text-green-700">{sent}</p>}
      <Link to="/login">Back to log in</Link>
    </AuthForm>
  );
}

function Home() {
  const go = useNavigate();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), enabled: signedIn(), retry: false });
  if (!signedIn()) return <Navigate to="/login" replace />;
  if (me.isPending) return <p className="p-6">Loading…</p>;
  if (me.error) return <p className="p-6">{me.error.message} · <Link to="/login">Log in</Link></p>;
  const logout = async () => {
    await api('/auth/logout', 'POST').catch(() => {});
    clear();
    go('/login');
  };
  return <Dashboard me={me.data} logout={logout} />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/*" element={<Home />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/invite" element={<Invite />} />
      <Route path="/reset" element={<Reset />} />
      <Route path="/forgot" element={<Forgot />} />
    </Routes>
  );
}
