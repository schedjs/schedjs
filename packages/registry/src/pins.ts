/** Normative pin list — requirements:166 §8 (single source of truth for manifest validation). */
export const UI_SDK_VERSION = '0.1.0-beta.25';
export const UI_HEADLESS_VERSION = '1.0.1';
export const REGISTRY_VERSION = '1.0.1';
export const REGISTRY_BASE_URL = 'https://schedjs.github.io/schedjs/ui/r';
export const DOCS_BASE_URL = 'https://schedjs.github.io/schedjs/docs/ui';

export type Binding = 'react' | 'vue';
export const BINDINGS: readonly Binding[] = ['react', 'vue'];

export interface BindingPins {
  readonly dependencies: readonly string[];
  readonly peerDependencies: readonly string[];
}

export interface ItemPinEntry {
  readonly dependencies: Readonly<Record<Binding, readonly string[]>>;
}

export interface PinList {
  readonly uiSdk: string;
  readonly react: BindingPins;
  readonly vue: BindingPins;
  readonly items: Readonly<Record<string, ItemPinEntry>>;
}

const headless = `@schedjs/ui-headless@${UI_HEADLESS_VERSION}`;
const uiSdkCore = `@ui-sdk/core@${UI_SDK_VERSION}`;

export const PINS: PinList = {
  uiSdk: UI_SDK_VERSION,
  react: {
    dependencies: ['lucide-react@1.94.0', headless],
    peerDependencies: [uiSdkCore, `@ui-sdk/react@${UI_SDK_VERSION}`],
  },
  vue: {
    dependencies: ['@lucide/vue@1.94.0', headless],
    peerDependencies: [uiSdkCore, `@ui-sdk/vue@${UI_SDK_VERSION}`],
  },
  // Every registry item has an entry here; item-specific pins are normative (§8).
  // Note: react/vue pins can differ (e.g. run-log virtual 3.15.3 vs 3.14.3) — never assume symmetry.
  items: {
    'cron-field': { dependencies: { react: ['cron-parser@5.10.0'], vue: ['cron-parser@5.10.0'] } },
    'run-status': { dependencies: { react: [], vue: [] } },
    'upcoming-runs': { dependencies: { react: ['cron-parser@5.10.0'], vue: ['cron-parser@5.10.0'] } },
    'data-table': {
      dependencies: { react: ['@tanstack/react-table@9.0.0'], vue: ['@tanstack/vue-table@9.0.0'] },
    },
    'run-log': {
      dependencies: { react: ['@tanstack/react-virtual@3.15.3'], vue: ['@tanstack/vue-virtual@3.14.3'] },
    },
    'queue-health': { dependencies: { react: [], vue: [] } },
    'runs-block': {
      dependencies: { react: ['@tanstack/react-table@9.0.0'], vue: ['@tanstack/vue-table@9.0.0'] },
    },
    'schedule-form': { dependencies: { react: ['cron-parser@5.10.0'], vue: ['cron-parser@5.10.0'] } },
    'webhook-deliveries': { dependencies: { react: [], vue: [] } },
    'outbound-subscriptions': { dependencies: { react: [], vue: [] } },
    'outbound-deliveries': { dependencies: { react: [], vue: [] } },
    'tokens-list': { dependencies: { react: [], vue: [] } },
    'badge': { dependencies: { react: [], vue: [] } },
    'button': { dependencies: { react: [], vue: [] } },
    'card': { dependencies: { react: [], vue: [] } },
    'field': { dependencies: { react: [], vue: [] } },
    'input': { dependencies: { react: [], vue: [] } },
    'segmented-control': { dependencies: { react: [], vue: [] } },
    'select': { dependencies: { react: [], vue: [] } },
    'separator': { dependencies: { react: [], vue: [] } },
    'sidebar': { dependencies: { react: [], vue: [] } },
    'tooltip': { dependencies: { react: [], vue: [] } },
    'alert': { dependencies: { react: [], vue: [] } },
    'create-dialog': { dependencies: { react: [], vue: [] } },
    'date-picker': { dependencies: { react: [], vue: [] } },
    'time-input': { dependencies: { react: [], vue: [] } },
  },
};
