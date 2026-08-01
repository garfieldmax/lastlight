import { login, register } from '../net/client';
import type { AccountProfile } from '../net/protocol';

export function mountAuth(
  root: HTMLElement,
  joinToken: string | null,
  onAuthenticated: (profile: AccountProfile) => void,
): void {
  root.hidden = false;
  root.innerHTML = `
    <div class="account-card">
      <h1>Lastlight</h1>
      <p>${joinToken ? 'Sign in or make your invited account to join the game.' : 'Sign in to host a game.'}</p>
      <label><span>Username</span><input id="account-username" autocomplete="username" maxlength="24" /></label>
      <label><span>Password</span><input id="account-password" type="password" autocomplete="current-password" maxlength="128" /></label>
      <div class="account-actions">
        <button class="primary" data-account-action="login">Sign in</button>
        ${joinToken ? '<button class="ghost" data-account-action="register">Create invited account</button>' : ''}
      </div>
      <p class="form-error" role="alert"></p>
    </div>
  `;

  const username = root.querySelector<HTMLInputElement>('#account-username')!;
  const password = root.querySelector<HTMLInputElement>('#account-password')!;
  const error = root.querySelector<HTMLElement>('.form-error')!;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-account-action]')];

  const submit = async (action: 'login' | 'register'): Promise<void> => {
    error.textContent = '';
    for (const button of buttons) button.disabled = true;
    try {
      const profile =
        action === 'register' && joinToken
          ? await register(username.value.trim(), password.value, joinToken)
          : await login(username.value.trim(), password.value);
      root.hidden = true;
      root.innerHTML = '';
      onAuthenticated(profile);
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : 'Could not sign in.';
      for (const button of buttons) button.disabled = false;
    }
  };

  for (const button of buttons) {
    button.addEventListener('click', () => void submit(button.dataset.accountAction as 'login' | 'register'));
  }
  password.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void submit('login');
  });
  username.focus();
}
