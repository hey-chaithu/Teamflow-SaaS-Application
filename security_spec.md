# TeamFlow Zero-Trust Firestore Security Specification

## 1. Data Invariants

1. **Master Gate Tenant Isolation Invariant**: Every sub-collection under `/organizations/{orgId}` (`members`, `projects`, `tasks`, `apiKeys`, `webhooks`, `webhookDeliveries`, `usageRecords`, `auditLogs`) requires the caller to be a verified current member of `/organizations/{orgId}/members/$(request.auth.uid)` (or a bootstrapped platform admin).
2. **RBAC Role Hierarchy Invariant**:
   - `OWNER` and `ADMIN`: Full administrative access (`organization:update`, `member:invite`, `member:remove`, `project:delete`, `api_key:create`, `api_key:revoke`, `webhook:create`, `webhook:delete`, `audit:read`).
   - `MEMBER`: Can create and update projects and tasks (`project:create`, `project:update`, `task:create`, `task:update`, `usage:read`).
   - `VIEWER`: Read-only access (`organization:read`, `project:read`, `task:read`).
3. **Immutable Audit & Telemetry Invariant**: `auditLogs` and `usageRecords` cannot be updated or deleted once created.
4. **Strict Schema & Volumetric Invariant**: Every string field enforces strict `.size()` bounds matching `firebase-blueprint.json`, and every `create` and `update` enforces `hasAll` and `hasOnly` key allowlists.
5. **Temporal Integrity Invariant**: `createdAt` must equal `request.time` on creation and remain immutable on update; `updatedAt` must equal `request.time` on update.

## 2. The "Dirty Dozen" Payloads

1. **Shadow Field Injection on Organization Create**: Rejected by `hasOnly`.
2. **Identity Spoofing on Organization Create**: Rejected by `data.ownerId == request.auth.uid`.
3. **Cross-Tenant Project Read/List**: Rejected by `isOrgMember(orgId)`.
4. **Privilege Escalation by Viewer Creating Project**: Rejected by `hasOrgRole(orgId, ['OWNER', 'ADMIN', 'MEMBER'])`.
5. **Self-Assigned Admin Role on Member Update**: Rejected by `hasOrgRole(orgId, ['OWNER', 'ADMIN'])`.
6. **Orphaned Task Creation without Valid Project**: Rejected by `exists(/databases/$(database)/documents/organizations/$(orgId)/projects/$(incoming().projectId))`.
7. **Denial of Wallet 1MB String in Task Title**: Rejected by `data.title.size() <= 200`.
8. **ID Poisoning Attack**: Rejected by `isValidId(projectId)`.
9. **Client Timestamp Forgery**: Rejected by `incoming().createdAt == request.time`.
10. **Immutable Owner Mutation on Update**: Rejected by `incoming().ownerId == existing().ownerId`.
11. **Terminal State Violation on Revoked API Key**: Rejected by `existing().status == 'ACTIVE' && incoming().status == 'REVOKED'`.
12. **Audit Log Tampering (Delete/Update)**: Rejected by `allow update, delete: if false;`.
