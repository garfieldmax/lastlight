import type { LobbyMember } from '../net/protocol';

export interface LobbyView {
  update(hostId: string, localPlayerId: string, members: LobbyMember[], joinUrl: string): void;
  hide(): void;
  error(message: string): void;
}

export function mountLobby(root: HTMLElement, onStart: () => void): LobbyView {
  let errorMessage = '';
  return {
    update(hostId, localPlayerId, members, joinUrl): void {
      const canStart = members.every((member) => member.connected);
      const startLabel = members.length === 2 ? 'Start together' : 'Start solo';
      root.hidden = false;
      root.innerHTML = `
        <div class="lobby-card">
          <h1>Campfire lobby</h1>
          <p>Send this private link to your second player:</p>
          <div class="invite-row">
            <input id="invite-url" readonly />
            <button class="ghost" id="copy-invite">Copy</button>
          </div>
          <div class="lobby-members">
            ${members
              .map(
                (member) =>
                  `<div><span class="presence ${member.connected ? 'online' : ''}"></span>` +
                  `<b>${escapeHtml(member.appearance.name)}</b>` +
                  `<small>@${escapeHtml(member.username)}${member.id === hostId ? ' · host' : ''}</small></div>`,
              )
              .join('')}
            ${members.length < 2 ? '<div class="empty-seat">Waiting for player two…</div>' : ''}
          </div>
          ${
            localPlayerId === hostId
              ? `<button class="primary" id="start-shared-run" ${canStart ? '' : 'disabled'}>${startLabel}</button>`
              : '<p class="waiting-host">Waiting for the host to start…</p>'
          }
          <p class="form-error" role="alert">${escapeHtml(errorMessage)}</p>
        </div>
      `;
      const input = root.querySelector<HTMLInputElement>('#invite-url')!;
      input.value = joinUrl;
      root.querySelector<HTMLButtonElement>('#copy-invite')!.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(joinUrl);
        } catch {
          input.select();
          document.execCommand('copy');
        }
      });
      root.querySelector<HTMLButtonElement>('#start-shared-run')?.addEventListener('click', onStart);
    },
    hide(): void {
      root.hidden = true;
      root.innerHTML = '';
      errorMessage = '';
    },
    error(message: string): void {
      errorMessage = message;
      const error = root.querySelector<HTMLElement>('.form-error');
      if (error) error.textContent = message;
    },
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => {
    const encoded: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    };
    return encoded[character]!;
  });
}
