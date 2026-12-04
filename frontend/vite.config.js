import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

function runtimeEnvConfigPlugin(apiUrl) {
  const normalizedApiUrl = (apiUrl || 'http://localhost:5000/api').replace(/\/+$/, '');
  const scriptContent = `window.__QNIRVANA_API_URL__ = ${JSON.stringify(normalizedApiUrl)};\n`;

  return {
    name: 'qnirvana-runtime-env-config',
    configureServer(server) {
      server.middlewares.use('/env-config.js', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.end(scriptContent);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'env-config.js',
        source: scriptContent,
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      react(),
      runtimeEnvConfigPlugin(env.VITE_API_URL),
    ],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
  };
})
