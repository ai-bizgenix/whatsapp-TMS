import { Module } from '@nestjs/common';
import { PushModule } from './modules/push/push.module';
import { AuthModule } from './modules/auth/auth.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { EmployeeModule } from './modules/employee/employee.module';
import { HealthModule } from './modules/health/health.module';
import { MetaModule } from './modules/meta/meta.module';
import { CompanyModule } from './modules/company/company.module';
import { WhatsAppModule } from './modules/whatsapp/whatsapp.module';
import { ReportModule } from './modules/report/report.module';
import { TaskModule } from './modules/task/task.module';
import { TemporaryEmployeesModule } from './modules/temporary-employees/temporary-employees.module';
import { AssistanceModule } from './modules/assistance/assistance.module';
import { GoogleDriveModule } from './modules/google-drive/google-drive.module';

@Module({
  imports: [
    AuthModule,
    PushModule,
    DashboardModule,
    EmployeeModule,
    HealthModule,
    MetaModule,
    CompanyModule,
    WhatsAppModule,
    ReportModule,
    TaskModule,
    TemporaryEmployeesModule,
    AssistanceModule,
    GoogleDriveModule,
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
