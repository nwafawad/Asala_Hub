import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { BulkUserImportModal } from '@/components/admin/BulkUserImportModal';
import { api } from '@/lib/api';
import { dictionary } from '@/lib/dictionary';

vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en }) }));
vi.mock('@/lib/api', () => ({ api: { post: vi.fn() }, extractErrorMessage: vi.fn() }));
vi.mock('@radix-ui/react-dialog', () => ({
  Root: 'div', Portal: 'div', Overlay: 'div', Content: 'div', Title: 'h2', Description: 'p',
}));

it('reuses a recovery key after a timeout and forgets it when a new import starts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const post = vi.mocked(api.post).mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({
    data: { total_rows: 0, success_count: 0, skipped_count: 0, created_users: [], errors: [] },
  });
  const success = vi.fn();
  let view!: ReactTestRenderer;
  try {
    await act(async () => {
      view = create(<BulkUserImportModal isOpen onClose={vi.fn()} onSuccess={success} />);
    });
    const select = () => act(async () => {
      const file = new File(['full_name,email'], 'roster.csv');
      view.root.findByType('input').props.onChange({ target: { files: [file] } });
    });
    const upload = () => act(async () => {
      const submit = view.root.findAllByType('button').find(button =>
        button.findAllByType('span').some(label => label.children.includes('Upload & Process CSV')));
      await submit!.props.onClick();
    });
    const key = (index: number) => (post.mock.calls[index][1] as FormData).get('recovery_key');
    await select();
    await upload();
    expect(success).not.toHaveBeenCalled();
    expect(view.root.findByProps({ role: 'alert' }).children).toContain(dictionary.en.admin.importUnconfirmed);
    await upload();
    expect(success).toHaveBeenCalledTimes(1);
    expect(key(0)).toMatch(/^[0-9a-f]{64}$/);
    expect(key(1)).toBe(key(0));
    expect(post.mock.calls[0][2]?.timeout).toBeGreaterThan(10_000);
    await act(async () => {
      const another = view.root.findAllByType('button').find(button =>
        button.children.includes('Import Another File'));
      another!.props.onClick();
    });
    await select();
    await upload();
    expect(key(2)).not.toBe(key(0));
  } finally {
    await act(async () => view?.unmount());
    vi.unstubAllGlobals();
  }
});
