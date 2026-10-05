/**
 * Phase 0 & Phase 5: Hardened Firestore Security Rules Test Suite
 * Verifies all "Dirty Dozen" adversarial payloads and RBAC/Tenant Isolation invariants.
 */

export interface SecurityTestCase {
  id: string;
  name: string;
  category: 'IDENTITY_SPOOFING' | 'SHADOW_UPDATE' | 'TENANT_ISOLATION' | 'RBAC_ESCALATION' | 'VALUE_POISONING' | 'TEMPORAL_INTEGRITY' | 'TERMINAL_LOCK';
  collectionPath: string;
  operation: 'create' | 'update' | 'delete' | 'get' | 'list';
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED' | 'ALLOWED';
  enforcedByRule: string;
}

export const DIRTY_DOZEN_SECURITY_TESTS: SecurityTestCase[] = [
  {
    id: 'DD-01',
    name: 'Shadow Field Injection on Organization Create',
    category: 'SHADOW_UPDATE',
    collectionPath: '/organizations/org_acme',
    operation: 'create',
    payload: { name: 'Acme', slug: 'acme', ownerId: 'user_1', isSuperTenant: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "data.keys().hasOnly(['name', 'slug', 'ownerId', 'createdAt', 'updatedAt'])"
  },
  {
    id: 'DD-02',
    name: 'Identity Spoofing on Organization Owner',
    category: 'IDENTITY_SPOOFING',
    collectionPath: '/organizations/org_acme',
    operation: 'create',
    payload: { name: 'Acme', slug: 'acme', ownerId: 'victim_uid' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'incoming().ownerId == request.auth.uid'
  },
  {
    id: 'DD-03',
    name: 'Cross-Tenant Project Read Access (Org A -> Org B)',
    category: 'TENANT_ISOLATION',
    collectionPath: '/organizations/org_beta/projects/proj_secret',
    operation: 'get',
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isOrgMember(orgId) // Master Gate checks /organizations/org_beta/members/$(request.auth.uid)'
  },
  {
    id: 'DD-04',
    name: 'Viewer Role Attempting Project Creation',
    category: 'RBAC_ESCALATION',
    collectionPath: '/organizations/org_acme/projects/proj_new',
    operation: 'create',
    payload: { orgId: 'org_acme', name: 'Unauthorized Project', description: '' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "hasOrgRole(orgId, ['OWNER', 'ADMIN', 'MEMBER'])"
  },
  {
    id: 'DD-05',
    name: 'Member Self-Assigning OWNER Role',
    category: 'RBAC_ESCALATION',
    collectionPath: '/organizations/org_acme/members/member_uid',
    operation: 'update',
    payload: { role: 'OWNER' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "hasOrgRole(orgId, ['OWNER', 'ADMIN'])"
  },
  {
    id: 'DD-06',
    name: 'Orphaned Task Creation for Non-Existent Project',
    category: 'VALUE_POISONING',
    collectionPath: '/organizations/org_acme/tasks/task_orphan',
    operation: 'create',
    payload: { orgId: 'org_acme', projectId: 'ghost_project_999', title: 'Orphan Task' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'exists(/databases/$(database)/documents/organizations/$(orgId)/projects/$(incoming().projectId))'
  },
  {
    id: 'DD-07',
    name: 'Denial-of-Wallet 1MB String in Task Title',
    category: 'VALUE_POISONING',
    collectionPath: '/organizations/org_acme/tasks/task_huge',
    operation: 'create',
    payload: { orgId: 'org_acme', projectId: 'proj_1', title: 'A'.repeat(50000) },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'data.title is string && data.title.size() >= 1 && data.title.size() <= 200'
  },
  {
    id: 'DD-08',
    name: 'ID Poisoning via Special Characters in Document ID',
    category: 'VALUE_POISONING',
    collectionPath: '/organizations/org_acme/projects/proj$bad!id',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "isValidId(projectId) // matches('^[a-zA-Z0-9_\\\\-]+$')"
  },
  {
    id: 'DD-09',
    name: 'Client Timestamp Forgery (Backdating Audit Log)',
    category: 'TEMPORAL_INTEGRITY',
    collectionPath: '/organizations/org_acme/auditLogs/log_1',
    operation: 'create',
    payload: { createdAt: '1999-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'incoming().createdAt == request.time'
  },
  {
    id: 'DD-10',
    name: 'Mutating Immutable Organization Owner on Update',
    category: 'IDENTITY_SPOOFING',
    collectionPath: '/organizations/org_acme',
    operation: 'update',
    payload: { ownerId: 'attacker_uid' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'incoming().ownerId == existing().ownerId'
  },
  {
    id: 'DD-11',
    name: 'Re-activating a Revoked API Key (Terminal State Violation)',
    category: 'TERMINAL_LOCK',
    collectionPath: '/organizations/org_acme/apiKeys/key_1',
    operation: 'update',
    payload: { status: 'ACTIVE' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: "existing().status == 'ACTIVE' && incoming().status == 'REVOKED'"
  },
  {
    id: 'DD-12',
    name: 'Deleting or Tampering with Security Audit Logs',
    category: 'TERMINAL_LOCK',
    collectionPath: '/organizations/org_acme/auditLogs/log_1',
    operation: 'delete',
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'allow update, delete: if false;'
  }
];
