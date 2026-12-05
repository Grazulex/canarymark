import chalk from 'chalk';
import { apiFromEnv } from '../core/api-client.js';
import { type SnippetsResult, TokenExistsError, snippets as run } from '../core/snippets.js';
import { CliError } from '../utils/errors.js';
import { confirm } from '../utils/prompts.js';
import { parseEnv } from './status.js';

export type SnippetsFlags = { env?: string; printOnly?: boolean };

export async function snippets(flags: SnippetsFlags): Promise<void> {
	const environment = parseEnv(flags.env);
	const api = apiFromEnv();
	const cwd = process.cwd();
	const printOnly = flags.printOnly ?? false;

	let result: SnippetsResult;
	try {
		result = await run({ environment, printOnly }, { api, cwd });
	} catch (error) {
		if (!(error instanceof TokenExistsError)) {
			throw error;
		}
		const ok = await confirm({
			message: `${error.variable ?? 'The app token'} exists for ${environment}: this replaces the existing token; the one on your server will stop working. Continue?`,
			default: false,
		});
		if (!ok) {
			throw new CliError(
				'Cancelled. Nothing was changed. Use --print-only to print the snippets without a new token.'
			);
		}
		result = await run({ environment, replaceToken: true }, { api, cwd });
	}

	if (result.written) {
		console.error(chalk.green(`Token variable ${result.variable} added to your local .env block.`));
	} else {
		console.log(result.line);
		if (printOnly) {
			console.error(chalk.dim('No token was created: the value shown is a placeholder.'));
		} else {
			console.error(
				chalk.dim(
					`Add this variable to your ${environment} environment by hand. Never install this CLI on a server.`
				)
			);
		}
	}
	for (const snippet of result.snippets) {
		console.log(`\n# ${snippet.title} -> ${snippet.path}\n${snippet.content}`);
	}
	for (const warning of result.warnings) {
		console.error(chalk.yellow(warning));
	}
}
