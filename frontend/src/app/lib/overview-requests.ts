import type { NotificationLog, PaginatedResponse, Task } from '../dashboard/types';

type ApiClient = <T>(path: string, init?: RequestInit) => Promise<T>;

export function loadOverviewRequests(
  client: ApiClient,
  signal: AbortSignal,
  isCurrent: () => boolean = () => true,
) {
  // The period-count consumer needs the existing 100-row population, not only the recent 20.
  return Promise.all([
    client<Task[]>('/tasks', { signal }),
    client<PaginatedResponse<NotificationLog>>('/reports/notification-logs?page=1&perPage=100', {
      signal,
    }).catch((error: unknown) => {
      if (signal.aborted || !isCurrent()) throw error;
      // The previous optional extended-history read could fail while recent20 still rendered.
      // Preserve that recovery without issuing the recent20 request on the successful path.
      console.warn('Extended notification history unavailable; retrying recent notifications.');
      return client<PaginatedResponse<NotificationLog>>(
        '/reports/notification-logs?page=1&perPage=20',
        { signal },
      );
    }),
  ]);
}
