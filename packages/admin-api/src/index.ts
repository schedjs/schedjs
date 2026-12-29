export { createAdminApi } from './admin-api.js';
export type { AdminApi, AdminApiOptions, AdminAuthConfig, AdminAuthMode, ArtifactReader } from './admin-api.js';
// Shared access contract (task:5830): the local CLI (`sched users/keys/audit`)
// writes straight to Storage and must reuse the same hashing, validation,
// key-minting and wire views as the HTTP routes — never a second copy.
export { ApiKeySpecError, ROLE_KEY_DEFAULT_TTL_MS, mintApiKey, parseApiKeySpec } from './access/index.js';
export type { ApiKeySpec, ParseApiKeySpecOptions } from './access/index.js';
export { MIN_PASSWORD_LENGTH, auditDetail, createAuthService } from './access/index.js';
export type { AuditDetailInput, AuditKind, AuthService, AuthServiceOptions } from './access/index.js';
export { hashPassword, sha256Hex } from './access/index.js';
export {
  apiKeyView,
  deliveryDetailView,
  deliverySummaryView,
  eventView,
  subscriptionView,
  triggerApiKeyView,
  userView,
} from './views.js';
export { createTrustedProxyVerifier } from './access/index.js';
export type { TrustedProxyVerifier, TrustedProxyVerifierOptions } from './access/index.js';
