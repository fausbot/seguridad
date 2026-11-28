import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    MAX_AUTO_UPDATE_ATTEMPTS,
    UPDATE_WINDOW_MS,
    shouldPurgeCacheName,
    shouldShowUpdatePrompt,
    buildCacheBustedUrl,
    stripCacheBusterFromUrl,
    evaluatePendingUpdateState
} from '../../src/utils/pwaUpdateState.js';

describe('Bot Empleado 04 - Actualización PWA Garantizada en Un Paso', () => {
    test('buildCacheBustedUrl y stripCacheBusterFromUrl preservan ruta, query params y hash', () => {
        const busted = buildCacheBustedUrl('https://app.ejemplo.com/dashboard?tab=1#top', '1.9.107', 2);
        assert.equal(busted, 'https://app.ejemplo.com/dashboard?tab=1&_cfv=1.9.107&_cfr=2#top');

        const cleaned = stripCacheBusterFromUrl(busted);
        assert.equal(cleaned.changed, true);
        assert.equal(cleaned.url, 'https://app.ejemplo.com/dashboard?tab=1#top');

        const cleanAlready = stripCacheBusterFromUrl('https://app.ejemplo.com/login');
        assert.equal(cleanAlready.changed, false);
        assert.equal(cleanAlready.url, 'https://app.ejemplo.com/login');
    });

    test('evaluatePendingUpdateState confirma éxito, dispara auto-reintento con purga y frena en el tope anti-bucle', () => {
        const now = Date.UTC(2026, 10, 27, 22, 0, 0);

        // 1) Éxito al primer intento: versión cargada coincide con la objetivo
        const ok = evaluatePendingUpdateState({
            currentVersion: '1.9.107',
            rawState: JSON.stringify({ targetVersion: '1.9.107', attempts: 1, startedAt: now - 3000 }),
            nowMs: now
        });
        assert.deepEqual(ok, { action: 'completed', targetVersion: '1.9.107' });

        // 2) Navegador devolvió caché vieja en intento 1 -> reintento automático #2 con purga quirúrgica
        const retry2 = evaluatePendingUpdateState({
            currentVersion: '1.9.106',
            rawState: JSON.stringify({ targetVersion: '1.9.107', attempts: 1, startedAt: now - 4000 }),
            nowMs: now
        });
        assert.deepEqual(retry2, {
            action: 'retry',
            targetVersion: '1.9.107',
            nextAttempt: 2,
            forceHardPurge: true
        });

        // 3) Tope de intentos alcanzado -> corta limpiamente para jamás entrar en bucle infinito
        const exhausted = evaluatePendingUpdateState({
            currentVersion: '1.9.106',
            rawState: JSON.stringify({
                targetVersion: '1.9.107',
                attempts: MAX_AUTO_UPDATE_ATTEMPTS,
                startedAt: now - 10000
            }),
            nowMs: now
        });
        assert.deepEqual(exhausted, { action: 'exhausted', targetVersion: '1.9.107' });

        // 4) Estado expirado (> UPDATE_WINDOW_MS) -> ignorado
        const expired = evaluatePendingUpdateState({
            currentVersion: '1.9.106',
            rawState: JSON.stringify({
                targetVersion: '1.9.107',
                attempts: 1,
                startedAt: now - UPDATE_WINDOW_MS - 1000
            }),
            nowMs: now
        });
        assert.deepEqual(expired, { action: 'none' });
    });

    test('shouldShowUpdatePrompt solo muestra aviso cuando la versión remota difiere de la versión real en ejecución', () => {
        assert.equal(shouldShowUpdatePrompt({ currentVersion: '1.9.109', remoteVersion: '1.9.109' }), false);
        assert.equal(shouldShowUpdatePrompt({ currentVersion: '1.9.109', remoteVersion: '1.9.110' }), true);
        assert.equal(shouldShowUpdatePrompt({ currentVersion: '1.9.109', remoteVersion: '' }), false);
    });

    test('shouldPurgeCacheName preserva siempre los modelos faciales offline (faceapi-models-v1)', () => {
        assert.equal(shouldPurgeCacheName('faceapi-models-v1'), false);
        assert.equal(shouldPurgeCacheName('workbox-precache-v2-https://app.ejemplo.com/'), true);
        assert.equal(shouldPurgeCacheName('api-locations-cache'), true);
        assert.equal(shouldPurgeCacheName(''), false);
    });

    test('firebase.json incluye version.json en Cache-Control no-cache, no-store', () => {
        const fbPath = path.resolve(process.cwd(), 'firebase.json');
        const fbConfig = JSON.parse(fs.readFileSync(fbPath, 'utf8'));
        const headers = fbConfig?.hosting?.headers || [];
        const noStoreRule = headers.find((h) =>
            typeof h.source === 'string' &&
            h.source.includes('version.json') &&
            Array.isArray(h.headers) &&
            h.headers.some((hdr) => hdr.key === 'Cache-Control' && /no-store/i.test(hdr.value))
        );
        assert.ok(noStoreRule, 'firebase.json debe servir version.json con Cache-Control: no-store');
    });
});

