import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { env } from './common/config/env';
import { DatabaseModule } from './common/db/database.module';
import { SecurityModule } from './common/security/security.module';
import { AuditModule } from './modules/audit/audit.module';
import { CollabModule } from './modules/collab/collab.module';
import { AgentModule } from './modules/agent/agent.module';
import { AuthModule } from './modules/auth/auth.module';
import { ChannelModule } from './modules/channel/channel.module';
import { AutomationModule } from './modules/automation/automation.module';
import { ConfigModule } from './modules/config/config.module';
import { CrmModule } from './modules/crm/crm.module';
import { FileModule } from './modules/file/file.module';
import { FlowModule } from './modules/flow/flow.module';
import { HealthModule } from './modules/health/health.module';
import { IamModule } from './modules/iam/iam.module';
import { MetaModule } from './modules/meta/meta.module';
import { McpModule } from './modules/mcp/mcp.module';
import { NotificationModule } from './modules/notify/notification.module';
import { PluginModule } from './modules/plugin/plugin.module';
import { LicenseModule } from './modules/system/license.module';
import { OpenApiModule } from './modules/openapi/openapi.module';
import { OrgModule } from './modules/org/org.module';
import { RecordModule } from './modules/record/record.module';
import { ReportModule } from './modules/report/report.module';
import { TemplateModule } from './modules/template/template.module';
import { SystemModule } from './modules/system/system.module';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-csrf-token"]',
            'res.headers["set-cookie"]',
            'password',
            'passwordHash',
            'token',
            'accessToken',
            'refreshToken',
            'secret',
            'apiKey',
            'authorization',
            'cookie',
            'idCard',
            'bankAccount',
            'phone',
          ],
          censor: '[REDACTED]',
        },
        customProps: (request) => {
          const req = request as unknown as {
            id?: string;
            traceId?: string;
            headers?: Record<string, string | string[] | undefined>;
          };
          const raw = req.headers?.['x-trace-id'];
          const incoming = Array.isArray(raw) ? raw[0] : raw;
          return { traceId: incoming?.trim() || req.traceId || req.id };
        },
        transport:
          env.NODE_ENV === 'development'
            ? {
                target: 'pino-pretty',
                options: {
                  singleLine: true,
                  translateTime: 'SYS:standard',
                },
              }
            : undefined,
      },
    }),
    DatabaseModule,
    SecurityModule,
    AuditModule,
    AuthModule,
    AgentModule,
    ChannelModule,
    OrgModule,
    IamModule,
    ConfigModule,
    FileModule,
    FlowModule,
    MetaModule,
    RecordModule,
    ReportModule,
    TemplateModule,
    AutomationModule,
    NotificationModule,
    CollabModule,
    CrmModule,
    PluginModule,
    LicenseModule,
    SystemModule,
    OpenApiModule,
    McpModule,
    HealthModule,
  ],
})
export class AppModule {}
