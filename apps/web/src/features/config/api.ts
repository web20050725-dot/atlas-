import { http } from '@/lib/http';
import type { FormSchema } from '@atlas/form-core';
import type { FlowDefinition } from '@atlas/flow-core';
import type {
  AutomationRule,
  ConfigChangeset,
  FlowSummary,
  FormDefinition,
  MetaObject,
  TemplatePackage,
} from '@/types/domain';

export interface ChangesetInput {
  title: string;
  operations: Array<{ type: string; resource: string; payload: Record<string, unknown> }>;
  autoApply?: boolean;
}

export interface ChangesetResult {
  id: string;
  status: 'DRAFT' | 'PENDING' | 'APPROVED';
  configVersion: number;
}

export const configApi = {
  objects(): Promise<MetaObject[]> {
    return http.get<MetaObject[]>('/meta/objects');
  },
  forms(): Promise<FormDefinition[]> {
    return http.get<FormDefinition[]>('/meta/forms');
  },
  form(code: string): Promise<{ definition: FormDefinition; schema: FormSchema }> {
    return http.get<{ definition: FormDefinition; schema: FormSchema }>(`/meta/forms/${code}`);
  },
  flows(): Promise<FlowSummary[]> {
    return http.get<FlowSummary[]>('/flow/definitions');
  },
  flow(code: string): Promise<FlowDefinition> {
    return http.get<FlowDefinition>(`/flow/definitions/${code}`);
  },
  flowDraft(code: string): Promise<FlowDefinition> {
    return http.get<FlowDefinition>(`/flow/definitions/${code}/draft`);
  },
  automations(): Promise<AutomationRule[]> {
    return http.get<AutomationRule[]>('/automation/rules');
  },
  templates(): Promise<TemplatePackage[]> {
    return http.get<TemplatePackage[]>('/templates');
  },
  async changesets(): Promise<ConfigChangeset[]> {
    const result = await http.get<ConfigChangeset[] | { items: ConfigChangeset[] }>(
      '/config/changesets',
      { params: { page: 1, pageSize: 50 } },
    );
    return Array.isArray(result) ? result : result.items;
  },
  applyChangeset(id: string): Promise<{
    changeset: { id: string; status: string };
    targetVersion: number;
    source: string;
    title: string;
  }> {
    return http.post<{
      changeset: { id: string; status: string };
      targetVersion: number;
      source: string;
      title: string;
    }>(`/config/changesets/${id}/apply`, { confirmHighRisk: true });
  },
  createChangeset(input: ChangesetInput): Promise<ChangesetResult> {
    return http.post<ChangesetResult>('/config/changesets', input);
  },
};
