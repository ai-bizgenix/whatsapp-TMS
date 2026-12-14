import {
  BadRequestException,
  Injectable,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, id, text, type Actor } from '../core/core.service';
import { hashPassword } from '../auth/credentials';

type CompanyRow = {
  id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  whatsapp_prefix?: string;
};

type CompanyDraft = {
  name: string;
  description: string;
  departments?: string[];
  status: 'active' | 'inactive';
};

type OwnerRow = {
  id: string;
  name: string;
  email: string;
  whatsappNumber: string | null;
  whatsappVerified: boolean;
  role: 'ADMIN';
  active: boolean;
};
type ManagedOwner = OwnerRow & { companies: { id: string; name: string }[] };

function validateDraft(input: unknown): CompanyDraft {
  const draft = input as Partial<CompanyDraft> | null;
  if (
    !draft ||
    typeof draft.name !== 'string' ||
    typeof draft.description !== 'string' ||
    (draft.departments !== undefined && !Array.isArray(draft.departments)) ||
    (draft.status !== 'active' && draft.status !== 'inactive')
  ) {
    throw new BadRequestException('Enter valid company details.');
  }

  const name = draft.name.trim();
  const description = draft.description.trim();
  if (!name || name.length > 120 || description.length > 500) {
    throw new BadRequestException('Check the company name and description.');
  }

  const departments = draft.departments?.map((value) => {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.trim().length > 80
    ) {
      throw new BadRequestException('Enter a valid department name.');
    }
    return value.trim();
  });
  if (
    departments &&
    departments.length !==
      new Set(departments.map((name) => name.toLowerCase())).size
  ) {
    throw new BadRequestException('Department names must be unique.');
  }
  return { name, description, departments, status: draft.status };
}

@Injectable()
export class CompanyService {
  constructor(private readonly core: CoreService) {}

  private async company(manager: EntityManager, companyId: string) {
    const [company]: CompanyRow[] = await manager.query(
      'SELECT id, name, description, is_active, whatsapp_prefix FROM public.companies WHERE id = $1',
      [companyId],
    );
    if (!company) throw new NotFoundException('Company not found.');
    return company;
  }

  private async profile(manager: EntityManager, company: CompanyRow) {
    const departments: Array<{ name: string }> = await manager.query(
      `SELECT min(name) AS name FROM public.departments
       WHERE company_id = $1 AND is_active
       GROUP BY lower(btrim(name)) ORDER BY lower(btrim(name))`,
      [company.id],
    );
    return this.companyProfile(
      company,
      departments.map(({ name }) => name),
    );
  }

  private companyProfile(company: CompanyRow, departments: string[]) {
    return {
      id: company.id,
      name: company.name,
      description: company.description ?? '',
      status: company.is_active ? 'active' : 'inactive',
      whatsappPrefix: company.whatsapp_prefix,
      departments,
    };
  }

  get(actor: Actor, companyId: string) {
    return this.core.scoped(
      actor,
      companyId,
      true,
      async (manager, scope) =>
        this.profile(manager, await this.company(manager, scope.companyId)),
      { allowInactiveCompany: true },
    );
  }

