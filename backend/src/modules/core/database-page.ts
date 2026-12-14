import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { listPagination } from './core.service';

export type PageQuery = { page?: string; perPage?: string };
type Pagination = NonNullable<ReturnType<typeof listPagination>>;
export type DatabasePage<T> = Pagination & { items: T[]; total: number };

export function readPagination(query: PageQuery) {
  if (
    (query.page !== undefined && typeof query.page !== 'string') ||
    (query.perPage !== undefined && typeof query.perPage !== 'string')
  ) {
    throw new BadRequestException('Invalid pagination.');
  }
  return listPagination(query);
}

// The query and ordering come from service-owned SQL. Only bind values come from requests.
export async function databasePage<T extends { id: string }>(
  manager: EntityManager,
  sql: string,
  parameters: unknown[],
  order: string,
  { page, perPage }: Pagination,
): Promise<DatabasePage<T>> {
  const limit = '$' + (parameters.length + 1);
  const requested = '$' + (parameters.length + 2);
  const rows: (T & { __total: number; __page: number })[] = await manager.query(
    `WITH matched AS NOT MATERIALIZED (${sql}),
       counted AS (SELECT count(*)::int AS total FROM matched),
       page_state AS (
         SELECT total, LEAST(${requested}::bigint, GREATEST(1, ceil(total::numeric / ${limit}::int)))::int AS page
         FROM counted
       )
     SELECT page_state.total AS __total, page_state.page AS __page, item.*
     FROM page_state
     LEFT JOIN LATERAL (
       SELECT * FROM matched ORDER BY ${order}
       LIMIT ${limit} OFFSET ((page_state.page::bigint - 1) * ${limit})
     ) item ON true
     ORDER BY ${order}`,
    [...parameters, perPage, page],
  );
  const { __total: total, __page: actualPage } = rows[0];
  const items = total
    ? rows.map((row) => {
        const item = { ...row };
        Reflect.deleteProperty(item, '__total');
        Reflect.deleteProperty(item, '__page');
        return item;
      })
    : [];
  return { items, total, page: actualPage, perPage };
}
