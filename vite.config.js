/* global process */
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import fs from 'fs'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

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
        includeAssets: [env.VITE_CLIENT_LOGO_URL, 'logo.jpg'],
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
              src: env.VITE_CLIENT_LOGO_URL || 'logo.jpg',
              sizes: '192x192',
              type: env.VITE_CLIENT_LOGO_URL?.endsWith('.png') ? 'image/png' : 'image/jpeg',
              purpose: 'any maskable'
            },
            {
              src: env.VITE_CLIENT_LOGO_URL || 'logo.jpg',
              sizes: '512x512',
              type: env.VITE_CLIENT_LOGO_URL?.endsWith('.png') ? 'image/png' : 'image/jpeg',
              purpose: 'any maskable'
            }
          ]
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
          clientsClaim: true,          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,jpeg}', 'models/**/*.{json,bin}'],
          runtimeCaching: [
            {
              // Modelos de reconocimiento facial (~7 MB). No entran en globPatterns (.bin/.json),
              // así que se guardan aquí de forma persistente para garantizar el uso offline
              // y evitar re-descargas por datos móviles. Si se actualizan los modelos,
              // cambiar el sufijo de cacheName (v1 ? v2) para forzar la renovación.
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
              urlPattern: /^https:\/\/worldtimeapi\.org\/api\/timezone\/Etc\/UTC/,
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
