import type { Placement } from '../companies/organization-api';

export type Employee = {
  id: string;
  name: string;
  email: string;
  phone: string;
  whatsappVerified?: boolean | null;
  roles: string[];
  active: boolean;
  hasLoginAccess?: boolean;
  loginEmail?: string;
  companyId: string;
  companyName: string;
  department: string;
  supervisorDepartments?: string[];
  organizationAssignments?: Placement[];
  supervisedDepartmentIds?: string[];
  sharedAccount?: boolean;
};
export type TaskTypeLocal = 'SIMPLE';
export type ForwardedAssignment = { assignmentId: string; employeeId: string; name: string };
export type TemporaryEmployee = {
  id: string;
  name: string;
  companyId: string;
  departmentId: string;
  createdByUserId: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  archivedByUserId: string | null;
  companyName?: string;
  departmentName?: string;
  creatorName?: string;
};
export type TaskProgressPreview = {
  updateId: string;
  note: string | null;
  status: 'PROGRESS' | 'COMPLETED';
  recordedAt: string;
  hasPhoto: boolean;
};
export type TaskTemporaryEmployee = {
  id: string;
  name: string;
  active: boolean;
  assignmentId: string;
  assignmentType: 'TEMPORARY';
  status?: Task['status'];
  assignedByUserId?: string | null;
  assignedByName?: string | null;
  assignedSupervisorUserId?: string | null;
  assignedSupervisorName?: string | null;
  canRecordProgress?: boolean;
  canRequestReschedule?: boolean;
  frozen?: boolean;
  dueDate?: string | null;
  latestProgress?: TaskProgressPreview | null;
  reporting?: {
    collectorEmployeeId: string | null;
    collectorName: string | null;
    revision: number;
    submitted: boolean;
  } | null;
};
export type ReportingAssignment = {
  assignmentId: string;
  temporaryEmployeeId: string;
  temporaryEmployeeName: string;
  status: Task['status'];
  revision: number;
  submitted: boolean;
  awaitingDailySubmission: boolean;
  hierarchyCompleted: boolean;
  canRequestReschedule?: boolean;
  frozen?: boolean;
  dueDate?: string | null;
};
export type Task = {
  id: string;
  referenceId: string;
  title: string;
  description: string;
  type: TaskTypeLocal;
  status: 'IN_PROGRESS' | 'COMPLETED';
  awaitingDailySubmission?: boolean;
  hierarchyCompleted?: boolean;
  latestSupervisorProgress?: TaskProgressPreview | null;
  isImportant?: boolean;
  companyId: string;
  companyName: string;
  assignedEmployeeIds: string[];
  temporaryEmployeeIds?: string[];
  temporaryEmployees?: TaskTemporaryEmployee[];
  reportingAssignments?: ReportingAssignment[];
  ownAssignmentStatus?: Task['status'] | null;
  ownAssignmentInTab?: boolean;
  ownAssignmentId?: string | null;
  ownAssignmentFrozen?: boolean;
  canRequestReschedule?: boolean;
  shopId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  assignedByName?: string | null;
  creatorId?: string | null;
  creatorName?: string | null;
  originalAssignerId?: string | null;
  originalAssignerName?: string | null;
  currentAssignerId?: string | null;
  currentAssignerName?: string | null;
  assignedEmployees: Pick<Employee, 'id' | 'name' | 'roles' | 'active'>[];
  createdAt?: string | null;
  dueDate: string | null;
  canManage?: boolean;
  canDelete?: boolean;
  canForward?: boolean;
  forwardedByMe?: boolean;
  isForwarded?: boolean;
  forwardedAssignments?: ForwardedAssignment[];
  forwardedTemporaryAssignments?: { assignmentId: string; temporaryEmployeeId: string; name: string }[];
};
export type TaskWrite = {
  title: string;
  description: string;
  assignedEmployeeIds: string[];
  temporaryEmployeeIds?: string[];
  dueDate?: string | null;
  isImportant: boolean;
  departmentId: string | null;
  shopId?: string | null;
};
export type TaskEdit = TaskWrite & {
  removeForwardedAssignmentIds?: string[];
  reassignEmployeeIds?: string[];
};
export type NotificationLog = {
  id: string;
  category: string;
  message: string;
  status: 'SENT' | 'FAILED' | null;
  direction: 'INBOUND' | 'OUTBOUND';
  state: string;
  deliveryStatus: string | null;
  channel: 'WHATSAPP' | 'SYSTEM';
  recipientRoles: string[];
  createdAt: string;
};
export type PaginatedResponse<T> = { items: T[]; total: number; page: number; perPage: number };
export type Meta = { roles: string[]; taskTypes: TaskTypeLocal[] };
export type SectionKey =
  | 'overview'
  | 'tasks'
  | 'repeat-tasks'
  | 'assistance'
  | 'companies'
  | 'daily-reports'
  | 'activity'
  | 'employees'
  | 'owners'
  | 'account';
export type NavItem = { key: SectionKey; label: string };
