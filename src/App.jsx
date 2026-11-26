import React, { Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { Loader2 } from 'lucide-react';
import SubscriptionGuard from './components/SubscriptionGuard';

// Lazy loading de páginas
const Login = React.lazy(() => import('./pages/Login'));
const Dashboard = React.lazy(() => import('./pages/Dashboard'));
const Datos = React.lazy(() => import('./pages/Datos'));
const Register = React.lazy(() => import('./pages/Register'));
const ChangeAdminPassword = React.lazy(() => import('./pages/ChangeAdminPassword'));
const Configuracion = React.lazy(() => import('./pages/Configuracion'));
const Informes = React.lazy(() => import('./pages/Informes'));
const RutaDashboard = React.lazy(() => import('./pages/RutaDashboard'));
const Privacidad = React.lazy(() => import('./pages/Privacidad'));
const Turnos = React.lazy(() => import('./pages/Turnos'));
const Novedades = React.lazy(() => import('./pages/Novedades'));
import SyncManager from './components/dashboard/SyncManager';

const isAdminSessionUser = (user) => Boolean(user) && (
  user.uid === 'admin_session_user' ||
  user.email?.includes('admin_session_user') ||
  user.email?.includes('@controlface.internal')
);

function PrivateRoute({ children }) {
  const { currentUser } = useAuth();
  return currentUser && !isAdminSessionUser(currentUser) ? children : <Navigate to="/login" />;
}

// Componente de carga simple
const LoadingFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-gray-50">
    <div className="flex flex-col items-center gap-3">
      <Loader2 size={48} className="text-blue-600 animate-spin" />
      <p className="text-gray-500 font-medium">Cargando aplicación...</p>
    </div>
  </div>
);

function App() {
  const { currentUser, isVerifyingLogin } = useAuth();
  const isEmployee = Boolean(currentUser) && !isAdminSessionUser(currentUser) && !isVerifyingLogin;
  return (
    <Suspense fallback={<LoadingFallback />}>
      <SubscriptionGuard>
        <Routes>
          <Route path="/login" element={isEmployee ? <Navigate to="/dashboard" /> : <Login />} />
          <Route path="/registro" element={<Register />} />
          <Route path="/dashboard" element={
            <PrivateRoute>
              <Dashboard />
            </PrivateRoute>
          } />
          <Route path="/ruta" element={
            <PrivateRoute>
              <RutaDashboard />
            </PrivateRoute>
          } />
          <Route path="/datos" element={<Datos />} />
          <Route path="/informes" element={<Informes />} />
          <Route path="/cambiar-clave-admin" element={<ChangeAdminPassword />} />
          <Route path="/configuracion" element={<Configuracion />} />
          <Route path="/turnos" element={<Turnos />} />
          <Route path="/privacidad" element={<Privacidad />} />
          <Route path="/novedades" element={<Novedades />} />
          <Route path="/" element={<Navigate to={isEmployee ? "/dashboard" : "/login"} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <SyncManager />
      </SubscriptionGuard>
    </Suspense>
  );
}

export default App;
