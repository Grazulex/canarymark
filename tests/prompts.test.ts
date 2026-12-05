import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { confirm } from '../src/utils/prompts.js';

const root = join(import.meta.dirname, '..');
const tsx = join(root, 'node_modules', '.bin', 'tsx');
const cli = join(root, 'src', 'cli.ts');

function run(args: string[]) {
	const config = mkdtempSync(join(tmpdir(), 'cm-tty-'));
	try {
		// stdin is not a terminal here, exactly like a CI job or a pipe.
		return spawnSync(tsx, [cli, ...args], {
			cwd: config,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			env: { ...process.env, XDG_CONFIG_HOME: config, CANARYMARK_API_URL: 'http://127.0.0.1:9' },
			timeout: 30000,
		});
	} finally {
		rmSync(config, { recursive: true, force: true });
	}
}

describe('prompts without a terminal', () => {
	afterEach(() => vi.restoreAllMocks());

	test('a prompt refuses with a CliError instead of hanging', async () => {
		const original = process.stdin.isTTY;
		Object.defineProperty(process.stdin, 'isTTY', { value: undefined, configurable: true });
		try {
			await expect(confirm({ message: 'Continue?' })).rejects.toMatchObject({
				name: 'CliError',
				message: expect.stringContaining('Continue?'),
			});
		} finally {
			Object.defineProperty(process.stdin, 'isTTY', { value: original, configurable: true });
		}
	});

	test('the CLI exits cleanly when it would need to prompt', () => {
		const result = run(['login']);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('interactive terminal');
		expect(result.stderr).not.toContain('unsettled');
		expect(result.stderr).not.toMatch(/\n\s+at /);
	});

	test('--version prints the version of package.json', () => {
		const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const result = run(['--version']);
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe(version);
	});
});
