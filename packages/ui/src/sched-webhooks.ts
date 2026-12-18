import { LitElement, css, html } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { apiGet, apiPost } from './api.js';
import { shared } from './styles.js';

const fmt = (d: string | null | undefined): string => (d ? new Date(d).toLocaleString() : '—');

export interface WebhookRow {
  id: string;
  taskName: string;
  provider: string;
  paused: boolean;
  disabled: boolean;
  disabledBy?: string | null;
  fileManaged: boolean;
  hasSecret: boolean;
  priority: number;
  dedupKey: string | null;
  previousSecretExpiresAt: string | null;
  filter: unknown;
  template: unknown;
}

export interface DeliveryRow {
  id: string;
  webhookId: string;
  deliveryId: string;
  receivedAt: string;
  status: string;
  reason: string | null;
  reasonCode: string | null;
  payloadDigest: string;
  payloadSize: number;
  scheduleId: string | null;
  runIds?: string[];
}

/** `/deliveries` query for the journal: webhookId + status filters, newest first. */
export function deliveriesQuery(state: {
  limit?: number;
  webhookId?: string | undefined;
  status?: string | undefined;
}): string {
  const params = new URLSearchParams({ limit: String(state.limit ?? 50) });
  if (state.webhookId) params.set('webhookId', state.webhookId);
  if (state.status) params.set('status', state.status);
  return `/deliveries?${params.toString()}`;
}

/**
 * `<sched-webhooks base="/api" token="…">` — incoming webhook list with state
 * badges (active/paused/disabled, hasSecret), pause/resume/disable/enable,
 * secret rotation (runtime webhooks only) and the delivery journal: verdict,
 * reason/reasonCode, payload digest and run links (runIds projection from
 * listRuns({scheduleId}) computed by the admin API — never stored).
 */
export class SchedWebhooks extends LitElement {
  static styles = [
    shared,
    css`
      .wh-id { cursor: pointer; color: var(--sched-run); }
      .badge { display: inline-block; padding: 1px 8px; border-radius: 99px; font-size: 11px; white-space: nowrap; }
      .badge.active { background: #12271a; color: var(--sched-ok); }
      .badge.paused { background: #33270f; color: var(--sched-warn); }
      .badge.disabled { background: #3a0f13; color: var(--sched-bad); }
      .badge.file { background: #1c2130; color: #a5b4fc; }
      .badge.scheduled { background: #0f2438; color: var(--sched-run); }
      .badge.dispatched { background: #12271a; color: var(--sched-ok); }
      .badge.filtered { background: #26262b; color: var(--sched-muted); }
      .badge.rejected, .badge.failed { background: #2c1214; color: var(--sched-bad); }
      .badge.skipped { background: #33270f; color: var(--sched-warn); }
      .digest { color: var(--sched-muted); font-size: 11px; }
      a.run-link { color: var(--sched-run); text-decoration: none; }
      a.run-link:hover { text-decoration: underline; }
      .sub { margin-top: 18px; }
    `,
  ];

  static properties = {
    base: { type: String },
    token: { type: String },
    refreshMs: { type: Number, attribute: 'refresh-ms' },
    limit: { type: Number },
    webhooks: { attribute: false },
    deliveries: { attribute: false },
    selectedWebhookId: { attribute: false },
    statusFilter: { attribute: false },
    rotateId: { attribute: false },
    rotateSecret: { attribute: false },
    rotateError: { attribute: false },
    error: { type: String },
  };

  declare base: string;
  declare token: string | undefined;
  declare refreshMs: number;
  declare limit: number;
  declare webhooks: WebhookRow[];
  declare deliveries: DeliveryRow[];
  declare selectedWebhookId: string | undefined;
  declare statusFilter: string | undefined;
  declare rotateId: string | null;
  declare rotateSecret: string;
  declare rotateError: string;
  declare error: string;

  private timer: ReturnType<typeof setInterval> | null = null;
  private webhooksSeq = 0;
  private deliveriesSeq = 0;

  constructor() {
    super();
    this.base = '/api';
    this.token = undefined;
    this.refreshMs = 5000;
    this.limit = 100;
    this.webhooks = [];
    this.deliveries = [];
    this.selectedWebhookId = undefined;
    this.statusFilter = undefined;
    this.rotateId = null;
    this.rotateSecret = '';
    this.rotateError = '';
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
    // never keep a rotated-in secret in a detached element
    this.rotateId = null;
    this.rotateSecret = '';
    this.rotateError = '';
  }

