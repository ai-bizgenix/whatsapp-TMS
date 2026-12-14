import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module';
import { GoogleDriveClient } from './google-drive.client';
import { GoogleDriveController } from './google-drive.controller';
import { GoogleDriveService } from './google-drive.service';

@Module({
  imports: [CoreModule],
  controllers: [GoogleDriveController],
  providers: [GoogleDriveClient, GoogleDriveService],
  exports: [GoogleDriveService],
})
export class GoogleDriveModule {}
