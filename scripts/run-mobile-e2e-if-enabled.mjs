import { spawnSync } from 'node:child_process';

if (process.env.SKIP_MOBILE_E2E === '1') {
    console.log('⏭️ [Build Guard] Celular simulado ya validado en este lote (SKIP_MOBILE_E2E=1) — continuando deploy rápido.');
    process.exit(0);
}

console.log('📱 [Build Guard] Ejecutando Bot Empleado (Celular Simulado) sobre dist/...');
const isWin = process.platform === 'win32';
const res = spawnSync(
    isWin ? 'npx.cmd' : 'npx',
    ['playwright', 'test'],
    { stdio: 'inherit', shell: isWin }
);

if (res.error) {
    console.error('❌ [Build Guard] Error ejecutando Playwright:', res.error.message);
    process.exit(1);
}

process.exit(res.status ?? 1);

