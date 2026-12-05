#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { init } from './commands/init.js';
import { login } from './commands/login.js';
import { logout } from './commands/logout.js';
import { snippets } from './commands/snippets.js';
import { status } from './commands/status.js';
import { test } from './commands/test.js';
import { uninstall } from './commands/uninstall.js';
import { CliError } from './utils/errors.js';

// package.json sits one level above both src/cli.ts and dist/cli.js.
const { version } = JSON.parse(
	readFileSync(new URL('../package.json', import.meta.url), 'utf8')
) as { version: string };

const program = new Command();

program
	.name('canarymark')
	.description('Place decoy secrets in your .env files and get alerted when someone uses them')
	.version(version, '-V, --version', 'print the version');

program
	.command('login')
	.description('Store your API token')
	.option('--token <token>', 'API token (prompted, masked, when omitted)')
	.action(login);

program.command('logout').description('Delete the stored API token').action(logout);

program
	.command('init')
	.description('Generate decoy variables for the project in the current folder')
	.option('--env <environment>', 'local, ci, staging or production')
	.option('--app <name>', 'app name')
	.option('--types <types>', 'comma-separated lure types: dns, http_key')
	.option('--print', 'print the block instead of writing .env')
	.option('--format <format>', 'printed format: dotenv, json or yaml', 'dotenv')
	.action(init);

program
	.command('test')
	.description('Trigger the installed decoys and wait until the sensors report them')
	.option('--env <environment>', 'local, ci, staging or production', 'local')
	.option('--env-file <path>', 'read the decoys from this file instead of the project .env')
	.option('--no-wait', 'return right after triggering')
	.action(test);

const ENV_OPTION = ['--env <environment>', 'local, ci, staging or production', 'local'] as const;

program
	.command('status')
	.description('Show whether the decoys are in place and verified')
	.option(...ENV_OPTION)
	.action(status);

program
	.command('uninstall')
	.description('Remove the decoys and revoke them')
	.option(...ENV_OPTION)
	.option(
		'--app <name>',
		'without local state (lost, or project moved): revoke the decoys of this app by name'
	)
	.action(uninstall);

program
	.command('snippets')
	.description('Generate the app token and the code that reports decoy hits')
	.option(...ENV_OPTION)
	.option('--print-only', 'print the snippets for the current token, without creating a new one')
	.action(snippets);

try {
	await program.parseAsync();
} catch (error) {
	if (error instanceof CliError) {
		console.error(error.message);
		process.exit(error.exitCode);
	}
	// A prompt cancelled with Ctrl+C is not an error worth a stack trace.
	if (error instanceof Error && error.name === 'ExitPromptError') {
		process.exit(130);
	}
	throw error;
}
