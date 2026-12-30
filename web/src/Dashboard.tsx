import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import Analytics from './Analytics';
import { Me } from './api';
import Audit from './Audit';
import Billing from './Billing';
import Customers from './Customers';
import Members from './Members';
import Projects from './Projects';

// the menu hides pages by role; the API enforces the same rules
export default function Dashboard({ me, logout }: { me: Me; logout: () => void }) {
  const staff = me.role !== 'Member';
  const admin = me.role === 'Owner' || me.role === 'Admin';
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? 'font-semibold text-indigo-700' : 'text-slate-600');
  return (
    <div className="mx-auto max-w-4xl p-4">
      <header className="mb-4 flex flex-wrap items-center gap-4">
        <b>FlowSuite</b>
        <NavLink to="/" end className={tab}>Projects</NavLink>
        {staff && <NavLink to="/customers" className={tab}>Customers</NavLink>}
        {staff && <NavLink to="/members" className={tab}>Members</NavLink>}
        {admin && <NavLink to="/billing" className={tab}>Billing</NavLink>}
        {admin && <NavLink to="/analytics" className={tab}>Analytics</NavLink>}
        {admin && <NavLink to="/audit" className={tab}>Audit</NavLink>}
        <span className="ml-auto text-sm">{me.name} ({me.role})</span>
        <button className="text-sm underline" onClick={logout}>Log out</button>
      </header>
      <Routes>
        <Route index element={<Projects me={me} />} />
        {staff && <Route path="customers" element={<Customers />} />}
        {staff && <Route path="members" element={<Members me={me} />} />}
        {admin && <Route path="billing" element={<Billing me={me} />} />}
        {admin && <Route path="analytics" element={<Analytics />} />}
        {admin && <Route path="audit" element={<Audit />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
