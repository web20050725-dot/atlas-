import { describe, expect, it } from 'vitest';
import {
  guessObjectCode,
  parseDepartments,
  parseFieldChange,
  parseIndustry,
  parsePriorities,
  parsePurchaseThreshold,
  parseScale,
} from './config.intent';

describe('WP-22 配置意图解析', () => {
  it('识别行业序号与关键词', () => {
    expect(parseIndustry('1')).toBe('manufacturing');
    expect(parseIndustry('我们做机械加工和装配')).toBe('manufacturing');
    expect(parseIndustry('2')).toBe('trading');
    expect(parseIndustry('综合企业')).toBe('general');
  });

  it('从一句话抽取规模与部门/车间', () => {
    expect(parseScale('大约 80 人，生产部、品质部、冲压车间')).toBe('80人');
    expect(parseDepartments('80人，生产部、品质部、冲压车间')).toEqual([
      '生产部',
      '品质部',
      '冲压车间',
    ]);
  });

  it('解析多选引导优先级', () => {
    expect(parsePriorities('1,2')).toEqual(['expense_purchase', 'production']);
    expect(parsePriorities('先管报销和制度问答')).toEqual(['expense_purchase', 'kb']);
  });

  it('提取采购总经理审批金额门槛', () => {
    expect(parsePurchaseThreshold('采购 5000 以下别给总经理批')).toBe(5000);
    expect(parsePurchaseThreshold('采购 2 万以内不要老板审批')).toBe(20000);
    expect(parsePurchaseThreshold('把报销单隐藏')).toBeNull();
  });

  it('解析字段隐藏/必填/改名并定位对象', () => {
    expect(parseFieldChange('把付款凭证号字段隐藏')).toMatchObject({
      action: 'hide',
      fieldName: '付款凭证号',
    });
    expect(parseFieldChange('把备注字段设为必填')).toMatchObject({
      action: 'required',
      fieldName: '备注',
    });
    expect(guessObjectCode('报销单的付款凭证号隐藏')).toBe('office_expense');
    expect(guessObjectCode('随便改一下', { type: 'object', code: 'office_purchase_req' })).toBe(
      'office_purchase_req',
    );
  });
});
