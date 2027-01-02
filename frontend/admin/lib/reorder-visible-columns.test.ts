import { describe, expect, it } from 'vitest';
import { reorderVisibleColumns } from './reorder-visible-columns';

describe('reorderVisibleColumns', () => {
  it('leaves hidden slots in place and reorders only the visible subset', () => {
    expect(reorderVisibleColumns(['a', 'hidden-1', 'b', 'hidden-2', 'c'], ['a', 'b', 'c'], 'a', 'c'))
      .toEqual(['b', 'hidden-1', 'c', 'hidden-2', 'a']);
  });
  it('handles reverse direction and no-op', () => {
    expect(reorderVisibleColumns(['a', 'hidden', 'b'], ['a', 'b'], 'b', 'a')).toEqual(['b', 'hidden', 'a']);
    expect(reorderVisibleColumns(['a', 'hidden', 'b'], ['a', 'b'], 'a', 'a')).toEqual(['a', 'hidden', 'b']);
  });
});
