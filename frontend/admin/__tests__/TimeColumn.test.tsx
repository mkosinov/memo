import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TimeColumn } from '@/app/components/schedule/TimeColumn';

describe('TimeColumn', () => {
  it('labels the closing boundary without adding another grid slot', () => {
    const { container } = render(<TimeColumn gridStartMinutes={1200} gridEndMinutes={1260} />);
    expect(screen.getByText('20:00')).toBeInTheDocument();
    expect(screen.getByText('21:00')).toBeInTheDocument();
    expect(container.firstElementChild?.children).toHaveLength(3);
  });
});
