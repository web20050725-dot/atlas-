import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router-dom';
import { DefaultAuthorizedRedirect } from '@/app/components/DefaultAuthorizedRedirect';
import { LazyRoutePage } from '@/app/components/LazyRoutePage';
import { PermissionRoute } from '@/app/components/PermissionRoute';
import { ProtectedRoute } from '@/app/components/ProtectedRoute';
import { RootLayout } from '@/app/RootLayout';
import ForbiddenPage from '@/app/pages/ForbiddenPage';
import LoginPage from '@/app/pages/LoginPage';
import NotFoundPage from '@/app/pages/NotFoundPage';
import ChangePasswordPage from '@/app/pages/ChangePasswordPage';
import SetupPage from '@/features/setup/pages/SetupPage';
import H5TaskPage from '@/features/workspace/pages/H5TaskPage';
import TaskDetailPage from '@/features/workspace/pages/TaskDetailPage';
import GuestSupportPublicPage from '@/features/agent/pages/GuestSupportPublicPage';
import PublicFormPage from '@/features/public-form/PublicFormPage';
import PublicDocSharePage from '@/features/collab/pages/PublicDocSharePage';
import { MODULES } from '@/config/modules';

const moduleRoutes: RouteObject[] = MODULES.flatMap((module) =>
  module.children.map((item) => ({
    path: item.path.replace(/^\//, ''),
    element: (
      <PermissionRoute permission={item.permission}>
        <LazyRoutePage name={item.name} />
      </PermissionRoute>
    ),
    handle: {
      title: item.label,
      permission: item.permission,
      breadcrumb: [module.label, item.label],
    },
  })),
);

const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/setup', element: <SetupPage /> },
  { path: '/h5/:token', element: <H5TaskPage /> },
  { path: '/guest-support/:shareKey', element: <GuestSupportPublicPage /> },
  { path: '/public-form/:shareKey', element: <PublicFormPage /> },
  { path: '/public/doc-share/:token', element: <PublicDocSharePage /> },
  {
    path: '/',
    element: (
      <ProtectedRoute>
        <RootLayout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <DefaultAuthorizedRedirect /> },
      { path: 'change-password', element: <ChangePasswordPage /> },
      { path: 'flow/tasks/:id', element: <TaskDetailPage /> },
      ...moduleRoutes,
      { path: '403', element: <ForbiddenPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

const router = createBrowserRouter(routes);

/** 路由出口；router 不对外导出，避免泄露第三方内部类型。 */
export function AppRouter() {
  return <RouterProvider router={router} />;
}
