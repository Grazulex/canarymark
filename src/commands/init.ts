import { basename } from 'node:path';
import chalk from 'chalk';
import type { EnvironmentType, LureType } from '../core/api-client.js';
import { apiFromEnv } from '../core/api-client.js';
import {
	ENVIRONMENTS,
	FORMATS,
	type InstallOptions,
	LURE_TYPES,
	install,
} from '../core/install.js';
import { detectProfile } from '../profiles/index.js';
import { CliError } from '../utils/errors.js';
import { checkbox, confirm, input, select } from '../utils/prompts.js';

export type InitFlags = {
	env?: string;
	app?: string;
	types?: string;
	print?: boolean;
	format?: string;
};

function parseTypes(raw: string): LureType[] {
	const types = raw
		.split(',')
		.map((t) => t.trim())
		.filter((t) => t !== '');
	for (const type of types) {
		if (!(LURE_TYPES as readonly string[]).includes(type)) {
			throw new CliError(`Unknown lure type "${type}". Available: ${LURE_TYPES.join(', ')}.`);
		}
	}
	if (types.length === 0) {
		throw new CliError(`Choose at least one lure type: ${LURE_TYPES.join(', ')}.`);
	}
	return types as LureType[];
}

function parseEnvironment(raw: string): EnvironmentType {
	if (!(ENVIRONMENTS as readonly string[]).includes(raw)) {
		throw new CliError(`Unknown environment "${raw}". Available: ${ENVIRONMENTS.join(', ')}.`);
	}
	return raw as EnvironmentType;
}

function parseFormat(raw: string): InstallOptions['format'] {
	if (!(FORMATS as readonly string[]).includes(raw)) {
		throw new CliError(`Unknown format "${raw}". Available: ${FORMATS.join(', ')}.`);
	}
	return raw as InstallOptions['format'];
}

export function pasteHint(
	environment: EnvironmentType,
	host: InstallOptions['productionHost'],
	laravel: boolean
): string[] {
	if (environment === 'local') {
		return ['Paste this block at the end of your .env.'];
	}
	// The CLI never sees the server .env: it could not avoid the names already used there.
	const check = `Before pasting, check that none of the printed variable names already exists in the ${environment} .env.`;
	if (environment !== 'production') {
		return [`Add these variables to your ${environment} environment by hand.`, check];
	}
	const where = {
		forge: 'Paste it by hand in the Environment panel of the site on Forge or Ploi.',
		containers: 'Add these variables by hand to the secrets of your containers or your CI.',
		other: 'Paste it by hand at the end of the .env on your production server.',
	}[host];
	const lines = [where, check, 'Never install this CLI on a server.'];
	if (laravel) {
		lines.push('If the configuration is cached there, run `php artisan config:cache` again.');
	}
	return lines;
}

export async function init(flags: InitFlags): Promise<void> {
	// Everything given on the command line is checked before any prompt or API call.
	const flagTypes = flags.types === undefined ? undefined : parseTypes(flags.types);
	const flagEnvironment = flags.env === undefined ? undefined : parseEnvironment(flags.env);
	const format = parseFormat(flags.format ?? 'dotenv');
	const api = apiFromEnv();

	const cwd = process.cwd();
	const profile = detectProfile(cwd);
	const useProfile = await confirm({
		message: `Detected a ${profile.name} project. Continue?`,
		default: true,
	});
	if (!useProfile) {
		throw new CliError('Cancelled.');
	}

	const app =
		flags.app ?? (await input({ message: 'App name', default: basename(cwd), required: true }));

	const environment =
		flagEnvironment ??
		(await select<EnvironmentType>({
			message: 'Environment',
			choices: [
				{ name: 'local (writes your .env)', value: 'local' },
				{ name: 'ci (prints the block)', value: 'ci' },
				{ name: 'staging (prints the block)', value: 'staging' },
				{ name: 'production (prints the block)', value: 'production' },
			],
		}));

	const productionHost: InstallOptions['productionHost'] =
		environment === 'production'
			? await select({
					message: 'Where does production run?',
					choices: [
						{ name: 'Forge or Ploi', value: 'forge' as const },
						{ name: 'Containers or CI', value: 'containers' as const },
						{ name: 'Somewhere else', value: 'other' as const },
					],
				})
			: 'other';

	const types =
		flagTypes ??
		(await checkbox<LureType>({
			message: 'Lure types',
			choices: [
				{ name: 'DNS (a URL that resolves through our sensor)', value: 'dns', checked: true },
				{ name: 'HTTP key (a URL and an API key)', value: 'http_key', checked: true },
			],
			required: true,
		}));

	const result = await install(
		{ app, environment, types, print: flags.print ?? false, format, productionHost },
		{ api, cwd }
	);

	if (result.status === 'printed') {
		process.stdout.write(result.printed ?? '');
		for (const line of pasteHint(environment, productionHost, profile.name === 'laravel')) {
			console.error(chalk.dim(line));
		}
	} else {
		console.error(chalk.green(`Lures written to ${profile.targets.env}.`));
	}
	for (const warning of result.warnings) {
		console.error(chalk.yellow(warning));
	}
}
