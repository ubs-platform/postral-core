import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegrationIyzicoWebserviceModule } from '@tk-postral/integration-iyzico-webservice';

/** Runs the iyzico channel as a separate process. */
@Module({
    imports: [
        TypeOrmModule.forRoot({
            type: 'mariadb',
            host: process.env.POSTRAL_DB_HOST || 'localhost',
            port: Number(process.env.POSTRAL_DB_PORT || 3306),
            username: process.env.POSTRAL_DB_USER || 'root',
            password: process.env.POSTRAL_DB_PASSWORD || '',
            database: process.env.POSTRAL_DB_NAME || 'postral_core',
            autoLoadEntities: true,
            synchronize: process.env.IYZICO_DB_SYNCHRONIZE === 'true',
            timezone: 'Z',
            extra: { connectionLimit: 5 },
        }),
        IntegrationIyzicoWebserviceModule,
    ],
})
export class IntegrationIyzicoModule {}
