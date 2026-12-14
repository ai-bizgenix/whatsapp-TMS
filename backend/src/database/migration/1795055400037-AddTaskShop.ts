import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaskShop1795055400037 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.tasks ADD COLUMN shop_id uuid;
      ALTER TABLE public.tasks ADD CONSTRAINT fk_tasks_shop
        FOREIGN KEY (company_id, shop_id)
        REFERENCES public.subcategories(company_id, id);
      UPDATE public.tasks t SET shop_id = d.subcategory_id
        FROM public.departments d
        WHERE d.company_id = t.company_id AND d.id = t.department_id
          AND d.subcategory_id IS NOT NULL;
      CREATE INDEX ix_tasks_shop_created ON public.tasks
        (company_id, shop_id, created_at DESC, id) WHERE shop_id IS NOT NULL;
    `);
  }

  async down(): Promise<void> {
    throw new Error(
      'Removing task shop attribution requires a separate migration.',
    );
  }
}
