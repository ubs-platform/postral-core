import { Module } from '@nestjs/common';
import { CscdWebserviceModule } from '@ubs-platform/cscd-webservice';
import { FeedbackWebserviceModule } from '@ubs-platform/feedback-webservice';
import { FilesWebserviceModule } from '@ubs-platform/files-webservice';
import { NotifyWebserviceModule } from '@ubs-platform/notify-webservice';
import { UsersWebserviceModule } from '@ubs-platform/users-webservice';

/** Import it only through `ubsServices()`, which prepares the environment. */
@Module({
    imports: [
        UsersWebserviceModule,
        NotifyWebserviceModule,
        FeedbackWebserviceModule,
        FilesWebserviceModule,
        CscdWebserviceModule,
    ],
})
export class UbsServicesModule {}
