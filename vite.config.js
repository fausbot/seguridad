/* global process */
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import fs from 'fs'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const activeClientLogo = (env.VITE_CLIENT_LOGO_URL || 'logo.jpg').replace(/^\/+/, '');
  const keepPublicImages = new Set(['logo.jpg', 'LogolFaceContro.jpg', activeClientLogo]);

  // Excluir de la caché PWA los logos de otros clientes y el módulo /turnos si no está activo en Login
  const dynamicGlobIgnores = [];
  try {
    const publicEntries = fs.readdirSync('public', { withFileTypes: true });
    for (const entry of publicEntries) {
      if (entry.isFile() && /\.(png|jpe?g|svg|webp|ico)$/i.test(entry.name)) {
        if (!keepPublicImages.has(entry.name)) {
          dynamicGlobIgnores.push(entry.name);
        }
      }
    }
    const loginSource = fs.existsSync('src/pages/Login.jsx')
      ? fs.readFileSync('src/pages/Login.jsx', 'utf8')
      : '';
    if (!loginSource.includes('/turnos')) {
      dynamicGlobIgnores.push('turnos/**');
    }
  } catch {
    // Fallback silencioso si falla lectura de directorio
  }

  const writeVersionPlugin = () => ({
    name: 'write-version',
    buildStart() {
      fs.writeFileSync('public/version.json', JSON.stringify({ version: env.VITE_APP_VERSION || '1.0.0' }));
    }
  });

  return {
    plugins: [
      react(),
      writeVersionPlugin(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [activeClientLogo, 'logo.jpg', 'LogolFaceContro.jpg'],
        manifest: {
          name: env.VITE_PWA_NAME || 'Control de Asistencia',
          short_name: env.VITE_PWA_SHORT_NAME || 'FaceControl',
          description: 'Sistema de control de asistencia para empleados',
          theme_color: '#3C7DA6',
          background_color: '#ffffff',
          display: 'standalone',
          orientation: 'portrait',
          scope: '/',
          start_url: '/',
          icons: [
            {
              src: activeClientLogo || 'logo.jpg',
              sizes: '192x192',
              type: activeClientLogo?.endsWith('.png') ? 'image/png' : 'image/jpeg',
              purpose: 'any maskable'
            },
            {
              src: activeClientLogo || 'logo.jpg',
              sizes: '512x512',
              type: activeClientLogo?.endsWith('.png') ? 'image/png' : 'image/jpeg',
              purpose: 'any maskable'
            }
          ]
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
          clientsClaim: true,
          // Incluye modelos faciales (.json/.bin) en el precache para que desde el 1.er ingreso con internet
          // el reconocimiento facial y el login posterior funcionen 100% sin conexión.
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,jpeg}', 'models/**/*.{json,bin}'],
          globIgnores: dynamicGlobIgnores,
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/models/'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'faceapi-models-v1',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365 // 1 año
                },
                cacheableResponse: { statuses: [200] }
              }
            },
            {
              urlPattern: /^https:\/\/worldtimeapi\.org\/api\/timezone\//,
              handler: 'NetworkOnly'
            },
            {
              urlPattern: /^https:\/\/www\.timeapi\.io\/api\/Time\/current\/zone/,
              handler: 'NetworkOnly'
            },
            {
              urlPattern: /^https:\/\/firebasestorage\.googleapis\.com/,
              handler: 'NetworkOnly'
            },
            {
              urlPattern: /^https:\/\/nominatim\.openstreetmap\.org\/reverse/,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'api-locations-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 // 24 hours
                }
              }
            }
          ]
        }
      })
    ],
    build: {
      rollupOptions: {
        input: {
          main: 'index.html',
          turnos: 'turnos/index.html'
        }
      }
    }
  }
})
