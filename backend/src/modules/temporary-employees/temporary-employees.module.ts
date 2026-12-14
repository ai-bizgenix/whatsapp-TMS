import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { TaskModule } from '../task/task.module';
import { TemporaryEmployeesController } from './temporary-employees.controller';
import { TemporaryEmployeesService } from './temporary-employees.service';

@Module({
  imports: [CoreModule, TaskModule],
  controllers: [TemporaryEmployeesController],
  providers: [TemporaryEmployeesService],
})
export class TemporaryEmployeesModule {}
