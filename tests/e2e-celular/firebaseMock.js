// tests/e2e-celular/firebaseMock.js
// Simulador local de Auth REST, App Check, reCAPTCHA, Firestore (WebChannel + HTTPS REST) y Firebase Storage
// para pruebas E2E de celular sin tocar proyectos reales en Firebase.

function toBase64Url(obj) {
    return Buffer.from(JSON.stringify(obj))
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

function buildFakeJwt({ uid = 'bot-emp-uid', email = 'bot.empleado@tkc.com' } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT', kid: 'bot-mock-key' };
    const payload = {
        iss: 'https://securetoken.google.com/bot-mock-project',
        aud: 'bot-mock-project',
        auth_time: nowSec,
        user_id: uid,
        sub: uid,
        iat: nowSec,
        exp: nowSec + 3600,
        email,
        email_verified: true,
        firebase: {
            identities: { email: [email] },
            sign_in_provider: 'password'
        }
    };
    return `${toBase64Url(header)}.${toBase64Url(payload)}.bot_mock_sig`;
}

function decodeFirestoreFields(fields = {}) {
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
        if (!v || typeof v !== 'object') continue;
        if ('stringValue' in v) out[k] = v.stringValue;
        else if ('booleanValue' in v) out[k] = v.booleanValue;
        else if ('integerValue' in v) out[k] = Number(v.integerValue);
        else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
        else if ('timestampValue' in v) out[k] = v.timestampValue;
        else if ('nullValue' in v) out[k] = null;
        else if ('arrayValue' in v) {
            out[k] = (v.arrayValue?.values || []).map((item) => decodeFirestoreFields({ v: item }).v);
        } else if ('mapValue' in v) {
            out[k] = decodeFirestoreFields(v.mapValue?.fields || {});
        }
    }
    return out;
}

const CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': '*',
    'access-control-expose-headers': 'x-goog-upload-url, x-goog-upload-status, x-goog-upload-chunk-granularity, content-type'
};

export async function setSimulatedOffline(context, mockState, offline) {
    mockState.isOffline = Boolean(offline);
    await context.setOffline(Boolean(offline));
}

