import {
    Body,
    Controller,
    Get,
    HttpCode,
    Post,
    Put,
    UseGuards,
} from '@nestjs/common';
import {
    EnvironmentSettingsDTO,
    EnvironmentSettingsUpdateDTO,
} from '@tk-postral/payment-common';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import {
    CurrentUser,
    JwtAuthGuard,
} from '@ubs-platform/users-microservice-helper';
import { Roles, RolesGuard } from '@ubs-platform/users-roles';
import { EnvironmentSettingsService } from './environment-settings.service';

/**
 * Only for `ADMIN`, not for `POSTRAL_ADMIN`: whoever sets the database or the
 * token secret can become any user.
 */
@Controller('environment-settings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EnvironmentSettingsController {
    constructor(private readonly service: EnvironmentSettingsService) {}

    @Get()
    @Roles(['ADMIN'])
    status(): EnvironmentSettingsDTO {
        return this.service.status();
    }

    @Put()
    @Roles(['ADMIN'])
    update(
        @Body() input: EnvironmentSettingsUpdateDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): EnvironmentSettingsDTO {
        return this.service.update(input, user.id);
    }

    @Post('restart')
    @HttpCode(202)
    @Roles(['ADMIN'])
    restart(@CurrentUser() user: UserAuthBackendDTO): Promise<void> {
        return this.service.restart(user.id);
    }
}
