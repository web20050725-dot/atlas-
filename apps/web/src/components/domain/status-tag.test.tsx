import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusTag } from './status-tag';

describe('StatusTag', () => {
  it('按状态映射展示中文标签', () => {
    render(<StatusTag status="PENDING" />);
    expect(screen.getByText('待处理')).toBeInTheDocument();
  });

  it('未知状态降级为原值', () => {
    render(<StatusTag status="UNKNOWN_STATUS" />);
    expect(screen.getByText('UNKNOWN_STATUS')).toBeInTheDocument();
  });
});
