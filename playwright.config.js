import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    testDir: './tests/e2e-celular',
    timeout: 60000,
    expect: {
        timeout: 15000
    },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [['list']],
    use: {
        ...devices['Pixel 7'],
        baseURL: 'http://127.0.0.1:4179',
        permissions: ['geolocation', 'camera'],
        geolocation: { latitude: 4.6533, longitude: -74.0836 },
        locale: 'es-CO',
        timezoneId: 'America/Bogota',
        serviceWorkers: 'allow',
        launchOptions: {
            args: [
                '--use-fake-device-for-media-stream',
                '--use-fake-ui-for-media-stream'
            ]
        },
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure'
    },
    webServer: {
        command: 'npx vite preview --port 4179 --strictPort --host 127.0.0.1',
        url: 'http://127.0.0.1:4179',
        reuseExistingServer: false,
        timeout: 60000
    }
});

