import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { CompanyController, OwnerController } from './company.controller';
import { CompanyService } from './company.service';
import { OrganizationController } from './organization.controller';
import { OrganizationService } from './organization.service';
@Module({
  imports: [CoreModule],
  controllers: [CompanyController, OwnerController, OrganizationController],
  providers: [CompanyService, OrganizationService],
  exports: [CompanyService],
})
export class CompanyModule {}
