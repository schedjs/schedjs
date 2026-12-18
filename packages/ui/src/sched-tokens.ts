import { LitElement, html } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { apiGet, apiPost } from './api.js';
import { shared } from './styles.js';

const fmt = (d: string | null | undefined): string => (d ? new Date(d).toLocaleString() : '—');

export interface TokenRow {
  id: string;
  taskName: string;
  label: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/**
 * `<sched-tokens base="/api" token="…">` — trigger-token management: list,
 * create (plaintext shown exactly once, never returned again) and revoke.
 */
export class SchedTokens extends LitElement {
  static styles = [shared];

  static properties = {
    base: { type: String },
    token: { type: String },
    refreshMs: { type: Number, attribute: 'refresh-ms' },
    tokens: { attribute: false },
    taskName: { attribute: false },
    label: { attribute: false },
    createdPlaintext: { attribute: false },
    createError: { attribute: false },
    error: { type: String },
  };

  declare base: string;
  declare token: string | undefined;
  declare refreshMs: number;
  declare tokens: TokenRow[];
  declare taskName: string;
  declare label: string;
  declare createdPlaintext: string | null;
  declare createError: string;
  declare error: string;

  private timer: ReturnType<typeof setInterval> | null = null;
  private loadSeq = 0;

  constructor() {
    super();
    this.base = '/api';
    this.token = undefined;
    this.refreshMs = 5000;
    this.tokens = [];
    this.taskName = '';
    this.label = '';
    this.createdPlaintext = null;
    this.createError = '';
    this.error = '';
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    if (this.refreshMs > 0 && !this.timer) this.timer = setInterval(() => void this.load(), this.refreshMs);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.createdPlaintext = null;
  }

  async load(): Promise<void> {
    const seq = (this.loadSeq = (this.loadSeq ?? 0) + 1);
    try {
      const body = (await apiGet(this.base, '/tokens?limit=100', this.token)) as { tokens: TokenRow[] };
      if (seq !== this.loadSeq) return; // stale response
      this.tokens = body.tokens ?? [];
      this.error = '';
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  async create(): Promise<void> {
    if (this.taskName.trim() === '' || this.label.trim() === '') {
      this.createError = 'taskName and label are required';
      return;
    }
    try {
      const body = (await apiPost(this.base, '/tokens', this.token, {
        taskName: this.taskName.trim(),
        label: this.label.trim(),
      })) as { plaintext: string };
      this.createdPlaintext = body.plaintext;
      this.createError = '';
      this.taskName = '';
      this.label = '';
      await this.load();
    } catch (e) {
      this.createError = e instanceof Error ? e.message : String(e);
    }
  }

  async revoke(id: string): Promise<void> {
    try {
      await apiPost(this.base, `/tokens/${encodeURIComponent(id)}/revoke`, this.token, {});
      this.createdPlaintext = null; // a managed secret should not linger after a revoke
      await this.load();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  private stateOf(t: TokenRow): { label: string; cls: string } {
    if (t.revokedAt) return { label: 'revoked', cls: 'disabled' };
    if (t.expiresAt && new Date(t.expiresAt).getTime() <= Date.now()) return { label: 'expired', cls: 'paused' };
    return { label: 'active', cls: 'active' };
  }

  render() {
    const tokens = this.tokens ?? [];
    return html`
      <div class="head">
        <span class="title">Tokens</span>
        <span class="spacer"></span>
        <button class="btn" @click=${() => void this.load()}>refresh</button>
      </div>
      ${this.error ? html`<div class="err">${this.error}</div>` : ''}
      <div class="panel token-form">
        <div class="row">
          <label>task
            <input class="token-task" .value=${this.taskName} @input=${(e: Event) => (this.taskName = (e.target as HTMLInputElement).value)} />
          </label>
          <label>label
            <input class="token-label" .value=${this.label} @input=${(e: Event) => (this.label = (e.target as HTMLInputElement).value)} />
          </label>
          <button class="btn primary token-create" @click=${() => void this.create()}>create token</button>
        </div>
        ${this.createError ? html`<div class="err">${this.createError}</div>` : ''}
        ${this.createdPlaintext
          ? html`<div class="panel token-plaintext">
              new token (shown once, copy it now): <code>${this.createdPlaintext}</code>
            </div>`
          : ''}
      </div>
      ${tokens.length === 0
        ? html`<div class="empty">no tokens</div>`
        : html`<div class="table-scroll"><table class="tokens-table">
            <thead>
              <tr><th>id</th><th>task</th><th>label</th><th>state</th><th>created</th><th>expires</th><th>last used</th><th>actions</th></tr>
            </thead>
            <tbody>
              ${repeat(tokens, (t) => t.id, (t) => {
                const st = this.stateOf(t);
                return html`<tr>
                  <td><span title=${t.id}>${t.id.slice(0, 8)}</span></td>
                  <td>${t.taskName}</td>
                  <td>${t.label}</td>
                  <td><span class="st ${st.cls}">${st.label}</span></td>
                  <td>${fmt(t.createdAt)}</td>
                  <td>${fmt(t.expiresAt)}</td>
                  <td>${fmt(t.lastUsedAt)}</td>
                  <td class="actions">
                    ${t.revokedAt
                      ? html`<span class="muted">—</span>`
                      : html`<button class="btn mini danger token-revoke" @click=${() => void this.revoke(t.id)}>revoke</button>`}
                  </td>
                </tr>`;
              })}
            </tbody>
          </table></div>`}
    `;
  }
}
