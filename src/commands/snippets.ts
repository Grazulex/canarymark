import chalk from 'chalk';
import { apiFromEnv } from '../core/api-client.js';
import { snippets as run } from '../core/snippets.js';
import { CliError } from '../utils/errors.js';
import { type EnvFlag, parseEnv } from './status.js';

export async function snippets(flags: EnvFlag): Promise<void> {
	const environment = parseEnv(flags.env);
	const apiUrl = process.env.CANARYMARK_API_URL;
	if (!apiUrl) {
		throw new CliError('CANARYMARK_API_URL is not set. Set it to the URL of your CanaryMark API.');
	}
	const result = await run({ environment }, { api: apiFromEnv(), cwd: process.cwd(), apiUrl });

	if (result.written) {
		console.error(chalk.green(`Token variable ${result.variable} added to your local .env block.`));
	} else {
		console.log(result.line);
		console.error(
			chalk.dim(
				`Add this variable to your ${environment} environment by hand. Never install this CLI on a server.`
			)
		);
	}
	for (const snippet of result.snippets) {
		console.log(`\n# ${snippet.title} -> ${snippet.path}\n${snippet.content}`);
	}
	for (const warning of result.warnings) {
		console.error(chalk.yellow(warning));
	}
}
