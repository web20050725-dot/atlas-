import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthContext } from '../auth/auth.types';
import { InventoryService } from './inventory.service';
import { PluginService } from './plugin.service';
import {
  inventoryQuerySchema,
  pluginConvertSchema,
  pluginMoveSchema,
  pluginSettingsSchema,
  pluginStocktakeSchema,
  pluginTransferSchema,
  stockLimitUpsertSchema,
  type InventoryQueryInput,
  type PluginConvertInput,
  type PluginMoveInput,
  type PluginStocktakeInput,
  type PluginTransferInput,
  type StockLimitUpsertInput,
} from './plugin.schemas';

@Controller('plugins')
export class PluginController {
  constructor(
    @Inject(PluginService) private readonly plugins: PluginService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return this.plugins.list(auth);
  }

  @Post(':code/install')
  @HttpCode(201)
  async install(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.plugins.install(auth, code);
  }

  @Post(':code/disable')
  @HttpCode(201)
  async disable(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.plugins.disable(auth, code);
  }

  @Get(':code/settings')
  async settings(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    return this.plugins.settings(auth, code);
  }

  @Patch(':code/settings')
  @HttpCode(201)
  async updateSettings(
    @CurrentAuth() auth: AuthContext,
    @Param('code') code: string,
    @Body(new ZodValidationPipe(pluginSettingsSchema)) body: Record<string, unknown>,
  ) {
    return this.plugins.updateSettings(auth, code, body);
  }

  @Get('plugin_inventory/balances')
  async balances(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(inventoryQuerySchema)) query: InventoryQueryInput,
  ) {
    return this.inventory.balances(auth, query);
  }

  @Get('plugin_inventory/ledger')
  async ledger(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(inventoryQuerySchema)) query: InventoryQueryInput,
  ) {
    return this.inventory.ledger(auth, query);
  }

  @Post('plugin_inventory/inbound')
  @HttpCode(201)
  async inbound(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pluginMoveSchema)) body: PluginMoveInput,
  ) {
    return this.inventory.inbound(auth, body);
  }

  @Post('plugin_inventory/outbound')
  @HttpCode(201)
  async outbound(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pluginMoveSchema)) body: PluginMoveInput,
  ) {
    return this.inventory.outbound(auth, body);
  }

  @Post('plugin_inventory/stocktake')
  @HttpCode(201)
  async stocktake(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pluginStocktakeSchema)) body: PluginStocktakeInput,
  ) {
    return this.inventory.stocktake(auth, body);
  }

  @Post('plugin_inventory/transfer')
  @HttpCode(201)
  async transfer(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pluginTransferSchema)) body: PluginTransferInput,
  ) {
    return this.inventory.transfer(auth, body);
  }

  @Post('plugin_inventory/convert')
  @HttpCode(201)
  async convert(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pluginConvertSchema)) body: PluginConvertInput,
  ) {
    return this.inventory.convert(auth, body);
  }

  @Get('plugin_inventory/stock-limits')
  async stockLimits(@CurrentAuth() auth: AuthContext) {
    return this.inventory.listStockLimits(auth);
  }

  @Put('plugin_inventory/stock-limits')
  @HttpCode(200)
  async upsertStockLimit(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(stockLimitUpsertSchema)) body: StockLimitUpsertInput,
  ) {
    return this.inventory.upsertStockLimit(auth, body);
  }

  @Delete('plugin_inventory/stock-limits/:id')
  async deleteStockLimit(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.inventory.deleteStockLimit(auth, id);
  }

  @Get('plugin_inventory/stock-alerts')
  async stockAlerts(@CurrentAuth() auth: AuthContext) {
    return this.inventory.stockAlerts(auth);
  }
}
