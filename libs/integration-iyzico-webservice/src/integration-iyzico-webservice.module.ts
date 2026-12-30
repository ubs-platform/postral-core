import { Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MicroserviceSetupUtil } from '@ubs-platform/microservice-setup-util';
import { IntegrationIyzicoController } from './integration-iyzico.controller';
import { IntegrationIyzicoService } from './integration-iyzico.service';
import { IyzicoClientService } from './iyzico-client.service';
import { IyzicoOperation } from './iyzico-operation.entity';
import { IyzicoRefund } from './iyzico-refund.entity';
import { IyzicoRefundService } from './iyzico-refund.service';
import { IyzicoSubMerchant } from './iyzico-sub-merchant.entity';
import { IyzicoSubMerchantService } from './iyzico-sub-merchant.service';

/**
 * The iyzico payment channel. The application provides the database connection
 * with `autoLoadEntities`. It does not start without the iyzico settings.
 */
@Module({
    imports: [
        TypeOrmModule.forFeature([
            IyzicoOperation,
            IyzicoRefund,
            IyzicoSubMerchant,
        ]),
        ClientsModule.register([
            MicroserviceSetupUtil.setupClient('', 'MICROSERVICE_CLIENT'),
        ]),
    ],
    controllers: [IntegrationIyzicoController],
    providers: [
        IntegrationIyzicoService,
        IyzicoClientService,
        IyzicoRefundService,
        IyzicoSubMerchantService,
    ],
})
export class IntegrationIyzicoWebserviceModule {}
