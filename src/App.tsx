import React, { useState, useEffect, useMemo } from 'react';
import {
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  writeBatch,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  RoleType,
  PermissionType,
  ROLE_PERMISSIONS,
  hasPermission,
  sha256Hex,
  hmacSha256Hex,
  generateSecureToken,
  generateSafeId,
  sanitizeSlug,
} from './lib/cryptoAndRbac';
import { BACKEND_REFERENCE_FILES } from './lib/backendReferenceCode';
import { DIRTY_DOZEN_SECURITY_TESTS } from '../firestore.rules.test.ts';
import {
  Building2,
  FolderKanban,
  CheckSquare,
  Users,
  Key,
  Activity,
  Webhook as WebhookIcon,
  ShieldAlert,
  Server,
  Plus,
  Trash2,
  RefreshCw,
  Copy,
  Check,
  LogOut,
  Play,
  Terminal,
  Lock,
  ChevronRight,
  ChevronLeft,
  AlertTriangle,
  Search,
} from 'lucide-react';

interface Organization {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface OrganizationMember {
  id: string;
  orgId: string;
  userId: string;
  email: string;
  role: RoleType;
  invitedBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface Project {
  id: string;
  orgId: string;
  name: string;
  description: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface TaskItem {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  description: string;
  status: 'TODO' | 'IN_PROGRESS' | 'DONE';
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  assignedTo: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface ApiKeyItem {
  id: string;
  orgId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  status: 'ACTIVE' | 'REVOKED';
  createdBy: string;
  expiresAt: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface WebhookItem {
  id: string;
  orgId: string;
  url: string;
  events: string[];
  secretPrefix: string;
  secretHash: string;
  active: boolean;
  createdBy: string;
  createdAt?: Timestamp;
}

interface WebhookDeliveryItem {
  id: string;
  orgId: string;
  webhookId: string;
  eventId: string;
  eventType: string;
  attemptCount: number;
  status: 'PENDING' | 'DELIVERED' | 'FAILED_RETRYING' | 'DEAD_LETTER';
  responseStatus: number;
  signatureHeader: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

interface UsageRecordItem {
  id: string;
  orgId: string;
  apiKeyPrefix: string;
  endpoint: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  statusCode: number;
  responseTimeMs: number;
  createdBy: string;
  createdAt?: Timestamp;
}

interface AuditLogItem {
  id: string;
  orgId: string;
  userId: string;
  userEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress: string;
  requestId: string;
  createdAt?: Timestamp;
}

type NavTab =
  | 'dashboard'
  | 'organizations'
  | 'projects'
  | 'tasks'
  | 'members'
  | 'api-keys'
  | 'usage'
  | 'webhooks'
  | 'audit-logs'
  | 'architecture';

const AVAILABLE_WEBHOOK_EVENTS = [
  'project.created',
  'project.updated',
  'project.deleted',
  'task.created',
  'task.updated',
  'task.completed',
  'member.invited',
  'member.removed',
];

function formatTimestamp(ts?: Timestamp): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return ts.toDate().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');

  // Tenant & Data State
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('');
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>([]);
  const [usageRecords, setUsageRecords] = useState<UsageRecordItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);

  // Role Override Simulator for testing RBAC on the current tenant
  const [simulatedRoleOverride, setSimulatedRoleOverride] = useState<RoleType | null>(null);

  // Forms & Interactive States
  const [newOrgName, setNewOrgName] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectDesc, setNewProjectDesc] = useState('');
  const [selectedProjectIdFilter, setSelectedProjectIdFilter] = useState<string>('ALL');

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskProjectId, setNewTaskProjectId] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('MEDIUM');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<RoleType>('MEMBER');

  const [newKeyName, setNewKeyName] = useState('');
  const [newlyGeneratedRawKey, setNewlyGeneratedRawKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [newWebhookUrl, setNewWebhookUrl] = useState('https://customer.example.com/webhooks/teamflow');
  const [selectedWebhookEvents, setSelectedWebhookEvents] = useState<string[]>([
    'project.created',
    'task.created',
    'task.completed',
  ]);
  const [newlyGeneratedWebhookSecret, setNewlyGeneratedWebhookSecret] = useState<string | null>(null);
  const [simulateWebhookFailure, setSimulateWebhookFailure] = useState(false);
  const [idempotencyKeyInput, setIdempotencyKeyInput] = useState(() => generateSafeId('idem'));
  const [processedIdempotencyKeys, setProcessedIdempotencyKeys] = useState<Record<string, string>>({});

  // Public API & Distributed Redis Rate Limiter Simulator
  const [publicApiKeyInput, setPublicApiKeyInput] = useState('');
  const [rateLimitBucket, setRateLimitBucket] = useState<{ count: number; windowReset: number }>({
    count: 0,
    windowReset: Math.floor(Date.now() / 60000) * 60 + 60,
  });
  const [apiInstances, setApiInstances] = useState([
    { id: 'fastapi-api-1', healthy: true, handledRequests: 0 },
    { id: 'fastapi-api-2', healthy: true, handledRequests: 0 },
    { id: 'fastapi-api-3', healthy: true, handledRequests: 0 },
  ]);
  const [roundRobinIdx, setRoundRobinIdx] = useState(0);
  const [lastGatewayResponse, setLastGatewayResponse] = useState<{
    status: number;
    instance: string;
    requestId: string;
    durationMs: number;
    headers: Record<string, string>;
    body: unknown;
  } | null>(null);

  // Pagination & Search
  const [projectSearch, setProjectSearch] = useState('');
  const [projectPage, setProjectPage] = useState(1);
  const [taskStatusFilter, setTaskStatusFilter] = useState<'ALL' | 'TODO' | 'IN_PROGRESS' | 'DONE'>('ALL');
  const [auditSearch, setAuditSearch] = useState('');
  const [selectedRefFile, setSelectedRefFile] = useState(BACKEND_REFERENCE_FILES[0].path);
  const [bannerMessage, setBannerMessage] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);

  const PAGE_LIMIT = 10;

  // 1. Auth Listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // 2. Load User's Organizations
  useEffect(() => {
    if (!authReady || !user) {
      setOrganizations([]);
      setSelectedOrgId('');
      return;
    }
    const q = query(collection(db, 'organizations'), where('ownerId', '==', user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: Organization[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Organization, 'id'>),
        }));
        setOrganizations(list);
        if (list.length > 0 && (!selectedOrgId || !list.some((o) => o.id === selectedOrgId))) {
          setSelectedOrgId(list[0].id);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'organizations')
    );
    return () => unsub();
  }, [authReady, user, selectedOrgId]);