export async function installFirebaseNetworkMock(context, initialOptions = {}) {
    const state = {
        isOffline: false,
        storageDelayMs: 0,
        freezeWebChannel: true,
        failFirstRestWith401: false,
        didTrigger401: false,
        rest401Count: 0,
        uploadCounter: 0,
        uploadedPhotos: [],
        committedWrites: [],
        activeEmail: initialOptions.email || 'bot.empleado@tkc.com',
        uid: initialOptions.uid || 'bot-emp-uid',
        displayName: initialOptions.displayName || 'Bot Empleado',
        ...initialOptions
    };

    const rejectIfOffline = async (route) => {
        if (state.isOffline) {
            await route.abort('internetdisconnected');
            return true;
        }
        return false;
    };

    // Mapear upload_id -> nombre archivo Storage para subidas resumables PUT/POST
    const pendingUploadNames = new Map();

    // Servicios externos auxiliares (NTP, OpenStreetMap Nominatim, Open-Meteo elevación)
    await context.route('https://nominatim.openstreetmap.org/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({
                display_name: 'Calle 72 # 10-34, Chapinero, Bogotá, Colombia',
                address: {
                    road: 'Calle 72',
                    house_number: '10-34',
                    neighbourhood: 'Chapinero',
                    city: 'Bogotá',
                    country_code: 'co'
                }
            })
        });
    });

    await context.route('https://api.open-meteo.com/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({ elevation: [2600] })
        });
    });

    await context.route('https://worldtimeapi.org/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({ datetime: new Date().toISOString() })
        });
    });

    await context.route('https://www.timeapi.io/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({ dateTime: new Date().toISOString() })
        });
    });

    // Firebase App Check token exchange
    const handleAppCheckRoute = async (route) => {
        if (await rejectIfOffline(route)) return;
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: CORS_HEADERS });
            return;
        }
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({
                token: buildFakeJwt({ uid: state.uid, email: state.activeEmail }),
                ttl: '3600s'
            })
        });
    };
    await context.route('**/firebaseappcheck.googleapis.com/**', handleAppCheckRoute);
    await context.route('**/content-firebaseappcheck.googleapis.com/**', handleAppCheckRoute);

    // ProjectConfig de Firebase Auth v3
    await context.route('**/www.googleapis.com/identitytoolkit/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({
                projectId: 'bot-mock-project',
                authorizedDomains: ['127.0.0.1', 'localhost']
            })
        });
    });

    // Firebase Auth Identity Toolkit v1
    await context.route('**/identitytoolkit.googleapis.com/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: CORS_HEADERS });
            return;
        }
        const url = req.url();
        let reqBody = {};
        try { reqBody = req.postDataJSON() || {}; } catch { /* ignorar */ }

        const email = (reqBody.email || state.activeEmail).trim().toLowerCase();
        state.activeEmail = email;
        const idToken = buildFakeJwt({ uid: state.uid, email });

        if (url.includes(':signInWithPassword')) {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: CORS_HEADERS,
                body: JSON.stringify({
                    kind: 'identitytoolkit#VerifyPasswordResponse',
                    localId: state.uid,
                    email,
                    displayName: state.displayName,
                    idToken,
                    registered: true,
                    refreshToken: 'bot-refresh-token',
                    expiresIn: '3600'
                })
            });
            return;
        }

        if (url.includes(':lookup')) {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: CORS_HEADERS,
                body: JSON.stringify({
                    kind: 'identitytoolkit#GetAccountInfoResponse',
                    users: [{
                        localId: state.uid,
                        email,
                        emailVerified: true,
                        displayName: state.displayName,
                        validSince: String(Math.floor(Date.now() / 1000) - 60)
                    }]
                })
            });
            return;
        }

        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({ localId: state.uid, email, idToken, refreshToken: 'bot-refresh-token', expiresIn: '3600' })
        });
    });

    // Firebase Auth SecureToken refresh
    await context.route('**/securetoken.googleapis.com/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: CORS_HEADERS });
            return;
        }
        const idToken = buildFakeJwt({ uid: state.uid, email: state.activeEmail });
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: CORS_HEADERS,
            body: JSON.stringify({
                access_token: idToken,
                expires_in: '3600',
                token_type: 'Bearer',
                refresh_token: 'bot-refresh-token',
                id_token: idToken,
                user_id: state.uid,
                project_id: 'bot-mock-project'
            })
        });
    });

    // Firebase Storage REST API (Simple multipart + Resumable protocol + getDownloadURL GET)
    await context.route('**/firebasestorage.googleapis.com/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        const req = route.request();
        const method = req.method();
        if (method === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: CORS_HEADERS });
            return;
        }

        const urlObj = new URL(req.url());
        const headers = req.headers();
        const uploadProtocol = headers['x-goog-upload-protocol'];
        const uploadCommand = headers['x-goog-upload-command'] || '';
        const bucketMatch = urlObj.pathname.match(/\/v0\/b\/([^/]+)\/o(?:\/(.+))?/);
        const bucket = bucketMatch?.[1] || 'bot-mock-bucket';
        const objectName = urlObj.searchParams.get('name')
            || (bucketMatch?.[2] ? decodeURIComponent(bucketMatch[2]) : '')
            || 'upload.jpg';

        if (method === 'POST' && uploadProtocol === 'resumable' && uploadCommand.includes('start')) {
            state.uploadCounter += 1;
            const uploadId = `bot-up-${state.uploadCounter}`;
            let effectiveName = objectName;
            try {
                const jsonMeta = req.postDataJSON();
                if (jsonMeta?.name) effectiveName = jsonMeta.name;
            } catch { /* sin metadata JSON */ }
            pendingUploadNames.set(uploadId, effectiveName);

            const uploadUrl = `${urlObj.origin}/v0/b/${bucket}/o?name=${encodeURIComponent(effectiveName)}&uploadType=resumable&upload_id=${uploadId}`;
            await route.fulfill({
                status: 200,
                headers: {
                    ...CORS_HEADERS,
                    'x-goog-upload-url': uploadUrl,
                    'x-goog-upload-status': 'active',
                    'x-goog-upload-chunk-granularity': '262144'
                },
                body: ''
            });
            return;
        }

        if (method === 'PUT' || method === 'POST') {
            if (state.storageDelayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, state.storageDelayMs));
            }
            if (state.isOffline) {
                await route.abort('internetdisconnected');
                return;
            }
            const uploadId = urlObj.searchParams.get('upload_id');
            const finalName = (uploadId && pendingUploadNames.get(uploadId)) || objectName;
            if (uploadId) pendingUploadNames.delete(uploadId);

            const bodyBuf = req.postDataBuffer();
            const size = bodyBuf ? bodyBuf.length : 0;
            state.uploadedPhotos.push({
                name: finalName,
                size,
                timestamp: Date.now()
            });

            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: {
                    ...CORS_HEADERS,
                    'x-goog-upload-status': 'final'
                },
                body: JSON.stringify({
                    name: finalName,
                    bucket,
                    generation: String(Date.now()),
                    metageneration: '1',
                    contentType: 'image/jpeg',
                    size: String(size),
                    downloadTokens: 'bot-dl-token-123'
                })
            });
            return;
        }

        if (method === 'GET') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: CORS_HEADERS,
                body: JSON.stringify({
                    name: objectName,
                    bucket,
                    generation: '1',
                    metageneration: '1',
                    contentType: 'image/jpeg',
                    size: '2048',
                    downloadTokens: 'bot-dl-token-123'
                })
            });
            return;
        }

        await route.fulfill({ status: 200, headers: CORS_HEADERS, body: '{}' });
    });

    // Firestore REST + WebChannel
    await context.route('**/firestore.googleapis.com/**', async (route) => {
        if (await rejectIfOffline(route)) return;
        const req = route.request();
        const url = req.url();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: CORS_HEADERS });
            return;
        }

        if (url.includes('/documents:commit')) {
            if (state.failFirstRestWith401 && !state.didTrigger401) {
                state.didTrigger401 = true;
                state.rest401Count += 1;
                await route.fulfill({
                    status: 401,
                    contentType: 'application/json',
                    headers: CORS_HEADERS,
                    body: JSON.stringify({ error: { code: 401, message: 'Mock token expired', status: 'UNAUTHENTICATED' } })
                });
                return;
            }

            let payload = { writes: [] };
            try { payload = req.postDataJSON() || { writes: [] }; } catch { /* ignorar */ }
            const writes = Array.isArray(payload.writes) ? payload.writes : [];

            for (const w of writes) {
                const docName = w?.update?.name || '';
                const parts = docName.split('/');
                const docId = parts[parts.length - 1] || '';
                const collectionName = parts[parts.length - 2] || '';
                state.committedWrites.push({
                    collectionName,
                    docId,
                    fields: decodeFirestoreFields(w?.update?.fields || {}),
                    updateMask: w?.updateMask?.fieldPaths || null,
                    updateTransforms: w?.updateTransforms || [],
                    hasAuthHeader: Boolean(req.headers()['authorization']),
                    timestamp: Date.now()
                });
            }

            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: CORS_HEADERS,
                body: JSON.stringify({
                    writeResults: writes.map(() => ({ updateTime: new Date().toISOString() })),
                    commitTime: new Date().toISOString()
                })
            });
            return;
        }

        // Bloquea WebChannel (Listen/Write) si freezeWebChannel está activo para forzar fallback HTTPS REST
        if (state.freezeWebChannel) {
            await route.abort('failed');
            return;
        }
        await route.abort('failed');
    });

    return state;
}

