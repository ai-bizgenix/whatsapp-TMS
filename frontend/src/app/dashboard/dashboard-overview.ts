type Person = { id: string; name: string };
type Supervisor = Person & { employeeId: string | null };
type TaskCounts = { inProgress: number; completed: number; overdue: number };
type TaskItem = { id: string; taskId: string; title: string };
type ReportItem = TaskItem & { supervisorName: string; date: string };
type ReviewItem = TaskItem & { employeeName: string; date: string };

export type AdminOverview = {
  role: 'ADMIN';
  companyId: string;
  reporting: {
    date: string;
    submittedSupervisors: Supervisor[];
    missingSupervisors: Supervisor[];
    missingDepartments: (Person & { employees: Person[] })[];
  };
  pending: {
    awaitingReview: ReportItem[];
    reschedules: TaskItem[];
    returned: ReportItem[];
  };
  tasks: TaskCounts;
  repeat: { active: number; paused: number };
};

export type SupervisorOverview = {
  role: 'SUPERVISOR';
  companyId: string;
  reporting: {
    date: string;
    submittedEmployees: Person[];
    missingEmployees: Person[];
    noEligibleEmployees: Person[];
  };
  reviews: { awaiting: ReviewItem[]; rejected: ReviewItem[]; resubmitted: ReviewItem[] };
  report: {
    date: string;
    submittedAt: string | null;
    followUpPending: boolean;
    pendingDecisions: ReportItem[];
    returned: ReportItem[];
  };
  tasks: TaskCounts & { temporaryAssignments: number };
};

export type DashboardOverview = AdminOverview | SupervisorOverview;
