import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { MicroserviceSetupUtil } from '@ubs-platform/microservice-setup-util';
import {
    NestFastifyApplication,
    FastifyAdapter,
} from '@nestjs/platform-fastify';
import fastifyMultipart from '@fastify/multipart';
import { isAllInOne } from './all-in-one';
import {
    isSupervised,
    sendToSupervisor,
    stopWithSupervisor,
} from './installation/supervised-process';
import { PaymentModule } from './payment.module';

export async function bootstrap() {
    let close = () => Promise.resolve();
    if (isSupervised()) stopWithSupervisor(() => close());
    // await databaseMigration();
    // The UBS services are used to being called with a trailing slash.
    const adapter = new FastifyAdapter({ ignoreTrailingSlash: isAllInOne() });
    const app = await NestFactory.create<NestFastifyApplication>(
        PaymentModule,
        adapter,
    );
    close = () => app.close();
    if (isAllInOne()) {
        // Upper bound for every upload; each file category has its own limit.
        await app.register(fastifyMultipart, {
            limits: { fileSize: 30 * 1024 * 1024 },
        });
    }
    const globalPrefix = 'api';
    app.connectMicroservice(
        MicroserviceSetupUtil.setupServer('tetakent-postral-payment'),
    );
    app.setGlobalPrefix(globalPrefix);
    const port = process.env.PORT || 3000;
    await app.startAllMicroservices();
    await app.listen(port, '0.0.0.0');
    Logger.log(
        `🚀 Application is running on: http://localhost:${port}/${globalPrefix}`,
    );
    if (isSupervised()) sendToSupervisor('ready');
}
