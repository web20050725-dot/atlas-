import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router-dom';
import { DefaultAuthorizedRedirect } from '@/app/components/DefaultAuthorizedRedirect';
import { LazyRoutePage } from '@/app/components/LazyRoutePage';
import { ProtectedRoute } from '@/app/components/ProtectedRoute';
import { RootLayout } from '@/app/RootLayout';
import ForbiddenPage from '@/app/pages/ForbiddenPage';
import LoginPage from '@/app/pages/LoginPage';
import NotFoundPage from '@/app/pages/NotFoundPage';
import { MODULES } from '@/config/modules';

const moduleRoutes: RouteObject[] = MODULES.flatMap((module) =>
  module.children.map((item) => ({
    path: item.path.replace(/^\//, ''),
    element: <LazyRoutePage name={item.name} />,
    handle: {
      title: item.label,
      permission: item.permission,
      breadcrumb: [module.label, item.label],
    },
  })),
);

const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    path: '/',
    element: (
      <ProtectedRoute>
        <RootLayout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <DefaultAuthorizedRedirect /> },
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
