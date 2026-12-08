import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function versionPlugin(): Plugin {
  let version = '0.1.0';

  return {
    name: 'atlas-version-json',
    configResolved() {
      const packageJson = JSON.parse(
        readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
      ) as { version?: string };
      version = packageJson.version ?? version;
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version, buildTime: new Date().toISOString() }, null, 2),
      });
    },
  };
}

function manualChunks(id: string): string | undefined {
  if (!id.includes('node_modules')) {
    return undefined;
  }
  if (id.includes('echarts')) {
    return 'echarts';
  }
  if (id.includes('react-router')) {
    return 'router';
  }
  if (id.includes('@tanstack')) {
    return 'query';
  }
  if (id.includes('react-dom') || id.includes('/react/')) {
    return 'react';
  }
  if (id.includes('lucide-react') || id.includes('sonner')) {
    return 'ui';
  }
  return undefined;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react(), versionPlugin()],
    resolve: {
      alias: [
        {
          find: /^@atlas\/shared-types$/,
          replacement: path.resolve(process.cwd(), '../../packages/shared-types/src/index.ts'),
        },
        {
          find: /^@atlas\/ui-web$/,
          replacement: path.resolve(process.cwd(), '../../packages/ui-web/src/index.ts'),
        },
        {
          find: /^@atlas\/form-core$/,
          replacement: path.resolve(process.cwd(), '../../packages/form-core/src/index.ts'),
        },
        {
          find: /^@atlas\/flow-core$/,
          replacement: path.resolve(process.cwd(), '../../packages/flow-core/src/index.ts'),
        },
        {
          find: /^@atlas\/expr$/,
          replacement: path.resolve(process.cwd(), '../../packages/expr/src/index.ts'),
        },
        { find: /^@\//, replacement: `${path.resolve(process.cwd(), 'src')}/` },
      ],
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: env.API_TARGET || 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
    define: {
      __APP_VERSION__: JSON.stringify(env.npm_package_version ?? '0.1.0'),
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks,
        },
      },
    },
  };
});
