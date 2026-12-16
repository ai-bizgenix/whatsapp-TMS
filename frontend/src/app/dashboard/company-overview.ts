import type { Company } from '../companies/company-types';

const concurrency = 4;

export async function loadCompanyOverviews<T>(
  companies: readonly Company[],
  load: (company: Company) => Promise<T>,
  publish: (companyId: string, result: T | null) => void,
  isCurrent: () => boolean,
) {
  let next = 0;

  async function loadNext() {
    while (isCurrent() && next < companies.length) {
      const company = companies[next++];
      const result = await load(company).catch(() => null);
      if (isCurrent()) publish(company.id, result);
    }
  }

  await Promise.all(Array.from({ length: Math.min(companies.length, concurrency) }, loadNext));
}
