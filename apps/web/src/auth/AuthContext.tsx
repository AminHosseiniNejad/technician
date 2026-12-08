import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@technician/api-contract';
import { Navigate, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { Loading } from '../util/Status';

export function useMe() {
  return useQuery({ queryKey: qk.me, queryFn: () => api.me(), staleTime: 5 * 60_000, retry: false });
}

export function useUser(): User | null {
  return useMe().data ?? null;
}

export function useIsAdmin(): boolean {
  return useUser()?.role === 'admin';
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.logout(),
    onSettled: () => {
      qc.clear();
      qc.setQueryData(qk.me, null);
    },
  });
}

export function loginPath(next: string): string {
  return `/login?next=${encodeURIComponent(next)}`;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const loc = useLocation();
  if (me.isPending) return <Loading />;
  if (!me.data) return <Navigate to={loginPath(loc.pathname + loc.search + loc.hash)} replace />;
  return <>{children}</>;
}
