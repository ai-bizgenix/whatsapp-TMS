import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { PushController } from './push.controller';
import { PushWorker } from './push-worker';

@Module({
  imports: [CoreModule],
  controllers: [PushController],
  providers: [PushWorker],
})
export class PushModule {}
