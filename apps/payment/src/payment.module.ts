import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MicroserviceSetupUtil } from '@ubs-platform/microservice-setup-util';
import { PaymentCoreWebserviceModule } from '@tk-postral/payment-core-webservice';
import { PaymentsEntities } from '@tk-postral/postral-entities';
import { isAllInOne, iyzicoServices, ubsServices } from './all-in-one';
import { EnvironmentSettingsController } from './installation/environment-settings.controller';
import { EnvironmentSettingsService } from './installation/environment-settings.service';
import { InstallationController } from './installation/installation.controller';
import { SupervisorClient } from './installation/supervisor-client';

@Module({
    imports: [
        ScheduleModule.forRoot(),
        TypeOrmModule.forRoot({
            type: process.env.POSTRAL_DB_DRIVER as any || 'mariadb',
            host: process.env.POSTRAL_DB_HOST || 'localhost',
            port: process.env.POSTRAL_DB_PORT as any || 3306,
            username: process.env.POSTRAL_DB_USER || 'root',
            password: process.env.POSTRAL_DB_PASSWORD || '',
            database: process.env.POSTRAL_DB_NAME || 'postral_core',
            entities: PaymentsEntities,
            // Adds the entities of the UBS services.
            autoLoadEntities: true,
            synchronize: true,
            timezone: 'Z',
            logging: (process.env.POSTRAL_DB_LOGGING_FLAGS || 'error').split(',') as any,
            extra: {
                connectionLimit: isAllInOne() ? 15 : 5,
            },
        }),
        PaymentCoreWebserviceModule.register(
            MicroserviceSetupUtil.setupClient('', 'MICROSERVICE_CLIENT'),
        ),
        ...ubsServices(),
        ...iyzicoServices(),
    ],
    controllers: [EnvironmentSettingsController, InstallationController],
    providers: [EnvironmentSettingsService, SupervisorClient],
    exports: [TypeOrmModule, PaymentCoreWebserviceModule],
})
export class PaymentModule {}
