import { AppException, ERROR_CODES } from '@atlas/shared-types';

const ALLOWED_TAGS = new Set([
  'div',
  'span',
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'small',
  'section',
  'header',
  'footer',
  'main',
  'article',
  'blockquote',
  'pre',
  'code',
  'img',
  'body',
  'html',
  'head',
  'title',
  'meta',
]);

const DANGEROUS_BLOCK_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'form',
  'textarea',
  'select',
  'button',
  'video',
  'audio',
  'canvas',
  'link',
  'base',
];

const ALLOWED_ATTRIBUTES = new Set([
  'class',
  'style',
  'title',
  'colspan',
  'rowspan',
  'width',
  'height',
  'align',
  'valign',
  'alt',
  'src',
  'data-field',
]);

const ALLOWED_STYLE_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'font-size',
  'font-weight',
  'font-family',
  'font-style',
  'text-align',
  'text-decoration',
  'line-height',
  'letter-spacing',
  'white-space',
  'vertical-align',
  'width',
  'height',
  'max-width',
  'min-width',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-collapse',
  'border-color',
  'border-width',
  'border-style',
  'table-layout',
]);

const DATA_IMAGE_PATTERN = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeStyle(value: string): string {
  const normalized = value.toLowerCase();
  if (
    normalized.includes('url(') ||
    normalized.includes('expression') ||
    normalized.includes('javascript:') ||
    normalized.includes('@import') ||
    normalized.includes('behavior:')
  ) {
    return '';
  }
  const declarations: string[] = [];
  for (const declaration of value.split(';')) {
    const index = declaration.indexOf(':');
    if (index <= 0) continue;
    const property = declaration.slice(0, index).trim().toLowerCase();
    const propertyValue = declaration.slice(index + 1).trim();
    if (!ALLOWED_STYLE_PROPERTIES.has(property) || !propertyValue) continue;
    if (/[<>"'\\]/.test(propertyValue)) continue;
    declarations.push(`${property}: ${propertyValue}`);
  }
  return declarations.join('; ');
}

function parseAttributes(raw: string): string {
  const output: string[] = [];
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const name = (match[1] ?? '').toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!ALLOWED_ATTRIBUTES.has(name) || name.startsWith('on')) continue;
    if (name === 'class') {
      if (!/^[A-Za-z0-9_\-\s]+$/.test(value)) continue;
      output.push(`class="${escapeHtml(value)}"`);
      continue;
    }
    if (name === 'data-field') {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)) continue;
      output.push(`data-field="${escapeHtml(value)}"`);
      continue;
    }
    if (name === 'style') {
      const style = sanitizeStyle(value);
      if (style) output.push(`style="${escapeHtml(style)}"`);
      continue;
    }
    if (name === 'src') {
      if (!DATA_IMAGE_PATTERN.test(value) || value.length > 3_000_000) continue;
      output.push(`src="${value.replace(/"/g, '')}"`);
      continue;
    }
    if (name === 'width' || name === 'height') {
      if (!/^\d{1,5}(%|px)?$/.test(value)) continue;
    }
    if (name === 'colspan' || name === 'rowspan') {
      if (!/^\d{1,3}$/.test(value)) continue;
    }
    output.push(`${name}="${escapeHtml(value)}"`);
  }
  return output.length > 0 ? ` ${output.join(' ')}` : '';
}

/**
 * 打印模板 HTML 白名单净化。
 * 服务端保存与渲染前都必须调用；禁止脚本、事件属性、外链资源和任意可渲染标签。
 */
export function sanitizePrintHtml(input: string): string {
  if (typeof input !== 'string') return '';
  if (input.length > 500_000) {
    throw new AppException(ERROR_CODES.META_VALIDATION_FAILED, '打印模板 HTML 过大', 400);
  }
  let html = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<\?[\s\S]*?\?>/g, '');

  for (const tag of DANGEROUS_BLOCK_TAGS) {
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
    html = html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }

  return html.replace(
    /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g,
    (_full, closing: string, rawTag: string, rawAttributes: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) return '';
      if (closing) return `</${tag}>`;
      if (tag === 'img') {
        const attributes = parseAttributes(rawAttributes);
        return attributes.includes('src=') ? `<img${attributes} />` : '';
      }
      if (tag === 'meta' || tag === 'br' || tag === 'hr') {
        return `<${tag}${parseAttributes(rawAttributes)} />`;
      }
      return `<${tag}${parseAttributes(rawAttributes)}>`;
    },
  );
}

export interface PrintTemplate {
  code: string;
  name: string;
  paper?: string;
  orientation?: string;
  marginsMm?: Record<string, number>;
  watermark?: string;
  htmlTemplate: string;
  includeFlowLogs?: boolean;
}

export function findPrintTemplate(templates: unknown, code?: string): PrintTemplate | null {
  if (!Array.isArray(templates)) return null;
  const candidates = templates.filter(
    (template): template is PrintTemplate =>
      Boolean(template) &&
      typeof template === 'object' &&
      typeof (template as PrintTemplate).htmlTemplate === 'string',
  );
  if (code) return candidates.find((template) => template.code === code) ?? null;
  return candidates[0] ?? null;
}

export interface PrintRenderContext {
  tenantName: string;
  record: {
    id: string;
    serialNo: string | null;
    title: string | null;
    status: string;
    data: Record<string, unknown>;
  };
}

function contextValue(context: PrintRenderContext, path: string): string {
  if (path === 'tenant.name') return context.tenantName;
  if (path === 'record.id') return context.record.id;
  if (path === 'record.serial_no') return context.record.serialNo ?? '';
  if (path === 'record.title') return context.record.title ?? '';
  if (path === 'record.status') return context.record.status;
  if (path.startsWith('record.data.')) {
    return String(context.record.data[path.slice('record.data.'.length)] ?? '');
  }
  return '';
}

export function renderPrintHtml(template: PrintTemplate, context: PrintRenderContext): string {
  const rendered = template.htmlTemplate.replace(
    /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g,
    (_match, path: string) => escapeHtml(contextValue(context, path)),
  );
  return sanitizePrintHtml(rendered);
}

export async function requestPdfRender(
  html: string,
  template: PrintTemplate,
  renderUrl: string | undefined,
): Promise<Buffer> {
  if (!renderUrl) {
    throw new AppException(
      ERROR_CODES.PRINT_PDF_UNAVAILABLE,
      'PDF 渲染服务未配置，请使用 HTML 打印或联系管理员部署 atlas-pdf',
      503,
    );
  }
  let response: Response;
  try {
    response = await fetch(`${renderUrl.replace(/\/$/, '')}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        html,
        paper: template.paper ?? 'A4',
        orientation: template.orientation ?? 'portrait',
        marginsMm: template.marginsMm ?? { top: 12, right: 12, bottom: 12, left: 12 },
        watermark: template.watermark ?? null,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppException(ERROR_CODES.PRINT_PDF_UNAVAILABLE, 'PDF 渲染服务不可用', 503);
  }
  if (!response.ok) {
    throw new AppException(
      ERROR_CODES.PRINT_PDF_UNAVAILABLE,
      `PDF 渲染服务返回 ${response.status}`,
      503,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}
