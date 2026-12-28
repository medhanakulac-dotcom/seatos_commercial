import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import PlaybookShell from './PlaybookShell.jsx';

const noop = () => {};
const show = () =>
  render(
    <PlaybookShell userEmail="a@example.com" isAdmin={false} activeTool={null} onOpenTool={noop} onCloseTool={noop} onSignOut={noop} renderTool={noop} />,
  );
const heading = () => screen.getByRole('button', { name: 'Playbook' });
const item = (name: string) => screen.queryByRole('button', { name });

describe('Playbook sidebar group', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('folds and unfolds from its heading, leaving the other groups alone', async () => {
    show();
    expect(item('CS Toolkit')).toBeInTheDocument();
    await userEvent.click(heading());
    expect(heading()).toHaveAttribute('aria-expanded', 'false');
    expect(item('CS Toolkit')).toBeNull();
    expect(item('Deal Calculator')).toBeInTheDocument();
    await userEvent.click(heading());
    expect(item('CS Toolkit')).toBeInTheDocument();
  });

  it('stays folded on the next visit', async () => {
    const { unmount } = show();
    await userEvent.click(heading());
    unmount();
    show();
    expect(item('CS Toolkit')).toBeNull();
  });

  it('opens unfolded when the saved value is unreadable', () => {
    localStorage.setItem('pf-folded-groups', '{oops');
    show();
    expect(item('CS Toolkit')).toBeInTheDocument();
  });
});
