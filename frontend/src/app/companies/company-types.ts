export type CompanyStatus = 'active' | 'inactive';

export type CompanyDraft = {
  name: string;
  description: string;
  departments?: readonly string[];
  status: CompanyStatus;
};

export type Company = Readonly<CompanyDraft & { id: string; whatsappPrefix: string; departments: readonly string[] }>;

export type CompanyErrors = Partial<Record<'name' | 'description' | 'departments', string>>;

export const companyLimits = { name: 120, description: 500, department: 80 };

export function validateCompany(draft: CompanyDraft): CompanyErrors {
  const errors: CompanyErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = 'Enter a company name.';
  else if (name.length > companyLimits.name)
    errors.name = 'Company names must be 120 characters or fewer.';

  if (draft.description.trim().length > companyLimits.description) {
    errors.description = 'Descriptions must be 500 characters or fewer.';
  }

  const departments = (draft.departments ?? []).map((department) => department.trim());
  if (departments.some((department) => !department)) {
    errors.departments = 'Enter a department name.';
  } else if (departments.some((department) => department.length > companyLimits.department)) {
    errors.departments = 'Department names must be 80 characters or fewer.';
  } else if (
    new Set(departments.map((department) => department.toLowerCase())).size < departments.length
  ) {
    errors.departments = 'This department is already listed.';
  }

  return errors;
}
