/**
 * Crypto, Hashing & RBAC Permission Matrix for TeamFlow B2B SaaS
 */

export type RoleType = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export type PermissionType =
  | 'organization:read'
  | 'organization:update'
  | 'member:invite'
  | 'member:remove'
  | 'project:create'
  | 'project:read'
  | 'project:update'
  | 'project:delete'
  | 'task:create'
  | 'task:read'
  | 'task:update'
  | 'task:delete'
  | 'api_key:create'
  | 'api_key:read'
  | 'api_key:revoke'
  | 'webhook:create'
  | 'webhook:delete'
  | 'audit:read'
  | 'usage:read';

export const ROLE_PERMISSIONS: Record<RoleType, PermissionType[]> = {
  OWNER: [
    'organization:read',
    'organization:update',
    'member:invite',
    'member:remove',
    'project:create',
    'project:read',
    'project:update',
    'project:delete',
    'task:create',
    'task:read',
    'task:update',
    'task:delete',
    'api_key:create',
    'api_key:read',
    'api_key:revoke',
    'webhook:create',
    'webhook:delete',
    'audit:read',
    'usage:read',
  ],
  ADMIN: [
    'organization:read',
    'organization:update',
    'member:invite',
    'member:remove',
    'project:create',
    'project:read',
    'project:update',
    'project:delete',
    'task:create',
    'task:read',
    'task:update',
    'task:delete',
    'api_key:create',
    'api_key:read',
    'api_key:revoke',
    'webhook:create',
    'webhook:delete',
    'audit:read',
    'usage:read',
  ],
  MEMBER: [
    'organization:read',
    'project:create',
    'project:read',
    'project:update',
    'task:create',
    'task:read',
    'task:update',
    'api_key:read',
    'usage:read',
  ],
  VIEWER: [
    'organization:read',
    'project:read',
    'task:read',
  ],
};

export function hasPermission(role: RoleType | undefined, permission: PermissionType): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const key = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const sigArray = Array.from(new Uint8Array(signatureBuffer));
  return sigArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateSecureToken(prefix: string, byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}${hex}`;
}

export function generateSafeId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

export function sanitizeSlug(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || 'org-workspace';
}
