import { Injectable } from '@nestjs/common';
import { crmPlugin } from '../../plugins/crm/crm.plugin';
import { inventoryPlugin } from '../../plugins/inventory/inventory.plugin';
import type { AtlasPlugin } from './plugin.types';

@Injectable()
export class PluginRegistry {
  private readonly plugins = new Map<string, AtlasPlugin>([
    [inventoryPlugin.code, inventoryPlugin],
    [crmPlugin.code, crmPlugin],
  ]);

  list(): AtlasPlugin[] {
    return [...this.plugins.values()].sort((left, right) => left.code.localeCompare(right.code));
  }

  get(code: string): AtlasPlugin | undefined {
    return this.plugins.get(code);
  }
}