  update(actor: Actor, companyId: string, input: unknown) {
    this.core.requireOwner(actor);
    const draft = validateDraft(input);
    return this.core.scoped(
      actor,
      companyId,
      true,
      async (manager, scope) => {
        const company = await this.company(manager, scope.companyId);
        const isActive = draft.status === 'active';
        await manager.query(
          `UPDATE public.companies
           SET name = $2, description = $3, is_active = $4, updated_at = now()
           WHERE id = $1`,
          [company.id, draft.name, draft.description || null, isActive],
        );
        if (draft.departments)
          await manager.query(
            `UPDATE public.departments d SET is_active = false, updated_at = now()
           WHERE d.company_id = $1 AND d.subcategory_id IS NULL AND d.is_active
             AND NOT EXISTS (
               SELECT 1 FROM unnest($2::text[]) AS selected(name)
               WHERE lower(btrim(d.name)) = lower(selected.name)
             )`,
            [company.id, draft.departments],
          );
        if (draft.departments)
          await manager.query(
            `INSERT INTO public.departments (company_id, name)
           SELECT $1::uuid, selected.name FROM unnest($2::text[]) AS selected(name)
           WHERE NOT EXISTS (
             SELECT 1 FROM public.departments categorized
             WHERE categorized.company_id = $1
               AND categorized.subcategory_id IS NOT NULL
               AND lower(btrim(categorized.name)) = lower(selected.name)
           ) OR EXISTS (
             SELECT 1 FROM public.departments uncategorized
             WHERE uncategorized.company_id = $1
               AND uncategorized.subcategory_id IS NULL
               AND lower(btrim(uncategorized.name)) = lower(selected.name)
           )
           ON CONFLICT (company_id, subcategory_id, lower(btrim(name)))
           DO UPDATE SET name = EXCLUDED.name, is_active = true, updated_at = now()
           WHERE departments.subcategory_id IS NULL AND (NOT departments.is_active OR departments.name <> EXCLUDED.name)`,
            [company.id, draft.departments],
          );
        return this.profile(manager, {
          ...company,
          name: draft.name,
          description: draft.description,
          is_active: isActive,
        });
      },
      { allowInactiveCompany: true, lockCompany: true },
    );
  }
  async list(actor: Actor) {
    if (actor.role !== 'ADMIN') {
      return (await this.core.teamMemberships(actor)).map(
        ({ companyId, companyName }) => ({
          id: companyId,
          name: companyName,
          description: '',
          status: 'active',
          departments: [],
        }),
      );
    }
    this.core.requireOwner(actor);
    const core = this.core;
    const db = await core.db();
    return db.transaction(async (manager) => {
      const ids = await core.membershipIds(manager, actor);
      const companies = [];
      for (const companyId of ids) {
        const [company]: (CompanyRow & { departments: string[] })[] =
          await manager.query(
            `SELECT c.id, c.name, c.description, c.is_active, c.whatsapp_prefix,
                  ARRAY(SELECT min(d.name) FROM public.departments d
                        WHERE d.company_id = c.id AND d.is_active
                        GROUP BY lower(btrim(d.name)) ORDER BY lower(btrim(d.name))) AS departments
           FROM public.companies c WHERE c.id = $1`,
            [companyId],
          );
        if (company)
          companies.push(this.companyProfile(company, company.departments));
      }
      return companies.sort(
        (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
      );
    });
  }

  async listOwners(actor: Actor) {
    this.core.requireOwner(actor);
    const db = await this.core.db();
    return db.transaction(async (manager) =>
      this.readOwners(manager, await this.core.membershipIds(manager, actor)),
    );
  }

  private async readOwners(
    manager: EntityManager,
    companies: string[],
    ownerId?: string,
  ) {
    const owners = new Map<string, ManagedOwner>();
    for (const companyId of companies) {
      const rows: (OwnerRow & { companyName: string })[] = await manager.query(
        `SELECT u.id, u.display_name AS name, u.email, u.whatsapp_number AS "whatsappNumber",
                  (u.whatsapp_verified_at IS NOT NULL) AS "whatsappVerified",
                  u.role, u.is_active AS active, c.name AS "companyName"
           FROM public.company_memberships m JOIN public.users u ON u.id = m.user_id AND u.role = m.role
           JOIN public.companies c ON c.id = m.company_id
           WHERE m.company_id = $1 AND m.role = 'ADMIN' AND m.is_active
             AND ($2::uuid IS NULL OR u.id = $2)`,
        [companyId, ownerId ?? null],
      );
      for (const { companyName, ...owner } of rows) {
        const entry = owners.get(owner.id) ?? { ...owner, companies: [] };
        entry.companies.push({ id: companyId, name: companyName });
        owners.set(owner.id, entry);
      }
    }
    return [...owners.values()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email),
    );
  }

  private async ownerMemberships(manager: EntityManager, ownerId: string) {
    const rows: { company_id: string }[] = await manager.query(
      "SELECT company_id FROM public.company_memberships WHERE user_id = $1 AND role = 'ADMIN' AND is_active ORDER BY company_id",
      [ownerId],
    );
    return rows.map(({ company_id }) => company_id);
  }

  async getOwner(actor: Actor, ownerId: string) {
    this.core.requireOwner(actor);
    const target = id(ownerId);
    const db = await this.core.db();
    return db.transaction(async (manager) => {
      const eligible = await this.core.membershipIds(manager, actor);
      const [owner] = await this.readOwners(manager, eligible, target);
      if (!owner) throw new NotFoundException('Admin not found.');
      const assigned = await this.ownerMemberships(manager, target);
      return {
        ...owner,
        canEdit: assigned.every((companyId) => eligible.includes(companyId)),
        canChangeCompanies: target !== actor.id,
      };
    });
  }