  async load(): Promise<void> {
    const seq = (this.webhooksSeq = (this.webhooksSeq ?? 0) + 1);
    try {
      const body = (await apiGet(this.base, `/webhooks?limit=${this.limit}`, this.token)) as { webhooks: WebhookRow[] };
      if (seq !== this.webhooksSeq) return; // stale response (newer load/filter won)
      this.webhooks = body.webhooks ?? [];
      this.error = '';
    } catch (e) {
      if (seq !== this.webhooksSeq) return;
      this.error = e instanceof Error ? e.message : String(e);
    }
    // always refresh the journal too — a /webhooks failure must not freeze it
    await this.loadDeliveries();
  }

  async loadDeliveries(): Promise<void> {
    const seq = (this.deliveriesSeq = (this.deliveriesSeq ?? 0) + 1);
    try {
      const path = deliveriesQuery({
        limit: 50,
        webhookId: this.selectedWebhookId,
        status: this.statusFilter,
      });
      const body = (await apiGet(this.base, path, this.token)) as { deliveries: DeliveryRow[] };
      if (seq !== this.deliveriesSeq) return; // a filter change superseded this request
      this.deliveries = body.deliveries ?? [];
    } catch (e) {
      if (seq !== this.deliveriesSeq) return;
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  async selectWebhook(id: string): Promise<void> {
    this.selectedWebhookId = this.selectedWebhookId === id ? undefined : id;
    await this.loadDeliveries();
  }

  async setStatusFilter(value: string): Promise<void> {
    this.statusFilter = value === '' ? undefined : value;
    await this.loadDeliveries();
  }

  async act(id: string, action: 'pause' | 'resume' | 'disable' | 'enable'): Promise<void> {
    try {
      await apiPost(this.base, `/webhooks/${encodeURIComponent(id)}/${action}`, this.token, {});
      await this.load();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  startRotate(id: string): void {
    this.rotateId = id;
    this.rotateSecret = '';
    this.rotateError = '';
  }

  cancelRotate(): void {
    this.rotateId = null;
    this.rotateSecret = '';
    this.rotateError = '';
  }

  async submitRotate(): Promise<void> {
    if (!this.rotateId) return;
    if (this.rotateSecret.trim() === '') {
      this.rotateError = 'secret must be non-empty';
      return;
    }
    try {
      await apiPost(this.base, `/webhooks/${encodeURIComponent(this.rotateId)}/rotate`, this.token, {
        secret: this.rotateSecret,
      });
      this.cancelRotate();
      await this.load();
    } catch (e) {
      this.rotateError = e instanceof Error ? e.message : String(e);
    }
  }

  private stateBadge(w: WebhookRow) {
    if (w.disabled) {
      return html`<span class="badge disabled" title="disabled (${w.disabledBy ?? 'unknown'})">⛔ disabled</span>`;
    }
    if (w.paused) return html`<span class="badge paused">🔴 paused</span>`;
    return html`<span class="badge active">▶ active</span>`;
  }

  private runLinks(d: DeliveryRow) {
    const ids = d.runIds ?? [];
    if (ids.length === 0) return html`<span class="muted">—</span>`;
    // Run ids are shown as copyable text: the standalone dashboard has no
    // run-detail route, so a `#run=` anchor was a dead link. Hosts that want
    // deep links read the same runIds from GET /deliveries.
    return html`${ids.map(
      (id, i) => html`${i > 0 ? ' ' : ''}<code class="run-id" title="run ${id}">${id.slice(0, 8)}</code>`,
    )}`;
  }

  render() {
    const webhooks = this.webhooks ?? [];
    const deliveries = this.deliveries ?? [];
    return html`
      <div class="head">
        <span class="title">Webhooks</span>
        <span class="spacer"></span>
        <button class="btn" @click=${() => void this.load()}>refresh</button>
      </div>
      ${this.error ? html`<div class="err">${this.error}</div>` : ''}
      ${this.rotateId
        ? html`<div class="panel rotate-panel">
            <div class="row">
              <label>rotate secret for <code>${this.rotateId}</code>
                <input
                  class="rotate-input"
                  type="password"
                  .value=${this.rotateSecret}
                  @input=${(e: Event) => (this.rotateSecret = (e.target as HTMLInputElement).value)}
                />
              </label>
              <button class="btn primary rotate-confirm" @click=${() => void this.submitRotate()}>rotate</button>
              <button class="btn" @click=${() => this.cancelRotate()}>cancel</button>
            </div>
            ${this.rotateError ? html`<div class="err">${this.rotateError}</div>` : ''}
          </div>`
        : ''}
      ${webhooks.length === 0
        ? html`<div class="empty">no webhooks</div>`
        : html`<div class="table-scroll"><table class="webhooks-table">
            <thead>
              <tr>
                <th>id</th><th>task</th><th>provider</th><th>state</th><th>secret</th><th>priority</th><th>actions</th>
              </tr>
            </thead>
            <tbody>
              ${repeat(
                webhooks,
                (w) => w.id,
                (w) => html`<tr>
                  <td>
                    <span class="wh-id" @click=${() => void this.selectWebhook(w.id)} title="filter deliveries">${w.id}</span>
                    ${w.fileManaged ? html` <span class="badge file" title="managed by tasks.json">file</span>` : ''}
                  </td>
                  <td>${w.taskName}</td>
                  <td>${w.provider}</td>
                  <td>${this.stateBadge(w)}</td>
                  <td>
                    ${w.hasSecret ? html`<span class="st active">secret ✓</span>` : html`<span class="muted">no secret</span>`}
                    ${w.previousSecretExpiresAt
                      ? html`<div class="digest" title="previous secret stops working at ${w.previousSecretExpiresAt}">old until ${fmt(w.previousSecretExpiresAt)}</div>`
                      : ''}
                  </td>
                  <td>${w.priority ?? 0}</td>
                  <td class="actions">
                    <span class="row">
                      ${w.paused
                        ? html`<button class="btn mini resume-btn" @click=${() => void this.act(w.id, 'resume')}>resume</button>`
                        : html`<button class="btn mini pause-btn" @click=${() => void this.act(w.id, 'pause')}>pause</button>`}
                      ${w.disabled
                        ? w.fileManaged
                          ? html`<span class="muted" title="managed by tasks.json">in file</span>`
                          : html`<button class="btn mini enable-btn" @click=${() => void this.act(w.id, 'enable')}>enable</button>`
                        : html`<button class="btn mini danger disable-btn" @click=${() => void this.act(w.id, 'disable')}>disable</button>`}
                      ${w.fileManaged
                        ? ''
                        : html`<button class="btn mini rotate-btn" @click=${() => this.startRotate(w.id)}>rotate</button>`}
                    </span>
                  </td>
                </tr>`,
              )}
            </tbody>
          </table></div>`}

      <div class="sub">
        <div class="head">
          <span class="title">Deliveries${this.selectedWebhookId ? ` — ${this.selectedWebhookId}` : ''}</span>
          ${this.selectedWebhookId
            ? html`<button class="btn mini clear-wh" @click=${() => void this.selectWebhook(this.selectedWebhookId!)}>clear</button>`
            : ''}
          <span class="spacer"></span>
          <select class="status-filter" @change=${(e: Event) => void this.setStatusFilter((e.target as HTMLSelectElement).value)}>
            ${['', 'scheduled', 'dispatched', 'filtered', 'rejected', 'skipped', 'failed'].map(
              (s) => html`<option value=${s} ?selected=${(this.statusFilter ?? '') === s}>${s || 'all statuses'}</option>`,
            )}
          </select>
        </div>
        ${deliveries.length === 0
          ? html`<div class="empty">no deliveries</div>`
          : html`<div class="table-scroll"><table class="deliveries-table">
              <thead>
                <tr><th>received</th><th>delivery</th><th>verdict</th><th>reason</th><th>digest</th><th>runs</th></tr>
              </thead>
              <tbody>
                ${repeat(
                  deliveries,
                  (d) => d.id,
                  (d) => html`<tr>
                    <td>${fmt(d.receivedAt)}</td>
                    <td><span title="${d.webhookId}:${d.deliveryId}">${d.deliveryId.length > 24 ? `${d.deliveryId.slice(0, 24)}…` : d.deliveryId}</span></td>
                    <td><span class="badge ${d.status}">${d.status}</span></td>
                    <td>${d.reason ? html`${d.reason}${d.reasonCode ? html` <span class="digest">(${d.reasonCode})</span>` : ''}` : d.reasonCode ?? '—'}</td>
                    <td><span class="digest" title="${d.payloadDigest}">${d.payloadDigest.length > 24 ? `${d.payloadDigest.slice(0, 24)}…` : d.payloadDigest}</span> <span class="digest">${d.payloadSize}B</span></td>
                    <td>${this.runLinks(d)}</td>
                  </tr>`,
                )}
              </tbody>
            </table></div>`}
      </div>
    `;
  }
}
