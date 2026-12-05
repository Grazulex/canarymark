import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { dotenv } from '../src/profiles/dotenv.js';
import { detectProfile, profiles } from '../src/profiles/index.js';
import { laravel } from '../src/profiles/laravel.js';
import type { SnippetContext } from '../src/profiles/types.js';
import { CliError } from '../src/utils/errors.js';

const CTX: SnippetContext = {
	apiUrl: 'https://api.example.test',
	appId: 12,
	configKey: 'decoy_hits',
	envVariable: 'DECOY_HITS_TOKEN',
};

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'canarymark-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('detectProfile', () => {
	test('detects laravel from composer.json', () => {
		writeFileSync(join(dir, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
		expect(detectProfile(dir).name).toBe('laravel');
	});

	test('falls back to dotenv', () => {
		expect(detectProfile(dir).name).toBe('dotenv');
		writeFileSync(join(dir, 'composer.json'), '{"require":{"php":"^8.2"}}');
		expect(detectProfile(dir).name).toBe('dotenv');
	});

	test('survives an invalid composer.json', () => {
		writeFileSync(join(dir, 'composer.json'), '{not json');
		expect(detectProfile(dir).name).toBe('dotenv');
	});
});

describe('profiles', () => {
	test('targets and config cache', () => {
		expect(laravel.targets).toEqual({ env: '.env', example: '.env.example' });
		expect(laravel.configCachePath).toBe('bootstrap/cache/config.php');
		expect(dotenv.targets).toEqual({ env: '.env', example: '.env.example' });
		expect(dotenv.snippets).toBeUndefined();
	});

	test('profiles embed no variable vocabulary', () => {
		expect(JSON.stringify(profiles)).not.toMatch(/AWS_|STRIPE_|METRICS_/);
		const code =
			laravel
				.snippets?.(CTX)
				.map((s) => s.content)
				.join('\n') ?? '';
		expect(code).not.toMatch(/AWS_|STRIPE_|METRICS_/);
	});

	test('laravel snippet returns 404, swallows errors and reads config', () => {
		const code = (laravel.snippets?.(CTX) ?? [])[0].content;
		expect(code).toContain('abort(404)');
		expect(code).toContain("config('services.decoy_hits");
		expect(code).not.toContain("env('");
		expect(code).toContain('catch (\\Throwable');
		expect(code).toContain('sleep(1)');
		expect(code).toContain('afterResponse()');
		expect(code).toContain('https://api.example.test/v1/apps/12/hits');
		expect(code).toContain("'/backup.sql'");
		expect(code).toContain("'/.env.bak'");
		expect(code).toContain("'/storage/dump.zip'");
	});

	test('services.php entry uses env() and names are validated', () => {
		const services = (laravel.snippets?.(CTX) ?? [])[1].content;
		expect(services).toContain("env('DECOY_HITS_TOKEN')");
		expect((laravel.snippets?.(CTX) ?? [])[2].content).toContain('Disallow: /backup.sql');
		expect((laravel.snippets?.(CTX) ?? [])[2].content).toContain('Disallow: /backup.sql');
		expect(() => laravel.snippets?.({ ...CTX, configKey: "x'] => evil()" })).toThrow(CliError);
		expect(() => laravel.snippets?.({ ...CTX, envVariable: 'A B' })).toThrow(CliError);
		expect(() => laravel.snippets?.({ ...CTX, configKey: '' })).toThrow(CliError);
	});
});