  async updateOwner(actor: Actor, ownerId: string, input: unknown) {
    this.core.requireOwner(actor);
    const target = id(ownerId);
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Enter the Admin details.');
    const draft = input as Record<string, unknown>;
    const name = text(draft.name, 120);
    const email = text(draft.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.includes('\0'))
      throw new BadRequestException('Enter a valid login email.');
    const phone =
      text(draft.whatsappNumber ?? '', 32, false).replace(/[\s()-]/g, '') ||
      null;
    if (phone && !/^\+[1-9]\d{1,14}$/.test(phone))
      throw new BadRequestException(
        'Enter the WhatsApp number with its international country code.',
      );
    if (
      draft.companyIds !== undefined &&
      (!Array.isArray(draft.companyIds) || !draft.companyIds.length)
    )
      throw new BadRequestException('Choose at least one company.');
    const requested = Array.isArray(draft.companyIds)
      ? new Set(draft.companyIds.map(id))
      : undefined;
    const db = await this.core.db();
    try {
      return await db.transaction(async (manager) => {
        // Serialize access changes affecting either account, including mutual edits.
        const accounts: { id: string; email: string }[] = await manager.query(
          "SELECT id, email FROM public.users WHERE id = ANY($1::uuid[]) AND role = 'ADMIN' ORDER BY id FOR UPDATE",
          [[actor.id, target]],
        );
        const appointed = await this.core.membershipIds(manager, actor);
        const eligible = new Set(appointed);
        const owner = accounts.find((account) => account.id === target);
        const current = await this.ownerMemberships(manager, target);
        if (!owner || !current.some((companyId) => eligible.has(companyId)))
          throw new NotFoundException('Admin not found.');
        if (current.some((companyId) => !eligible.has(companyId)))
          throw new ForbiddenException(
            'You must manage every company assigned to this Admin to edit their account.',
          );
        const desired = requested ?? new Set(current);
        if ([...desired].some((companyId) => !eligible.has(companyId)))
          throw new ForbiddenException('Choose only companies you manage.');
        const active = new Set(current);
        const companies = [...new Set([...active, ...desired])].sort();
        const changes = companies.filter(
          (companyId) => active.has(companyId) !== desired.has(companyId),
        );
        if (changes.length && target === actor.id)
          throw new ForbiddenException(
            'Another Admin must change your company access.',
          );

        if (changes.length) {
          let hasActiveCompany = false;
          for (const companyId of companies) {
            const [company]: { is_active: boolean }[] = await manager.query(
              'SELECT is_active FROM public.companies WHERE id = $1 FOR SHARE',
              [companyId],
            );
            if (desired.has(companyId) && company?.is_active)
              hasActiveCompany = true;
            if (
              desired.has(companyId) &&
              !active.has(companyId) &&
              !company?.is_active
            )
              throw new ForbiddenException(
                'Choose only active companies for new access.',
              );
          }
          if (!hasActiveCompany)
            throw new BadRequestException(
              'Keep access to at least one active company.',
            );
          for (const companyId of changes) {
            if (desired.has(companyId)) {
              await manager.query(
                `INSERT INTO public.company_memberships (company_id, user_id, role)
                 VALUES ($1, $2, 'ADMIN')
                 ON CONFLICT (company_id, user_id) DO UPDATE SET is_active = true, updated_at = now()`,
                [companyId, target],
              );
            } else {
              await manager.query(
                'UPDATE public.company_memberships SET is_active = false, updated_at = now() WHERE company_id = $1 AND user_id = $2',
                [companyId, target],
              );
            }
          }
        }

        const emailChanged = owner.email !== email;
        await manager.query(
          `UPDATE public.users
           SET display_name = $2, email = $3, whatsapp_number = $4::varchar,
               whatsapp_verified_at = CASE WHEN whatsapp_number IS DISTINCT FROM $4::varchar THEN NULL ELSE whatsapp_verified_at END,
               auth_version = auth_version + CASE WHEN $5::boolean THEN 1 ELSE 0 END,
               updated_at = now()
           WHERE id = $1 AND role = 'ADMIN'`,
          [target, name, email, phone, emailChanged || changes.length > 0],
        );
        return { reauthenticate: target === actor.id && emailChanged };
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505')
        throw new ConflictException(
          'This login email or WhatsApp number is already in use.',
        );
      throw error;
    }
  }

  async addOwner(actor: Actor, input: unknown): Promise<ManagedOwner> {
    this.core.requireOwner(actor);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Enter the Owner details.');
    }
    const draft = input as Record<string, unknown>;
    const name = text(draft.name, 120);
    const email = text(draft.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.includes('\0')) {
      throw new BadRequestException('Enter a valid login email.');
    }
    const phone = text(draft.whatsappNumber, 32).replace(/[\s()-]/g, '');
    if (!/^\+[1-9]\d{1,14}$/.test(phone)) {
      throw new BadRequestException(
        'Enter the WhatsApp number with its international country code.',
      );
    }
    if (!Array.isArray(draft.companyIds) || !draft.companyIds.length) {
      throw new BadRequestException('Choose at least one company.');
    }
    const companyIds = [...new Set(draft.companyIds.map(id))].sort();
    const verifier = await hashPassword(draft.password);
    const db = await this.core.db();
    try {
      return await db.transaction(async (manager) => {
        const eligible = await this.core.membershipIds(manager, actor);
        if (companyIds.some((companyId) => !eligible.includes(companyId))) {
          throw new ForbiddenException('Choose only companies you manage.');
        }
        const companies: ManagedOwner['companies'] = [];
        for (const companyId of companyIds) {
          const [company]: ManagedOwner['companies'] = await manager.query(
            `SELECT c.id, c.name FROM public.companies c
             JOIN public.company_memberships m ON m.company_id = c.id
             JOIN public.users u ON u.id = m.user_id AND u.role = m.role
             WHERE c.id = $1 AND c.is_active AND m.user_id = $2 AND m.role = 'ADMIN'
               AND m.is_active AND u.is_active AND u.auth_version = $3
             FOR SHARE OF c, m, u`,
            [companyId, actor.id, actor.auth_version],
          );
          if (!company)
            throw new ForbiddenException(
              'Choose only active companies you manage.',
            );
          companies.push(company);
        }
        // The delegating Owner registers this number for the selected companies.
        const [owner]: OwnerRow[] = await manager.query(
          `INSERT INTO public.users (email, display_name, password_hash, role, whatsapp_number, whatsapp_verified_at)
           VALUES ($1, $2, $3, 'ADMIN', $4, now())
           RETURNING id, display_name AS name, email, whatsapp_number AS "whatsappNumber",
                     (whatsapp_verified_at IS NOT NULL) AS "whatsappVerified", role, is_active AS active`,
          [email, name, verifier, phone],
        );
        for (const { id: companyId } of companies) {
          await manager.query(
            "INSERT INTO public.company_memberships (company_id, user_id, role) VALUES ($1, $2, 'ADMIN')",
            [companyId, owner.id],
          );
        }
        return { ...owner, companies };
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505'
      ) {
        throw new ConflictException(
          'This login email or WhatsApp number is already in use.',
        );
      }
      throw error;
    }
  }

  async create(actor: Actor, input: unknown) {
    this.core.requireOwner(actor);
    const draft = validateDraft(input);
    const candidate =
      prefixText(draft.name).slice(0, 32).trimEnd() || 'COMPANY';
    const prefix =
      candidate === 'PSA' || candidate === 'PDC'
        ? candidate + '-COMPANY'
        : candidate;
    const db = await this.core.db();
    try {
      return await db.transaction(async (manager) => {
        await manager.query(
          "SELECT pg_catalog.set_config('tms.user_id', $1, true)",
          [actor.id],
        );
        const [company]: CompanyRow[] = await manager.query(
          'SELECT * FROM public.provision_company($1, $2, $3, $4, $5, $6, $7)',
          [
            actor.id,
            actor.auth_version,
            draft.name,
            draft.description || null,
            draft.departments ?? [],
            draft.status === 'active',
            prefix,
          ],
        );
        return this.profile(manager, company);
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === '42501'
      ) {
        throw new ForbiddenException('An active Owner account is required.');
      }
      if (
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === '23505'
      )
        throw new ConflictException(
          'This company prefix or department already exists.',
        );
      throw error;
    }
  }
}

function prefixText(input: string) {
  return input
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^[ _-]+/, '');
}
