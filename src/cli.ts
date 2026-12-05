#!/usr/bin/env node
import { Command } from 'commander';
import { init } from './commands/init.js';
import { login } from './commands/login.js';
import { logout } from './commands/logout.js';
import { CliError } from './utils/errors.js';

const program = new Command();

program
	.name('canarymark')
	.description('Place decoy secrets in your .env files and get alerted when someone uses them');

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
