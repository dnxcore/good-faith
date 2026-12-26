import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here('.'),
  plugins: [react()],
  server: {
    fs: {
      // The page may load its own code, the shared code and packages, and nothing else. Without
      // this, the dev server would hand out the local testnet keys under /@fs/.
      allow: [here('.'), here('../shared'), here('../node_modules')],
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.testnet*/**', '**/keys.json'],
    },
  },
  // Named up front, so a first visit is not interrupted while Vite discovers and bundles them.
  optimizeDeps: {
    include: [
      'react',
      'react-dom/client',
      'react/jsx-dev-runtime',
      '@stellar/varial-sdk',
      '@stellar/stellar-sdk',
      '@x402/core/client',
      '@x402/core/http',
      '@x402/stellar/exact/client',
    ],
  },
  build: { outDir: here('../dist'), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
