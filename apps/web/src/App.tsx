import { useEffect } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { isApiError, setUnauthorizedHandler } from './api/client';
import { qk } from './api/hooks';
import { loginPath, RequireAuth } from './auth/AuthContext';
import { LoginPage } from './auth/LoginPage';
import { I18nProvider, useT } from './i18n';
import { AppShell } from './layout/AppShell';
import { MachineList } from './machines/MachineList';
import { MachinePage, MachineIndexRedirect } from './machines/MachinePage';
import { QrPrintPage } from './machines/QrPrintPage';
import { CodeTab } from './code/CodeTab';
import { VersionsTab } from './versions/VersionsTab';
import { DocumentsTab } from './documents/DocumentsTab';
import { HardwareTab } from './hardware/HardwareTab';
import { PublicMachinePage } from './public/PublicMachinePage';
import { LogbookTab } from './logbook/LogbookTab';
import { ShiftPage } from './logbook/ShiftPage';
import { RequireAdmin } from './admin/RequireAdmin';
import { UsersPage } from './admin/UsersPage';
import { AuditPage } from './admin/AuditPage';
import { ExportPage } from './admin/ExportPage';
import { SettingsPage } from './settings/SettingsPage';
import { LifecyclePage } from './lifecycle/LifecyclePage';
import { AdvisoryPage } from './lifecycle/AdvisoryPage';
import { LifecycleReport } from './lifecycle/LifecycleReport';
import { FeedAdminPage } from './lifecycle/FeedAdminPage';
import { IoTab } from './io/IoTab';
import { LoopCheckStart } from './io/LoopCheckStart';
import { LoopCheckRun } from './io/LoopCheckRun';
import { ComplianceTab } from './compliance/ComplianceTab';
import { OnlineTab } from './online/OnlineTab';
import { AlarmsTab } from './alarms/AlarmsTab';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(isApiError(err) && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

/** On any 401: forget the user and go to login, coming back to the current place afterwards. */
function UnauthorizedBridge() {
  const navigate = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (loc.pathname.startsWith('/login') || loc.pathname.startsWith('/m/')) return;
      qc.setQueryData(qk.me, null);
      navigate(loginPath(loc.pathname + loc.search + loc.hash), { replace: true });
    });
  }, [navigate, loc, qc]);
  return null;
}

function VersionIndex() {
  const { machineId, versionId } = useParams();
  return <Navigate to={`/machines/${machineId}/versions/${versionId}/blocks`} replace />;
}

function NotFound() {
  const t = useT();
  return (
    <div className="page">
      <h1>{t('app.notFound')}</h1>
    </div>
  );
}

export function App() {
  return (
    <I18nProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <UnauthorizedBridge />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/m/:publicSlug" element={<PublicMachinePage />} />
            <Route
              path="/machines/:machineId/qr"
              element={
                <RequireAuth>
                  <QrPrintPage />
                </RequireAuth>
              }
            />
            <Route
              path="/lifecycle/report"
              element={
                <RequireAuth>
                  <LifecycleReport />
                </RequireAuth>
              }
            />
            <Route
              element={
                <RequireAuth>
                  <AppShell />
                </RequireAuth>
              }
            >
              <Route index element={<MachineList />} />
              <Route path="machines/:machineId" element={<MachinePage />}>
                <Route index element={<MachineIndexRedirect />} />
                <Route path="history" element={<VersionsTab />} />
                <Route path="logbook/:entryId?" element={<LogbookTab />} />
                <Route path="documents" element={<DocumentsTab />} />
                <Route path="versions/:versionId" element={<VersionIndex />} />
                <Route path="versions/:versionId/blocks/:blockId?" element={<CodeTab />} />
                <Route path="versions/:versionId/history" element={<VersionsTab />} />
                <Route path="versions/:versionId/logbook/:entryId?" element={<LogbookTab />} />
                <Route path="versions/:versionId/documents" element={<DocumentsTab />} />
                <Route path="versions/:versionId/hardware" element={<HardwareTab />} />
                <Route path="versions/:versionId/io" element={<IoTab />} />
                <Route path="versions/:versionId/io/loop/new" element={<LoopCheckStart />} />
                <Route path="versions/:versionId/io/loop/:checkId" element={<LoopCheckRun />} />
                <Route path="alarms" element={<AlarmsTab />} />
                <Route path="versions/:versionId/alarms" element={<AlarmsTab />} />
                <Route path="online" element={<OnlineTab />} />
                <Route path="versions/:versionId/online" element={<OnlineTab />} />
                <Route path="compliance" element={<ComplianceTab />} />
                <Route path="versions/:versionId/compliance" element={<ComplianceTab />} />
              </Route>
              <Route path="lifecycle" element={<LifecyclePage />} />
              <Route path="lifecycle/advisories/:advisoryId" element={<AdvisoryPage />} />
              <Route path="shift" element={<ShiftPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route
                path="admin/users"
                element={
                  <RequireAdmin>
                    <UsersPage />
                  </RequireAdmin>
                }
              />
              <Route
                path="admin/audit"
                element={
                  <RequireAdmin>
                    <AuditPage />
                  </RequireAdmin>
                }
              />
              <Route
                path="admin/lifecycle"
                element={
                  <RequireAdmin>
                    <FeedAdminPage />
                  </RequireAdmin>
                }
              />
              <Route
                path="admin/export"
                element={
                  <RequireAdmin>
                    <ExportPage />
                  </RequireAdmin>
                }
              />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </I18nProvider>
  );
}
