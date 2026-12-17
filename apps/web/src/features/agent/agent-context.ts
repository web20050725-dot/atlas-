import { findNavItemByPath } from '@/config/modules';

/**
 * WP-29：任意页面都自动注入上下文；具体业务页带编码时给精确上下文，
 * 其余页面回退为通用页面上下文，路由切换时 AgentChatPanel 会按新上下文重建会话。
 */
export function focusForPage(
  pathname: string,
  params: URLSearchParams,
): Record<string, unknown> {
  if (pathname.startsWith('/meta/forms')) {
    const code = params.get('code');
    if (code) return { type: 'form', code, label: `表单 ${code}` };
  }
  if (pathname.startsWith('/flow/definitions')) {
    const code = params.get('code');
    const node = params.get('node');
    if (code) {
      return {
        type: node ? 'flow_node' : 'flow',
        code,
        ...(node ? { node } : {}),
        label: `流程 ${code}${node ? ` · 节点 ${node}` : ''}`,
      };
    }
  }
  if (pathname.startsWith('/org')) {
    const unit = params.get('unit');
    if (unit) return { type: 'org_unit', code: unit, label: `组织 ${unit}` };
  }
  if (pathname.startsWith('/meta/objects')) {
    const code = params.get('code');
    if (code) return { type: 'object', code, label: `业务对象 ${code}` };
  }
  const navItem = findNavItemByPath(pathname);
  return {
    type: 'page',
    path: pathname,
    label: navItem?.label ?? `页面 ${pathname}`,
  };
}