  // 3. Load Organization-Scoped Subcollections
  useEffect(() => {
    if (!authReady || !user || !selectedOrgId) {
      setMembers([]);
      setProjects([]);
      setTasks([]);
      setApiKeys([]);
      setWebhooks([]);
      setDeliveries([]);
      setUsageRecords([]);
      setAuditLogs([]);
      return;
    }

    const orgPath = `organizations/${selectedOrgId}`;

    const unsubMembers = onSnapshot(
      query(collection(db, `${orgPath}/members`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setMembers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<OrganizationMember, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/members`)
    );

    const unsubProjects = onSnapshot(
      query(collection(db, `${orgPath}/projects`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        const pList = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Project, 'id'>) }));
        setProjects(pList);
        if (pList.length > 0 && !newTaskProjectId) {
          setNewTaskProjectId(pList[0].id);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/projects`)
    );

    const unsubTasks = onSnapshot(
      query(collection(db, `${orgPath}/tasks`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setTasks(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TaskItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/tasks`)
    );

    const unsubKeys = onSnapshot(
      query(collection(db, `${orgPath}/apiKeys`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setApiKeys(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ApiKeyItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/apiKeys`)
    );

    const unsubWebhooks = onSnapshot(
      query(collection(db, `${orgPath}/webhooks`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setWebhooks(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WebhookItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/webhooks`)
    );

    const unsubDeliveries = onSnapshot(
      query(collection(db, `${orgPath}/webhookDeliveries`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setDeliveries(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WebhookDeliveryItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/webhookDeliveries`)
    );

    const unsubUsage = onSnapshot(
      query(collection(db, `${orgPath}/usageRecords`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setUsageRecords(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UsageRecordItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/usageRecords`)
    );

    const unsubAudit = onSnapshot(
      query(collection(db, `${orgPath}/auditLogs`), where('orgId', '==', selectedOrgId)),
      (snap) => {
        setAuditLogs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `${orgPath}/auditLogs`)
    );

    return () => {
      unsubMembers();
      unsubProjects();
      unsubTasks();
      unsubKeys();
      unsubWebhooks();
      unsubDeliveries();
      unsubUsage();
      unsubAudit();
    };
  }, [authReady, user, selectedOrgId]);

  const currentOrg = useMemo(
    () => organizations.find((o) => o.id === selectedOrgId) || null,
    [organizations, selectedOrgId]
  );

  const actualMemberRecord = useMemo(
    () => members.find((m) => m.userId === user?.uid) || null,
    [members, user]
  );

  const effectiveRole: RoleType = useMemo(() => {
    if (simulatedRoleOverride) return simulatedRoleOverride;
    return actualMemberRecord?.role || 'OWNER';
  }, [simulatedRoleOverride, actualMemberRecord]);

  const checkPerm = (perm: PermissionType): boolean => {
    const allowed = hasPermission(effectiveRole, perm);
    if (!allowed) {
      setBannerMessage({
        type: 'error',
        text: `403 Forbidden — Role '${effectiveRole}' lacks required permission '${perm}'.`,
      });
    }
    return allowed;
  };

  // Helper to record Audit Log & Usage Record
  async function recordAuditAndUsage(
    orgId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    endpoint: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    statusCode = 200
  ) {
    if (!user) return;
    const reqId = generateSafeId('req');
    const logId = generateSafeId('audit');
    const usageId = generateSafeId('usage');
    const duration = Math.floor(Math.random() * 28) + 12;

    try {
      await setDoc(doc(db, `organizations/${orgId}/auditLogs`, logId), {
        orgId,
        userId: user.uid,
        userEmail: (user.email || 'user@teamflow.io').slice(0, 250),
        action: action.slice(0, 64),
        resourceType: resourceType.slice(0, 64),
        resourceId,
        ipAddress: '10.24.0.1',
        requestId: reqId,
        createdAt: serverTimestamp(),
      });

      await setDoc(doc(db, `organizations/${orgId}/usageRecords`, usageId), {
        orgId,
        apiKeyPrefix: 'jwt_session',
        endpoint: endpoint.slice(0, 200),
        method,
        statusCode,
        responseTimeMs: duration,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.error('Telemetry write warning:', err);
    }
  }

  // Helper to queue Webhook Event via simulated Celery worker
  async function dispatchWebhookEvent(orgId: string, eventType: string, eventPayload: Record<string, unknown>, customEventId?: string) {
    if (!user) return;
    const matchingHooks = webhooks.filter((w) => w.active && w.events.includes(eventType));
    if (matchingHooks.length === 0) return;

    const eventId = customEventId || generateSafeId('evt');
    for (const hook of matchingHooks) {
      const deliveryId = generateSafeId('deliv');
      const rawBody = JSON.stringify({
        id: eventId,
        type: eventType,
        created_at: new Date().toISOString(),
        data: eventPayload,
      });
      const sig = await hmacSha256Hex(hook.secretHash.slice(0, 32), rawBody);
      const isFailure = simulateWebhookFailure;

      const path = `organizations/${orgId}/webhookDeliveries`;
      try {
        await setDoc(doc(db, path, deliveryId), {
          orgId,
          webhookId: hook.id,
          eventId,
          eventType,
          attemptCount: 1,
          status: isFailure ? 'FAILED_RETRYING' : 'DELIVERED',
          responseStatus: isFailure ? 503 : 200,
          signatureHeader: `sha256=${sig}`.slice(0, 250),
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    }
  }

  // Atomic Organization Creation (Organization + Owner Member + Audit Log in WriteBatch)
  async function handleCreateOrganization(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !newOrgName.trim()) return;

    const orgId = generateSafeId('org');
    const nameTrimmed = newOrgName.trim().slice(0, 100);
    const slug = sanitizeSlug(nameTrimmed);
    const logId = generateSafeId('audit');
    const reqId = generateSafeId('req');

    try {
      const batch = writeBatch(db);

      batch.set(doc(db, 'organizations', orgId), {
        name: nameTrimmed,
        slug,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, `organizations/${orgId}/members`, user.uid), {
        orgId,
        userId: user.uid,
        email: (user.email || 'owner@teamflow.io').slice(0, 254),
        role: 'OWNER',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, `organizations/${orgId}/auditLogs`, logId), {
        orgId,
        userId: user.uid,
        userEmail: (user.email || 'owner@teamflow.io').slice(0, 254),
        action: 'ORGANIZATION_CREATED',
        resourceType: 'organization',
        resourceId: orgId,
        ipAddress: '10.24.0.1',
        requestId: reqId,
        createdAt: serverTimestamp(),
      });

      await batch.commit();
      setNewOrgName('');
      setSelectedOrgId(orgId);
      setBannerMessage({
        type: 'success',
        text: `Organization '${nameTrimmed}' provisioned atomically with OWNER membership.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${orgId}`);
    }
  }

  // One-Click Auto-Fill Complete B2B SaaS Workspace (2 Organizations, RBAC Members, Projects, Tasks, API Keys, Webhooks, Deliveries, Usage & Audit Logs)
  async function handleAutoFillRequirements() {
    if (!user) return;
    const orgAId = generateSafeId('org_acme');
    const orgBId = generateSafeId('org_vertex');
    const proj1Id = generateSafeId('proj_gateway');
    const proj2Id = generateSafeId('proj_billing');
    const projBId = generateSafeId('proj_biolab');
    const task1Id = generateSafeId('task');
    const task2Id = generateSafeId('task');
    const task3Id = generateSafeId('task');
    const memberAdminId = generateSafeId('usr_admin');
    const memberDevId = generateSafeId('usr_dev');
    const memberViewerId = generateSafeId('usr_viewer');
    const key1Id = generateSafeId('key_prod');
    const webhook1Id = generateSafeId('wh_prod');
    const deliv1Id = generateSafeId('deliv_ok');
    const deliv2Id = generateSafeId('deliv_retry');

    const rawApiKey = generateSecureToken('tf_live_', 20);
    const keyPrefix = rawApiKey.slice(0, 16);
    const keyHash = await sha256Hex(rawApiKey);

    const rawWhSecret = generateSecureToken('whsec_', 20);
    const secretPrefix = rawWhSecret.slice(0, 14);
    const secretHash = await sha256Hex(rawWhSecret);
    const sigSample = await hmacSha256Hex(secretHash.slice(0, 32), '{"event":"task.completed"}');

    try {
      // Step 1: Atomic Batch for Organization A + Owner +Organization B + Owner
      const batch1 = writeBatch(db);
      batch1.set(doc(db, 'organizations', orgAId), {
        name: 'Acme Cloud Systems',
        slug: 'acme-cloud-systems',
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch1.set(doc(db, `organizations/${orgAId}/members`, user.uid), {
        orgId: orgAId,
        userId: user.uid,
        email: (user.email || 'owner@acme.io').slice(0, 254),
        role: 'OWNER',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch1.set(doc(db, 'organizations', orgBId), {
        name: 'Vertex BioLabs (Tenant B)',
        slug: 'vertex-biolabs',
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch1.set(doc(db, `organizations/${orgBId}/members`, user.uid), {
        orgId: orgBId,
        userId: user.uid,
        email: (user.email || 'owner@vertex.io').slice(0, 254),
        role: 'OWNER',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch1.commit();

      // Step 2: Populate Organization A Projects, Members, API Key, Webhook
      const batch2 = writeBatch(db);
      batch2.set(doc(db, `organizations/${orgAId}/members`, memberAdminId), {
        orgId: orgAId,
        userId: memberAdminId,
        email: 'elena.rostova@acme.io',
        role: 'ADMIN',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch2.set(doc(db, `organizations/${orgAId}/members`, memberDevId), {
        orgId: orgAId,
        userId: memberDevId,
        email: 'marcus.chen@acme.io',
        role: 'MEMBER',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch2.set(doc(db, `organizations/${orgAId}/members`, memberViewerId), {
        orgId: orgAId,
        userId: memberViewerId,
        email: 'auditor.external@acme.io',
        role: 'VIEWER',
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch2.set(doc(db, `organizations/${orgAId}/projects`, proj1Id), {
        orgId: orgAId,
        name: 'Distributed API Gateway & Rate Limiter',
        description: 'FastAPI + Redis sliding-window rate limiter behind Nginx load balancer',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch2.set(doc(db, `organizations/${orgAId}/projects`, proj2Id), {
        orgId: orgAId,
        name: 'Celery Webhook Delivery Pipeline',
        description: 'HMAC-SHA256 signed event dispatcher with 5s/30s exponential backoff',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch2.set(doc(db, `organizations/${orgBId}/projects`, projBId), {
        orgId: orgBId,
        name: 'Genomic Sequencing Pipeline (Isolated Tenant B)',
        description: 'Strictly isolated to Vertex BioLabs organization_id',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch2.set(doc(db, `organizations/${orgAId}/apiKeys`, key1Id), {
        orgId: orgAId,
        name: 'Production CI/CD Runner Key',
        keyPrefix,
        keyHash,
        status: 'ACTIVE',
        createdBy: user.uid,
        expiresAt: '2027-01-15',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch2.set(doc(db, `organizations/${orgAId}/webhooks`, webhook1Id), {
        orgId: orgAId,
        url: 'https://hooks.acme-enterprise.internal/webhooks/teamflow',
        events: ['project.created', 'task.created', 'task.completed', 'member.invited'],
        secretPrefix,
        secretHash,
        active: true,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
      await batch2.commit();

      // Step 3: Populate Tasks, Webhook Deliveries, Usage Telemetry, and Security Audit Logs
      const batch3 = writeBatch(db);
      batch3.set(doc(db, `organizations/${orgAId}/tasks`, task1Id), {
        orgId: orgAId,
        projectId: proj1Id,
        title: 'Enforce organization_id tenant isolation on all SQLAlchemy queries',
        description: 'Prevent cross-tenant IDOR access on /projects/{id} and /tasks/{id}',
        status: 'DONE',
        priority: 'HIGH',
        assignedTo: 'elena.rostova@acme.io',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch3.set(doc(db, `organizations/${orgAId}/tasks`, task2Id), {
        orgId: orgAId,
        projectId: proj1Id,
        title: 'Configure Redis fixed-window rate limiter (60 req/min API keys)',
        description: 'Shared state across fastapi-api-1, fastapi-api-2, fastapi-api-3',
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        assignedTo: 'marcus.chen@acme.io',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch3.set(doc(db, `organizations/${orgAId}/tasks`, task3Id), {
        orgId: orgAId,
        projectId: proj2Id,
        title: 'Verify HMAC-SHA256 X-TeamFlow-Signature and Idempotency-Key header',
        description: 'Ensure duplicate webhook deliveries are deduplicated cleanly',
        status: 'TODO',
        priority: 'MEDIUM',
        assignedTo: 'marcus.chen@acme.io',
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch3.set(doc(db, `organizations/${orgAId}/webhookDeliveries`, deliv1Id), {
        orgId: orgAId,
        webhookId: webhook1Id,
        eventId: 'evt_seed_101',
        eventType: 'task.completed',
        attemptCount: 1,
        status: 'DELIVERED',
        responseStatus: 200,
        signatureHeader: `sha256=${sigSample}`.slice(0, 250),
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch3.set(doc(db, `organizations/${orgAId}/webhookDeliveries`, deliv2Id), {
        orgId: orgAId,
        webhookId: webhook1Id,
        eventId: 'evt_seed_102',
        eventType: 'project.created',
        attemptCount: 1,
        status: 'FAILED_RETRYING',
        responseStatus: 503,
        signatureHeader: `sha256=${sigSample}`.slice(0, 250),
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const sampleAuditActions = [
        { act: 'ORGANIZATION_CREATED', res: 'organization', id: orgAId },
        { act: 'MEMBER_INVITED', res: 'member', id: memberAdminId },
        { act: 'PROJECT_CREATED', res: 'project', id: proj1Id },
        { act: 'API_KEY_CREATED', res: 'api_key', id: key1Id },
        { act: 'WEBHOOK_CREATED', res: 'webhook', id: webhook1Id },
      ];
      for (const item of sampleAuditActions) {
        const lid = generateSafeId('audit');
        batch3.set(doc(db, `organizations/${orgAId}/auditLogs`, lid), {
          orgId: orgAId,
          userId: user.uid,
          userEmail: (user.email || 'owner@acme.io').slice(0, 254),
          action: item.act,
          resourceType: item.res,
          resourceId: item.id,
          ipAddress: '10.24.0.1',
          requestId: generateSafeId('req'),
          createdAt: serverTimestamp(),
        });
      }

      const sampleEndpoints: { ep: string; m: 'GET' | 'POST'; code: number; ms: number }[] = [
        { ep: '/organizations', m: 'POST', code: 201, ms: 18 },
        { ep: '/projects', m: 'POST', code: 201, ms: 22 },
        { ep: '/public-api/projects', m: 'GET', code: 200, ms: 11 },
        { ep: '/webhooks/events', m: 'POST', code: 202, ms: 14 },
      ];
      for (const u of sampleEndpoints) {
        const uid = generateSafeId('usage');
        batch3.set(doc(db, `organizations/${orgAId}/usageRecords`, uid), {
          orgId: orgAId,
          apiKeyPrefix: keyPrefix,
          endpoint: u.ep,
          method: u.m,
          statusCode: u.code,
          responseTimeMs: u.ms,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      }

      await batch3.commit();
      setSelectedOrgId(orgAId);
      setNewTaskProjectId(proj1Id);
      setNewlyGeneratedRawKey(rawApiKey);
      setPublicApiKeyInput(rawApiKey);
      setNewlyGeneratedWebhookSecret(rawWhSecret);
      setBannerMessage({
        type: 'success',
        text: 'Auto-filled 2 isolated tenant organizations (Acme Cloud Systems & Vertex BioLabs), 4 RBAC roles, projects, tasks, a live SHA-256 API key, HMAC webhooks, usage telemetry, and audit logs!',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `organizations/${orgAId}`);
    }
  }

  // Create Project
  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !selectedOrgId || !newProjectName.trim()) return;
    if (!checkPerm('project:create')) return;

    const projectId = generateSafeId('proj');
    const name = newProjectName.trim().slice(0, 120);
    const description = newProjectDesc.trim().slice(0, 1000);
    const path = `organizations/${selectedOrgId}/projects`;

    try {
      await setDoc(doc(db, path, projectId), {
        orgId: selectedOrgId,
        name,
        description,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewProjectName('');
      setNewProjectDesc('');
      setNewTaskProjectId(projectId);
      await recordAuditAndUsage(selectedOrgId, 'PROJECT_CREATED', 'project', projectId, '/projects', 'POST', 201);
      await dispatchWebhookEvent(selectedOrgId, 'project.created', { project_id: projectId, name });
      setBannerMessage({ type: 'success', text: `Project '${name}' created.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Delete Project
  async function handleDeleteProject(projectId: string, projectName: string) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('project:delete')) return;

    const path = `organizations/${selectedOrgId}/projects/${projectId}`;
    try {
      await deleteDoc(doc(db, `organizations/${selectedOrgId}/projects`, projectId));
      await recordAuditAndUsage(selectedOrgId, 'PROJECT_DELETED', 'project', projectId, `/projects/${projectId}`, 'DELETE', 200);
      await dispatchWebhookEvent(selectedOrgId, 'project.deleted', { project_id: projectId, name: projectName });
      setBannerMessage({ type: 'info', text: `Project '${projectName}' deleted.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  // Create Task
  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !selectedOrgId || !newTaskTitle.trim() || !newTaskProjectId) return;
    if (!checkPerm('task:create')) return;

    const taskId = generateSafeId('task');
    const title = newTaskTitle.trim().slice(0, 200);
    const description = newTaskDesc.trim().slice(0, 2000);
    const assignedTo = (newTaskAssignee.trim() || user.email || 'unassigned').slice(0, 254);
    const path = `organizations/${selectedOrgId}/tasks`;

    try {
      await setDoc(doc(db, path, taskId), {
        orgId: selectedOrgId,
        projectId: newTaskProjectId,
        title,
        description,
        status: 'TODO',
        priority: newTaskPriority,
        assignedTo,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewTaskTitle('');
      setNewTaskDesc('');
      await recordAuditAndUsage(
        selectedOrgId,
        'TASK_CREATED',
        'task',
        taskId,
        `/projects/${newTaskProjectId}/tasks`,
        'POST',
        201
      );
      await dispatchWebhookEvent(selectedOrgId, 'task.created', {
        task_id: taskId,
        project_id: newTaskProjectId,
        title,
        priority: newTaskPriority,
      });
      setBannerMessage({ type: 'success', text: `Task '${title}' created.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Update Task Status
  async function handleUpdateTaskStatus(task: TaskItem, nextStatus: 'TODO' | 'IN_PROGRESS' | 'DONE') {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('task:update')) return;

    const path = `organizations/${selectedOrgId}/tasks/${task.id}`;
    try {
      await updateDoc(doc(db, `organizations/${selectedOrgId}/tasks`, task.id), {
        status: nextStatus,
        priority: task.priority,
        assignedTo: task.assignedTo,
        updatedAt: serverTimestamp(),
      });
      await recordAuditAndUsage(selectedOrgId, 'TASK_UPDATED', 'task', task.id, `/tasks/${task.id}`, 'PATCH', 200);
      await dispatchWebhookEvent(
        selectedOrgId,
        nextStatus === 'DONE' ? 'task.completed' : 'task.updated',
        { task_id: task.id, status: nextStatus, title: task.title }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  // Delete Task
  async function handleDeleteTask(task: TaskItem) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('task:delete')) return;

    const path = `organizations/${selectedOrgId}/tasks/${task.id}`;
    try {
      await deleteDoc(doc(db, `organizations/${selectedOrgId}/tasks`, task.id));
      await recordAuditAndUsage(selectedOrgId, 'TASK_DELETED', 'task', task.id, `/tasks/${task.id}`, 'DELETE', 200);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  // Invite Team Member
  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !selectedOrgId || !inviteEmail.trim()) return;
    if (!checkPerm('member:invite')) return;

    const memberUid = generateSafeId('usr');
    const cleanEmail = inviteEmail.trim().toLowerCase().slice(0, 254);
    const path = `organizations/${selectedOrgId}/members`;

    try {
      await setDoc(doc(db, path, memberUid), {
        orgId: selectedOrgId,
        userId: memberUid,
        email: cleanEmail,
        role: inviteRole,
        invitedBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setInviteEmail('');
      await recordAuditAndUsage(selectedOrgId, 'MEMBER_INVITED', 'member', memberUid, '/members', 'POST', 201);
      await dispatchWebhookEvent(selectedOrgId, 'member.invited', { email: cleanEmail, role: inviteRole });
      setBannerMessage({ type: 'success', text: `Invited ${cleanEmail} with role ${inviteRole}.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Change Member Role
  async function handleUpdateMemberRole(member: OrganizationMember, newRole: RoleType) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('member:invite')) return;

    const path = `organizations/${selectedOrgId}/members/${member.id}`;
    try {
      await updateDoc(doc(db, `organizations/${selectedOrgId}/members`, member.id), {
        role: newRole,
        updatedAt: serverTimestamp(),
      });
      await recordAuditAndUsage(selectedOrgId, 'ROLE_CHANGED', 'member', member.id, `/members/${member.id}`, 'PATCH', 200);
      setBannerMessage({ type: 'info', text: `Updated role for ${member.email} to ${newRole}.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  // Remove Member
  async function handleRemoveMember(member: OrganizationMember) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('member:remove')) return;
    if (member.userId === user.uid) {
      setBannerMessage({ type: 'error', text: 'Cannot remove the active organization owner.' });
      return;
    }

    const path = `organizations/${selectedOrgId}/members/${member.id}`;
    try {
      await deleteDoc(doc(db, `organizations/${selectedOrgId}/members`, member.id));
      await recordAuditAndUsage(selectedOrgId, 'MEMBER_REMOVED', 'member', member.id, `/members/${member.id}`, 'DELETE', 200);
      await dispatchWebhookEvent(selectedOrgId, 'member.removed', { email: member.email });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  // Create API Key (Hash with SHA-256, show raw key once)
  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !selectedOrgId || !newKeyName.trim()) return;
    if (!checkPerm('api_key:create')) return;

    const rawKey = generateSecureToken('tf_live_', 20);
    const keyPrefix = rawKey.slice(0, 16);
    const keyHash = await sha256Hex(rawKey);
    const keyId = generateSafeId('key');
    const expiresDate = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const path = `organizations/${selectedOrgId}/apiKeys`;

    try {
      await setDoc(doc(db, path, keyId), {
        orgId: selectedOrgId,
        name: newKeyName.trim().slice(0, 100),
        keyPrefix,
        keyHash,
        status: 'ACTIVE',
        createdBy: user.uid,
        expiresAt: expiresDate,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewKeyName('');
      setNewlyGeneratedRawKey(rawKey);
      setPublicApiKeyInput(rawKey);
      await recordAuditAndUsage(selectedOrgId, 'API_KEY_CREATED', 'api_key', keyId, '/api-keys', 'POST', 201);
      setBannerMessage({
        type: 'success',
        text: 'API key generated and hashed (SHA-256). Copy your raw secret now — it will never be stored or shown again.',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Rotate API Key
  async function handleRotateApiKey(item: ApiKeyItem) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('api_key:create')) return;

    const rawKey = generateSecureToken('tf_live_', 20);
    const keyPrefix = rawKey.slice(0, 16);
    const keyHash = await sha256Hex(rawKey);
    const path = `organizations/${selectedOrgId}/apiKeys/${item.id}`;

    try {
      await updateDoc(doc(db, `organizations/${selectedOrgId}/apiKeys`, item.id), {
        keyPrefix,
        keyHash,
        updatedAt: serverTimestamp(),
      });
      setNewlyGeneratedRawKey(rawKey);
      setPublicApiKeyInput(rawKey);
      await recordAuditAndUsage(selectedOrgId, 'API_KEY_ROTATED', 'api_key', item.id, `/api-keys/${item.id}/rotate`, 'POST', 200);
      setBannerMessage({ type: 'success', text: `Rotated API key '${item.name}'. New raw secret generated.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  // Revoke API Key
  async function handleRevokeApiKey(item: ApiKeyItem) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('api_key:revoke')) return;

    const path = `organizations/${selectedOrgId}/apiKeys/${item.id}`;
    try {
      await updateDoc(doc(db, `organizations/${selectedOrgId}/apiKeys`, item.id), {
        status: 'REVOKED',
        updatedAt: serverTimestamp(),
      });
      await recordAuditAndUsage(selectedOrgId, 'API_KEY_REVOKED', 'api_key', item.id, `/api-keys/${item.id}`, 'DELETE', 200);
      setBannerMessage({ type: 'info', text: `API key '${item.name}' permanently revoked.` });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  // Create Webhook Subscription
  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !selectedOrgId || !newWebhookUrl.trim() || selectedWebhookEvents.length === 0) return;
    if (!checkPerm('webhook:create')) return;

    const rawSecret = generateSecureToken('whsec_', 20);
    const secretPrefix = rawSecret.slice(0, 14);
    const secretHash = await sha256Hex(rawSecret);
    const webhookId = generateSafeId('wh');
    const path = `organizations/${selectedOrgId}/webhooks`;

    try {
      await setDoc(doc(db, path, webhookId), {
        orgId: selectedOrgId,
        url: newWebhookUrl.trim().slice(0, 500),
        events: selectedWebhookEvents.slice(0, 10),
        secretPrefix,
        secretHash,
        active: true,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
      setNewlyGeneratedWebhookSecret(rawSecret);
      await recordAuditAndUsage(selectedOrgId, 'WEBHOOK_CREATED', 'webhook', webhookId, '/webhooks', 'POST', 201);
      setBannerMessage({ type: 'success', text: 'Webhook endpoint registered with HMAC-SHA256 signing secret.' });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Delete Webhook
  async function handleDeleteWebhook(webhookId: string) {
    if (!user || !selectedOrgId) return;
    if (!checkPerm('webhook:delete')) return;

    const path = `organizations/${selectedOrgId}/webhooks/${webhookId}`;
    try {
      await deleteDoc(doc(db, `organizations/${selectedOrgId}/webhooks`, webhookId));
      await recordAuditAndUsage(selectedOrgId, 'WEBHOOK_DELETED', 'webhook', webhookId, `/webhooks/${webhookId}`, 'DELETE', 200);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }

  // Retry Failed Webhook Delivery (Celery Exponential Backoff Simulation: Attempt 1 -> 5s -> Attempt 2 -> 30s -> Attempt 3)
  async function handleRetryDelivery(delivery: WebhookDeliveryItem) {
    if (!user || !selectedOrgId) return;
    if (delivery.status === 'DELIVERED' || delivery.status === 'DEAD_LETTER') return;

    const nextAttempt = delivery.attemptCount + 1;
    const isSuccess = !simulateWebhookFailure;
    const nextStatus: WebhookDeliveryItem['status'] = isSuccess
      ? 'DELIVERED'
      : nextAttempt >= 3
      ? 'DEAD_LETTER'
      : 'FAILED_RETRYING';

    const path = `organizations/${selectedOrgId}/webhookDeliveries/${delivery.id}`;
    try {
      await updateDoc(doc(db, `organizations/${selectedOrgId}/webhookDeliveries`, delivery.id), {
        attemptCount: nextAttempt,
        status: nextStatus,
        responseStatus: isSuccess ? 200 : 503,
        updatedAt: serverTimestamp(),
      });
      setBannerMessage({
        type: isSuccess ? 'success' : 'error',
        text: isSuccess
          ? `Celery worker attempt #${nextAttempt} succeeded (200 OK).`
          : nextStatus === 'DEAD_LETTER'
          ? `Attempt #${nextAttempt} failed. Max retries (3) reached — moved to DEAD_LETTER.`
          : `Attempt #${nextAttempt} failed (503). Next retry scheduled in 30s.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  // Trigger Idempotent Webhook Event
  async function handleTriggerIdempotentWebhook() {
    if (!user || !selectedOrgId) return;
    const key = idempotencyKeyInput.trim();
    if (!key) return;

    if (processedIdempotencyKeys[key]) {
      setBannerMessage({
        type: 'info',
        text: `Idempotency hit: Idempotency-Key '${key}' was already processed (Event ID: ${processedIdempotencyKeys[key]}). Duplicate execution prevented.`,
      });
      return;
    }

    const evtId = generateSafeId('evt');
    setProcessedIdempotencyKeys((prev) => ({ ...prev, [key]: evtId }));
    await dispatchWebhookEvent(selectedOrgId, 'task.completed', { idempotency_key: key, verified: true }, evtId);
    setBannerMessage({
      type: 'success',
      text: `Dispatched webhook event '${evtId}' with Idempotency-Key '${key}'. Try clicking again with the same key to verify deduplication.`,
    });
  }

  // Public API Gateway Simulator (`GET /public-api/projects` with Bearer tf_live_xxx, Nginx Load Balancing & Redis Rate Limiting)
  async function handleCallPublicApi(burstCount = 1) {
    if (!user || !selectedOrgId) return;
    const healthyNodes = apiInstances.filter((i) => i.healthy);

    if (healthyNodes.length === 0) {
      setLastGatewayResponse({
        status: 502,
        instance: 'nginx-ingress',
        requestId: generateSafeId('req'),
        durationMs: 4,
        headers: { 'X-Nginx-Upstream-Status': '502 Bad Gateway' },
        body: { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'All FastAPI instances are down' } },
      });
      return;
    }

    const rawToken = publicApiKeyInput.trim();
    const inputHash = rawToken ? await sha256Hex(rawToken) : '';
    const matchedKey = apiKeys.find((k) => k.keyHash === inputHash);

    let currentCount = rateLimitBucket.count;
    const limitPerMinute = 60;
    let finalResponse = lastGatewayResponse;

    for (let i = 0; i < burstCount; i++) {
      const targetNode = healthyNodes[(roundRobinIdx + i) % healthyNodes.length];
      currentCount += 1;
      const remaining = Math.max(0, limitPerMinute - currentCount);
      const reqId = generateSafeId('req');
      const durationMs = Math.floor(Math.random() * 18) + 8;

      const headers: Record<string, string> = {
        'X-Request-ID': reqId,
        'X-Upstream-Instance': targetNode.id,
        'X-RateLimit-Limit': String(limitPerMinute),
        'X-RateLimit-Remaining': String(remaining),
        'X-RateLimit-Reset': String(rateLimitBucket.windowReset),
      };

      if (!rawToken || !matchedKey) {
        finalResponse = {
          status: 401,
          instance: targetNode.id,
          requestId: reqId,
          durationMs,
          headers,
          body: {
            error: {
              code: 'INVALID_API_KEY',
              message: 'Authentication failed: API key hash not found in organization.',
              request_id: reqId,
            },
          },
        };
      } else if (matchedKey.status === 'REVOKED') {
        finalResponse = {
          status: 401,
          instance: targetNode.id,
          requestId: reqId,
          durationMs,
          headers,
          body: {
            error: {
              code: 'API_KEY_REVOKED',
              message: `API Key (${matchedKey.keyPrefix}...) has been revoked.`,
              request_id: reqId,
            },
          },
        };
      } else if (currentCount > limitPerMinute) {
        finalResponse = {
          status: 429,
          instance: targetNode.id,
          requestId: reqId,
          durationMs,
          headers,
          body: {
            error: {
              code: 'RATE_LIMIT_EXCEEDED',
              message: 'Distributed Redis rate limit (60 req/min) exceeded across FastAPI cluster.',
              request_id: reqId,
            },
          },
        };
      } else {
        finalResponse = {
          status: 200,
          instance: targetNode.id,
          requestId: reqId,
          durationMs,
          headers,
          body: {
            organization_id: selectedOrgId,
            authenticated_key_prefix: matchedKey.keyPrefix,
            data: projects.map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
            })),
          },
        };
      }
    }

    setRoundRobinIdx((prev) => prev + burstCount);
    setRateLimitBucket((prev) => ({ ...prev, count: currentCount }));
    setApiInstances((prev) =>
      prev.map((inst) => {
        if (!inst.healthy) return inst;
        const share = Math.ceil(burstCount / healthyNodes.length);
        return { ...inst, handledRequests: inst.handledRequests + share };
      })
    );
    if (finalResponse) {
      setLastGatewayResponse(finalResponse);
      // Log the final request to Firestore usageRecords
      const usageId = generateSafeId('usage');
      try {
        await setDoc(doc(db, `organizations/${selectedOrgId}/usageRecords`, usageId), {
          orgId: selectedOrgId,
          apiKeyPrefix: matchedKey ? matchedKey.keyPrefix : 'invalid_key',
          endpoint: '/public-api/projects',
          method: 'GET',
          statusCode: finalResponse.status,
          responseTimeMs: finalResponse.durationMs,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      } catch (e) {
        console.error(e);
      }
    }
  }

  // Filtered & Paginated Lists
  const filteredProjects = useMemo(() => {
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(projectSearch.toLowerCase()) ||
        p.description.toLowerCase().includes(projectSearch.toLowerCase())
    );
  }, [projects, projectSearch]);

  const paginatedProjects = useMemo(() => {
    const start = (projectPage - 1) * PAGE_LIMIT;
    return filteredProjects.slice(start, start + PAGE_LIMIT);
  }, [filteredProjects, projectPage]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      const matchesProj = selectedProjectIdFilter === 'ALL' || t.projectId === selectedProjectIdFilter;
      const matchesStatus = taskStatusFilter === 'ALL' || t.status === taskStatusFilter;
      return matchesProj && matchesStatus;
    });
  }, [tasks, selectedProjectIdFilter, taskStatusFilter]);

  const filteredAuditLogs = useMemo(() => {
    return auditLogs.filter(
      (l) =>
        l.action.toLowerCase().includes(auditSearch.toLowerCase()) ||
        l.resourceType.toLowerCase().includes(auditSearch.toLowerCase()) ||
        l.userEmail.toLowerCase().includes(auditSearch.toLowerCase())
    );
  }, [auditLogs, auditSearch]);

  // Usage Summary Metrics
  const usageMetrics = useMemo(() => {
    const total = usageRecords.length;
    const success = usageRecords.filter((r) => r.statusCode >= 200 && r.statusCode < 400).length;
    const failed = total - success;
    const avgMs =
      total > 0 ? Math.round(usageRecords.reduce((acc, r) => acc + r.responseTimeMs, 0) / total) : 0;
    return { total, success, failed, avgMs };
  }, [usageRecords]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
        <div className="text-sm text-slate-400 font-mono">Initializing TeamFlow Control Plane...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between">
        {/* Top Bar Contract: 3 zones */}
        <header className="flex items-center justify-between px-8 py-4 border-b border-slate-800">
          <a href="#top" className="text-lg font-semibold tracking-tight text-white">
            TeamFlow
          </a>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <a href="#architecture" className="hover:text-white transition-colors">Architecture</a>
            <a href="#multitenancy" className="hover:text-white transition-colors">Multi-Tenancy</a>
            <a href="#rbac" className="hover:text-white transition-colors">RBAC</a>
            <a href="#webhooks" className="hover:text-white transition-colors">Webhooks</a>
          </nav>
          <div className="flex items-center gap-3">
            <button
              onClick={() => signInWithPopup(auth, googleProvider)}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-md hover:bg-blue-500 transition-colors whitespace-nowrap cursor-pointer"
            >
              Sign In with Google
            </button>
          </div>
        </header>

        <main className="max-w-5xl mx-auto px-8 py-16 w-full">
          <div className="max-w-2xl">
            <p className="text-xs font-mono text-blue-400 mb-3">
              MODULAR B2B SAAS ARCHITECTURE · MULTI-TENANT · ZERO-TRUST RBAC
            </p>
            <h1 className="text-4xl font-semibold tracking-tight text-white leading-tight mb-4" style={{ textWrap: 'balance' }}>
              Production-Grade Multi-Tenant B2B SaaS Control Plane & FastAPI Architecture
            </h1>
            <p className="text-base text-slate-400 leading-relaxed mb-8">
              Create isolated tenant organizations, enforce fine-grained RBAC permissions across roles, issue SHA-256 hashed API keys, test distributed Redis rate limiting across load-balanced FastAPI instances, and inspect HMAC-signed webhook deliveries.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <button
                onClick={() => signInWithPopup(auth, googleProvider)}
                className="px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 rounded-md hover:bg-blue-500 transition-colors whitespace-nowrap cursor-pointer"
              >
                Launch TeamFlow Control Plane
              </button>
            </div>
          </div>

          <div id="architecture" className="mt-16 pt-12 border-t border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-8">
            <div>
              <h2 className="text-base font-semibold text-white mb-2">01. Strict Tenant Isolation</h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                Every resource is scoped by <code className="text-slate-200 font-mono text-xs">organization_id</code>. Cross-tenant access attempts via URL manipulation are blocked at both the dependency layer and database security rules.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-white mb-2">02. SHA-256 API Keys & Rate Limiting</h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                Raw API secrets (<code className="text-slate-200 font-mono text-xs">tf_live_...</code>) are displayed once upon generation and stored strictly as cryptographic SHA-256 hashes with Redis-backed per-minute quotas.
              </p>
            </div>
            <div>
              <h2 className="text-base font-semibold text-white mb-2">03. Reliable HMAC Webhooks</h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                Asynchronous event dispatch signed with <code className="text-slate-200 font-mono text-xs">X-TeamFlow-Signature</code> HMAC-SHA256 headers, idempotency deduplication, and bounded exponential backoff.
              </p>
            </div>
          </div>
        </main>

        <footer className="px-8 py-6 border-t border-slate-900 text-xs text-slate-500 flex items-center justify-between">
          <span>TeamFlow B2B SaaS Platform</span>
          <span>Stateless Modular Monolith + Zero-Trust Persistence</span>
        </footer>
      </div>
    );
  }

  const navItems: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'dashboard', label: 'Overview & Gateway', icon: Activity },
    { id: 'organizations', label: 'Organizations', icon: Building2 },
    { id: 'projects', label: 'Projects', icon: FolderKanban },
    { id: 'tasks', label: 'Tasks', icon: CheckSquare },
    { id: 'members', label: 'Team & RBAC', icon: Users },
    { id: 'api-keys', label: 'API Keys', icon: Key },
    { id: 'usage', label: 'API Usage', icon: Terminal },
    { id: 'webhooks', label: 'Webhooks', icon: WebhookIcon },
    { id: 'audit-logs', label: 'Audit Logs', icon: ShieldAlert },
    { id: 'architecture', label: 'FastAPI & Docker Code', icon: Server },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Bar Contract: Zone 1 Brand | Zone 2 Contextual Nav | Zone 3 Primary Actions */}
      <header className="h-14 px-6 border-b border-slate-800 flex items-center justify-between shrink-0 bg-slate-950">
        <a
          href="#dashboard"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('dashboard');
          }}
          className="text-base font-semibold tracking-tight text-white whitespace-nowrap"
        >
          TeamFlow
        </a>

        <nav className="hidden lg:flex items-center gap-6 text-xs font-medium text-slate-400">
          <button
            onClick={() => setActiveTab('dashboard')}
            className={`hover:text-white transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'dashboard' ? 'text-white underline underline-offset-4' : ''
            }`}
          >
            Control Plane
          </button>
          <button
            onClick={() => setActiveTab('projects')}
            className={`hover:text-white transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'projects' ? 'text-white underline underline-offset-4' : ''
            }`}
          >
            Projects
          </button>
          <button
            onClick={() => setActiveTab('api-keys')}
            className={`hover:text-white transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'api-keys' ? 'text-white underline underline-offset-4' : ''
            }`}
          >
            API Keys
          </button>
          <button
            onClick={() => setActiveTab('webhooks')}
            className={`hover:text-white transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'webhooks' ? 'text-white underline underline-offset-4' : ''
            }`}
          >
            Webhooks
          </button>
          <button
            onClick={() => setActiveTab('architecture')}
            className={`hover:text-white transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'architecture' ? 'text-white underline underline-offset-4' : ''
            }`}
          >
            FastAPI Reference
          </button>
        </nav>

        <div className="flex items-center gap-3">
          <button
            onClick={handleAutoFillRequirements}
            className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            Auto-Fill Demo Data
          </button>
          {organizations.length > 0 && (
            <select
              aria-label="Active Organization Tenant"
              value={selectedOrgId}
              onChange={(e) => {
                setSelectedOrgId(e.target.value);
                setSimulatedRoleOverride(null);
              }}
              className="bg-slate-900 border border-slate-700 text-xs text-slate-200 rounded-md px-2.5 py-1.5 font-mono focus:outline-none focus:border-blue-500"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  Tenant: {org.name} ({org.slug})
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => signOut(auth)}
            className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white border border-slate-800 rounded-md hover:bg-slate-900 transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Sidebar Navigation (256px) */}
        <aside className="w-64 border-r border-slate-800 bg-slate-950 p-4 flex flex-col justify-between shrink-0">
          <div className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* RBAC Context & Role Override Simulator */}
          <div className="pt-4 border-t border-slate-800 space-y-2">
            <div className="text-xs text-slate-400">
              <span>Signed in as </span>
              <span className="text-slate-200 font-mono truncate block">{user.email}</span>
            </div>
            <div className="text-xs text-slate-400 flex items-center justify-between">
              <span>Effective RBAC Role:</span>
              <span className="font-mono font-semibold text-blue-400">{effectiveRole}</span>
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">
                Simulate RBAC Role (Test 403 Gates)
              </label>
              <div className="grid grid-cols-2 gap-1">
                {(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as RoleType[]).map((r) => (
                  <button
                    key={r}
                    onClick={() => {
                      setSimulatedRoleOverride(r === actualMemberRecord?.role ? null : r);
                      setBannerMessage({
                        type: 'info',
                        text: `RBAC Simulator active: testing permissions as ${r}.`,
                      });
                    }}
                    className={`px-2 py-1 text-xs font-mono rounded border transition-colors cursor-pointer ${
                      effectiveRole === r
                        ? 'bg-slate-800 border-blue-500 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 overflow-y-auto p-8 space-y-8">
          {/* Status / Error Feedback Banner */}
          {bannerMessage && (
            <div
              className={`p-3.5 rounded-md border flex items-center justify-between text-xs ${
                bannerMessage.type === 'error'
                  ? 'bg-red-950/40 border-red-800 text-red-200'
                  : bannerMessage.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-800 text-emerald-200'
                  : 'bg-slate-900 border-slate-700 text-slate-200'
              }`}
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{bannerMessage.text}</span>
              </div>
              <button
                onClick={() => setBannerMessage(null)}
                className="text-xs underline ml-4 whitespace-nowrap cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Onboarding Prompt if user has no organization yet */}
          {organizations.length === 0 && activeTab !== 'architecture' ? (
            <section className="max-w-xl border border-slate-800 bg-slate-900/40 rounded-lg p-6">
              <h1 className="text-xl font-semibold text-white mb-2">
                Provision Your First Tenant Organization
              </h1>
              <p className="text-sm text-slate-400 mb-6">
                TeamFlow enforces strict multi-tenant isolation. Every project, task, API key, webhook, and audit record belongs to an organization. Creating an organization executes an atomic transaction provisioning the organization and your OWNER membership.
              </p>
              <form onSubmit={handleCreateOrganization} className="flex flex-wrap gap-3">
                <input
                  type="text"
                  required
                  maxLength={100}
                  placeholder="Organization Name (e.g. Acme Robotics)"
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                >
                  Create Organization
                </button>
                <button
                  type="button"
                  onClick={handleAutoFillRequirements}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                >
                  Auto-Fill All Requirements (2 Tenants + RBAC + API Key + Webhooks)
                </button>
              </form>
            </section>
          ) : null}

          {/* TAB 1: DASHBOARD & LOAD BALANCER / API GATEWAY */}
          {activeTab === 'dashboard' && currentOrg && (
            <div className="space-y-8">
              <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-semibold text-white">{currentOrg.name}</h1>
                  <p className="text-xs text-slate-400 font-mono mt-1">
                    organization_id={currentOrg.id} · slug={currentOrg.slug} · role={effectiveRole}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setActiveTab('projects')}
                    className="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Manage Projects
                  </button>
                  <button
                    onClick={() => setActiveTab('api-keys')}
                    className="px-3.5 py-2 border border-slate-700 hover:bg-slate-900 text-slate-200 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Generate API Key
                  </button>
                </div>
              </div>

              {/* High-Density KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Scoped Projects</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {projects.length}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {tasks.length} total tasks · {tasks.filter((t) => t.status === 'DONE').length} completed
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Active API Keys</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {apiKeys.filter((k) => k.status === 'ACTIVE').length}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {apiKeys.filter((k) => k.status === 'REVOKED').length} revoked
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">API Requests Tracked</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {usageMetrics.total}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    Avg latency {usageMetrics.avgMs} ms
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Webhook Deliveries</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {deliveries.length}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {deliveries.filter((d) => d.status === 'DELIVERED').length} delivered ·{' '}
                    {deliveries.filter((d) => d.status !== 'DELIVERED').length} retrying/failed
                  </div>
                </div>
              </div>

              {/* Nginx Load Balancer + Stateless FastAPI Cluster + Redis Rate Limiter Interactive Tester */}
              <section className="border border-slate-800 rounded-lg p-6 bg-slate-900/20 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-white">
                      Horizontal Scaling, Nginx Load Balancing & Public API Key Tester
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Test <code className="font-mono text-slate-200">GET /public-api/projects</code> using a <code className="font-mono text-slate-200">Bearer tf_live_...</code> key. Stop FastAPI instances to verify failover or send burst traffic to trigger Redis 429 rate limiting (60 req/min).
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      setRateLimitBucket({
                        count: 0,
                        windowReset: Math.floor(Date.now() / 60000) * 60 + 60,
                      })
                    }
                    className="px-3 py-1.5 text-xs font-mono border border-slate-700 rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
                  >
                    Reset Redis Rate Counter ({rateLimitBucket.count}/60)
                  </button>
                </div>

                {/* Stateless FastAPI Instances */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {apiInstances.map((inst) => (
                    <div
                      key={inst.id}
                      className={`p-4 rounded-md border flex items-center justify-between ${
                        inst.healthy
                          ? 'border-slate-800 bg-slate-950'
                          : 'border-red-900/60 bg-red-950/20'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-mono font-semibold text-white">{inst.id}</div>
                        <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                          Status: {inst.healthy ? 'HEALTHY (200 OK)' : 'STOPPED (503)'} · Handled: {inst.handledRequests}
                        </div>
                      </div>
                      <button
                        onClick={() =>
                          setApiInstances((prev) =>
                            prev.map((item) =>
                              item.id === inst.id ? { ...item, healthy: !item.healthy } : item
                            )
                          )
                        }
                        className={`px-2.5 py-1 text-xs font-medium rounded border cursor-pointer ${
                          inst.healthy
                            ? 'border-slate-700 text-slate-300 hover:bg-slate-800'
                            : 'border-emerald-700 text-emerald-300 hover:bg-emerald-950'
                        }`}
                      >
                        {inst.healthy ? 'Stop Instance' : 'Start Instance'}
                      </button>
                    </div>
                  ))}
                </div>

                {/* API Key Request Bar */}
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex-1 min-w-[260px]">
                    <input
                      type="text"
                      placeholder="Authorization: Bearer tf_live_xxxxxxxxxxxxxxxx"
                      value={publicApiKeyInput}
                      onChange={(e) => setPublicApiKeyInput(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <button
                    onClick={() => handleCallPublicApi(1)}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Send 1 Request
                  </button>
                  <button
                    onClick={() => handleCallPublicApi(25)}
                    className="px-4 py-2 border border-amber-700/80 bg-amber-950/30 hover:bg-amber-900/40 text-amber-200 text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                  >
                    Burst 25 Requests (Trigger 429)
                  </button>
                </div>

                {/* Gateway Response Inspector */}
                {lastGatewayResponse && (
                  <div className="border border-slate-800 rounded-md bg-slate-950 p-4 font-mono text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                      <span
                        className={
                          lastGatewayResponse.status === 200
                            ? 'text-emerald-400 font-semibold'
                            : lastGatewayResponse.status === 429
                            ? 'text-amber-400 font-semibold'
                            : 'text-red-400 font-semibold'
                        }
                      >
                        HTTP {lastGatewayResponse.status} · Routed to {lastGatewayResponse.instance} ·{' '}
                        {lastGatewayResponse.durationMs}ms
                      </span>
                      <span className="text-slate-400">
                        request_id={lastGatewayResponse.requestId}
                      </span>
                    </div>
                    <div className="text-slate-400">
                      {Object.entries(lastGatewayResponse.headers).map(([k, v]) => (
                        <span key={k} className="mr-4 inline-block">
                          {k}: <span className="text-slate-200">{v}</span>
                        </span>
                      ))}
                    </div>
                    <pre className="text-slate-200 overflow-x-auto pt-2">
                      {JSON.stringify(lastGatewayResponse.body, null, 2)}
                    </pre>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: ORGANIZATIONS */}
          {activeTab === 'organizations' && (
            <div className="space-y-8">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">Organizations (Multi-Tenant Isolation)</h1>
                <p className="text-xs text-slate-400 mt-1">
                  A user can belong to multiple organizations with distinct roles. Switching organizations immediately scopes all queries and security checks.
                </p>
              </div>

              <form onSubmit={handleCreateOrganization} className="flex flex-wrap gap-3 max-w-xl">
                <input
                  type="text"
                  required
                  maxLength={100}
                  placeholder="New Organization Name (e.g. Vertex BioLabs)"
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Create Organization
                </button>
              </form>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Organization Name</th>
                      <th className="py-2.5 px-4 font-medium">Tenant ID</th>
                      <th className="py-2.5 px-4 font-medium">Slug</th>
                      <th className="py-2.5 px-4 font-medium">Created At</th>
                      <th className="py-2.5 px-4 font-medium text-right">Context Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-sm">
                    {organizations.map((org) => (
                      <tr key={org.id} className="hover:bg-slate-900/30">
                        <td className="py-3 px-4 font-medium text-white">{org.name}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-400">{org.id}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-300">{org.slug}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums">
                          {formatTimestamp(org.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {org.id === selectedOrgId ? (
                            <span className="text-xs font-mono text-emerald-400">Active Tenant</span>
                          ) : (
                            <button
                              onClick={() => setSelectedOrgId(org.id)}
                              className="px-3 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white rounded cursor-pointer"
                            >
                              Switch Context
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: PROJECTS */}
          {activeTab === 'projects' && currentOrg && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-xl font-semibold text-white">
                    Projects · {currentOrg.name}
                  </h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Scoped to <code className="font-mono text-slate-300">organization_id={currentOrg.id}</code>. Requires <code className="font-mono text-slate-300">project:create</code> to add and <code className="font-mono text-slate-300">project:delete</code> to remove.
                  </p>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Filter projects..."
                    value={projectSearch}
                    onChange={(e) => {
                      setProjectSearch(e.target.value);
                      setProjectPage(1);
                    }}
                    className="bg-slate-900 border border-slate-700 rounded-md pl-8 pr-3 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <form onSubmit={handleCreateProject} className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  required
                  maxLength={120}
                  placeholder="Project Name (e.g. Billing API v2)"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
                />
                <input
                  type="text"
                  maxLength={1000}
                  placeholder="Description"
                  value={newProjectDesc}
                  onChange={(e) => setNewProjectDesc(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Create Project
                </button>
              </form>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Project Name</th>
                      <th className="py-2.5 px-4 font-medium">Description</th>
                      <th className="py-2.5 px-4 font-medium">Project ID</th>
                      <th className="py-2.5 px-4 font-medium">Created</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-sm">
                    {paginatedProjects.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                          No projects found in this organization. Create one above.
                        </td>
                      </tr>
                    ) : (
                      paginatedProjects.map((proj) => (
                        <tr key={proj.id} className="hover:bg-slate-900/30">
                          <td className="py-3 px-4 font-medium text-white">{proj.name}</td>
                          <td className="py-3 px-4 text-xs text-slate-400">{proj.description || '—'}</td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-400">{proj.id}</td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums">
                            {formatTimestamp(proj.createdAt)}
                          </td>
                          <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                            <button
                              onClick={() => {
                                setSelectedProjectIdFilter(proj.id);
                                setNewTaskProjectId(proj.id);
                                setActiveTab('tasks');
                              }}
                              className="px-2.5 py-1 text-xs text-blue-400 hover:underline cursor-pointer"
                            >
                              View Tasks
                            </button>
                            <button
                              onClick={() => handleDeleteProject(proj.id, proj.name)}
                              className="px-2.5 py-1 text-xs text-red-400 hover:text-red-300 cursor-pointer"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination Controls (Max limit<=100 enforced) */}
              <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
                <span>
                  Showing {paginatedProjects.length} of {filteredProjects.length} projects (page={projectPage}, limit={PAGE_LIMIT}, max_limit=100)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    disabled={projectPage <= 1}
                    onClick={() => setProjectPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 border border-slate-800 rounded disabled:opacity-40 hover:bg-slate-900 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span>Page {projectPage}</span>
                  <button
                    disabled={projectPage * PAGE_LIMIT >= filteredProjects.length}
                    onClick={() => setProjectPage((p) => p + 1)}
                    className="p-1.5 border border-slate-800 rounded disabled:opacity-40 hover:bg-slate-900 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: TASKS */}
          {activeTab === 'tasks' && currentOrg && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-xl font-semibold text-white">Tasks · {currentOrg.name}</h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Dual-verified for both <code className="font-mono text-slate-300">task.organization_id</code> and <code className="font-mono text-slate-300">project.organization_id</code>.
                  </p>
                </div>

                {/* Interactive Segmented Filter Controls */}
                <div className="flex items-center gap-2">
                  <select
                    value={selectedProjectIdFilter}
                    onChange={(e) => setSelectedProjectIdFilter(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="ALL">All Projects</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-md">
                    {(['ALL', 'TODO', 'IN_PROGRESS', 'DONE'] as const).map((st) => (
                      <button
                        key={st}
                        onClick={() => setTaskStatusFilter(st)}
                        className={`px-2.5 py-1 text-xs font-mono rounded transition-colors cursor-pointer ${
                          taskStatusFilter === st
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {projects.length === 0 ? (
                <div className="p-6 border border-slate-800 rounded-lg text-xs text-slate-400">
                  Create a project first before adding tasks.
                </div>
              ) : (
                <form onSubmit={handleCreateTask} className="grid grid-cols-1 md:grid-cols-5 gap-3">
                  <select
                    value={newTaskProjectId}
                    onChange={(e) => setNewTaskProjectId(e.target.value)}
                    required
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        Project: {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    maxLength={200}
                    placeholder="Task Title"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white"
                  />
                  <select
                    value={newTaskPriority}
                    onChange={(e) => setNewTaskPriority(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH')}
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white font-mono"
                  >
                    <option value="LOW">Priority: LOW</option>
                    <option value="MEDIUM">Priority: MEDIUM</option>
                    <option value="HIGH">Priority: HIGH</option>
                  </select>
                  <input
                    type="text"
                    maxLength={254}
                    placeholder="Assignee email"
                    value={newTaskAssignee}
                    onChange={(e) => setNewTaskAssignee(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Add Task
                  </button>
                </form>
              )}

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Task Title</th>
                      <th className="py-2.5 px-4 font-medium">Project</th>
                      <th className="py-2.5 px-4 font-medium">Metadata</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-sm">
                    {filteredTasks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                          No tasks matching current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredTasks.map((t) => {
                        const projName = projects.find((p) => p.id === t.projectId)?.name || t.projectId;
                        return (
                          <tr key={t.id} className="hover:bg-slate-900/30">
                            <td className="py-3 px-4 font-medium text-white">{t.title}</td>
                            <td className="py-3 px-4 text-xs text-slate-300">{projName}</td>
                            {/* Zero-Pill Unboxed Metadata with typographic separators */}
                            <td className="py-3 px-4 text-xs text-slate-400 font-mono">
                              <span>Priority {t.priority}</span>
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span>{t.assignedTo}</span>
                            </td>
                            <td className="py-3 px-4">
                              <select
                                value={t.status}
                                onChange={(e) =>
                                  handleUpdateTaskStatus(
                                    t,
                                    e.target.value as 'TODO' | 'IN_PROGRESS' | 'DONE'
                                  )
                                }
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200"
                              >
                                <option value="TODO">TODO</option>
                                <option value="IN_PROGRESS">IN_PROGRESS</option>
                                <option value="DONE">DONE</option>
                              </select>
                            </td>
                            <td className="py-3 px-4 text-right">
                              <button
                                onClick={() => handleDeleteTask(t)}
                                className="text-xs text-red-400 hover:text-red-300 cursor-pointer"
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: TEAM MEMBERS & RBAC */}
          {activeTab === 'members' && currentOrg && (
            <div className="space-y-8">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">Team Members & RBAC Matrix</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Roles are bound to <code className="font-mono text-slate-300">organization_members</code>, never globally on the user.
                </p>
              </div>

              <form onSubmit={handleInviteMember} className="flex flex-wrap gap-3 max-w-2xl">
                <input
                  type="email"
                  required
                  placeholder="teammate@company.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as RoleType)}
                  className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white font-mono"
                >
                  <option value="ADMIN">ADMIN</option>
                  <option value="MEMBER">MEMBER</option>
                  <option value="VIEWER">VIEWER</option>
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                >
                  Invite Member
                </button>
              </form>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Email</th>
                      <th className="py-2.5 px-4 font-medium">User ID</th>
                      <th className="py-2.5 px-4 font-medium">Organization Role</th>
                      <th className="py-2.5 px-4 font-medium">Joined</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-sm">
                    {members.map((m) => (
                      <tr key={m.id} className="hover:bg-slate-900/30">
                        <td className="py-3 px-4 font-medium text-white">{m.email}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-400">{m.userId}</td>
                        <td className="py-3 px-4">
                          <select
                            value={m.role}
                            onChange={(e) => handleUpdateMemberRole(m, e.target.value as RoleType)}
                            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200"
                          >
                            <option value="OWNER">OWNER</option>
                            <option value="ADMIN">ADMIN</option>
                            <option value="MEMBER">MEMBER</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums">
                          {formatTimestamp(m.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {m.userId !== user.uid && (
                            <button
                              onClick={() => handleRemoveMember(m)}
                              className="text-xs text-red-400 hover:text-red-300 cursor-pointer"
                            >
                              Remove
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* RBAC Permission Reference Table */}
              <div className="border border-slate-800 rounded-lg p-5 bg-slate-900/20">
                <h2 className="text-sm font-semibold text-white mb-3">
                  Enforced Permission Matrix (<code className="font-mono text-xs">require_permission(...)</code>)
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs font-mono">
                  {(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as RoleType[]).map((r) => (
                    <div key={r} className="p-3 border border-slate-800 rounded bg-slate-950">
                      <div className="font-semibold text-white mb-2 pb-1.5 border-b border-slate-800">
                        Role: {r}
                      </div>
                      <ul className="space-y-1 text-slate-400">
                        {ROLE_PERMISSIONS[r].map((perm) => (
                          <li key={perm}>· {perm}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: API KEYS */}
          {activeTab === 'api-keys' && currentOrg && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">API Keys · SHA-256 Hashed Storage</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Raw API keys (<code className="font-mono text-slate-300">tf_live_...</code>) are never stored in the database. Only <code className="font-mono text-slate-300">key_hash</code> (SHA-256) and <code className="font-mono text-slate-300">key_prefix</code> are persisted.
                </p>
              </div>

              {newlyGeneratedRawKey && (
                <div className="p-4 border border-emerald-700/80 bg-emerald-950/30 rounded-lg space-y-2">
                  <div className="text-xs font-semibold text-emerald-300">
                    One-Time Raw API Key Secret (Copy now — will not be shown again)
                  </div>
                  <div className="flex items-center gap-3">
                    <code className="flex-1 p-2.5 bg-slate-950 border border-slate-800 rounded font-mono text-xs text-white select-all">
                      {newlyGeneratedRawKey}
                    </code>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(newlyGeneratedRawKey);
                        setCopiedKey(true);
                        setTimeout(() => setCopiedKey(false), 2000);
                      }}
                      className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedKey ? 'Copied' : 'Copy Key'}
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleCreateApiKey} className="flex flex-wrap gap-3 max-w-xl">
                <input
                  type="text"
                  required
                  maxLength={100}
                  placeholder="Key Description (e.g. CI/CD Deployment Pipeline)"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-white"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer"
                >
                  Generate API Key
                </button>
              </form>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Name</th>
                      <th className="py-2.5 px-4 font-medium">Prefix</th>
                      <th className="py-2.5 px-4 font-medium">Stored SHA-256 Hash</th>
                      <th className="py-2.5 px-4 font-medium">Status & Expiry</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-sm">
                    {apiKeys.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-xs text-slate-500">
                          No API keys generated yet.
                        </td>
                      </tr>
                    ) : (
                      apiKeys.map((k) => (
                        <tr key={k.id} className="hover:bg-slate-900/30">
                          <td className="py-3 px-4 font-medium text-white">{k.name}</td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-300">{k.keyPrefix}...</td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-500 truncate max-w-[200px]">
                            {k.keyHash}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-400 tabular-nums">
                            <span className={k.status === 'ACTIVE' ? 'text-emerald-400' : 'text-red-400'}>
                              {k.status}
                            </span>
                            <span className="mx-1.5">·</span>
                            <span>Expires {k.expiresAt}</span>
                          </td>
                          <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                            {k.status === 'ACTIVE' && (
                              <>
                                <button
                                  onClick={() => handleRotateApiKey(k)}
                                  className="text-xs text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RefreshCw className="w-3 h-3" /> Rotate
                                </button>
                                <button
                                  onClick={() => handleRevokeApiKey(k)}
                                  className="text-xs text-red-400 hover:underline cursor-pointer"
                                >
                                  Revoke
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 7: API USAGE */}
          {activeTab === 'usage' && currentOrg && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">API Usage & Telemetry Summary</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Tracks <code className="font-mono text-slate-300">organization_id</code>, <code className="font-mono text-slate-300">endpoint</code>, <code className="font-mono text-slate-300">method</code>, <code className="font-mono text-slate-300">status_code</code>, and <code className="font-mono text-slate-300">response_time</code> without logging sensitive request bodies.
                </p>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Requests This Month</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {usageMetrics.total}
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Successful (2xx)</div>
                  <div className="text-2xl font-semibold text-emerald-400 font-mono tabular-nums mt-1">
                    {usageMetrics.success}
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Failed / Rate Limited (4xx/5xx)</div>
                  <div className="text-2xl font-semibold text-amber-400 font-mono tabular-nums mt-1">
                    {usageMetrics.failed}
                  </div>
                </div>
                <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30">
                  <div className="text-xs text-slate-400">Average Response Time</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {usageMetrics.avgMs} ms
                  </div>
                </div>
              </div>

              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Method & Endpoint</th>
                      <th className="py-2.5 px-4 font-medium">Credential Prefix</th>
                      <th className="py-2.5 px-4 font-medium">Status Code</th>
                      <th className="py-2.5 px-4 font-medium text-right">Latency</th>
                      <th className="py-2.5 px-4 font-medium text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-xs font-mono">
                    {usageRecords.slice(0, 30).map((r) => (
                      <tr key={r.id} className="hover:bg-slate-900/30">
                        <td className="py-2.5 px-4 text-white">
                          {r.method} {r.endpoint}
                        </td>
                        <td className="py-2.5 px-4 text-slate-400">{r.apiKeyPrefix}</td>
                        <td className="py-2.5 px-4">
                          <span
                            className={
                              r.statusCode < 400
                                ? 'text-emerald-400'
                                : r.statusCode === 429
                                ? 'text-amber-400'
                                : 'text-red-400'
                            }
                          >
                            {r.statusCode}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right text-slate-300 tabular-nums">
                          {r.responseTimeMs} ms
                        </td>
                        <td className="py-2.5 px-4 text-right text-slate-400 tabular-nums">
                          {formatTimestamp(r.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 8: WEBHOOKS & RETRIES */}
          {activeTab === 'webhooks' && currentOrg && (
            <div className="space-y-8">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">
                  Outgoing Webhooks · HMAC-SHA256 Signatures & Retry Queue
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Events are queued to Celery workers and signed with <code className="font-mono text-slate-300">X-TeamFlow-Signature: sha256=...</code>. Failed deliveries follow bounded backoff (Attempt 1 → 5s → Attempt 2 → 30s → Attempt 3).
                </p>
              </div>

              {newlyGeneratedWebhookSecret && (
                <div className="p-4 border border-emerald-700/80 bg-emerald-950/30 rounded-lg space-y-1">
                  <div className="text-xs font-semibold text-emerald-300">
                    Webhook HMAC Signing Secret (Shown Once)
                  </div>
                  <code className="block p-2 bg-slate-950 rounded font-mono text-xs text-white select-all">
                    {newlyGeneratedWebhookSecret}
                  </code>
                </div>
              )}

              <form onSubmit={handleCreateWebhook} className="space-y-4 max-w-2xl border border-slate-800 p-5 rounded-lg bg-slate-900/20">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Destination Endpoint URL</label>
                  <input
                    type="url"
                    required
                    value={newWebhookUrl}
                    onChange={(e) => setNewWebhookUrl(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">Subscribed Events</label>
                  <div className="flex flex-wrap gap-2">
                    {AVAILABLE_WEBHOOK_EVENTS.map((ev) => {
                      const active = selectedWebhookEvents.includes(ev);
                      return (
                        <button
                          type="button"
                          key={ev}
                          onClick={() =>
                            setSelectedWebhookEvents((prev) =>
                              active ? prev.filter((x) => x !== ev) : [...prev, ev]
                            )
                          }
                          className={`px-2.5 py-1 text-xs font-mono rounded border cursor-pointer ${
                            active
                              ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                              : 'bg-slate-950 border-slate-800 text-slate-400'
                          }`}
                        >
                          {ev}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-md cursor-pointer"
                >
                  Register Webhook Endpoint
                </button>
              </form>

              {/* Registered Endpoints */}
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Target URL</th>
                      <th className="py-2.5 px-4 font-medium">Subscribed Events</th>
                      <th className="py-2.5 px-4 font-medium">Signing Secret Prefix</th>
                      <th className="py-2.5 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-xs">
                    {webhooks.map((w) => (
                      <tr key={w.id}>
                        <td className="py-3 px-4 font-mono text-white">{w.url}</td>
                        <td className="py-3 px-4 font-mono text-slate-400">{w.events.join(' · ')}</td>
                        <td className="py-3 px-4 font-mono text-slate-400">{w.secretPrefix}...</td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={() => handleDeleteWebhook(w.id)}
                            className="text-red-400 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Reliability & Idempotency Controls */}
              <div className="p-4 border border-slate-800 rounded-lg bg-slate-900/30 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={simulateWebhookFailure}
                      onChange={(e) => setSimulateWebhookFailure(e.target.checked)}
                      className="rounded border-slate-700"
                    />
                    <span>Simulate Customer Endpoint Outage (Return HTTP 503 to test retry backoff)</span>
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={idempotencyKeyInput}
                    onChange={(e) => setIdempotencyKeyInput(e.target.value)}
                    placeholder="Idempotency-Key"
                    className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                  <button
                    onClick={handleTriggerIdempotentWebhook}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded whitespace-nowrap cursor-pointer"
                  >
                    Send Event with Idempotency-Key
                  </button>
                </div>
              </div>

              {/* Webhook Deliveries Log */}
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Event ID & Type</th>
                      <th className="py-2.5 px-4 font-medium">X-TeamFlow-Signature</th>
                      <th className="py-2.5 px-4 font-medium">Attempt & Status</th>
                      <th className="py-2.5 px-4 font-medium text-right">Worker Retry</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-xs font-mono">
                    {deliveries.map((d) => (
                      <tr key={d.id}>
                        <td className="py-3 px-4 text-white">
                          {d.eventId} · <span className="text-blue-400">{d.eventType}</span>
                        </td>
                        <td className="py-3 px-4 text-slate-400 truncate max-w-[240px]">
                          {d.signatureHeader}
                        </td>
                        <td className="py-3 px-4 tabular-nums">
                          <span>Attempt {d.attemptCount}/3</span>
                          <span className="mx-1.5">·</span>
                          <span
                            className={
                              d.status === 'DELIVERED'
                                ? 'text-emerald-400'
                                : d.status === 'DEAD_LETTER'
                                ? 'text-red-400'
                                : 'text-amber-400'
                            }
                          >
                            {d.status} (HTTP {d.responseStatus})
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          {d.status === 'FAILED_RETRYING' && (
                            <button
                              onClick={() => handleRetryDelivery(d)}
                              className="px-2.5 py-1 bg-amber-950/60 border border-amber-700 text-amber-200 rounded hover:bg-amber-900/60 cursor-pointer"
                            >
                              Execute Next Retry ({d.attemptCount === 1 ? '+5s' : '+30s'})
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 9: AUDIT LOGS */}
          {activeTab === 'audit-logs' && currentOrg && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-xl font-semibold text-white">Immutable Security Audit Logs</h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Restricted to roles with <code className="font-mono text-slate-300">audit:read</code> (<code className="font-mono text-slate-300">OWNER</code> and <code className="font-mono text-slate-300">ADMIN</code>). Update and delete operations are permanently blocked in database security rules.
                  </p>
                </div>
                <input
                  type="text"
                  placeholder="Search action or actor..."
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-md px-3 py-1.5 text-xs text-white"
                />
              </div>

              {!hasPermission(effectiveRole, 'audit:read') ? (
                <div className="p-6 border border-red-900/60 bg-red-950/20 rounded-lg text-xs text-red-200 flex items-center gap-2">
                  <Lock className="w-4 h-4" />
                  <span>
                    403 Forbidden: Your current role ({effectiveRole}) does not have the &apos;audit:read&apos; permission. Switch back to OWNER or ADMIN in the sidebar to inspect security logs.
                  </span>
                </div>
              ) : (
                <div className="border border-slate-800 rounded-lg overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                        <th className="py-2.5 px-4 font-medium">Action</th>
                        <th className="py-2.5 px-4 font-medium">Actor</th>
                        <th className="py-2.5 px-4 font-medium">Resource</th>
                        <th className="py-2.5 px-4 font-medium">Request ID & IP</th>
                        <th className="py-2.5 px-4 font-medium text-right">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 text-xs font-mono">
                      {filteredAuditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-900/30">
                          <td className="py-2.5 px-4 text-blue-400 font-semibold">{log.action}</td>
                          <td className="py-2.5 px-4 text-white">{log.userEmail}</td>
                          <td className="py-2.5 px-4 text-slate-300">
                            {log.resourceType}:{log.resourceId}
                          </td>
                          <td className="py-2.5 px-4 text-slate-400">
                            {log.requestId} · {log.ipAddress}
                          </td>
                          <td className="py-2.5 px-4 text-right text-slate-400 tabular-nums">
                            {formatTimestamp(log.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 10: FASTAPI, DOCKER & SECURITY ARCHITECTURE CODE */}
          {activeTab === 'architecture' && (
            <div className="space-y-8">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-white">
                  Modular FastAPI Backend, Docker Compose & Zero-Trust Verification Suite
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Inspect the complete modular monolith files (`docker-compose.yml`, `nginx.conf`, SQLAlchemy 2.x pool, Redis rate limiter, Celery HMAC worker, Pytest suite) and the 12 adversarial payload tests.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
                <div className="space-y-1.5">
                  {BACKEND_REFERENCE_FILES.map((file) => (
                    <button
                      key={file.path}
                      onClick={() => setSelectedRefFile(file.path)}
                      className={`w-full text-left px-3 py-2 rounded-md text-xs font-mono transition-colors cursor-pointer ${
                        selectedRefFile === file.path
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-900/50 text-slate-300 hover:bg-slate-900'
                      }`}
                    >
                      {file.path}
                    </button>
                  ))}
                </div>

                <div className="lg:col-span-3 border border-slate-800 rounded-lg bg-slate-950 p-5 space-y-3">
                  {BACKEND_REFERENCE_FILES.filter((f) => f.path === selectedRefFile).map((file) => (
                    <div key={file.path} className="space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                        <div>
                          <div className="text-sm font-mono font-semibold text-white">{file.path}</div>
                          <div className="text-xs text-slate-400 mt-0.5">{file.description}</div>
                        </div>
                        <button
                          onClick={() => navigator.clipboard.writeText(file.content)}
                          className="px-2.5 py-1 text-xs font-mono border border-slate-700 rounded hover:bg-slate-900 text-slate-300 cursor-pointer"
                        >
                          Copy File
                        </button>
                      </div>
                      <pre className="text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
                        {file.content}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>

              {/* Dirty Dozen Security Test Matrix */}
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <div className="p-4 bg-slate-900/40 border-b border-slate-800">
                  <h2 className="text-sm font-semibold text-white">
                    Zero-Trust Security Verification Suite (Dirty Dozen Adversarial Payloads)
                  </h2>
                </div>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                      <th className="py-2.5 px-4 font-medium">ID</th>
                      <th className="py-2.5 px-4 font-medium">Adversarial Attack Vector</th>
                      <th className="py-2.5 px-4 font-medium">Target Path</th>
                      <th className="py-2.5 px-4 font-medium">Enforced Rule Gate</th>
                      <th className="py-2.5 px-4 font-medium text-right">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-xs font-mono">
                    {DIRTY_DOZEN_SECURITY_TESTS.map((tc) => (
                      <tr key={tc.id}>
                        <td className="py-2.5 px-4 text-slate-400">{tc.id}</td>
                        <td className="py-2.5 px-4 text-white font-sans">{tc.name}</td>
                        <td className="py-2.5 px-4 text-slate-400">{tc.collectionPath}</td>
                        <td className="py-2.5 px-4 text-slate-300">{tc.enforcedByRule}</td>
                        <td className="py-2.5 px-4 text-right text-emerald-400">
                          {tc.expectedResult}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