export async function seedOfflineEmployeeSession(page, {
    email = 'bot.empleado@tkc.com',
    password = 'BotPassword123!',
    displayName = 'Bot Empleado',
    storageSettings = {}
} = {}) {
    const mergedSettings = {
        storage_saveAsistencia: true,
        storage_saveIncidentes: true,
        storage_saveRuta: true,
        security_liveness: false,
        security_faceRecognition: false,
        security_requireFullFace: false,
        ruta_active: true,
        calc_lunch: true,
        calc_lunchMode: 'individual',
        calc_lunchMins: 60,
        entry: 'Registrar Entrada',
        exit: 'Registrar Salida',
        incident: 'Reportar Novedad',
        ...storageSettings
    };

    await page.goto('/login');
    await page.evaluate(async ({ emailVal, passwordVal, displayNameVal, settingsVal }) => {
        if ('serviceWorker' in navigator) {
            try {
                await Promise.race([
                    navigator.serviceWorker.ready,
                    new Promise((resolve) => setTimeout(resolve, 6000))
                ]);
            } catch { /* ignorar */ }
        }
        const normalized = emailVal.trim().toLowerCase();
        const enc = new TextEncoder();
        const shaBuf = await crypto.subtle.digest('SHA-256', enc.encode(normalized));
        const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
        const emailKey = toB64(shaBuf);
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(passwordVal), { name: 'PBKDF2' }, false, ['deriveBits']);
        const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, keyMaterial, 256);

        const store = {};
        store[emailKey] = {
            salt: toB64(salt),
            hash: toB64(derived),
            displayName: displayNameVal,
            email: normalized
        };
        localStorage.setItem('_x_cf_s', JSON.stringify(store));
        localStorage.setItem('company_storageSettings', JSON.stringify(settingsVal));
    }, {
        emailVal: email,
        passwordVal: password,
        displayNameVal: displayName,
        settingsVal: mergedSettings
    });
}
