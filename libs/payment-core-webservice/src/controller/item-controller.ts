import {
    Controller,
    Get,
    Post,
    Delete,
    Param,
    Body,
    UseGuards,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import {
    ItemAddDTO,
    ItemDTO,
    ItemEditDTO,
    ItemPriceDTO,
    ItemSearchDTO,
} from '@tk-postral/payment-common';
import {
    CurrentUser,
    EntityOwnershipService,
    JwtAuthGuard,
} from '@ubs-platform/users-microservice-helper';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { PostralConstants } from '../util/consts';
import { lastValueFrom } from 'rxjs';
import { BaseCrudController, CrudControllerConfig } from '@ubs-platform/crud-base';
import { Item } from '@tk-postral/postral-entities';
import { Optional } from '@ubs-platform/crud-base-common/utils';

import { ItemCrudService } from '../service/item-crud.service';
import { ItemPriceService } from '../service/item-price.service';
import { AuthUtilService } from '../service/auth-util.service';

@Controller('item')
@CrudControllerConfig({ authorization: { ALL: { needsAuthenticated: true } } })
export class ItemController extends BaseCrudController<
    Item,
    String,
    ItemAddDTO,
    ItemDTO,
    ItemSearchDTO
> {
    constructor(
        protected readonly service: ItemCrudService,
        protected readonly eoClient: EntityOwnershipService,
        protected readonly pricesService: ItemPriceService,
        protected readonly authutil: AuthUtilService,
    ) {
        super(service);
    }

    @Delete(':id/prices/:priceId')
    @UseGuards(JwtAuthGuard)
    async deletePrice(
        @Param('id') itemId: string,
        @Param('priceId') priceId: string,
        @CurrentUser() user?: UserAuthBackendDTO,
    ): Promise<void> {
        // Fiyat silmek ürünü silmek değil, düzenlemektir.
        await this.assertCanAccessItem('EDIT', itemId, user);
        await this.pricesService.deletePrice(itemId, priceId);
    }

    @Get(':id/prices/default')
    @UseGuards(JwtAuthGuard)
    async getDefaultPrices(
        @Param('id') id: string,
        @CurrentUser() user?: UserAuthBackendDTO,
    ): Promise<ItemPriceDTO[]> {
        await this.checkUser('GETID', user, { id }, undefined);
        const item = await this.pricesService.allDefaultPrices({ itemId: id });
        if (!item) {
            throw new NotFoundException(`Item with id ${id} not found`);
        }
        return item;
    }

    @Get(':id/prices/latest')
    @UseGuards(JwtAuthGuard)
    async getLatestPrices(
        @Param('id') id: string,
        @CurrentUser() user?: UserAuthBackendDTO,
    ): Promise<ItemPriceDTO[]> {
        // await this.checkUser('GETID', user, { id }, undefined);
        const item = await this.pricesService.allLatestPrices({ itemId: id });
        if (!item) {
            throw new NotFoundException(`Item with id ${id} not found`);
        }
        return item;
    }

    @Post(':id/prices/default')
    @UseGuards(JwtAuthGuard)
    async addDefaultPrice(
        @Param('id') id: string,
        @Body() body: ItemPriceDTO,
        @CurrentUser() user?: UserAuthBackendDTO,
    ): Promise<ItemPriceDTO> {
        await this.assertCanAccessItem('EDIT', id, user);
        body.itemId = id;
        const createdPrice = await this.pricesService.setDefaultPrice(body);
        return createdPrice;
    }

    async checkUser(
        operation: 'ADD' | 'EDIT' | 'REMOVE' | 'GETALL' | 'GETID',
        user: Optional<UserAuthBackendDTO>,
        queriesAndPaths: Optional<{ [key: string]: any }>,
        body: Optional<ItemDTO | ItemEditDTO | ItemAddDTO>,
    ): Promise<void> {
        if (operation === 'REMOVE' || operation === 'GETID') {
            return await this.assertCanAccessItem(operation, queriesAndPaths?.id, user);
        }

        if (operation === 'ADD' || operation === 'EDIT') {
            const accountId = body?.sellerAccountId;
            if (!accountId) {
                throw new UnauthorizedException('Account ID is required for ownership check');
            }
            if (operation === 'EDIT') {
                // İstekteki satıcı değiştirilebilir; yetki, ürünün kayıtlı satıcısından gelir.
                await this.assertCanAccessItem('EDIT', body.id, user);
            }
            // Ürünün yazılacağı hesap için de yetki gerekir.
            await this.assertCanAccessAccount(operation, accountId, user);
        }
    }

    /** Yetkiyi, ürünün veritabanında kayıtlı satıcı hesabı üzerinden kontrol eder. */
    private async assertCanAccessItem(
        operation: 'EDIT' | 'REMOVE' | 'GETID',
        itemId: string,
        user: Optional<UserAuthBackendDTO>,
    ): Promise<void> {
        const item = itemId ? await this.service.repo.findOneBy({ id: itemId }) : null;
        if (!item) {
            throw new NotFoundException(`Item with id ${itemId} not found`);
        }
        if (item.sellerAccountId) {
            return await this.assertCanAccessAccount(operation, item.sellerAccountId, user);
        }
        // Satıcısı olmayan ürünün sahibi yoktur: herkes okuyabilir, yalnızca ADMIN değiştirebilir.
        if (operation !== 'GETID' && !user?.roles?.includes('ADMIN')) {
            throw new UnauthorizedException('Only admins can change items without a seller account');
        }
    }

    // ITEM yerine ACCOUNT kontrolü yapılır, çünkü çok fazla item olduğunda ownership kontrolü zorlaşır.
    private async assertCanAccessAccount(
        operation: 'ADD' | 'EDIT' | 'REMOVE' | 'GETID',
        accountId: string,
        user: Optional<UserAuthBackendDTO>,
    ): Promise<void> {
        await this.authutil.checkUserEntityOwnership(
            operation,
            user,
            { id: accountId },
            { id: accountId },
            PostralConstants.ENTITY_NAME_ACCOUNT,
            'Account',
        );
    }

    async manipulateSearch(
        user: Optional<UserAuthBackendDTO>,
        queriesAndPaths: Optional<ItemSearchDTO>,
    ) {

        return queriesAndPaths;
    }
}
