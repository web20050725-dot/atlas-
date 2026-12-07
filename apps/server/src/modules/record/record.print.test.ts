import { describe, expect, it } from 'vitest';
import { AppException } from '@atlas/shared-types';
import {
  findPrintTemplate,
  renderPrintHtml,
  requestPdfRender,
  sanitizePrintHtml,
  type PrintTemplate,
} from './record.print';

const template: PrintTemplate = {
  code: 'std',
  name: '标准模板',
  htmlTemplate:
    '<h1>{{record.title}}</h1><p>{{record.data.amount}}</p><p>{{record.data.missing}}</p>',
};

describe('打印模板 HTML 白名单净化', () => {
  it('移除脚本、样式、iframe、表单、媒体与未知标签，并删除其内容', () => {
    const html = sanitizePrintHtml(`
      <div>保留</div>
      <script>alert(1)</script>
      <style>body{background:url(javascript:alert(1))}</style>
      <iframe src="https://evil.example"></iframe>
      <object data="x"></object><embed src="x"></embed>
      <svg><circle /></svg><math><mi>x</mi></math>
      <form><input value="x"><textarea>secret</textarea><button>提交</button></form>
      <video src="x"></video><audio src="x"></audio><canvas></canvas>
      <custom-tag>未知内容</custom-tag>
    `);
    expect(html).toContain('<div>保留</div>');
    expect(html).not.toContain('script');
    expect(html).not.toContain('alert');
    expect(html).not.toContain('iframe');
    expect(html).not.toContain('object');
    expect(html).not.toContain('embed');
    expect(html).not.toContain('svg');
    expect(html).not.toContain('math');
    expect(html).not.toContain('form');
    expect(html).not.toContain('input');
    expect(html).not.toContain('textarea');
    expect(html).not.toContain('button');
    expect(html).not.toContain('video');
    expect(html).not.toContain('audio');
    expect(html).not.toContain('canvas');
    expect(html).not.toContain('custom-tag');
  });

  it('丢弃事件属性、href、外链图片与危险样式，保留安全排版属性', () => {
    const html = sanitizePrintHtml(`
      <p onclick="alert(1)" onmouseover="alert(2)" class="a b" style="color: #333; background-image: url(javascript:alert(1)); font-size: 12px">文本</p>
      <span style="color: #333; font-size: 12px">安全样式</span>
      <a href="javascript:alert(1)">链接</a>
      <img src="https://evil.example/a.png" onerror="alert(1)" alt="外链" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="内联" width="120" height="80" />
      <table><tr><td colspan="2" rowspan="3" style="text-align: center; behavior: url(x)">单元格</td></tr></table>
      <div data-field="amount" data-field2="x">金额</div>
    `);
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onmouseover');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('https://evil.example');
    expect(html).not.toContain('behavior');
    expect(html).not.toContain('background-image');
    expect(html).not.toContain('href');
    expect(html).toContain('class="a b"');
    expect(html).toContain('color: #333');
    expect(html).toContain('font-size: 12px');
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(html).toContain('width="120"');
    expect(html).toContain('height="80"');
    expect(html).toContain('colspan="2"');
    expect(html).toContain('rowspan="3"');
    expect(html).toContain('data-field="amount"');
    expect(html).not.toContain('data-field2');
  });

  it('渲染时转义占位符值，避免模板变量注入', () => {
    const html = renderPrintHtml(template, {
      tenantName: '测试企业',
      record: {
        id: 'r1',
        serialNo: 'BX-1',
        title: '<img src=x onerror=alert(1)>',
        status: 'planned',
        data: { amount: '<script>alert(2)</script>' },
      },
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('按编码选择打印模板，未配置渲染服务时返回 503', async () => {
    expect(findPrintTemplate([template], 'std')?.code).toBe('std');
    expect(findPrintTemplate([template], 'missing')).toBeNull();
    expect(findPrintTemplate([template])?.code).toBe('std');
    await expect(requestPdfRender('<p>x</p>', template, undefined)).rejects.toMatchObject({
      code: 'PRINT_PDF_UNAVAILABLE',
      httpStatus: 503,
    });
  });

  it('拒绝超大模板，避免内存与渲染压力', () => {
    expect(() => sanitizePrintHtml('x'.repeat(500_001))).toThrow(AppException);
  });
});
